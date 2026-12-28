// DF-51: only exact, visible primary Still/Footage word brackets can be
// reselected. Neither source readiness nor renderer indices are identities.
import { isFootage, z32Kind } from "./z20-card-order.js";
import { bracketEndpoints } from "./z22-data.js";
import { resolveSelection } from "./z51-selection-model.js";
import { proposeVisualRange } from "../range-proposal.js";

const stale = "The narration or visual range changed; start Reselect again.";

function target(model, rowId, slotId) {
  const rows = model?.activeDraft?.blocks?.filter(b => b.id === rowId);
  if (rows?.length !== 1) return null;
  const row = rows[0];
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection) return null;
  const slot = row.primaryVisualSequence?.slots?.find(s => s.id === slotId);
  if (slot?.kind !== "content") return null;
  const kind = isFootage(slot.payload) ? "clip" : z32Kind(slot.payload);
  if (kind !== "clip" && kind !== "still") return null;
  const brackets = bracketEndpoints(row);
  const bracket = brackets.find(b => b.slotId === slotId);
  if (!bracket || bracket.payloadId !== slot.payload.payloadId) return null;
  return { row, slot, bracket, brackets, kind };
}

export function canReselect(model, rowId, slotId) {
  return !!target(model, rowId, slotId);
}

export function captureReselectHead(head, rowId, slotId) {
  const model = head?.document, t = target(model, rowId, slotId);
  if (!t || !head.writable || head.save !== "saved" ||
      !Number.isSafeInteger(head.revision) || head.revision < 0 ||
      typeof head.digest !== "string" || !head.digest || !model.projectId || !model.id ||
      !Number.isSafeInteger(t.row.version) || t.row.version < 1 ||
      !Number.isSafeInteger(t.row.primaryVisualSequence.version) || t.row.primaryVisualSequence.version < 1) return null;
  // ActiveDraft has no ID in ScriptDocumentV2. The writer additionally binds
  // this scalar snapshot to its exact opening document and activeDraft objects.
  return Object.freeze({
    projectId: model.projectId, documentId: model.id, revision: head.revision, digest: head.digest,
    rowId, slotId, payloadId: t.bracket.payloadId, kind: t.kind,
    rowVersion: t.row.version, sequenceId: t.row.primaryVisualSequence.id,
    sequenceVersion: t.row.primaryVisualSequence.version, slotVersion: t.slot.version,
    text: t.row.text, startTokenId: t.bracket.startTokenId, lastTokenId: t.bracket.lastTokenId,
  });
}

export function currentReselectTarget(head, basis) {
  const model = head?.document;
  // The queued confirmation itself reports "saving"; actual prior PUT
  // acknowledgement and exact opening document identity are writer guards.
  if (!basis || !model || !head.writable || model.projectId !== basis.projectId ||
      model.id !== basis.documentId || head.revision !== basis.revision || head.digest !== basis.digest) return null;
  const t = target(model, basis.rowId, basis.slotId);
  if (!t || t.kind !== basis.kind || t.row.version !== basis.rowVersion ||
      t.row.primaryVisualSequence.id !== basis.sequenceId ||
      t.row.primaryVisualSequence.version !== basis.sequenceVersion ||
      t.slot.version !== basis.slotVersion || t.row.text !== basis.text ||
      t.bracket.payloadId !== basis.payloadId || t.bracket.startTokenId !== basis.startTokenId ||
      t.bracket.lastTokenId !== basis.lastTokenId) return null;
  return t;
}

export function planReselect(head, basis, selectionSnapshot) {
  const t = currentReselectTarget(head, basis);
  if (!t || selectionSnapshot?.rowId !== basis.rowId ||
      selectionSnapshot.rowVersion !== basis.rowVersion ||
      selectionSnapshot.sequenceVersion !== basis.sequenceVersion)
    return { ok: false, reason: stale };
  const words = resolveSelection(head.document, selectionSnapshot);
  if (!words) return { ok: false, reason: "Choose spoken words within this row." };
  const spoken = t.row.tokens.filter(token => token.spoken !== false);
  const first = spoken.findIndex(token => token.id === words.startTokenId);
  const last = spoken.findIndex(token => token.id === words.endTokenId);
  if (first < 0 || last < first) return { ok: false, reason: "Choose spoken words within this row." };
  return proposeVisualRange({
    blockId: t.row.id, tokens: spoken.map(token => ({ tokenId: token.id })), brackets: t.brackets,
    restores: t.row.primaryVisualSequence.slots.some(slot => slot.payload?.kind === "on_camera" &&
      slot.relation?.kind === "cutaway" && slot.relation.parentSlotId === basis.slotId),
  }, basis.slotId, first, last + 1);
}
