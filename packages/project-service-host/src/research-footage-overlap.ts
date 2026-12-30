import { isDeepStrictEqual } from "node:util";

import {
  deriveResearchClipOverlapUsageV2, deserializeAuthoringDocumentV2, hasTranscriptSnapshotV2, listSavedResearchClipOccurrencesV2,
  savedResearchOccurrenceRangeKindV2, savedResearchTrimEvidenceKeyV2,
  type ResearchClipUseLocationV2, type ResearchSourceIntervalV2, type SavedResearchClipOccurrenceV2,
} from "@vera/contracts/authoring-v2";
import { ResearchReadError, type ResearchCountCandidate, type ResearchCutTranscriptClock } from "@vera/contracts/research-clip-client";
import type { ResearchClipSnapshotV2, ResearchFrameBindingV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthError } from "@vera/project-authorization";

import type { AuthoringResearchAccess } from "./authoring.js";
import { runResearchMediaWorker, type ResearchMediaConfig } from "./research-media-authoring.js";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/iu;
const digest = /^sha256:[a-f0-9]{64}$/u;

type SavedHead = { projectId?: string; revision: number; digest: string; document: ScriptDocumentV2 };

export interface ResearchFootageOverlapSurface {
  /** An exact count (including zero), or null when the saved evidence cannot support one. */
  count: number | null;
  confirmedUses: ResearchClipUseLocationV2[];
}
export interface ResearchFootageOverlapResult {
  timelineProjectId: string;
  researchProjectId: string;
  /** The saved head every candidate result was computed against. Never reuse it for another head. */
  basis: { revision: number; digest: string; rowEditRevision: number };
  candidates: Array<{
    clipId: string;
    clipVersion: number;
    script: ResearchFootageOverlapSurface;
    stash: ResearchFootageOverlapSurface;
  }>;
}

const response = (status: number, body: unknown) =>
  Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

const unknownSurface = (): ResearchFootageOverlapSurface => ({ count: null, confirmedUses: [] });
/** Research UUIDs match in any case; anything else (a YouTube ID) stays exact. */
const lower = (id: string) => uuid.test(id) ? id.toLowerCase() : id;

/** One request reads at most this many distinct pinned cuts. */
export const MAX_OVERLAP_CUTS = 32;
export const DEFAULT_OVERLAP_EVIDENCE_BUDGET_MS = 60_000;

type Time = { numerator: number; denominator: number };
const validTime = (t: Time | null | undefined, signed = false): t is Time =>
  !!t && Number.isSafeInteger(t.numerator) && (signed || t.numerator >= 0) &&
  Number.isSafeInteger(t.denominator) && t.denominator > 0;

function exact(n: bigint, d: bigint): Time | null {
  if (n < 0n || d <= 0n) return null;
  let a = n, b = d;
  while (b !== 0n) [a, b] = [b, a % b];
  n /= a; d /= a;
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  return n <= max && d <= max ? { numerator: Number(n), denominator: Number(d) } : null;
}

/** Convert alignment-audio time to player time with the independently verified signed offset. */
export function trimIntervalFromCutClock(
  clock: Pick<ResearchCutTranscriptClock, "firstFrame" | "frameDuration" | "frameCount">,
  offset: Time | null | undefined, range: { startFrame: number; durationFrames: number },
): ResearchSourceIntervalV2 | null {
  const { firstFrame: f, frameDuration: d, frameCount } = clock;
  if (!validTime(f) || !validTime(d) || d.numerator <= 0 || !validTime(offset, true) ||
      !Number.isSafeInteger(frameCount) || frameCount < 2 ||
      !Number.isSafeInteger(range.startFrame) || range.startFrame < 0 ||
      !Number.isSafeInteger(range.durationFrames) || range.durationFrames <= 0) return null;
  const start = BigInt(range.startFrame), end = start + BigInt(range.durationFrames);
  if (end > BigInt(frameCount)) return null;
  const fd = BigInt(f.denominator), dd = BigInt(d.denominator), od = BigInt(offset.denominator);
  const denominator = fd * dd * od;
  const origin = BigInt(f.numerator) * dd * od + BigInt(offset.numerator) * fd * dd;
  if (origin < 0n) return null;
  const at = (frame: bigint) => exact(origin + frame * BigInt(d.numerator) * fd * od, denominator);
  const a = at(start), b = at(end);
  return a && b ? { start: a, end: b } : null;
}

type CutPin = Pick<ResearchClipSnapshotV2, "researchProjectId" | "clipId" | "clipVersion" | "catalogVideoId"> & {
  video: Pick<ResearchClipSnapshotV2["video"], "youtubeVideoId">;
  loggedSelection: Pick<ResearchClipSnapshotV2["loggedSelection"],
    "trackId" | "transcriptVersion" | "exportStartMs" | "exportEndMs">;
};
interface VerifiedCut {
  pin: CutPin;
  binding: ResearchFrameBindingV2;
  transcriptClock: ResearchCutTranscriptClock;
  audioStartOffset: Time;
}

function pinClaims(pin: CutPin) {
  const s = pin.loggedSelection;
  return [lower(pin.researchProjectId), lower(pin.clipId), pin.clipVersion, lower(pin.catalogVideoId),
    pin.video.youtubeVideoId, s.trackId, s.transcriptVersion, s.exportStartMs, s.exportEndMs];
}

function readVerifiedCut(value: unknown, projectId: string, clipId: string, clipVersion: number): VerifiedCut | null {
  // The worker is the byte verifier; reject malformed or mismatched DTOs before using its claims.
  const cut = value as Partial<VerifiedCut> | null;
  const p = cut?.pin, b = cut?.binding, c = cut?.transcriptClock;
  if (!p || !b || !c || c.schemaVersion !== 1 || p.researchProjectId !== projectId ||
      p.clipId !== clipId || p.clipVersion !== clipVersion ||
      typeof p.catalogVideoId !== "string" || !uuid.test(p.catalogVideoId) ||
      typeof p.video?.youtubeVideoId !== "string" || !p.video.youtubeVideoId ||
      !p.loggedSelection || typeof p.loggedSelection.trackId !== "string" ||
      !Number.isSafeInteger(p.loggedSelection.transcriptVersion) || p.loggedSelection.transcriptVersion < 1 ||
      !Number.isSafeInteger(p.loggedSelection.exportStartMs) || p.loggedSelection.exportStartMs < 0 ||
      !Number.isSafeInteger(p.loggedSelection.exportEndMs) ||
      p.loggedSelection.exportEndMs <= p.loggedSelection.exportStartMs ||
      b.clipId !== clipId || b.clipVersion !== clipVersion ||
      typeof b.mediaReferenceId !== "string" || !uuid.test(b.mediaReferenceId) ||
      b.loggedStartFrame !== 0 || b.loggedEndFrame !== c.frameCount ||
      c.trackId !== p.loggedSelection.trackId || c.trackVersion !== p.loggedSelection.transcriptVersion ||
      typeof c.transcriptVersionId !== "string" || !uuid.test(c.transcriptVersionId) ||
      ![c.mediaSha256, c.trackContentSha256, c.alignmentFingerprint].every(h =>
        typeof h === "string" && /^[a-f0-9]{64}$/u.test(h)) ||
      typeof c.alignmentAudioSha256 !== "string" || !digest.test(c.alignmentAudioSha256) ||
      !cut || !trimIntervalFromCutClock(c, cut.audioStartOffset, { startFrame: 0, durationFrames: c.frameCount })) return null;
  return cut as VerifiedCut;
}

/** Race the shared deadline, including noncooperative injected worker/catalog promises. */
function bounded<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => {
      signal.removeEventListener("abort", abort);
      reject(new Error("Research evidence read cancelled."));
    };
    signal.addEventListener("abort", abort, { once: true });
    pending.then(value => { signal.removeEventListener("abort", abort); resolve(value); },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error instanceof Error ? error : new Error("Research evidence read failed."));
      });
    if (signal.aborted) abort();
  });
}

function cutEvidenceReader(
  research: AuthoringResearchAccess, config: ResearchMediaConfig | undefined,
  timelineProjectId: string, researchProjectId: string, clientGone?: AbortSignal,
) {
  const budget = AbortSignal.timeout(config?.overlapEvidenceBudgetMs ?? DEFAULT_OVERLAP_EVIDENCE_BUDGET_MS);
  const stop = clientGone ? AbortSignal.any([clientGone, budget]) : budget;
  const cuts = new Map<string, Promise<VerifiedCut | null>>();
  const confirmations = new Map<string, Promise<boolean>>();
  const stopped = () => { clientGone?.throwIfAborted(); return stop.aborted; };

  async function readCut(pin: ResearchClipSnapshotV2): Promise<VerifiedCut | null> {
    if (!config || stopped()) return null;
    try {
      const bytes = await bounded(runResearchMediaWorker(config, {
        action: "read_cut_clock", researchProjectId, clipId: pin.clipId, clipVersion: pin.clipVersion,
      }, undefined, stop), stop);
      if (stopped()) return null;
      return readVerifiedCut(JSON.parse(bytes.toString()), researchProjectId, pin.clipId, pin.clipVersion);
    } catch {
      clientGone?.throwIfAborted();
      return null;
    }
  }

  async function confirm(pin: ResearchClipSnapshotV2, cut: VerifiedCut): Promise<boolean> {
    if (stopped() || !research.catalog.matchedCutTranscript) return false;
    try {
      const result = await bounded(research.catalog.matchedCutTranscript(pin, cut.transcriptClock, stop), stop);
      return !stopped() && !!result;
    } catch (error) {
      clientGone?.throwIfAborted();
      if (error instanceof ResearchReadError && [401, 403].includes(error.status)) throw error;
      return false;
    }
  }

  return async (occurrence: SavedResearchClipOccurrenceV2<ResearchClipSnapshotV2>): Promise<VerifiedCut | null> => {
    const pin = occurrence.snapshot;
    if (stopped() || config?.projectId !== timelineProjectId || pin.researchProjectId !== researchProjectId ||
        !uuid.test(pin.clipId) || !Number.isSafeInteger(pin.clipVersion) || pin.clipVersion < 1 ||
        !occurrence.frameBinding || !occurrence.mediaReferenceId) return null;
    // Only the actual cut identity: a malformed saved claim must not poison another owner.
    const key = JSON.stringify([researchProjectId, pin.clipId, pin.clipVersion]);
    let pending = cuts.get(key);
    if (!pending) {
      if (cuts.size >= MAX_OVERLAP_CUTS) return null;
      pending = readCut(pin);
      cuts.set(key, pending);
    }
    const cut = await pending;
    if (stopped() || !cut || !isDeepStrictEqual(pinClaims(cut.pin), pinClaims(pin)) ||
        !isDeepStrictEqual(cut.binding, occurrence.frameBinding) ||
        cut.binding.mediaReferenceId !== occurrence.mediaReferenceId) return null;
    // Only matched owners can confirm; the transcript matcher uses the original audio-relative clock.
    const confirmKey = JSON.stringify([key, pin.loggedSelection]);
    let confirmation = confirmations.get(confirmKey);
    if (!confirmation) {
      confirmation = confirm(pin, cut);
      confirmations.set(confirmKey, confirmation);
    }
    return await confirmation && !stopped() ? cut : null;
  };
}

/** Compose the pure saved-head calculator with request-local exact trim evidence. */
export async function computeResearchFootageOverlap(
  document: ScriptDocumentV2, entries: readonly ResearchCountCandidate[],
  research: AuthoringResearchAccess, config: ResearchMediaConfig | undefined,
  timelineProjectId: string, researchProjectId: string, clientGone?: AbortSignal,
): Promise<ResearchFootageOverlapResult["candidates"]> {
  const results: ResearchFootageOverlapResult["candidates"] = [];
  const saved = structuredClone(document);
  const occurrences = listSavedResearchClipOccurrencesV2(saved).filter(hasTranscriptSnapshotV2);
  for (const { snapshot, frameBinding } of occurrences) {
    Object.assign(snapshot, { researchProjectId: lower(snapshot.researchProjectId), clipId: lower(snapshot.clipId),
      catalogVideoId: lower(snapshot.catalogVideoId) });
    if (frameBinding) Object.assign(frameBinding, { clipId: lower(frameBinding.clipId) });
  }
  const readEvidence = cutEvidenceReader(research, config, timelineProjectId, researchProjectId, clientGone);
  for (const entry of entries) {
    clientGone?.throwIfAborted();
    if (entry.kind === "unsupported") {
      results.push({ clipId: entry.clipId, clipVersion: entry.clipVersion, script: unknownSurface(), stash: unknownSurface() });
      continue;
    }
    const raw = entry.candidate;
    const candidate = { ...raw, id: lower(raw.id), projectId: lower(raw.projectId), catalogVideoId: lower(raw.catalogVideoId) };
    try {
      const evidence = new Map<string, ResearchSourceIntervalV2>();
      // Validate candidate interval before any worker work; never use a foreign Research project.
      if (candidate.projectId !== researchProjectId) throw new RangeError("Unexpected Research project");
      if (!Number.isSafeInteger(candidate.selection.exportStartMs) || candidate.selection.exportStartMs < 0 ||
          !Number.isSafeInteger(candidate.selection.exportEndMs) ||
          candidate.selection.exportEndMs <= candidate.selection.exportStartMs) throw new RangeError("Invalid candidate bounds");
      for (const occurrence of occurrences) {
        const s = occurrence.snapshot;
        if (s.researchProjectId !== candidate.projectId || s.clipId !== candidate.id ||
            s.catalogVideoId !== candidate.catalogVideoId || s.video.youtubeVideoId !== candidate.video.youtubeVideoId ||
            s.loggedSelection.trackId !== candidate.selection.trackId ||
            s.loggedSelection.transcriptVersion !== candidate.selection.transcriptVersion ||
            savedResearchOccurrenceRangeKindV2(occurrence) !== "trim") continue;
        const cut = await readEvidence(occurrence);
        if (!cut) continue;
        const interval = trimIntervalFromCutClock(cut.transcriptClock, cut.audioStartOffset, occurrence.selectedSourceRange!);
        if (interval) evidence.set(savedResearchTrimEvidenceKeyV2(saved, occurrence), interval);
      }
      const { script, stash } = deriveResearchClipOverlapUsageV2(saved, candidate, evidence);
      results.push({ clipId: raw.id, clipVersion: raw.version, script, stash });
    } catch (error) {
      if (!(error instanceof RangeError) || clientGone?.aborted) throw error;
      results.push({ clipId: raw.id, clipVersion: raw.version, script: unknownSurface(), stash: unknownSurface() });
    }
  }
  clientGone?.throwIfAborted();
  return results;
}

/**
 * Read-only range-aware Library counts for ONE Timeline project the caller can already view.
 * Gates: current Timeline `view_document`, the exact saved head, and independent Research
 * visibility. Any refusal returns an error code and no usage payload.
 */
export async function handleResearchFootageOverlap(
  request: Request, research: AuthoringResearchAccess,
  projects: (request: Request) => Promise<Response>, authorization: string, config?: ResearchMediaConfig,
): Promise<Response> {
  const input: unknown = await request.json().catch(() => null);
  if (!input || typeof input !== "object" || Array.isArray(input)) return response(400, { error: "invalid_request" });
  const value = input as Record<string, unknown>;
  const keys = ["timelineProjectId", "researchProjectId", "expectedRevision", "expectedDigest", "expectedRowEditRevision"];
  if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key)) ||
      typeof value.timelineProjectId !== "string" || !uuid.test(value.timelineProjectId) ||
      typeof value.researchProjectId !== "string" || !uuid.test(value.researchProjectId) ||
      !Number.isSafeInteger(value.expectedRevision) || Number(value.expectedRevision) < 0 ||
      !Number.isSafeInteger(value.expectedRowEditRevision) || Number(value.expectedRowEditRevision) < 0 ||
      typeof value.expectedDigest !== "string" || !digest.test(value.expectedDigest)) {
    return response(400, { error: "invalid_request" });
  }
  const timelineProjectId = value.timelineProjectId.toLowerCase();
  const researchProjectId = value.researchProjectId.toLowerCase();
  const url = new URL(`/v1/projects/${timelineProjectId}/document`, request.url);
  const stale = () => response(409, { error: "research_overlap_stale" });
  const unavailable = () => response(503, { error: "research_overlap_unavailable" });

  /** One saved-head read through the existing gate; null means refused or unusable. */
  const readHead = async (): Promise<SavedHead | Response> => {
    const saved = await projects(new Request(url, { headers: { authorization } }));
    if (!saved.ok) return response([401, 403, 404].includes(saved.status) ? saved.status : 503, { error: "saved_script_unavailable" });
    const head = await saved.json().catch(() => null) as SavedHead | null;
    // The saved-document decoder's fatal-error policy: recoverable authoring state still counts.
    const decoded = head && typeof head === "object" ? deserializeAuthoringDocumentV2(JSON.stringify(head.document ?? null)) : null;
    if (!decoded?.ok || String(head!.projectId).toLowerCase() !== timelineProjectId ||
        decoded.document.projectId.toLowerCase() !== timelineProjectId) return response(503, { error: "saved_script_unavailable" });
    return { ...head!, document: decoded.document };
  };
  const matches = (head: SavedHead) => head.revision === value.expectedRevision && head.digest === value.expectedDigest &&
    (head.document.rowEditRevision ?? 0) === value.expectedRowEditRevision;
  const visible = async () => (await research.catalog.projects()).some(({ id }) => id.toLowerCase() === researchProjectId);

  try {
    await research.authorizeTimelineProject(timelineProjectId, "view_document");
    const head = await readHead();
    if (head instanceof Response) return head;
    if (!matches(head)) return stale();
    if (!(await visible())) return response(403, { error: "research_project_forbidden" });
    const entries: ResearchCountCandidate[] = research.catalog.countCandidates
      ? await research.catalog.countCandidates(researchProjectId, request.signal)
      : (await research.catalog.clips(researchProjectId, request.signal)).map(candidate => ({ kind: "transcript" as const, candidate }));
    const results = await computeResearchFootageOverlap(head.document, entries, research, config,
      timelineProjectId, researchProjectId, request.signal);
    // Recheck Research first, then make the authorized saved-head read the LAST awaited step: a save
    // or revoked access that lands while Research is pending is caught.
    if (!(await visible())) return response(403, { error: "research_project_forbidden" });
    await research.authorizeTimelineProject(timelineProjectId, "view_document");
    const latest = await readHead();
    if (latest instanceof Response) return latest;
    if (!matches(latest)) return stale();
    request.signal.throwIfAborted();
    const body: ResearchFootageOverlapResult = {
      timelineProjectId, researchProjectId,
      basis: { revision: head.revision, digest: head.digest, rowEditRevision: head.document.rowEditRevision ?? 0 },
      candidates: results,
    };
    return response(200, body);
  } catch (error) {
    request.signal.throwIfAborted();
    if (error instanceof ProjectAuthError) return response(error.status, { error: error.code });
    if (error instanceof ResearchReadError && [401, 403, 404].includes(error.status)) {
      return response(403, { error: "research_project_forbidden" });
    }
    return unavailable();
  }
}
