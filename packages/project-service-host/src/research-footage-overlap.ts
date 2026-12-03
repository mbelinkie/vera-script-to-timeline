import { isDeepStrictEqual } from "node:util";

import {
  deriveResearchClipOverlapUsageV2, listSavedResearchClipOccurrencesV2, savedResearchOccurrenceRangeKindV2,
  savedResearchTrimEvidenceKeyV2, validateScriptDocumentV2,
  type ResearchClipUseLocationV2, type ResearchSourceIntervalV2, type SavedResearchClipOccurrenceV2,
} from "@vera/contracts/authoring-v2";
import { ResearchReadError, type ResearchCountCandidate, type ResearchCutTranscriptClock } from "@vera/contracts/research-clip-client";
import type { ResearchFrameBindingV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthError } from "@vera/project-authorization";

import type { AuthoringResearchAccess } from "./authoring.js";
import { runResearchMediaWorker, type ResearchMediaConfig } from "./research-media-authoring.js";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const digest = /^sha256:[a-f0-9]{64}$/u;
/** One request reads at most this many distinct pinned cuts; any further trim stays unknown. */
export const MAX_OVERLAP_CUTS = 32;
/** Total time one request may spend on pinned-cut evidence; cuts left unread stay unknown. */
export const DEFAULT_OVERLAP_EVIDENCE_BUDGET_MS = 60_000;

type SavedHead = { projectId?: string; revision: number; digest: string; document: ScriptDocumentV2 };
type Time = { numerator: number; denominator: number };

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

function gcd(a: bigint, b: bigint): bigint {
  while (b) [a, b] = [b, a % b];
  return a;
}

function exact(numerator: bigint, denominator: bigint): Time | null {
  const divisor = gcd(numerator, denominator) || 1n;
  const reduced = { numerator: numerator / divisor, denominator: denominator / divisor };
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  return reduced.numerator > limit || reduced.denominator > limit ? null :
    { numerator: Number(reduced.numerator), denominator: Number(reduced.denominator) };
}

const validTime = (time: Time | undefined): time is Time =>
  !!time && Number.isSafeInteger(time.numerator) && time.numerator >= 0 &&
  Number.isSafeInteger(time.denominator) && time.denominator > 0;

/**
 * Map a cut-local frame range to exact seconds in the original video's clock:
 * `firstFrame + frame * frameDuration`. Nothing is rounded to milliseconds.
 */
export function trimIntervalFromCutClock(
  clock: Pick<ResearchCutTranscriptClock, "firstFrame" | "frameDuration">,
  range: { startFrame: number; durationFrames: number },
): ResearchSourceIntervalV2 | null {
  const { firstFrame: first, frameDuration: duration } = clock;
  if (!validTime(first) || !validTime(duration) || duration.numerator <= 0 ||
      !Number.isSafeInteger(range.startFrame) || range.startFrame < 0 ||
      !Number.isSafeInteger(range.durationFrames) || range.durationFrames <= 0) return null;
  const denominator = BigInt(first.denominator) * BigInt(duration.denominator);
  const at = (frame: number) => exact(
    BigInt(first.numerator) * BigInt(duration.denominator) +
      BigInt(frame) * BigInt(duration.numerator) * BigInt(first.denominator),
    denominator);
  const start = at(range.startFrame);
  const end = at(range.startFrame + range.durationFrames);
  return start && end ? { start, end } : null;
}

/**
 * The clock is on the cut's alignment-audio timeline, while the logged export bounds are player
 * time. They differ by any audio/video start offset, which the committed clock does not carry. The
 * cut was rendered from the logged export start, so its first decoded frame is the first frame
 * boundary at or after that start. Accept the clock only when its origin is exactly that boundary:
 * then both timelines place the cut's first frame at the same instant. Any other origin (for example
 * audio starting 200 ms after the video) has no verified conversion and is unknown.
 */
function clockSharesLoggedTimebase(clock: ResearchCutTranscriptClock, exportStartMs: number): boolean {
  const { firstFrame: first, frameDuration: duration } = clock;
  if (!validTime(first) || !validTime(duration) || duration.numerator <= 0 ||
      !Number.isSafeInteger(exportStartMs) || exportStartMs < 0) return false;
  const numerator = BigInt(exportStartMs) * BigInt(duration.denominator);
  const denominator = 1000n * BigInt(duration.numerator);
  const frame = (numerator + denominator - 1n) / denominator;
  return BigInt(first.numerator) * BigInt(duration.denominator) ===
    frame * BigInt(duration.numerator) * BigInt(first.denominator);
}

interface VerifiedCut {
  binding: ResearchFrameBindingV2;
  clock: ResearchCutTranscriptClock;
}

/**
 * Reads each distinct project-local cut at most once per request and never prepares or copies media.
 * Verification is cached by the cut's own identity; each saved occurrence is then compared against
 * that verified evidence separately. Raw clocks and artifact evidence stay inside this object.
 */
function cutEvidenceReader(
  research: AuthoringResearchAccess, config: ResearchMediaConfig | undefined, timelineProjectId: string,
  clientGone: AbortSignal | undefined,
) {
  const usable = config && config.projectId === timelineProjectId;
  const budget = AbortSignal.timeout(config?.overlapEvidenceBudgetMs ?? DEFAULT_OVERLAP_EVIDENCE_BUDGET_MS);
  const stop = clientGone ? AbortSignal.any([clientGone, budget]) : budget;
  const cuts = new Map<string, Promise<VerifiedCut | null>>();
  const confirmations = new Map<string, Promise<boolean>>();

  /** What the cut package itself identifies: the project-local copy and the selection it was cut for. */
  const cutKey = ({ snapshot: s }: SavedResearchClipOccurrenceV2) => JSON.stringify([
    s.researchProjectId, s.clipId, s.clipVersion, s.catalogVideoId, s.video.youtubeVideoId,
    s.loggedSelection.trackId, s.loggedSelection.transcriptVersion,
    s.loggedSelection.exportStartMs, s.loggedSelection.exportEndMs]);

  async function readCut(occurrence: SavedResearchClipOccurrenceV2): Promise<VerifiedCut | null> {
    if (!usable) return null;
    if (stop.aborted) {
      // The caller leaving cancels the whole read; a spent budget only leaves this cut unknown.
      clientGone?.throwIfAborted();
      return null;
    }
    const pin = occurrence.snapshot;
    let verified: { binding?: ResearchFrameBindingV2; transcriptClock?: ResearchCutTranscriptClock | null };
    try {
      verified = JSON.parse((await runResearchMediaWorker(config, {
        action: "read_cut_clock", pin, rowId: occurrence.location.rowId, payloadId: occurrence.payloadId,
      }, undefined, { signal: stop })).toString()) as typeof verified;
    } catch {
      clientGone?.throwIfAborted();
      // A missing, unverifiable, unreadable or too slow exact cut is "unknown", never a guess.
      return null;
    }
    const { binding, transcriptClock: clock } = verified;
    if (!binding || !clock || clock.frameCount !== binding.loggedEndFrame || binding.loggedStartFrame !== 0 ||
        !clockSharesLoggedTimebase(clock, pin.loggedSelection.exportStartMs)) return null;
    return { binding, clock };
  }

  /** Research independently confirms that the clock belongs to the pin's own transcript. */
  function confirm(occurrence: SavedResearchClipOccurrenceV2, cut: VerifiedCut): Promise<boolean> {
    const pin = occurrence.snapshot;
    const key = JSON.stringify([cutKey(occurrence), pin.loggedSelection]);
    let confirmed = confirmations.get(key);
    if (!confirmed) {
      confirmed = (async () => {
        try {
          return !!(await research.catalog.matchedCutTranscript?.(pin, cut.clock));
        } catch (error) {
          // An access refusal is not "unknown": it refuses the whole read.
          if (error instanceof ResearchReadError && [401, 403].includes(error.status)) throw error;
          return false;
        }
      })();
      confirmations.set(key, confirmed);
    }
    return confirmed;
  }

  return async (occurrence: SavedResearchClipOccurrenceV2): Promise<ResearchCutTranscriptClock | null> => {
    const saved = occurrence.frameBinding;
    if (!saved || !occurrence.mediaReferenceId || saved.mediaReferenceId !== occurrence.mediaReferenceId) return null;
    const key = cutKey(occurrence);
    let cut = cuts.get(key);
    if (!cut) {
      if (cuts.size >= MAX_OVERLAP_CUTS) return null;
      cut = readCut(occurrence);
      cuts.set(key, cut);
    }
    const verified = await cut;
    // The verified cut must be the very media this saved occurrence is bound to.
    if (!verified || !isDeepStrictEqual(verified.binding, saved) || !(await confirm(occurrence, verified))) return null;
    return verified.clock;
  };
}

const unknownSurface = (): ResearchFootageOverlapSurface => ({ count: null, confirmedUses: [] });

/** Compose #918's calculation with verified clock evidence for one saved head. */
export async function computeResearchFootageOverlap(
  research: AuthoringResearchAccess, config: ResearchMediaConfig | undefined, timelineProjectId: string,
  document: ScriptDocumentV2, entries: readonly ResearchCountCandidate[], clientGone?: AbortSignal,
): Promise<ResearchFootageOverlapResult["candidates"]> {
  const readEvidence = cutEvidenceReader(research, config, timelineProjectId, clientGone);
  const occurrences = listSavedResearchClipOccurrencesV2(document);
  const results: ResearchFootageOverlapResult["candidates"] = [];
  for (const entry of entries) {
    if (entry.kind === "unsupported") {
      // Research's player-marked clips cannot be matched to a saved transcript pin by this read.
      results.push({ clipId: entry.clipId, clipVersion: entry.clipVersion, script: unknownSurface(), stash: unknownSurface() });
      continue;
    }
    const candidate = entry.candidate;
    const sameSource = occurrences.filter(({ snapshot: s }) =>
      s.researchProjectId === candidate.projectId && s.clipId === candidate.id &&
      s.catalogVideoId === candidate.catalogVideoId && s.video.youtubeVideoId === candidate.video.youtubeVideoId);
    const evidence = new Map<string, ResearchSourceIntervalV2>();
    for (const occurrence of sameSource) {
      if (savedResearchOccurrenceRangeKindV2(occurrence) !== "trim") continue;
      const clock = await readEvidence(occurrence);
      // The clock must share the logged selection's source basis with the current candidate too.
      if (!clock || clock.trackId !== candidate.selection.trackId ||
          clock.trackVersion !== candidate.selection.transcriptVersion) continue;
      const interval = trimIntervalFromCutClock(clock, occurrence.selectedSourceRange!);
      if (interval) evidence.set(savedResearchTrimEvidenceKeyV2(document, occurrence), interval);
    }
    try {
      const { script, stash } = deriveResearchClipOverlapUsageV2(document, candidate, evidence);
      results.push({ clipId: candidate.id, clipVersion: candidate.version, script, stash });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      // A candidate Research gave us without a usable interval can support no count.
      results.push({ clipId: candidate.id, clipVersion: candidate.version, script: unknownSurface(), stash: unknownSurface() });
    }
  }
  return results;
}

/**
 * Read-only range-aware Library counts for ONE Timeline project the caller can already view.
 * Gates: current Timeline `view_document`, the exact saved head, and independent Research
 * visibility. Any refusal returns an error code and no usage payload.
 */
export async function handleResearchFootageOverlap(
  request: Request, config: ResearchMediaConfig | undefined, research: AuthoringResearchAccess,
  projects: (request: Request) => Promise<Response>, authorization: string,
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
  const timelineProjectId = value.timelineProjectId;
  const researchProjectId = value.researchProjectId;
  const url = new URL(`/v1/projects/${timelineProjectId}/document`, request.url);
  const stale = () => response(409, { error: "research_overlap_stale" });
  const unavailable = () => response(503, { error: "research_overlap_unavailable" });

  /** One saved-head read through the existing gate; null means refused or unusable. */
  const readHead = async (): Promise<SavedHead | Response> => {
    const saved = await projects(new Request(url, { headers: { authorization } }));
    if (!saved.ok) return response([401, 403, 404].includes(saved.status) ? saved.status : 503, { error: "saved_script_unavailable" });
    const head: unknown = await saved.json().catch(() => null);
    if (!head || typeof head !== "object" || (head as SavedHead).projectId !== timelineProjectId ||
        !validateScriptDocumentV2((head as SavedHead).document).valid ||
        (head as SavedHead).document.projectId !== timelineProjectId) return response(503, { error: "saved_script_unavailable" });
    return head as SavedHead;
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
      ? await research.catalog.countCandidates(researchProjectId)
      : (await research.catalog.clips(researchProjectId)).map(candidate => ({ kind: "transcript" as const, candidate }));
    const results = await computeResearchFootageOverlap(research, config, timelineProjectId, head.document, entries,
      request.signal);
    // Evidence reads take time. Recheck Research first, then make the authorized saved-head read the
    // LAST awaited step: a save or revoked access that lands while Research is pending is caught.
    if (!(await visible())) return response(403, { error: "research_project_forbidden" });
    await research.authorizeTimelineProject(timelineProjectId, "view_document");
    const latest = await readHead();
    if (latest instanceof Response) return latest;
    if (!matches(latest)) return stale();
    const body: ResearchFootageOverlapResult = {
      timelineProjectId, researchProjectId,
      basis: { revision: head.revision, digest: head.digest, rowEditRevision: head.document.rowEditRevision ?? 0 },
      candidates: results,
    };
    return response(200, body);
  } catch (error) {
    if (error instanceof ProjectAuthError) return response(error.status, { error: error.code });
    if (error instanceof ResearchReadError && [401, 403, 404].includes(error.status)) {
      return response(403, { error: "research_project_forbidden" });
    }
    return unavailable();
  }
}
