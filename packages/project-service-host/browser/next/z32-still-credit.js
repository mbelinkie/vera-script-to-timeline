// #2519: the credit choice belongs to a saved occurrence, not a Research item.
// Capture scalar identity and versions at render time; resolve again in the writer queue.
const id = value => typeof value === "string" && value.length > 0;
const version = value => Number.isSafeInteger(value) && value >= 1;

export function captureStillCredit(document, rowId, slotId, payloadId) {
  if (![document?.projectId, document?.id, rowId, slotId, payloadId].every(id)) return null;
  const rows = document.activeDraft?.blocks?.filter(row => row.id === rowId);
  if (rows?.length !== 1) return null;
  const row = rows[0], sequence = row.primaryVisualSequence;
  if (row.type !== "narration" || row.state !== "active" || !id(sequence?.id) ||
      !version(row.version) || !version(sequence.version) || !Array.isArray(sequence.slots) ||
      (row.unattachedVisuals != null && !Array.isArray(row.unattachedVisuals))) return null;
  const content = sequence.slots.filter(slot => slot.id === slotId);
  const waiting = (row.unattachedVisuals ?? []).filter(slot => slot.slotId === slotId);
  if (content.length + waiting.length !== 1) return null;
  const slot = content[0] ?? waiting[0], payload = slot.payload;
  if ((content.length && slot.kind !== "content") || !version(slot.version) ||
      payload?.kind !== "visual" || payload.pictureKind !== "image" ||
      !payload.researchStill || payload.payloadId !== payloadId) return null;
  return Object.freeze({
    projectId: document.projectId, documentId: document.id, rowId, slotId, payloadId,
    rowVersion: row.version, sequenceId: sequence.id, sequenceVersion: sequence.version,
    slotVersion: slot.version, placement: content.length ? "content" : "waiting",
    credit: typeof payload.researchStill.credit === "string" ? payload.researchStill.credit.trim() : "",
    show: payload.showResearchStillCredit === true,
  });
}

export function stillCreditFor(document, basis, show) {
  if (!basis || typeof show !== "boolean") return null;
  const current = captureStillCredit(document, basis.rowId, basis.slotId, basis.payloadId);
  if (!current || Object.keys(current).some(key => current[key] !== basis[key]) ||
      !current.credit || current.show === show) return null;
  return { kind: "set_research_still_credit", blockId: current.rowId,
    slotId: current.slotId, payloadId: current.payloadId, show };
}
