import { isCitationUrl, type MlaSource } from "./mla-citation.js";
import type { ResearchQuoteCitationDetails } from "./research-quote-citations.js";

export type ResearchLibrarySource = MlaSource & { id: string; projectId: string };

export type ResearchLibraryItemKind = "quote" | "clip" | "still" | "audio";

/** Display metadata on an authorized target record, never part of a saved pin. */
export interface ResearchImportProvenance {
  originProjectId: string;
  originProjectName: string;
  originItemId: string;
  originVersion: number;
  importedBy: string;
  importedAt: string;
  operationId: string;
}

export interface ResearchLibraryItem {
  sourceId: string;
  version: number;
  content: ResearchQuoteCitationDetails & Record<string, unknown>;
  importProvenance?: ResearchImportProvenance;
}

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
const kinds = new Set(["youtube", "web_page", "pdf", "offline", "image", "audio", "local_video", "provider_video"]);

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function matchesId(value: unknown, expected: string): boolean {
  return typeof value === "string" && value.toLowerCase() === expected.toLowerCase();
}

function validOptionalText(value: unknown): boolean {
  return value === undefined || typeof value === "string" && !/[\0\p{Surrogate}]/u.test(value);
}

function validOptionalUrl(value: unknown): boolean {
  return value === undefined || isCitationUrl(value);
}

/** Invalid optional display metadata cannot hide an otherwise valid target item.
 * The caller must first validate the enclosing record's target identity. */
export function readResearchImportProvenance(
  value: unknown, targetProjectId: string, targetItemId: string,
): ResearchImportProvenance | undefined {
  if (!record(value)) return undefined;
  const { originProjectId, originProjectName, originItemId, originVersion, importedBy, importedAt, operationId } = value;
  if (typeof originProjectId !== "string" || !uuid.test(originProjectId) || matchesId(originProjectId, targetProjectId) ||
      typeof originItemId !== "string" || !uuid.test(originItemId) || matchesId(originItemId, targetItemId) ||
      typeof importedBy !== "string" || !uuid.test(importedBy) ||
      typeof operationId !== "string" || !uuid.test(operationId) ||
      typeof originVersion !== "number" || !Number.isSafeInteger(originVersion) || originVersion < 1 || originVersion > 2_147_483_647 ||
      typeof originProjectName !== "string" || !originProjectName.trim() || originProjectName.trim().length > 500 ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Surrogate}]/u.test(originProjectName) || uuid.test(originProjectName.trim()) ||
      typeof importedAt !== "string" || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.test(importedAt) ||
      importedAt.length > 64 || !Number.isFinite(Date.parse(importedAt))) return undefined;
  // Date.parse normalizes impossible calendar days. Do not display them as real imports.
  const day = new Date(importedAt.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== importedAt.slice(0, 10)) return undefined;
  return {
    originProjectId: originProjectId.toLowerCase(), originProjectName: originProjectName.trim(),
    originItemId: originItemId.toLowerCase(), originVersion, importedBy: importedBy.toLowerCase(),
    importedAt, operationId: operationId.toLowerCase(),
  };
}

export function readResearchLibraryItem(
  value: unknown, projectId: string, itemId: string, kind: ResearchLibraryItemKind,
): ResearchLibraryItem {
  if (!record(value) || !matchesId(value.projectId, projectId) || !matchesId(value.id, itemId) ||
      value.kind !== kind || typeof value.sourceId !== "string" || !uuid.test(value.sourceId) ||
      typeof value.version !== "number" || !Number.isSafeInteger(value.version) || value.version < 1 ||
      !record(value.content) || kind === "quote" && (
        typeof value.content.text !== "string" || !validOptionalText(value.content.location) ||
        !validOptionalText(value.content.citationOverride)
      )) {
    throw new Error("Research returned an invalid or different Library item.");
  }
  const importProvenance = readResearchImportProvenance(value.importProvenance, projectId, itemId);
  return { sourceId: value.sourceId.toLowerCase(), version: value.version, content: value.content,
    ...(importProvenance === undefined ? {} : { importProvenance }) };
}

export function readResearchLibrarySource(value: unknown, projectId: string, sourceId: string): ResearchLibrarySource {
  if (!record(value) || !matchesId(value.projectId, projectId) || !matchesId(value.id, sourceId) ||
      typeof value.kind !== "string" || !kinds.has(value.kind) || !record(value.bibliography) ||
      !record(value.details) || (
        value.sourceIdentity !== undefined && (!record(value.sourceIdentity) ||
          !validOptionalText(value.sourceIdentity.provider) || !validOptionalUrl(value.sourceIdentity.canonicalUrl))
      )) {
    throw new Error("Research returned an invalid or different Library source.");
  }
  if (!validOptionalUrl(value.details.submittedUrl)) throw new Error("Research returned invalid source details.");
  for (const key of ["subtype", "channel", "accessedDate"] as const) {
    if (!validOptionalText(value.details[key])) throw new Error("Research returned invalid source details.");
  }
  for (const key of ["title", "authors", "publication", "publisher", "date", "url", "credit"] as const) {
    const field = value.bibliography[key];
    if (field === undefined) continue;
    if (!record(field) || (key === "authors"
      ? !Array.isArray(field.value) || !field.value.every((author) => typeof author === "string" && validOptionalText(author))
      : key === "url" ? !isCitationUrl(field.value) : typeof field.value !== "string" || !validOptionalText(field.value))) {
      throw new Error("Research returned invalid bibliography fields.");
    }
  }
  return { ...value, id: sourceId.toLowerCase(), projectId: projectId.toLowerCase() } as ResearchLibrarySource;
}
