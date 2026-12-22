import { createHash } from "node:crypto";

export const SCRIPT_PREVIEW_RECIPE = "script-preview-v1";
export type PreviewArtifact = Readonly<{
  path: string;
  contentHash: string;
  sizeBytes: number;
}>;
export type VerifiedPreviewSource = Readonly<{
  kind: "clip" | "photo";
  original: PreviewArtifact;
  // Server-owned source proof, opaque to the scheduler and never sent to clients.
  proof: unknown;
}>;
export type CachedPreview = Readonly<{
  key: string;
  artifacts: Readonly<Partial<Record<"video.mp4" | "sound.wav" | "photo.webp", PreviewArtifact>>>;
}>;
export type PreviewResult =
  | { kind: "ready"; preview: CachedPreview }
  | { kind: "original"; reason: "preparation-failed" }
  | { kind: "cancelled" }
  | { kind: "unavailable" };
export type PreviewTicket = Readonly<{
  key: string;
  original: PreviewArtifact;
  completion: Promise<PreviewResult>;
}>;
export interface ScriptPreviewWorker {
  // Both operations receive a server-verified source, never a browser path.
  lookup(source: VerifiedPreviewSource, signal: AbortSignal): Promise<CachedPreview | null>;
  prepare(source: VerifiedPreviewSource, signal: AbortSignal): Promise<CachedPreview>;
}
export type VerifyPreviewSource = (signal: AbortSignal) => Promise<VerifiedPreviewSource>;

export function previewKey(source: VerifiedPreviewSource): string {
  if (!/^sha256:[0-9a-f]{64}$/u.test(source.original.contentHash) ||
      !Number.isSafeInteger(source.original.sizeBytes) || source.original.sizeBytes <= 0 ||
      (source.kind !== "clip" && source.kind !== "photo")) {
    throw new Error("Invalid verified preview source");
  }
  return createHash("sha256").update(JSON.stringify([
    source.original.contentHash, SCRIPT_PREVIEW_RECIPE, source.kind,
  ])).digest("hex");
}

type Consumer = {
  id: string;
  distance: number;
  verify: VerifyPreviewSource;
  abort: AbortController;
  finish: (result: PreviewResult) => void;
  job?: Job;
};
type Job = {
  key: string;
  source: VerifiedPreviewSource;
  sequence: number;
  abort: AbortController;
  consumers: Set<Consumer>;
};

/**
 * One encoder per host, finite outstanding consumers, independently verified
 * occurrence generations. A ticket supplies the verified original immediately;
 * it is NOT permission to serve bytes later. Delivery must authorize/reverify.
 */
export class ScriptPreviewQueue {
  private readonly consumers = new Map<string, Consumer>();
  private readonly jobs = new Map<string, Job>();
  private active: Job | undefined;
  private scheduled = false;
  private closed = false;
  private sequence = 0;

  constructor(private readonly worker: ScriptPreviewWorker, private readonly limit = 64) {
    if (!Number.isSafeInteger(limit) || limit <= 0) throw new RangeError("Invalid preview queue limit");
  }

  async request(id: string, distance: number, verify: VerifyPreviewSource): Promise<PreviewTicket> {
    if (this.closed || !id || !Number.isFinite(distance) || distance < 0) {
      throw new Error("Invalid preview request");
    }
    this.cancel(id);
    if (this.consumers.size >= this.limit) throw new Error("Preview queue full");
    let finish!: Consumer["finish"];
    const completion = new Promise<PreviewResult>(resolve => { finish = resolve; });
    const consumer: Consumer = { id, distance, verify, abort: new AbortController(), finish };
    this.consumers.set(id, consumer);
    try {
      const source = await verify(consumer.abort.signal);
      consumer.abort.signal.throwIfAborted();
      const key = previewKey(source);
      let job = this.jobs.get(key);
      if (!job || job.abort.signal.aborted) {
        job = { key, source, sequence: this.sequence++, abort: new AbortController(), consumers: new Set() };
        this.jobs.set(key, job);
      }
      consumer.job = job;
      job.consumers.add(consumer);
      this.schedule();
      return { key, original: source.original, completion };
    } catch (error) {
      this.finish(consumer, { kind: "unavailable" });
      throw error;
    }
  }

  reprioritize(id: string, distance: number): void {
    if (!Number.isFinite(distance) || distance < 0) throw new RangeError("Invalid preview distance");
    const consumer = this.consumers.get(id);
    if (consumer) consumer.distance = distance;
  }

  cancel(id: string): void {
    const consumer = this.consumers.get(id);
    if (!consumer) return;
    consumer.abort.abort();
    this.finish(consumer, { kind: "cancelled" });
  }

  close(): void {
    this.closed = true;
    for (const id of this.consumers.keys()) this.cancel(id);
  }

  private finish(consumer: Consumer, result: PreviewResult): void {
    if (this.consumers.get(consumer.id) === consumer) this.consumers.delete(consumer.id);
    const job = consumer.job;
    if (job) {
      job.consumers.delete(consumer);
      if (job.consumers.size === 0) {
        job.abort.abort();
        if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
      }
    }
    consumer.finish(result);
  }

  private schedule(): void {
    if (this.active || this.scheduled || this.closed) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      const distance = (job: Job) => Math.min(...Array.from(job.consumers, c => c.distance));
      const job = Array.from(this.jobs.values()).sort((a, b) =>
        distance(a) - distance(b) || a.sequence - b.sequence)[0];
      if (!job || this.closed) return;
      this.active = job;
      void this.run(job).finally(() => {
        this.active = undefined;
        this.schedule();
      });
    });
  }

  private async run(job: Job): Promise<void> {
    let preview: CachedPreview | null = null;
    try {
      preview = await this.worker.lookup(job.source, job.abort.signal);
      job.abort.signal.throwIfAborted();
      preview ??= await this.worker.prepare(job.source, job.abort.signal);
      job.abort.signal.throwIfAborted();
      if (preview.key !== job.key) throw new Error("Unexpected worker preview key");
    } catch {
      preview = null;
    }
    // Detach before awaiting consumer-specific authority. New generations may
    // enqueue this key, but cannot join a completed job or inherit authority.
    if (this.jobs.get(job.key) === job) this.jobs.delete(job.key);
    await Promise.all(Array.from(job.consumers, async consumer => {
      try {
        const current = await consumer.verify(consumer.abort.signal);
        consumer.abort.signal.throwIfAborted();
        if (previewKey(current) !== job.key) throw new Error("Preview source changed");
        this.finish(consumer, preview
          ? { kind: "ready", preview }
          : { kind: "original", reason: "preparation-failed" });
      } catch {
        this.finish(consumer, { kind: "unavailable" });
      }
    }));
  }
}
