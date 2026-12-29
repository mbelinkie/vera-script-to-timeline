// Optional display metadata only, on a card whose target identity was already
// validated. Never use origin IDs to place, fetch media or authorize an action.
import { validId } from "./saved-research-uses.js";

const label = (value, max) => typeof value === "string" &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Surrogate}]/u.test(value) &&
  value.trim().length > 0 && value.trim().length <= max && !validId(value.trim())
  ? value.trim() : null;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

export function loggedDate(iso) {
  const at = typeof iso === "string" ? new Date(iso) : null;
  return at && Number.isFinite(at.getTime()) ? at.getUTCDate() + " " + MONTHS[at.getUTCMonth()] + " " + at.getUTCFullYear() : null;
}

/** r3 uses day/month this year and includes the year for earlier imports. */
export function importMark(value, importerDisplayName, targetProjectId, targetItemId, now = new Date()) {
  if (!value || typeof value !== "object" || Array.isArray(value) ||
      !validId(targetProjectId) || !validId(targetItemId) ||
      !validId(value.originProjectId) || value.originProjectId.toLowerCase() === targetProjectId.toLowerCase() ||
      !validId(value.originItemId) || value.originItemId.toLowerCase() === targetItemId.toLowerCase() ||
      !validId(value.importedBy) || !validId(value.operationId) ||
      !Number.isSafeInteger(value.originVersion) || value.originVersion < 1 || value.originVersion > 2147483647 ||
      typeof value.importedAt !== "string" || value.importedAt.length > 64 ||
      !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u.test(value.importedAt)) return null;
  const day = new Date(value.importedAt.slice(0, 10) + "T00:00:00Z");
  if (!Number.isFinite(day.getTime()) || day.toISOString().slice(0, 10) !== value.importedAt.slice(0, 10)) return null;
  const project = label(value.originProjectName, 500), fullDate = loggedDate(value.importedAt);
  if (!project || !fullDate) return null;
  const importerName = label(importerDisplayName, 80);
  const date = new Date(value.importedAt).getUTCFullYear() === now.getUTCFullYear() ? fullDate.slice(0, -5) : fullDate;
  return {
    originProjectId: value.originProjectId.toLowerCase(),
    originProjectName: project,
    originItemId: value.originItemId.toLowerCase(),
    originVersion: value.originVersion,
    importedAt: value.importedAt,
    importerName,
    text: ["From " + project, importerName, date].filter(Boolean).join(" · "),
  };
}
