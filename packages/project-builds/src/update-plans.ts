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
  inputDigest?: string;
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
  const hasInputs = raw !== null && typeof raw === "object" && Object.hasOwn(raw, "inputDigest");
  const value = fields(raw, ["baseline", "timelineDigest", "refusal", "rows", ...(hasInputs ? ["inputDigest"] : [])]);
  const inputDigest = value.inputDigest;
  if (hasInputs && (typeof inputDigest !== "string" || !DIGEST.test(inputDigest))) return invalid();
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
  return { ...target, refusal: refusal as PlanRefusal | null, rows,
    ...(typeof inputDigest === "string" && { inputDigest }) };
}

const APPLY_REFUSALS = ["plan_changed", "script_changed", "baseline_changed", "timeline_changed",
  "resolve_closed", "selection_unavailable", "write_unconfirmed"] as const;

export function parseUpdateReport(raw: unknown) {
  const hasLimitations = raw !== null && typeof raw === "object" && Object.hasOwn(raw, "notChecked");
  const value = fields(raw, ["status", "reason", "backupTimeline", "backupAvailable",
    "updated", "kept", "moved", "outOfSync", "refused", "uncertain", ...(hasLimitations ? ["notChecked"] : [])]);
  const { status, reason, backupTimeline, backupAvailable } = value;
  if ((status !== "updated" && status !== "unchanged" && status !== "refused" && status !== "stopped") ||
      (status === "stopped" ? reason !== "write_unconfirmed" :
        status === "refused" ? !APPLY_REFUSALS.includes(reason as typeof APPLY_REFUSALS[number]) ||
          reason === "write_unconfirmed" : reason !== null) ||
      (backupTimeline !== null && !text(backupTimeline, 512)) ||
      typeof backupAvailable !== "boolean" || (backupAvailable && backupTimeline === null)) return invalid();

  function list(raw: unknown, max: number): string[] {
    if (!Array.isArray(raw) || raw.length > 2048 || !raw.every((entry: unknown) => text(entry, max))) return invalid();
    return raw;
  }
  function reasons(raw: unknown) {
    if (!Array.isArray(raw) || raw.length > 2048) return invalid();
    return (raw as unknown[]).map(entry => {
      const { rowId, reason } = fields(entry, ["rowId", "reason"]);
      if (!text(rowId, 256) || !text(reason, 4096)) return invalid();
      return { rowId, reason };
    });
  }
  return { status, reason: reason as typeof APPLY_REFUSALS[number] | null, backupTimeline, backupAvailable,
    updated: list(value.updated, 256), kept: list(value.kept, 4096), moved: list(value.moved, 256),
    outOfSync: reasons(value.outOfSync), refused: reasons(value.refused),
    uncertain: list(value.uncertain, 256),
    ...(hasLimitations && { notChecked: list(value.notChecked, 4096) }) };
}
