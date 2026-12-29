import { validProjectUuid } from "./pairing.js";
import { BuildServiceError } from "./submission.js";

const DIGEST = /^sha256:[a-f0-9]{64}$/u;
const REFUSALS = ["no_earlier_build", "resolve_closed", "another_timeline_open",
  "baseline_unavailable", "planning_unavailable"] as const;
export type PlanRefusal = typeof REFUSALS[number];

export interface Baseline {
  id: string;
  timelineName: string;
}
export interface PlanObservation {
  documentId: string;
  baseline: Baseline | null;
  timelineDigest: string | null;
}

export interface PlanRow {
  rowId: string;
  disposition: "will_update" | "also_moves" | "refused";
  reason: string | null;
  moves: string[];
}

export interface PlanReport {
  baseline: Baseline | null;
  timelineDigest: string | null;
  refusal: PlanRefusal | null;
  rows: PlanRow[];
}

function invalid(): never { throw new BuildServiceError("invalid_build_request", 400); }

function fields(raw: unknown, keys: string[]): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw) ||
      Object.keys(raw).length !== keys.length || keys.some(key => !Object.hasOwn(raw, key))) return invalid();
  return raw as Record<string, unknown>;
}

function text(raw: unknown, max: number): raw is string {
  return typeof raw === "string" && raw.trim().length > 0 && raw.length <= max &&
    !Array.from(raw).some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127);
}

function planTarget(baseline: unknown, timelineDigest: unknown) {
  if (timelineDigest !== null &&
      (typeof timelineDigest !== "string" || !DIGEST.test(timelineDigest))) return invalid();
  if (baseline === null && timelineDigest === null) return { baseline: null, timelineDigest };
  const value = fields(baseline, ["id", "timelineName"]);
  if (!validProjectUuid(value.id) || !text(value.timelineName, 512)) return invalid();
  return { baseline: { id: value.id, timelineName: value.timelineName }, timelineDigest };
}

export function parsePlanObservation(raw: unknown): PlanObservation {
  const value = fields(raw, ["documentId", "baseline", "timelineDigest"]);
  if (!validProjectUuid(value.documentId)) return invalid();
  return { documentId: value.documentId, ...planTarget(value.baseline, value.timelineDigest) };
}

export function parsePlanReport(raw: unknown): PlanReport {
  const value = fields(raw, ["baseline", "timelineDigest", "refusal", "rows"]);
  const target = planTarget(value.baseline, value.timelineDigest);
  const refusal = value.refusal;
  if (refusal !== null && !REFUSALS.includes(refusal as PlanRefusal)) return invalid();
  if (!Array.isArray(value.rows) || value.rows.length > 2048 ||
      (refusal !== null && value.rows.length > 0) ||
      (refusal === null && target.timelineDigest === null)) return invalid();
  const ids = new Set<string>();
  const rows = (value.rows as unknown[]).map((raw): PlanRow => {
    const row = fields(raw, ["rowId", "disposition", "reason", "moves"]);
    if (!text(row.rowId, 256) || ids.has(row.rowId) ||
        (row.disposition !== "will_update" && row.disposition !== "also_moves" && row.disposition !== "refused") ||
        (row.reason === null ? row.disposition === "refused" : !text(row.reason, 4096)) ||
        !Array.isArray(row.moves) || row.moves.length > 2048 ||
        !row.moves.every((id: unknown) => text(id, 256))) return invalid();
    ids.add(row.rowId);
    return { rowId: row.rowId, disposition: row.disposition, reason: row.reason as string | null,
      moves: row.moves };
  });
  return { ...target, refusal: refusal as PlanRefusal | null, rows };
}
