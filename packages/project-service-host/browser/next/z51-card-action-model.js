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
  if (!Array.isArray(doc?.activeDraft?.blocks) || !id(payloadId)) return null;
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
  return Object.freeze({ ...basis, occurrenceId: slotId, draftId: doc.activeDraft.id ?? null, ...names(owner) });
}

/** A saved name is a placement override. Empty or the source name restores the default.
 * Resolve again inside the writer's queue. A changed row, draft, slot or payload
 * never turns a previously opened dialog into an edit of a different occurrence. */
export function renameFor(doc, basis, rawName) {
  if (!basis || typeof rawName !== "string" || (doc?.activeDraft?.id ?? null) !== basis.draftId) return null;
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

/** Stash transfers one occurrence. A standalone row may travel whole only
 * when it contains exactly that one picture; never stash its siblings. */
export function captureStashCard(doc, rowId, slotId, payloadId) {
  if (!Array.isArray(doc?.activeDraft?.blocks) || !id(payloadId)) return null;
  const rows = doc.activeDraft.blocks.filter(row => row.id === rowId);
  if (rows.length !== 1) return null;
  const row = rows[0];
  const basis = row.type === "narration" ? captureNarratedCard(doc, rowId, slotId, payloadId)
    : row.type === "visual_only" ? captureWordlessCard(doc, rowId, payloadId) : null;
  if (!basis) return null;
  const owners = placementOwners(row).filter(owner => owner.payload?.payloadId === payloadId);
  if (owners.length !== 1) return null;
  const owner = owners[0], payload = owner.payload;
  if (row.type === "visual_only") {
    const family = cardOwner(payload, { pin: owner.researchClip ?? payload.researchClip });
    if (owner !== row || row.additionalVisuals?.length || row.clearedNarration || !family ||
        slotId !== (family === "z32" ? payloadId : rowId)) return null;
  } else {
    // Page pins and framing survive in Stash. Cues still need their original words.
    if (payload.researchQuotePicture || payload.pageCues?.length ||
        payload.pictureKind !== "capture" && (payload.pagePin || payload.pageFraming)) return null;
    if (payload.pictureKind === "clip") {
      const range = payload.selectedSourceRange;
      if (!range || !Number.isSafeInteger(range.startFrame) || range.startFrame < 0 ||
          !Number.isSafeInteger(range.durationFrames) || range.durationFrames <= 0 ||
          payload.sourceUsage?.sourceInFrame !== range.startFrame) return null;
    } else if (payload.selectedSourceRange || payload.sourceUsage) return null;
  }
  return Object.freeze({ ...basis, occurrenceId: slotId, draftId: doc.activeDraft.id ?? null,
    placementSnapshot: JSON.stringify(owner) });
}

export function stashFor(doc, basis, newId) {
  if (!basis || typeof newId !== "function" || (doc?.activeDraft?.id ?? null) !== basis.draftId ||
      !resolveMoveCard(doc, basis)) return null;
  const current = captureStashCard(doc, basis.rowId, basis.occurrenceId, basis.payloadId);
  if (!current || JSON.stringify(current) !== JSON.stringify(basis)) return null;
  const bundleId = newId();
  return basis.type === "visual_only" ? { kind: "stash_rows", rowIds: [basis.rowId], bundleId }
    : { kind: "stash_visual", rowId: basis.rowId, slotId: basis.slotId, bundleId,
      stashRowId: newId(), sectionId: null, parentRowId: null, afterRowId: null };
}

// An independent title is an overlay event, not a primary coverage slot.
// Require a unique occurrence even if a return slot or waiting visual has
// the same ID. A source revision can legitimately occur more than once.
export function graphicOverlayFor(doc, rowId, occurrenceId, payloadId) {
  if (!id(rowId) || !id(occurrenceId) || !Array.isArray(doc?.activeDraft?.blocks)) return null;
  const rows = doc.activeDraft.blocks.filter(row => row.id === rowId);
  if (rows.length !== 1 || rows[0].type !== "narration") return null;
  const row = rows[0];
  const overlays = (row.overlayEvents ?? []).filter(event => event.id === occurrenceId);
  if (overlays.length !== 1 ||
      (row.primaryVisualSequence?.slots ?? []).some(slot => slot.id === occurrenceId) ||
      (row.unattachedVisuals ?? []).some(slot => slot.slotId === occurrenceId)) return null;
  const event = overlays[0], payload = event.payload;
  if (payload?.kind !== "visual" || payload.pictureKind !== "graphic" || !id(payload.payloadId) ||
      (payloadId !== undefined && payload.payloadId !== payloadId)) return null;
  return { row, event };
}

export function captureGraphicOverlay(doc, rowId, occurrenceId, payloadId) {
  const found = graphicOverlayFor(doc, rowId, occurrenceId, payloadId);
  if (!found || found.row.state !== "active" || found.row.plainDirection ||
      ![doc.projectId, doc.id].every(id) ||
      !Number.isSafeInteger(found.event.version) || found.event.version < 1) return null;
  return Object.freeze({ projectId: doc.projectId, documentId: doc.id, draftId: doc.activeDraft.id ?? null,
    rowId, occurrenceId, payloadId: found.event.payload.payloadId,
    eventVersion: found.event.version, eventSnapshot: JSON.stringify(found.event) });
}

// A quote is a separate overlay, not its supporting picture. Capture the exact
// occurrence and its actual timed spoken endpoints before opening any writer.
export function captureQuoteStash(doc, rowId, occurrenceId, payloadId) {
  const basis = captureGraphicOverlay(doc, rowId, occurrenceId, payloadId);
  const found = basis && graphicOverlayFor(doc, rowId, occurrenceId, payloadId);
  const row = found?.row, event = found?.event, box = event?.quoteBox;
  if (!box || ![box.researchProjectId, box.researchSourceId, box.researchQuoteId].every(id) ||
      !Number.isSafeInteger(box.researchQuoteVersion) || box.researchQuoteVersion < 1 ||
      !Number.isSafeInteger(row.version) || row.version < 1 ||
      event.timing?.kind !== "timed" || event.timing.start?.kind !== "word" ||
      event.timing.end?.kind !== "audible_word_end") return null;
  const start = event.timing.start.anchor, end = event.timing.end.anchor;
  const words = (row.tokens ?? []).filter(token => token.spoken !== false);
  const first = words.findIndex(token => token.id === start?.tokenId);
  const last = words.findIndex(token => token.id === end?.tokenId);
  if (start?.blockId !== rowId || end?.blockId !== rowId ||
      start.affinity !== "before" || end.affinity !== "after" || first < 0 || last < first ||
      start.quotedWord !== words[first].value || end.quotedWord !== words[last].value ||
      new Set(words.map(token => token.id)).size !== words.length ||
      words.slice(first, last + 1).some(token => !id(token.id))) return null;
  return Object.freeze({ ...basis, rowVersion: row.version,
    tokenIds: Object.freeze(words.slice(first, last + 1).map(token => token.id)) });
}

export function quoteStashFor(doc, basis) {
  const current = basis && captureQuoteStash(doc, basis.rowId, basis.occurrenceId, basis.payloadId);
  if (!current || JSON.stringify(current) !== JSON.stringify(basis)) return null;
  return { action: "capture_quote_box", rowId: basis.rowId, overlayId: basis.occurrenceId,
    expectedRowVersion: basis.rowVersion, expectedOverlayVersion: basis.eventVersion,
    location: { sectionId: null, noteRowId: null, afterItemId: null } };
}

export function removeGraphicOverlayFor(doc, basis) {
  if (!basis) return null;
  const current = captureGraphicOverlay(doc, basis.rowId, basis.occurrenceId, basis.payloadId);
  if (!current || JSON.stringify(current) !== JSON.stringify(basis)) return null;
  const { row, event } = graphicOverlayFor(doc, basis.rowId, basis.occurrenceId, basis.payloadId);
  if (row.overlayEvents.some(other => other !== event && [other.timing?.start, other.timing?.end]
    .some(point => point?.kind === "event_edge" && point.eventId === event.id))) return null;
  // The canonical row edit validates timing anchors and retires only an
  // unshared generated quote-only slate; all real pictures stay independent.
  const edited = structuredClone(row);
  edited.overlayEvents = edited.overlayEvents.filter(other => other.id !== event.id);
  return { kind: "edit_row", rowId: row.id, row: edited };
}
