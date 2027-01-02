import { spawn } from "node:child_process";
import { lstat } from "node:fs/promises";
import { extname, isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { snapshotResearchCandidateV2 } from "@vera/contracts/authoring-v2";
import { transcriptResearchClipV2 } from "@vera/contracts/research-plain-clip";
import { ResearchReadError } from "@vera/contracts/research-clip-client";
import { isSavedOrTimedVersionV2 } from "@vera/contracts/research-timed-version";
import { ProjectAuthError } from "@vera/project-authorization";
import type { NarratedVisualPayloadV2, ResearchClipSnapshotV2, ResearchFrameBindingV2,
  RowAudioSpanIntentV2, ScriptDocumentV2, StandaloneVisualPayloadV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import type { DocumentView } from "@vera/project-documents";
import type { AuthoringResearchAccess } from "./authoring.js";
import { PreviewRefusal, type PreviewBasis, type ScriptPreviewPort } from "./script-preview-http.js";
import { previewKey, type CachedPreview, type PreviewArtifact, type VerifiedPreviewSource } from "./script-preview-media.js";

export interface ScriptPreviewConfig {
  /** Null only for a shared account port; each requested project is independently authorized. */
  projectId: string | null;
  mediaRoot: string;
  exportRoot?: string;
  cacheRoot: string;
  python: string;
  cwd: string;
  /** All additional original/import/state roots, never inferred from a browser. */
  protectedRoots?: readonly string[];
  /** Server-owned registry; an absent approval is a refusal, not path discovery. */
  localApproval?: (projectId: string, mediaReferenceId: string, signal: AbortSignal) =>
    Promise<{ approval: object; stateRoot: string } | null>;
}
type SourceWire = {
  path: string; content_hash: string; size_bytes: number; kind: "clip" | "photo";
  clock: { frame_count: number; rate: string } | null;
  manifest_hash?: string;
};
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const maximumMetadata = 128 * 1024;
function startWorker(config: ScriptPreviewConfig, command: object, signal: AbortSignal, pin = false) {
  signal.throwIfAborted();
  const child = spawn(config.python, ["-m", "vera_timeline_agent.script_preview_worker"], {
    cwd: config.cwd, env: { ...process.env, PYTHONPATH: join(config.cwd, "python") },
    stdio: ["pipe", "pipe", "ignore"],
  });
  let stopping = false;
  let force: NodeJS.Timeout | undefined;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    child.stdin.end();
    child.kill("SIGTERM");
    force = setTimeout(() => child.kill("SIGKILL"), 3000);
    force.unref();
  };
  const timer = setTimeout(stop, pin ? 120_000 : 2_250_000);
  timer.unref();
  signal.addEventListener("abort", stop, { once: true });
  if (signal.aborted) stop();
  const exit = new Promise<number | null>(resolve => {
    child.once("close", code => {
      clearTimeout(timer);
      if (force) clearTimeout(force);
      signal.removeEventListener("abort", stop);
      resolve(code);
    });
    child.once("error", () => { stop(); });
  });
  let output = "";
  let metadataReady = false;
  const metadata = new Promise<unknown>((resolve, reject) => {
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      output += chunk;
      if (output.length > maximumMetadata || (metadataReady && chunk.length)) {
        stop(); reject(new Error("Invalid preview metadata")); return;
      }
      const newline = output.indexOf("\n");
      if (pin && newline >= 0) {
        try {
          if (output.slice(newline + 1).trim()) throw new Error("Invalid preview metadata");
          metadataReady = true;
          clearTimeout(timer);
          resolve(JSON.parse(output.slice(0, newline)) as unknown);
        } catch (error) { stop(); reject(error instanceof Error ? error : new Error("Invalid preview metadata")); }
      }
    });
    void exit.then(code => {
      if (pin && metadataReady) return;
      if (code !== 0 || signal.aborted || pin) {
        reject(code === 3 ? new PreviewRefusal(pin ? 410 : 404, pin ? "preview_representation_expired" : "preview_source_unavailable") :
          code === 4 ? new PreviewRefusal(409, "preview_source_changed") :
          code === 5 ? new PreviewRefusal(403, "preview_access_unavailable") : new Error("Preview worker unavailable"));
        return;
      }
      try { resolve(JSON.parse(output) as unknown); } catch (error) { reject(error instanceof Error ? error : new Error("Invalid preview metadata")); }
    });
    child.stdin.on("error", () => { stop(); });
    if (!stopping) {
      child.stdin.write(JSON.stringify(command) + "\n");
      if (!pin) child.stdin.end();
    }
  });
  return { metadata, async release() { child.stdin.end(); await exit; }, exit, stop };
}

type Owner = { payload: NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
  pin: ResearchClipSnapshotV2 | undefined; binding: ResearchFrameBindingV2 | undefined; sourceIn: number | null };
/** Only currently placed active occurrences; waiting/stash and ambiguous mirrors are not owners. */
function placedOwner(document: ScriptDocumentV2, payloadId: string): Owner {
  const found: Owner[] = [];
  const add = (payload: Owner["payload"], pin?: Owner["pin"], binding?: Owner["binding"], sourceIn: Owner["sourceIn"] = 0) => {
    if (payload.payloadId === payloadId) found.push({ payload, pin, binding, sourceIn });
  };
  const visual = (row: VisualOnlyBlockV2) => {
    add(row.payload, transcriptResearchClipV2(row.researchClip), row.frameBinding, row.visualOnlyTiming.selectedSourceRange?.startFrame);
    for (const item of row.additionalVisuals ?? []) add(item.payload, transcriptResearchClipV2(item.researchClip), item.frameBinding,
      item.visualOnlyTiming.selectedSourceRange?.startFrame);
  };
  // The out pin's IN belongs to the current plan. The original and cached
  // representations retain the whole source, so they need no seek offset.
  const narrated = (p: NarratedVisualPayloadV2) =>
    add(p, transcriptResearchClipV2(p.researchClip), p.frameBinding, p.sourceUsage?.sourceOutFrame !== undefined
      ? null : p.selectedSourceRange?.startFrame ?? p.sourceUsage?.sourceInFrame);
  for (const row of document.activeDraft.blocks) {
    if (document.stashGroups?.some(g => g.rowIds.includes(row.id))) continue;
    if (row.type === "visual_only") visual(row);
    if (row.type !== "narration") continue;
    for (const slot of row.primaryVisualSequence?.slots ?? []) {
      if (slot.kind !== "content" || slot.payload.kind !== "visual") continue;
      if (row.attachedFootage && row.stashOrigin?.kind === "note" && row.stashOrigin.returnEligible &&
          row.primaryVisualSequence?.slots.length === 1 && slot.relation.kind === "base" &&
          slot.boundaryBefore.kind === "row_start") continue;
      narrated(slot.payload);
    }
    for (const event of row.overlayEvents) narrated(event.payload);
    if (row.attachedFootage) visual(row.attachedFootage.clip);
  }
  if (found.length !== 1) throw new PreviewRefusal(404, "preview_occurrence_unavailable");
  return found[0]!;
}
/** Sound placed across rows, named by its cue; a cue whose row is put away is not in the script. */
function placedAudio(document: ScriptDocumentV2, cueId: string): RowAudioSpanIntentV2 | undefined {
  const span = document.rowAudioSpans?.find(item => item.id === cueId);
  return span && document.activeDraft.blocks.some(row => row.id === span.startRowId) &&
    !document.stashGroups?.some(group => group.rowIds.includes(span.startRowId)) ? span : undefined;
}
const artifact = (wire: SourceWire): PreviewArtifact =>
  ({ path: wire.path, contentHash: wire.content_hash, sizeBytes: wire.size_bytes });
const mimeFor = (path: string) => ({
  ".mp4": "video/mp4", ".mov": "video/quicktime", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".png": "image/png", ".webp": "image/webp",
})[extname(path).toLowerCase()];

export function createScriptPreviewPort(config: ScriptPreviewConfig, research: AuthoringResearchAccess | undefined,
  authorize: (projectId: string, action: "view_document") => Promise<void>,
  readSavedHead: (request: Request) => Promise<Response>, origin: string, authorization: string): ScriptPreviewPort {
  const protectedRoots = [config.mediaRoot, ...(config.exportRoot ? [config.exportRoot] : []), ...config.protectedRoots ?? []];
  if (![config.cacheRoot, config.python, config.cwd, ...protectedRoots].every(isAbsolute) ||
      (config.localApproval && (!config.protectedRoots?.length || config.projectId === null)) || (config.projectId === null && !research)) throw new Error("Invalid script preview configuration");
  const run = async (command: object, signal: AbortSignal) => {
    const worker = startWorker(config, { mediaRoot: config.mediaRoot, exportRoot: config.exportRoot,
      cacheRoot: config.cacheRoot, protectedRoots, ...command }, signal);
    try { return await worker.metadata; }
    finally { await worker.exit; }
  };
  // Clock evidence is bounded and server-owned; each reuse verifies all
  // current package bytes and current access, not the cached permission.
  const clocks = new Map<string, SourceWire>();
  const saved = async (basis: PreviewBasis, signal: AbortSignal) => {
    const projectId = basis.timelineProjectId;
    if (config.projectId !== null && projectId !== config.projectId) throw new PreviewRefusal(404, "preview_unconfigured");
    await authorize(projectId, "view_document");
    signal.throwIfAborted();
    const response = await readSavedHead(new Request(new URL("/v1/projects/" + encodeURIComponent(projectId) + "/document", origin),
      { headers: { authorization }, signal }));
    if (!response.ok) throw new PreviewRefusal(response.status === 401 || response.status === 403 ? 403 : 404, "preview_document_unavailable");
    const head = await response.json() as DocumentView;
    if (head.document.projectId !== projectId || head.revision !== basis.expectedRevision ||
        head.digest !== basis.expectedDigest || (head.document.rowEditRevision ?? 0) !== basis.expectedRowEditRevision)
      throw new PreviewRefusal(409, "preview_document_changed");
    return head.document;
  };
  /** The WAV kept in the project's own Media when the sound was placed (`_artifact_path` in research_music.py). Delivery checks its hash. */
  const audio = async (projectId: string, { source }: RowAudioSpanIntentV2): Promise<VerifiedPreviewSource> => {
    const { researchSelection: file, researchClipAudio: clip } = source;
    const pinned = file ?? clip?.snapshot;
    if (!pinned || !uuid.test(source.artifactId)) throw new PreviewRefusal(404, "preview_source_unavailable");
    if (!research) throw new PreviewRefusal(503, "preview_research_unavailable");
    if (!(await research.catalog.projects()).some(p => p.id.toLowerCase() === pinned.researchProjectId.toLowerCase()))
      throw new PreviewRefusal(403, "preview_research_forbidden");
    if (file) {
      if (!research.catalog.audioPreparationSelection) throw new PreviewRefusal(503, "preview_research_unavailable");
      const current = await research.catalog.audioPreparationSelection(file.researchProjectId, file.itemId, file.itemVersion);
      if (!isDeepStrictEqual(current.selection, file)) throw new PreviewRefusal(409, "preview_source_changed");
    } else if (clip) {
      const current = snapshotResearchCandidateV2(await research.catalog.clip(clip.snapshot.researchProjectId, clip.snapshot.clipId));
      if (!isSavedOrTimedVersionV2(clip.snapshot, current)) throw new PreviewRefusal(409, "preview_source_changed");
    }
    const path = join(config.mediaRoot, "Research Music", projectId, source.artifactId + ".wav");
    const found = await lstat(path).catch(() => null);
    if (!found?.isFile()) throw new PreviewRefusal(404, "preview_source_unavailable");
    return { kind: "audio", mime: "audio/wav", proof: null, original: { path, contentHash: source.contentHash, sizeBytes: found.size } };
  };
  const selection = async (owner: Owner, signal: AbortSignal) => {
    const { payload, pin, binding } = owner;
    if (payload.pictureKind !== "clip" && payload.pictureKind !== "image")
      throw new PreviewRefusal(404, "preview_source_unavailable");
    const still = "researchStill" in payload ? payload.researchStill as NarratedVisualPayloadV2["researchStill"] : undefined;
    if (pin || still) {
      if (!research) throw new PreviewRefusal(503, "preview_research_unavailable");
      const projectId = pin?.researchProjectId ?? still!.researchProjectId;
      if (!(await research.catalog.projects()).some(p => p.id.toLowerCase() === projectId))
        throw new PreviewRefusal(403, "preview_research_forbidden");
      if (pin) {
        if (!binding || payload.pictureKind !== "clip" || payload.source.kind !== "media_reference" ||
            payload.source.mediaReferenceId !== binding.mediaReferenceId)
          throw new PreviewRefusal(409, "preview_source_unbound");
        const current = snapshotResearchCandidateV2(await research.catalog.clip(projectId, pin.clipId));
        if (!isSavedOrTimedVersionV2(pin, current)) throw new PreviewRefusal(409, "preview_source_changed");
        return { kind: "research", pin, binding };
      }
      if (!still || !research.catalog.still || payload.pictureKind !== "image")
        throw new PreviewRefusal(404, "preview_source_unavailable");
      const current = await research.catalog.still(projectId, still.itemId, still.itemVersion);
      if (!isDeepStrictEqual(still, current)) throw new PreviewRefusal(409, "preview_source_changed");
      const item = { kind: "still", projectId, id: still.itemId, sourceId: still.sourceId,
        version: still.itemVersion, content: { title: still.title, credit: still.credit, licence: still.licence, usageNote: still.usageNote } };
      return { kind: "still", snapshot: still, item, manifest: { assets: { original: current.original }, provenance: current.provenance } };
    }
    if (payload.source.kind !== "media_reference" || !config.localApproval || config.projectId === null || payload.researchQuotePicture)
      throw new PreviewRefusal(404, "preview_source_unavailable");
    const mediaReferenceId = payload.source.mediaReferenceId;
    const local = await config.localApproval(config.projectId, mediaReferenceId, signal);
    if (!local) throw new PreviewRefusal(404, "preview_source_unavailable");
    return { kind: "local", projectId: config.projectId, mediaReferenceId, ...local };
  };
  return {
    projectId: config.projectId,
    async verify(basis, signal) {
      try {
        const document = await saved(basis, signal);
        const span = placedAudio(document, basis.payloadId);
        if (span) return await audio(basis.timelineProjectId, span);
        const owner = placedOwner(document, basis.payloadId);
        const selected = await selection(owner, signal);
        const clockKey = selected.kind === "research" ? JSON.stringify([basis.timelineProjectId, selected]) : undefined;
        const previous = clockKey === undefined ? undefined : clocks.get(clockKey);
        const wire = await run({ action: "resolve", selection: selected, ...(previous ? { previous } : {}) }, signal) as SourceWire;
        const latest = placedOwner(await saved(basis, signal), basis.payloadId);
        if (!isDeepStrictEqual(owner, latest) || !isDeepStrictEqual(selected, await selection(latest, signal)))
          throw new PreviewRefusal(409, "preview_source_changed");
        signal.throwIfAborted();
        if (wire.kind !== (owner.payload.pictureKind === "clip" ? "clip" : "photo"))
          throw new PreviewRefusal(409, "preview_source_changed");
        let clock: VerifiedPreviewSource["clock"];
        if (wire.clock) {
          const [numerator, denominator = "1"] = wire.clock.rate.split("/");
          const rateNumerator = Number(numerator), rateDenominator = Number(denominator);
          if (![rateNumerator, rateDenominator, wire.clock.frame_count].every(v => Number.isSafeInteger(v) && v > 0) ||
              (owner.sourceIn !== null && (!Number.isSafeInteger(owner.sourceIn) || owner.sourceIn < 0 || owner.sourceIn >= wire.clock.frame_count)))
            throw new PreviewRefusal(409, "preview_source_changed");
          clock = { frameCount: wire.clock.frame_count, rateNumerator, rateDenominator,
            ...(owner.sourceIn !== null ? { sourceInFrame: owner.sourceIn } : {}) };
        }
        if (clockKey !== undefined && wire.manifest_hash) {
          clocks.delete(clockKey);
          if (clocks.size >= 16) clocks.delete(clocks.keys().next().value!);
          clocks.set(clockKey, wire);
        }
        const mime = mimeFor(wire.path);
        return { kind: wire.kind, original: artifact(wire), proof: wire, ...(mime ? { mime } : {}), ...(clock ? { clock } : {}) };
      } catch (error) {
        if (error instanceof ProjectAuthError || error instanceof ResearchReadError)
          throw new PreviewRefusal(error.status === 401 || error.status === 403 ? 403 : error.status === 409 ? 409 : error.status === 503 ? 503 : 404, "preview_access_unavailable");
        throw error;
      }
    },
    async lookup(source, signal) {
      if (source.kind === "audio") return { key: previewKey(source), artifacts: {} };
      return await run({ action: "lookup", source: source.proof }, signal) as CachedPreview | null;
    },
    async prepare(source, signal) { return await run({ action: "prepare", source: source.proof }, signal) as CachedPreview; },
    async lease(source, name, signal) {
      if (name === "original") return { artifact: source.original, release: () => Promise.resolve() };
      const worker = startWorker(config, { action: "pin", name, source: source.proof, cacheRoot: config.cacheRoot, protectedRoots }, signal, true);
      try {
        const metadata = await worker.metadata as PreviewArtifact;
        signal.throwIfAborted();
        return { artifact: metadata, release: () => worker.release() };
      } catch (error) { worker.stop(); await worker.exit; throw error; }
    },
  };
}
