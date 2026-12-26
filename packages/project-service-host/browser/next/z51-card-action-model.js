// Card actions capture the saved occurrence, not the DOM ID of a standalone
// card, its ordinal, or the Research source shared by multiple placements.
import { captureNarratedCard, captureWordlessCard, resolveMoveCard } from "./z53-card-drag-model.js";

import { cardOwner } from "./z20-card-order.js";

const text = value => typeof value === "string" ? value.trim() : "";
const id = value => typeof value === "string" && value.length > 0;

function placementOwners(row) {
  if (row.type === "visual_only") return [row, ...(row.additionalVisuals ?? [])];
  return [
    ...(row.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "content"),
    ...(row.unattachedVisuals ?? []),
  ];
}

function namedOwner(row, payloadId) {
  const matches = placementOwners(row).filter(owner => owner.payload?.payloadId === payloadId);
  const owner = matches.length === 1 ? matches[0] : null;
  return owner && ["clip", "image"].includes(owner.payload.pictureKind) ? owner : null;
}

function names(owner) {
  const payload = owner.payload, pin = owner.researchClip ?? payload.researchClip;
  const sourceName = payload.pictureKind === "clip"
    ? text(pin?.video?.title) || text(payload.source?.description) || "Footage"
    : text(payload.researchStill?.title);
  return { sourceName, displayName: text(payload.displayName) };
}

/** Capture a named active-Draft placement and its exact editing basis. */
export function capturePlacement(doc, rowId, slotId, payloadId) {
  if (!id(doc?.activeDraft?.id) || !id(payloadId)) return null;
  const rows = doc.activeDraft.blocks.filter(row => row.id === rowId);
  if (rows.length !== 1) return null;
  const row = rows[0];
  const basis = row.type === "narration" ? captureNarratedCard(doc, rowId, slotId, payloadId)
    : row.type === "visual_only" ? captureWordlessCard(doc, rowId, payloadId) : null;
  const owner = basis && namedOwner(row, payloadId);
  if (!owner) return null;
  if (row.type === "visual_only") {
    const family = cardOwner(owner.payload, { pin: owner.researchClip ?? owner.payload.researchClip });
    const occurrence = family === "z32" || owner !== row ? payloadId : row.id;
    if (!family || occurrence !== slotId) return null;
  }
  return Object.freeze({ ...basis, occurrenceId: slotId, draftId: doc.activeDraft.id, ...names(owner) });
}

/** A saved name is a placement override. Empty or the source name restores the default.
 * Resolve again inside the writer's queue. A changed row, draft, slot or payload
 * never turns a previously opened dialog into an edit of a different occurrence. */
export function renameFor(doc, basis, rawName) {
  if (!basis || typeof rawName !== "string" || doc?.activeDraft?.id !== basis.draftId) return null;
  const row = resolveMoveCard(doc, basis);
  const current = row && capturePlacement(doc, basis.rowId, basis.occurrenceId, basis.payloadId);
  if (!current) return null;
  const { sourceName, displayName } = current;
  if (sourceName !== basis.sourceName || displayName !== basis.displayName) return null;
  const value = rawName.trim();
  if (value === (displayName || sourceName)) return null;
  const name = value === sourceName ? "" : value;
  if (name === displayName) return null;
  return { kind: "rename_visual_placement", rowId: row.id, payloadId: basis.payloadId, name };
}
