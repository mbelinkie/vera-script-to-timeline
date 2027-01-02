// #2461: one saved field of a placed quote box, asked of the host's own quote box route.
// The saved field, r36's own name for its control, its label and the name of its Undo step.
export const FIELDS = [["displayText", "text", "Display text"], ["speakerName", "name", "Speaker name"],
  ["speakerTitle", "title", "Speaker title"], ["citationText", "cite", "Citation"]];
export const labelOf = field => FIELDS.find(([name]) => name === field)?.[2];
// The host saves a citation without the spaces around it.
export const changedWords = (field, a, b) => field === "citationText" ? a.trim() !== b.trim() : a !== b;

export function placedBox(document, rowId, eventId) {
  const row = document?.activeDraft?.blocks.find(item => item.id === rowId && item.type === "narration" && item.state === "active");
  const event = row?.overlayEvents?.find(item => item.id === eventId && item.quoteBox);
  return event ? { row, event } : null;
}

export function quoteBoxBasis(document, rowId, eventId) {
  return placedBox(document, rowId, eventId)
    ? { projectId: document.projectId, documentId: document.id, draftId: document.activeDraft.id, rowId, eventId } : null;
}

/** What the host's quote box route needs, against the writer's queued document. Null if this field
 * is no longer what the person was shown, or nothing would change. Words typed in the row since,
 * and changes to the box's other fields, don't matter. */
export function quoteBoxRequest(document, { basis, field, was, value } = {}) {
  if (!basis || !labelOf(field) || typeof value !== "string" || basis.projectId !== document.projectId ||
      basis.documentId !== document.id || basis.draftId !== document.activeDraft.id) return null;
  const found = placedBox(document, basis.rowId, basis.eventId);
  if (!found || found.event.quoteBox[field] !== was || !changedWords(field, value, was) || field === "displayText" && !value.trim()) return null;
  return { rowId: basis.rowId, expectedRowVersion: found.row.version, overlayId: basis.eventId,
    expectedOverlayVersion: found.event.version, edit: { [field]: value } };
}

// The quote explicitly names its background payload. Never guess from card order,
// overlapping words, another quote, or the row's first page.
export function quotePageTarget(document, rowId, eventId) {
  const found = placedBox(document, rowId, eventId);
  const payloadId = found?.event.quoteBox.backgroundPayloadId;
  if (!payloadId) return null;
  const slots = found.row.primaryVisualSequence?.slots?.filter(slot =>
    slot.kind === "content" && slot.payload?.payloadId === payloadId) ?? [];
  if (slots.length !== 1) return null;
  const { id: occurrenceId, payload } = slots[0];
  const source = payload.source;
  if (payload.pictureKind !== "capture") return null;
  const pin = source?.kind === "capture_revision" && source.identity
    ? [source.captureId, source.revisionId, source.identity.rasterDigest]
    : source?.kind === "research_page_revision"
      ? [source.captureId, source.revisionHash, source.rasterDigest] : null;
  if (!pin?.every(value => typeof value === "string" && value.length)) return null;
  return { rowId, occurrenceId, payloadId, pin: JSON.stringify(pin) };
}
