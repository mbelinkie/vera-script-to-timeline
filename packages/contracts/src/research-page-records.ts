import type { ResearchPageRevisionSourceV2 } from "./generated/contracts-v2.js";
import { readPageRevision, type PageRevision } from "./page-revision.js";

export type ResearchPageKey = Pick<ResearchPageRevisionSourceV2,
  "researchProjectId" | "sourceId" | "pageId" | "revision" | "revisionHash">;
const id = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digest = /^sha256:[0-9a-f]{64}$/u;
export const MAX_PAGE_RASTER_BYTES = 32 * 1024 * 1024;
export const MAX_PAGE_PIXELS = 3840 * 4320;
export function pageRevisionPath(key: ResearchPageKey, raster = false): string {
  if (![key.researchProjectId, key.sourceId, key.pageId].every(value => id.test(value)) ||
      !Number.isSafeInteger(key.revision) || key.revision < 1 || !digest.test(key.revisionHash)) {
    throw new Error("Invalid exact Research Page identity.");
  }
  return `/api/projects/${key.researchProjectId}/pages/${key.pageId}/revisions/${key.revision}${raster ? "/raster" : ""}?revisionHash=${encodeURIComponent(key.revisionHash)}`;
}
export function exactResearchPage(value: unknown, key: ResearchPageKey): PageRevision {
  const revision = readPageRevision(value);
  if (revision.pageId !== key.pageId || revision.sourceId !== key.sourceId ||
      revision.revision !== key.revision || revision.revisionHash !== key.revisionHash) {
    throw new Error("Research returned a different Page revision.");
  }
  return revision;
}
export function pageSource(projectId: string, revision: PageRevision): ResearchPageRevisionSourceV2 {
  return { kind: "research_page_revision", researchProjectId: projectId, sourceId: revision.sourceId,
    pageId: revision.pageId, revision: revision.revision, revisionHash: revision.revisionHash,
    captureId: revision.capture.captureId, rasterDigest: revision.capture.rasterDigest,
    width: revision.capture.width, height: revision.capture.height };
}
export function latestResearchPage(value: unknown, projectId: string, sourceId: string): PageRevision | null {
  if (value === null) return null;
  if (!value || typeof value !== "object") throw new Error("Invalid Research Page item.");
  const row = value as Record<string, unknown>;
  const revision = readPageRevision(row.revision);
  const head = row.head as Record<string, unknown> | undefined;
  if (row.kind !== "page" || row.projectId !== projectId || row.sourceId !== sourceId ||
      row.id !== revision.pageId || revision.sourceId !== sourceId ||
      head?.revision !== revision.revision || head.revisionHash !== revision.revisionHash) {
    throw new Error("Invalid Research Page item identity.");
  }
  return revision;
}
