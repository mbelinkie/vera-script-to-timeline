import type { SupportingItemV2 } from "./generated/contracts-v2.js";
import type { AuthoringDiagnosticV2 } from "./authoring-v2.js";

/**
 * Shared Draft note and citation anchor-loss conversion (#925, #69).
 * A structural edit that removes an exact anchor does not guess a new one; the
 * item becomes Unplaced and keeps the raw old anchor as historical evidence.
 */

/** Only these Draft placements have the explicit recoverable-anchor policy. */
export function recoverableSupportingPlacementV2(item: SupportingItemV2): boolean {
  return ((item.role === "editor_note" || item.role === "citation") && item.placement.kind === "point") ||
    (item.role === "citation" && item.placement.kind === "range");
}

/** Preserve the exact original placement as evidence, not as a live display anchor. */
export function unplaceSupportingItemV2(item: SupportingItemV2, reason: string): AuthoringDiagnosticV2 | null {
  const placement = item.placement;
  if (!recoverableSupportingPlacementV2(item) || (placement.kind !== "point" && placement.kind !== "range")) return null;
  if (!Number.isSafeInteger(item.version) || item.version === Number.MAX_SAFE_INTEGER) {
    return { code: "ROW_CONTENT_INVALID", message: "The supporting item version cannot advance safely.", jsonPath: "/activeDraft" };
  }
  item.placement = {
    kind: "unplaced", reason, sourceOrderKey: item.orderKey,
    priorAnchor: structuredClone(placement.kind === "point" ? placement.anchor : placement.range),
  };
  delete item.displayAttachment;
  item.version += 1;
  return null;
}

const GAP_DISRUPTED = "The anchored Draft gap was disrupted by a structural edit.";
const EDGE_REMOVED = "The anchored overlay edge was removed by a structural edit.";
const POSITION_CHANGED = "The exact anchored Draft position was changed by a structural edit.";

/** The automatic Unplaced reason for the item's current live anchor. */
export function anchorLossReasonV2(item: SupportingItemV2): string {
  const placement = item.placement;
  const kind = placement.kind === "point" ? placement.anchor.kind : "range";
  return kind === "between_blocks" ? GAP_DISRUPTED : kind === "event_edge" ? EDGE_REMOVED : POSITION_CHANGED;
}

/**
 * True when `item` is exactly what an automatic gap recovery makes of `original`
 * (same raw gap, one version step, an automatic reason), so a later layout that
 * restores the gap may restore the placement. A deliberate Unplace never matches.
 */
export function isAutomaticGapRecoveryOfV2(item: SupportingItemV2, original: SupportingItemV2): boolean {
  const placement = original.placement;
  return placement.kind === "point" && placement.anchor.kind === "between_blocks" &&
    item.placement.kind === "unplaced" && item.placement.reason === GAP_DISRUPTED &&
    item.placement.sourceOrderKey === original.orderKey &&
    item.version === original.version + 1 &&
    JSON.stringify(item.placement.priorAnchor) === JSON.stringify(placement.anchor);
}
