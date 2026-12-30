import type { ManifestSnapshot, ReviewEvent } from "./outbound-review-cards.js";

/** The fields of a compiled transition plan that review_transitions.py reads. */
export interface TransitionPlanSnapshot {
  readonly fromRowId?: string;
  readonly toRowId: string;
  readonly trackId: string;
  readonly effectIdentity: { readonly name: string };
  readonly requestedDurationFrames: number;
  readonly alignment: string;
  readonly angle?: number;
  readonly disposition: "apply" | "cut_insufficient_handles";
}

export interface TransitionChange {
  boundary: string;
  kind: "transition-added" | "transition-removed" | "transition-changed";
  reason: string | null;
}

const boundaryOf = (plan: TransitionPlanSnapshot) => `${plan.fromRowId ?? ""}|${plan.toRowId}`;
const shapeOf = (plan: TransitionPlanSnapshot | undefined) => plan && JSON.stringify([
  plan.effectIdentity.name, plan.requestedDurationFrames, plan.alignment, plan.angle ?? null, plan.disposition,
]);

/** A row's length and the clips on the transition's track, from the row's start. */
function edge(manifest: ManifestSnapshot, row: string, track: string): string {
  const events = manifest.events.filter((event: ReviewEvent) => event.provenance.blockId === row &&
    event.kind !== "music" && event.kind !== "script_marker");
  const start = Math.min(...events.map((event) => event.recordRange.startFrame));
  const end = Math.max(...events.map((event) => event.recordRange.endFrame));
  return JSON.stringify([end - start, events.filter((event) => event.trackId === track).map((event) => JSON.stringify([
    event.recordRange.startFrame - start, event.recordRange.endFrame - start,
    event.sourceRange?.startFrame ?? null, event.sourceRange?.endFrame ?? null, event.provenance.deliveredSourceHash ?? null,
  ])).sort()]);
}

/** The accepted #137 addendum, T1-T6 outbound. A card is named after its boundary, never after a row. */
export function transitionChanges(
  baseline: ManifestSnapshot, current: ManifestSnapshot, order: readonly string[],
  /** Rows the script added or moved. */
  placed: ReadonlySet<string>,
): { changes: TransitionChange[]; unprovedRows: Set<string> } {
  const unprovedRows = new Set<string>(), parted = new Set<string>();
  for (const plan of baseline.transitions ?? []) {
    if (plan.disposition !== "apply") continue;
    const ends = plan.fromRowId === undefined ? [plan.toRowId] : [plan.fromRowId, plan.toRowId];
    const from = plan.fromRowId === undefined ? -1 : order.indexOf(plan.fromRowId), to = order.indexOf(plan.toRowId);
    const present = ends.every((row) => order.includes(row));
    if (!present || to !== from + 1) {
      parted.add(boundaryOf(plan));
      for (const row of ends) unprovedRows.add(row);
      if (present) for (const row of order.slice(from + 1, Math.max(to, 0))) if (placed.has(row)) unprovedRows.add(row);
    }
    for (const row of ends) {
      if (edge(baseline, row, plan.trackId) !== edge(current, row, plan.trackId)) unprovedRows.add(row);
    }
  }
  const before = new Map((baseline.transitions ?? []).map((plan) => [boundaryOf(plan), plan]));
  const after = new Map((current.transitions ?? []).map((plan) => [boundaryOf(plan), plan]));
  const changes: TransitionChange[] = [];
  for (const boundary of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const old = before.get(boundary), next = after.get(boundary);
    // A parted transition goes with the row change that parted it.
    if (shapeOf(old) === shapeOf(next) || (parted.has(boundary) && !next)) continue;
    changes.push({
      boundary,
      kind: !next ? "transition-removed" : old ? "transition-changed" : "transition-added",
      reason: next && next.disposition !== "apply"
        ? "The requested transition is too long for the adjacent clips or available handles. Shorten it or choose Cut."
        : next && old?.disposition === "apply" ? "Replacing a transition in Resolve is not proved yet." : null,
    });
  }
  return { changes, unprovedRows };
}
