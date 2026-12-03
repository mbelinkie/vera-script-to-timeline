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
    return { code: "ROW_CONTENT_INVALID", message: "The supporting item version cannot advance safely.", jsonPath: "/activeDraft" } as AuthoringDiagnosticV2;
  }
  item.placement = {
    kind: "unplaced", reason, sourceOrderKey: item.orderKey,
    priorAnchor: structuredClone(placement.kind === "point" ? placement.anchor : placement.range),
  };
  delete item.displayAttachment;
  item.version += 1;
  return null;
}
