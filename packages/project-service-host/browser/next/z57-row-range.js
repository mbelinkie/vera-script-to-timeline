/** Exact, section-local Draft row intent for the rebuilt row menu. */
import { rowRange, rowSections } from "../row-model.js";
import { captureWholeRowStash } from "../stash-actions.js";

export const rangeBoundaryMessage = "A range stays within one section. Choose a row in the same section.";
export const staleRangeMessage = "The selected rows or their section changed. Select them again.";

function captureIds(model, ids) {
  if (!Array.isArray(ids) || !ids.length) return null;
  const blocks = model?.activeDraft?.blocks;
  if (!Array.isArray(blocks)) return null;
  // Do not resolve ambiguous identities, even in an invalid local document.
  const selected = new Set(ids);
  if (blocks.filter(block => selected.has(block?.id)).length !== selected.size ||
      (model.stash ?? []).some(bundle => bundle.rows?.some(row => selected.has(row.id)))) return null;
  const basis = captureWholeRowStash(model, ids);
  // These top-level relations are outside the Draft/Stash snapshots but the
  // contract may remove or refuse them when deleting selected rows.
  return basis && Object.freeze({ ...basis, relationsSnapshot: JSON.stringify([
    model.rowTransitions, model.rowAudioSpans, model.rowReferences,
  ]) });
}

export function captureRowRange(model, anchorId, endpointId) {
  const blocks = model?.activeDraft?.blocks;
  const sections = rowSections(blocks);
  const section = sections.find(entry => entry.rows.some(row => row.id === anchorId));
  if (!section?.rows.some(row => row.id === endpointId)) return null;
  // rowRange uses section IDs; require actual same section even if heading
  // identities are malformed or duplicated.
  const ids = rowRange(blocks, anchorId, endpointId);
  if (!ids?.includes(anchorId) || !ids.includes(endpointId)) return null;
  return captureIds(model, ids);
}

export function sameRowIntent(model, intent) {
  const fresh = captureIds(model, intent?.rowIds);
  return !!fresh && JSON.stringify(fresh) === JSON.stringify(intent);
}

export function beginRowRange(model, rowId) {
  const intent = captureRowRange(model, rowId, rowId);
  return intent ? { anchorId: rowId, focusId: rowId, confirmed: false, intent, message: "" } : null;
}

export function chooseRowRange(model, selection, rowId, confirmed = true) {
  if (!selection) return null;
  if (!sameRowIntent(model, selection.intent))
    return { ...selection, confirmed: false, intent: null, message: staleRangeMessage };
  const intent = captureRowRange(model, selection.anchorId, rowId);
  if (!intent) return { ...selection, confirmed: false, message: rangeBoundaryMessage };
  return { ...selection, focusId: rowId, confirmed, intent, message: "" };
}

export function rowActionFor(intent, action, newId = () => crypto.randomUUID()) {
  if (!intent?.rowIds?.length) throw new Error(staleRangeMessage);
  const rowIds = [...intent.rowIds];
  if (action === "delete") return {
    command: { kind: "delete_rows", rowIds },
    label: rowIds.length > 1 ? "Delete group" : "Delete row",
  };
  if (action === "stash-group" && rowIds.length > 1) return {
    command: { kind: "stash_group_rows", rowIds, bundleId: newId(), groupId: newId(),
      sectionId: null, parentRowId: null, afterRowId: null },
    label: "Stash group",
  };
  throw new Error("Choose a supported row action.");
}

export const guardedRowAction = command => ["delete_rows", "stash_group_rows", "create_row_audio_span"].includes(command?.kind);

export function matchesRowAction(model, intent, command) {
  if (!guardedRowAction(command) || !sameRowIntent(model, intent)) return false;
  if (command.kind === "create_row_audio_span") {
    const row = model.activeDraft.blocks.find(block => block.id === command.rowId);
    return intent.rowIds.length === 1 && intent.rowIds[0] === row?.id && row.version === command.expectedRowVersion;
  }
  if (!Array.isArray(command.rowIds) || command.rowIds.length !== intent.rowIds.length ||
      !command.rowIds.every((id, i) => id === intent.rowIds[i])) return false;
  if (command.kind === "delete_rows") return !Object.hasOwn(command, "stashBranch");
  return command.rowIds.length > 1 && command.sectionId === null && command.parentRowId === null &&
    command.afterRowId === null && typeof command.bundleId === "string" && !!command.bundleId &&
    typeof command.groupId === "string" && !!command.groupId && command.bundleId !== command.groupId;
}

/** Keep the existing [pause] / default On Camera blank-row convention. */
export function rowDeleteNeedsConfirmation(row) {
  if (!row || row.type !== "narration") return true;
  const text = String(row.text ?? "").replace(/\[pause\]/giu, "").trim();
  return !!(text || row.notes?.length || row.annotations?.length || row.performanceBeats?.length ||
    row.overlayEvents?.length || row.unattachedVisuals?.length || row.attachedFootage ||
    row.presenterReadings?.length || row.presenterPickups?.length || row.presenterCuts?.length ||
    row.presenterShortlist?.length || row.presenterRemoved?.length ||
    row.stashOrigin || row.plainDirection || row.resolveCut || row.state === "excluded" ||
    row.primaryVisualSequence?.slots?.some(slot => slot.payload &&
      (slot.payload.kind !== "on_camera" && slot.payload.kind !== "undefined" ||
        slot.payload.presenterChoiceId != null)));
}
