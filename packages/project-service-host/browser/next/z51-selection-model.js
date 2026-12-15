// DF-51 (#1560): use the classic editor's UTF-16 spoken-word selection and
// strict committed identity guard. The toolbar/menu owns no model mutations.
import { captureSelectedDrop, selectedDropPlacement } from "../visual-selection.js";

const types = Object.freeze({
  placeholder: ["onscreen_placeholder", "Placeholder"],
  needfind: ["need_to_find", "Need to Find"],
  undefined: ["visual_undefined", "Undefined"],
});

/** Capture only a committed row matching the exact live prose and selection. */
export function captureSelection(model, target) {
  const row = model?.activeDraft?.blocks.find(block => block.id === target?.rowId);
  return captureSelectedDrop(model, { ...target, selected: true,
    rowVersion: row?.version, sequenceVersion: row?.primaryVisualSequence?.version });
}

/** Verify the captured project/document, row, sequence, text, offsets and IDs. */
export function resolveSelection(model, snapshot) {
  const placement = selectedDropPlacement(model, snapshot);
  if (!placement) return null;
  const row = model.activeDraft.blocks.find(block => block.id === placement.rowId);
  const first = row.tokens.find(token => token.id === placement.startTokenId);
  const last = row.tokens.find(token => token.id === placement.endTokenId);
  if (!first || !last) return null;
  return { startTokenId: first.id, endTokenId: last.id,
    startOffset: first.startOffset, endOffset: last.endOffset,
    first: first.value, last: last.value };
}

/** r36 addsel: a single word is quoted once, with no trailing punctuation. */
export function selectionHeading(words) {
  const quote = value => "“" + String(value).replace(/[.,;:!?”"]+$/u, "") + "”";
  return "Add a visual on " + quote(words.first) +
    (words.startTokenId === words.endTokenId ? "" : " … " + quote(words.last));
}

export function selectionTypeAvailable(kind) {
  return Object.hasOwn(types, kind);
}

/** Resolve at the writer's queued turn; allocate IDs only for a valid pick. */
export function selectionAction(kind, model, snapshot, newId) {
  if (!selectionTypeAvailable(kind)) return null;
  const words = resolveSelection(model, snapshot);
  if (!words) return null;
  const [visualType, short] = types[kind];
  return { command: { kind: "add_visual_on_selection", blockId: snapshot.rowId,
    slotId: newId(), payloadId: newId(), startTokenId: words.startTokenId,
    endTokenId: words.endTokenId, visualType },
    label: "Add " + short + " on selected words" };
}
