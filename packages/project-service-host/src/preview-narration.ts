/**
 * What each spoken row sounds like in the script preview (#1922): its generated narration while that matches the
 * row's words, else a computer voice made here, else silence for the estimated length.
 *
 * Computer-voice audio lives in its own private folder and leaves it only as preview playback. Nothing here writes to
 * the narration cache, the prepared inputs or a script, and a folder shared with them turns the voice off.
 */
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, realpathSync } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { spokenNarrationViewV2 } from "@vera/contracts/authoring-v2";
import { buildPreviewPlanV2, type PreviewComputerVoiceV2, type PreviewPlanInputV2, type PreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
import { presenterScript, type PresenterSentence } from "@vera/contracts/presenter-sentences";
import type { CompilerDependenciesV2, NarrationBlockV2 } from "@vera/contracts/v2";

import { PREVIEW_VOICE_SAMPLE_RATE, type PreviewVoice } from "./preview-voice.js";

export interface PreviewNarrationOptions {
  /** Private folder for computer-voice audio only. Created when first needed. */
  voiceRoot: string;
  voice?: PreviewVoice | null;
  /** The project's prepared build inputs, read and never written. */
  prepared?: { projectId: string; directory: string };
  /** Folders a build reads or writes. */
  buildRoots?: readonly string[];
  maximumBytes?: number;
}
/** The plan's inputs other than narration, which this service supplies. */
export type PreviewPlanBase = Omit<PreviewPlanInputV2, "timing" | "boundaryEvidence" | "quietGapEvidence" | "computerVoice" | "compilerVersion" | "sourceDescriptors" | "musicBindings">;
export interface PreviewSpeech {
  plan: PreviewPlanV2;
  /** Rows whose computer voice is still being made. Ask again until this is 0. */
  preparing: number;
  cachedSentences?: Record<string, CachedSentence[]>;
}

interface CachedSentence { startTokenId: string; endTokenId: string; audioId: string; startSample: number; endSample: number }
interface SentenceTiming { wording: string; startSample: number; endSample: number }
interface VoiceTiming { audioId: string; sentences: SentenceTiming[] }
interface Job { projectId: string; key: string; text: string; row: NarrationBlockV2 }

function wording(sentence: PresenterSentence): string {
  return sha256(sentence.words.map(word => word.text + (word.joinsNext ? "" : " ")).join("").replace(/\s+/gu, " ").trim());
}
interface Prepared { dependencies: CompilerDependenciesV2; paths: Record<string, unknown> }

const HEADER_BYTES = 44;
const SPEAK_TIMEOUT_MS = 120_000;
const RETRY_MS = 60_000;
const DAY_MS = 86_400_000;
const sha256 = (value: string): string => createHash("sha256").update(value, "utf8").digest("hex");
const stamp = (file: { size: number; mtimeMs: number; ino: number }): string => `${file.size}:${file.mtimeMs}:${file.ino}`;

/** The real location, also for a folder that does not exist yet. */
function located(path: string): string {
  const full = resolve(path);
  try { return realpathSync(full); } catch { return dirname(full) === full ? full : join(located(dirname(full)), basename(full)); }
}
function holds(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}

/** The samples of a 16-bit mono 48 kHz PCM WAV, whatever other chunks its writer added. */
function voiceSamples(wav: Buffer): Buffer | null {
  if (wav.toString("latin1", 0, 4) !== "RIFF" || wav.toString("latin1", 8, 12) !== "WAVE") return null;
  let known = false;
  for (let at = 12; at + 8 <= wav.length;) {
    const name = wav.toString("latin1", at, at + 4); const size = wav.readUInt32LE(at + 4);
    if (name === "fmt " && at + 24 <= wav.length) {
      let code = wav.readUInt16LE(at + 8);
      if (code === 0xfffe && size >= 40 && at + 34 <= wav.length) code = wav.readUInt16LE(at + 32);
      known = code === 1 && wav.readUInt16LE(at + 10) === 1 && wav.readUInt32LE(at + 12) === PREVIEW_VOICE_SAMPLE_RATE && wav.readUInt16LE(at + 22) === 16;
    }
    if (name === "data") {
      const samples = wav.subarray(at + 8, at + 8 + size);
      return known && samples.length > 1 ? samples.subarray(0, samples.length - samples.length % 2) : null;
    }
    at += 8 + size + size % 2;
  }
  return null;
}
function voiceWav(samples: Buffer): Buffer {
  const head = Buffer.alloc(HEADER_BYTES);
  head.write("RIFF", 0, "latin1"); head.writeUInt32LE(HEADER_BYTES - 8 + samples.length, 4); head.write("WAVEfmt ", 8, "latin1");
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(PREVIEW_VOICE_SAMPLE_RATE, 24); head.writeUInt32LE(PREVIEW_VOICE_SAMPLE_RATE * 2, 28);
  head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34); head.write("data", 36, "latin1"); head.writeUInt32LE(samples.length, 40);
  return Buffer.concat([head, samples]);
}

export class PreviewNarration {
  private readonly voice: PreviewVoice | null;
  private readonly root: string;
  private readonly closing = new AbortController();
  private waiting: Job[] = [];
  private speaking: Promise<void> | null = null;
  private readonly failed = new Map<string, number>();
  /** Sounds the script planned last needs; they are never removed to save space. */
  private inUse = new Set<string>();
  /** Hashes of narration files already read, by path. */
  private readonly hashes = new Map<string, { stamp: string; hash: string }>();
  private prepared: { stamp: string; value: Prepared } | null = null;

  constructor(private readonly options: PreviewNarrationOptions) {
    this.root = located(options.voiceRoot);
    const buildRoots = [...options.buildRoots ?? [], ...options.prepared ? [options.prepared.directory] : []].map(located);
    this.voice = buildRoots.some((path) => holds(path, this.root) || holds(this.root, path)) ? null : options.voice ?? null;
  }

  /** Missing speech starts only in playback mode. A cached read covers one row, or the whole script when no row is named. */
  async plan(base: PreviewPlanBase, fromRowId?: string, cachedOnly = false): Promise<PreviewSpeech> {
    const { document } = base; const { projectId } = document;
    const input: PreviewPlanInputV2 = { ...base, ...await this.generated(document) };
    const plan = buildPreviewPlanV2(input);
    if (!this.voice) return { plan, preparing: 0 };

    // The plan decides which rows have usable narration, so there is one rule for "still matches the words".
    const blocks = new Map(document.activeDraft.blocks.map((block) => [block.id, block]));
    const ready: PreviewComputerVoiceV2[] = []; const missing: (Job & { index: number })[] = []; const inUse = new Set<string>();
    const cachedSentences: Record<string, CachedSentence[]> = {};
    for (const [index, { rowId, voice, words }] of plan.rows.entries()) {
      if (cachedOnly && fromRowId && rowId !== fromRowId) continue;
      if (voice !== "silent" || !words.length) continue;
      const block = blocks.get(rowId) as NarrationBlockV2;
      const text = this.spoken(block);
      if (!text) continue;
      const key = sha256(JSON.stringify(["preview-voice/v1", this.voice.id, text]));
      inUse.add(this.path(projectId, key));
      inUse.add(this.timingPath(projectId, rowId));
      const durationSamples = await this.cachedSamples(projectId, key);
      if (durationSamples) {
        ready.push({ blockId: rowId, textHash: `sha256:${sha256(block.text)}`, audioId: key, durationSamples, sampleRate: PREVIEW_VOICE_SAMPLE_RATE });
        if (!cachedOnly) await this.rememberTiming(projectId, key, block, durationSamples);
      } else if (cachedOnly) {
        const spans = await this.cachedSentenceSpans(projectId, block);
        if (spans.length) cachedSentences[rowId] = spans;
      } else if ((this.failed.get(key) ?? 0) <= Date.now()) missing.push({ projectId, key, text, row: block, index });
    }
    if (cachedOnly) return { plan: ready.length ? buildPreviewPlanV2({ ...input, computerVoice: ready }) : plan, preparing: 0, cachedSentences };
    this.inUse = inUse;
    // Playback runs forward: rows from the playhead on, then earlier ones, nearest first.
    const from = Math.max(0, plan.rows.findIndex((row) => row.rowId === fromRowId));
    const distance = (row: number): number => row >= from ? row - from : plan.rows.length + from - row;
    missing.sort((a, b) => distance(a.index) - distance(b.index));
    this.waiting = [...missing, ...this.waiting.filter((job) => job.projectId !== projectId)];
    if (this.waiting.length) this.speaking ??= this.speakWaiting();
    return { plan: ready.length ? buildPreviewPlanV2({ ...input, computerVoice: ready }) : plan, preparing: missing.length };
  }

  /** A sound file of this project, or null. Generated narration is checked against its build hash first. */
  async file(projectId: string, voice: "generated" | "computer", audioId: string): Promise<string | null> {
    if (voice === "computer") return /^[0-9a-f]{64}$/u.test(audioId) && await this.cachedSamples(projectId, audioId) ? this.path(projectId, audioId) : null;
    const prepared = await this.readPrepared(projectId);
    const map = prepared && [...prepared.dependencies.narrationTimingMaps, ...prepared.dependencies.narrationBoundaryEvidence ?? []]
      .find((item) => item.narrationAssetId === audioId);
    return map ? this.verified(prepared, map) : null;
  }

  /** Resolves once nothing is being spoken. */
  async settled(): Promise<void> { while (this.speaking) await this.speaking; }
  async close(): Promise<void> {
    this.waiting = [];
    this.closing.abort();
    await this.settled();
  }

  // ---- generated narration

  private async readPrepared(projectId: string): Promise<Prepared | null> {
    const { prepared } = this.options;
    if (prepared?.projectId !== projectId) return null;
    try {
      const files = ["compiler-dependencies.json", "media-paths.json"].map((name) => join(prepared.directory, name));
      const current = (await Promise.all(files.map(async (path) => stamp(await stat(path))))).join();
      if (this.prepared?.stamp !== current) {
        const [dependencies, paths] = await Promise.all(files.map(async (path) => JSON.parse(await readFile(path, "utf8")) as unknown));
        this.prepared = { stamp: current, value: { dependencies: dependencies as CompilerDependenciesV2, paths: paths as Record<string, unknown> } };
      }
      const { value } = this.prepared;
      return value.dependencies.document.projectId === projectId && Array.isArray(value.dependencies.narrationTimingMaps) ? value : null;
    } catch { return null; }
  }

  private async verified({ paths }: Prepared, map: { narrationAssetId: string; audioHash: string }): Promise<string | null> {
    const path = paths[`source:${map.narrationAssetId}`];
    if (typeof path !== "string" || !isAbsolute(path)) return null;
    try {
      const current = stamp(await stat(path));
      let known = this.hashes.get(path);
      if (known?.stamp !== current) {
        const hash = createHash("sha256");
        for await (const bytes of createReadStream(path) as AsyncIterable<Buffer>) hash.update(bytes);
        known = { stamp: current, hash: `sha256:${hash.digest("hex")}` };
        this.hashes.set(path, known);
      }
      return known.hash === map.audioHash && !holds(this.root, located(path)) ? path : null;
    } catch { return null; }
  }

  private async generated({ id, projectId, activeDraft }: PreviewPlanInputV2["document"]): Promise<Partial<PreviewPlanInputV2>> {
    const prepared = await this.readPrepared(projectId);
    if (prepared?.dependencies.document.documentId !== id) return {};
    const { dependencies } = prepared;
    const rows = new Set(activeDraft.blocks.map((block) => block.id));
    const heard = async <T extends { blockId: string; narrationAssetId: string; audioHash: string }>(maps: readonly T[]): Promise<T[]> => {
      const kept: T[] = [];
      for (const map of maps) if (rows.has(map.blockId) && await this.verified(prepared, map)) kept.push(map);
      return kept;
    };
    return {
      timing: await heard(dependencies.narrationTimingMaps),
      boundaryEvidence: await heard(dependencies.narrationBoundaryEvidence ?? []),
      ...(dependencies.narrationQuietGapEvidence ? { quietGapEvidence: dependencies.narrationQuietGapEvidence } : {}),
      frameRate: dependencies.timeline.frameRate,
      compilerVersion: dependencies.compiler.version,
      sourceDescriptors: dependencies.occurrenceResolutions,
      ...(dependencies.musicBindings ? { musicBindings: dependencies.musicBindings } : {}),
    };
  }

  // ---- computer voice

  /** The row's words without stage directions, or null when there is nothing to pronounce. */
  private spoken(row: NarrationBlockV2): string | null {
    try {
      const text = spokenNarrationViewV2(row).text.replace(/[\s\p{Cc}]+/gu, " ").trim();
      return /[\p{L}\p{N}]/u.test(text) ? text : null;
    } catch { return null; }
  }

  private path(projectId: string, key: string): string { return join(this.root, projectId, `${key}.wav`); }

  private timingPath(projectId: string, rowId: string): string { return join(this.root, projectId, `${rowId}.json`); }

  private async rememberTiming(projectId: string, audioId: string, row: NarrationBlockV2, samples: number): Promise<void> {
    const path = this.timingPath(projectId, row.id);
    const previous = await readFile(path, "utf8").catch(() => "");
    const { sentences } = presenterScript([row]);
    const words = sentences.at(-1)?.endWordExclusive ?? 1;
    // Computer voice has no word marks. Use the same even word spacing as its preview.
    const timing: VoiceTiming = { audioId, sentences: sentences.map(sentence => ({
      wording: wording(sentence),
      startSample: Math.round(samples * sentence.startWord / words),
      endSample: Math.round(samples * sentence.endWordExclusive / words),
    })) };
    const next = JSON.stringify(timing);
    if (next === previous) return;
    const attempt = join(dirname(path), `.${randomUUID()}.json`);
    try {
      await writeFile(attempt, next, { flag: "wx", mode: 0o600 });
      await rename(attempt, path);
    } catch { /* The WAV is still playable without its sentence timing. */ }
    finally { await rm(attempt, { force: true }).catch(() => {}); }
  }

  private async cachedSentenceSpans(projectId: string, row: NarrationBlockV2): Promise<CachedSentence[]> {
    try {
      const timing = JSON.parse(await readFile(this.timingPath(projectId, row.id), "utf8")) as VoiceTiming;
      if (!/^[0-9a-f]{64}$/u.test(timing.audioId)) return [];
      const samples = await this.cachedSamples(projectId, timing.audioId);
      if (!samples) return [];
      return presenterScript([row]).sentences.flatMap(sentence => {
        if (!sentence.spoken.length) return [];
        const signature = wording(sentence);
        const matching = timing.sentences.filter(span => span.wording === signature);
        const hit = matching.length === 1 ? matching[0] : undefined;
        if (!hit || !Number.isSafeInteger(hit.startSample) || !Number.isSafeInteger(hit.endSample) ||
          hit.startSample < 0 || hit.startSample >= hit.endSample || hit.endSample > samples) return [];
        return [{ startTokenId: sentence.words[0]!.wordId, endTokenId: sentence.words.at(-1)!.wordId,
          audioId: timing.audioId, startSample: hit.startSample, endSample: hit.endSample }];
      });
    } catch { return []; }
  }

  private async cachedSamples(projectId: string, key: string): Promise<number | null> {
    const path = this.path(projectId, key);
    try {
      const file = await stat(path);
      const samples = (file.size - HEADER_BYTES) / 2;
      if (!file.isFile() || !Number.isInteger(samples) || samples < 1) return null;
      // The oldest are removed first, so note that this one is still in use.
      if (Date.now() - file.mtimeMs > DAY_MS) await utimes(path, new Date(), new Date());
      return samples;
    } catch { return null; }
  }

  private async speakWaiting(): Promise<void> {
    // Let `plan` store this promise first; when every job is skipped, this would otherwise end before that and never be cleared.
    await Promise.resolve();
    // One at a time: the preview may be playing on the same computer.
    for (let job = this.waiting.shift(); job; job = this.waiting.shift()) {
      // It may have been asked for again while it was failing.
      if ((this.failed.get(job.key) ?? 0) > Date.now()) continue;
      try { await this.speak(job); this.failed.delete(job.key); } catch { this.failed.set(job.key, Date.now() + RETRY_MS); }
    }
    this.speaking = null;
  }

  private async speak({ projectId, key, text, row }: Job): Promise<void> {
    const cached = await this.cachedSamples(projectId, key);
    if (cached) { await this.rememberTiming(projectId, key, row, cached); return; }
    const path = this.path(projectId, key);
    const attempt = join(dirname(path), `.${randomUUID()}`);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    try {
      const signal = AbortSignal.any([this.closing.signal, AbortSignal.timeout(SPEAK_TIMEOUT_MS)]);
      signal.throwIfAborted();
      await this.voice!.speak(text, `${attempt}.wav`, signal);
      const samples = voiceSamples(await readFile(`${attempt}.wav`));
      if (!samples) throw new Error("The computer voice made no usable sound.");
      await writeFile(`${attempt}.ready`, voiceWav(samples), { flag: "wx", mode: 0o600 });
      await rename(`${attempt}.ready`, path);
      await this.rememberTiming(projectId, key, row, samples.length / 2);
    } finally {
      await Promise.all([".wav", ".ready"].map((end) => rm(attempt + end, { force: true })));
    }
    await this.prune(path);
  }

  private async prune(keep: string): Promise<void> {
    const files: { path: string; size: number; mtimeMs: number }[] = [];
    for (const name of await readdir(this.root, { recursive: true })) {
      if (!/^[0-9a-f-]{36}[\\/](?:[0-9a-f]{64}\.wav|[0-9a-f-]{36}\.json)$/u.test(name)) continue;
      const path = join(this.root, name); const { size, mtimeMs } = await stat(path);
      files.push({ path, size, mtimeMs });
    }
    let bytes = files.reduce((sum, file) => sum + file.size, 0);
    for (const file of files.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
      if (bytes <= (this.options.maximumBytes ?? 512 * 1024 * 1024)) return;
      if (file.path === keep || this.inUse.has(file.path)) continue;
      await rm(file.path, { force: true });
      bytes -= file.size;
    }
  }
}

/** Part or all of a sound file, as the player's byte ranges ask for it. */
export async function previewSoundResponse(path: string, range: string | null): Promise<Response> {
  const handle = await open(path, "r");
  try {
    const { size } = await handle.stat();
    const headers = { "Accept-Ranges": "bytes", "Cache-Control": "no-store", "Content-Type": "audio/wav", "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin" };
    const asked = /^bytes=(\d*)-(\d*)$/u.exec(range ?? "");
    let first = 0; let last = size - 1;
    const partial = asked !== null && (asked[1] !== "" || asked[2] !== "");
    if (partial) {
      if (asked[1] === "") first = Math.max(0, size - Number(asked[2]));
      else { first = Number(asked[1]); if (asked[2] !== "") last = Math.min(last, Number(asked[2])); }
      if (first > last) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${size}` } });
    }
    const bytes = Buffer.alloc(last - first + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, first);
    if (bytesRead !== bytes.length) throw new Error("The sound file changed while it was read.");
    return new Response(bytes, { status: partial ? 206 : 200, headers: { ...headers, "Content-Length": String(bytes.length),
      ...(partial ? { "Content-Range": `bytes ${first}-${last}/${size}` } : {}) } });
  } finally { await handle.close(); }
}
