import { isDeepStrictEqual } from "node:util";

import {
  deriveResearchClipOverlapUsageV2, listSavedResearchClipOccurrencesV2, savedResearchOccurrenceRangeKindV2,
  savedResearchTrimEvidenceKeyV2, validateScriptDocumentV2,
  type ResearchClipUseLocationV2, type ResearchSourceIntervalV2, type SavedResearchClipOccurrenceV2,
} from "@vera/contracts/authoring-v2";
import { ResearchReadError, type ResearchCutTranscriptClock } from "@vera/contracts/research-clip-client";
import type { ResearchFrameBindingV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthError } from "@vera/project-authorization";

import type { AuthoringResearchAccess } from "./authoring.js";
import { runResearchMediaWorker, type ResearchMediaConfig } from "./research-media-authoring.js";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const digest = /^sha256:[a-f0-9]{64}$/u;
/** One request reads at most this many distinct pinned cuts; any further trim stays unknown. */
export const MAX_OVERLAP_CUTS = 32;

type SavedHead = { projectId?: string; revision: number; digest: string; document: ScriptDocumentV2 };
type Time = { numerator: number; denominator: number };
type Candidate = Awaited<ReturnType<AuthoringResearchAccess["catalog"]["clips"]>>[number];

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

/** The cut's clock must describe the same stretch of the source as the pin's logged export window. */
function clockOverlapsLoggedWindow(
  clock: ResearchCutTranscriptClock, window: { exportStartMs: number; exportEndMs: number },
): boolean {
  const { firstFrame: first, frameDuration: duration } = clock;
  if (!validTime(first) || !validTime(duration) || !Number.isSafeInteger(clock.frameCount) || clock.frameCount < 1) return false;
  const firstN = BigInt(first.numerator);
  const firstD = BigInt(first.denominator);
  const frameD = BigInt(duration.denominator);
  // Compare in units of 1 / (1000 * firstD * frameD) seconds.
  const startsAt = firstN * frameD * 1000n;
  const endsAt = startsAt + BigInt(clock.frameCount) * BigInt(duration.numerator) * firstD * 1000n;
  const unit = firstD * frameD;
  return startsAt < BigInt(window.exportEndMs) * unit && endsAt > BigInt(window.exportStartMs) * unit;
}

interface CutEvidence {
  clock: ResearchCutTranscriptClock;
}

/**
 * Reads each distinct pinned cut at most once per request and never prepares or copies media.
 * Raw clocks and artifact evidence stay inside this object.
 */
function cutEvidenceReader(
  research: AuthoringResearchAccess, config: ResearchMediaConfig | undefined, timelineProjectId: string,
) {
  const cache = new Map<string, Promise<CutEvidence | null>>();
  const usable = config && config.projectId === timelineProjectId;

  async function read(occurrence: SavedResearchClipOccurrenceV2): Promise<CutEvidence | null> {
    const pin = occurrence.snapshot;
    const saved = occurrence.frameBinding;
    if (!usable || !saved || !occurrence.mediaReferenceId || saved.mediaReferenceId !== occurrence.mediaReferenceId) return null;
    let verified: { binding?: ResearchFrameBindingV2; transcriptClock?: ResearchCutTranscriptClock | null };
    try {
      verified = JSON.parse((await runResearchMediaWorker(config, {
        action: "read_cut_clock", pin, rowId: occurrence.location.rowId, payloadId: occurrence.payloadId,
      })).toString()) as typeof verified;
    } catch {
      // A missing, unverifiable or unreadable exact cut is "unknown", never a guess.
      return null;
    }
    const clock = verified.transcriptClock;
    // The verified cut must be the very media the saved occurrence is bound to.
    if (!clock || !isDeepStrictEqual(verified.binding, saved) || clock.frameCount !== saved.loggedEndFrame ||
        saved.loggedStartFrame !== 0 || !clockOverlapsLoggedWindow(clock, pin.loggedSelection)) return null;
    // Research independently confirms that this clock belongs to the pin's own transcript.
    // An access refusal is not "unknown": it refuses the whole read.
    let matched: unknown = null;
    try {
      matched = (await research.catalog.matchedCutTranscript?.(pin, clock)) ?? null;
    } catch (error) {
      if (error instanceof ResearchReadError && [401, 403].includes(error.status)) throw error;
    }
    return matched ? { clock } : null;
  }

  return (occurrence: SavedResearchClipOccurrenceV2): Promise<CutEvidence | null> => {
    const key = JSON.stringify([occurrence.snapshot, occurrence.frameBinding, occurrence.mediaReferenceId]);
    let evidence = cache.get(key);
    if (!evidence) {
      if (cache.size >= MAX_OVERLAP_CUTS) return Promise.resolve(null);
      evidence = read(occurrence);
      cache.set(key, evidence);
    }
    return evidence;
  };
}

/** Compose #918's calculation with verified clock evidence for one saved head. */
export async function computeResearchFootageOverlap(
  research: AuthoringResearchAccess, config: ResearchMediaConfig | undefined, timelineProjectId: string,
  document: ScriptDocumentV2, candidates: readonly Candidate[],
): Promise<ResearchFootageOverlapResult["candidates"]> {
  const readEvidence = cutEvidenceReader(research, config, timelineProjectId);
  const occurrences = listSavedResearchClipOccurrencesV2(document);
  const results: ResearchFootageOverlapResult["candidates"] = [];
  for (const candidate of candidates) {
    const sameSource = occurrences.filter(({ snapshot: s }) =>
      s.researchProjectId === candidate.projectId && s.clipId === candidate.id &&
      s.catalogVideoId === candidate.catalogVideoId && s.video.youtubeVideoId === candidate.video.youtubeVideoId);
    const evidence = new Map<string, ResearchSourceIntervalV2>();
    for (const occurrence of sameSource) {
      if (savedResearchOccurrenceRangeKindV2(occurrence) !== "trim") continue;
      const read = await readEvidence(occurrence);
      // The clock must share the logged selection's source basis with the current candidate too.
      if (!read || read.clock.trackId !== candidate.selection.trackId ||
          read.clock.trackVersion !== candidate.selection.transcriptVersion) continue;
      const interval = trimIntervalFromCutClock(read.clock, occurrence.selectedSourceRange!);
      if (interval) evidence.set(savedResearchTrimEvidenceKeyV2(document, occurrence), interval);
    }
    try {
      const { script, stash } = deriveResearchClipOverlapUsageV2(document, candidate, evidence);
      results.push({ clipId: candidate.id, clipVersion: candidate.version, script, stash });
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      // A candidate Research gave us without a usable interval can support no count.
      results.push({ clipId: candidate.id, clipVersion: candidate.version,
        script: { count: null, confirmedUses: [] }, stash: { count: null, confirmedUses: [] } });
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
    const candidates = await research.catalog.clips(researchProjectId);
    const results = await computeResearchFootageOverlap(research, config, timelineProjectId, head.document, candidates);
    // Evidence reads take time. Recheck both existing gates and the exact head before publishing.
    await research.authorizeTimelineProject(timelineProjectId, "view_document");
    const latest = await readHead();
    if (latest instanceof Response) return latest;
    if (!matches(latest)) return stale();
    if (!(await visible())) return response(403, { error: "research_project_forbidden" });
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
