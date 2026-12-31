import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";

export function validBackgroundEffect(value) {
  return !!value && typeof value === "object" && Object.keys(value).length === 3 &&
    typeof value.enabled === "boolean" && ["blur", "darken"].every(key =>
      Number.isFinite(value[key]) && value[key] >= 0 && value[key] <= 1);
}

// Resolve the current occurrence, not the original row snapshot. Never overwrite another editor's effect.
export function graphicBackgroundCommand(document, { basis, was, value } = {}) {
  if (!basis || !validBackgroundEffect(value) || basis.projectId !== document.projectId ||
      basis.documentId !== document.id || basis.draftId !== document.activeDraft.id) return null;
  const row = document.activeDraft.blocks.find(item => item.id === basis.rowId && item.type === "narration" && item.state === "active" && !item.plainDirection);
  const event = row?.overlayEvents?.find(item => item.id === basis.eventId && (item.quoteBox || item.table));
  if (!event || !same(event.backgroundEffect ?? null, was) || same(was, value) ||
      !Number.isSafeInteger(event.version + 1)) return null;
  const edited = structuredClone(row);
  const target = edited.overlayEvents.find(item => item.id === event.id);
  target.version++;
  target.backgroundEffect = structuredClone(value);
  // The blur would hide a highlighted passage, so a quote uses one or the other.
  if (value.enabled && target.quoteBox) delete target.quoteBox.highlightPassage;
  return { kind: "edit_row", rowId: row.id, row: edited };
}
