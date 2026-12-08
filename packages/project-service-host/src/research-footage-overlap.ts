import {
  deriveResearchClipOverlapUsageV2, deserializeAuthoringDocumentV2, listSavedResearchClipOccurrencesV2,
  type ResearchClipUseLocationV2,
} from "@vera/contracts/authoring-v2";
import { ResearchReadError, type ResearchCountCandidate } from "@vera/contracts/research-clip-client";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthError } from "@vera/project-authorization";

import type { AuthoringResearchAccess } from "./authoring.js";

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

/**
 * Compose #918's calculation for one saved head. Untrimmed (full-range) occurrences use their frozen
 * logged bounds and get exact counts. A trimmed occurrence is always unknown here: the cut manifest
 * carries no verified audio start offset, so its position in the original video's player time cannot
 * be proven, and no trim evidence is supplied (deferred from #988, see the follow-up issues).
 */
export function computeResearchFootageOverlap(
  document: ScriptDocumentV2, entries: readonly ResearchCountCandidate[],
): ResearchFootageOverlapResult["candidates"] {
  const results: ResearchFootageOverlapResult["candidates"] = [];
  const saved = structuredClone(document);
  for (const { snapshot, frameBinding } of listSavedResearchClipOccurrencesV2(saved)) {
    Object.assign(snapshot, { researchProjectId: lower(snapshot.researchProjectId), clipId: lower(snapshot.clipId),
      catalogVideoId: lower(snapshot.catalogVideoId) });
    if (frameBinding) Object.assign(frameBinding, { clipId: lower(frameBinding.clipId) });
  }
  for (const entry of entries) {
    if (entry.kind === "unsupported") {
      // Research's player-marked clips cannot be matched to a saved transcript pin by this read.
      results.push({ clipId: entry.clipId, clipVersion: entry.clipVersion, script: unknownSurface(), stash: unknownSurface() });
      continue;
    }
    const candidate = entry.candidate;
    try {
      const { script, stash } = deriveResearchClipOverlapUsageV2(saved, { ...candidate, id: lower(candidate.id),
        projectId: lower(candidate.projectId), catalogVideoId: lower(candidate.catalogVideoId) }, new Map());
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
  request: Request, research: AuthoringResearchAccess,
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
      ? await research.catalog.countCandidates(researchProjectId)
      : (await research.catalog.clips(researchProjectId)).map(candidate => ({ kind: "transcript" as const, candidate }));
    const results = computeResearchFootageOverlap(head.document, entries);
    // Recheck Research first, then make the authorized saved-head read the LAST awaited step: a save
    // or revoked access that lands while Research is pending is caught.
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
