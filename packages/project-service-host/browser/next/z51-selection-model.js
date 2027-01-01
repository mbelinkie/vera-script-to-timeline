// DF-51 (#1560): use the classic editor's UTF-16 spoken-word selection and
// strict committed identity guard. The toolbar/menu owns no model mutations.
import { captureMoveRow, resolveMoveRow } from "./z53-card-drag-model.js";
import { captureSelectedDrop, selectedDropPlacement } from "../visual-selection.js";
import { captureStashWords, stashWordsCommand, captureWholeRowStash, wholeRowStashCommand } from "../stash-actions.js";

const types = Object.freeze({
  placeholder: ["onscreen_placeholder", "Placeholder"],
  needfind: ["need_to_find", "Need to Find"],
  undefined: ["visual_undefined", "Undefined"],
  capture: ["web_capture", "Web Capture"],
  oc: ["on_camera", "On Camera"],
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
  return typeof kind === "string" && Object.hasOwn(types, kind);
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

// Row-end choices are frozen before any picker or queued writer takes focus.
export function rowAddAction(kind, model, basis, newId) {
  const row = resolveMoveRow(model, basis);
  if (!row || !["placeholder", "needfind", "capture"].includes(kind)) return null;
  const [visualType, short] = types[kind];
  const wordless = row.type === "visual_only" || !row.tokens.some(token => token.spoken !== false);
  return { command: wordless
    ? { kind: "add_visual_to_wordless_row", rowId: row.id, payloadId: newId(), slotId: newId(), visualType }
    : { kind: "add_waiting_visual", blockId: row.id, slotId: newId(), payloadId: newId(), visualType },
    label: "Add " + short };
}

// A row transformation uses the same selected-token identity as a visual pick,
// plus the exact draft and adjacent destination. The writer resolves it again
// after pending typing/saves, never from the current DOM or a new neighbour.
// Unlike a visual cue, a structural range also includes nonspoken tokens.
// Mirror the canonical split/join boundary rule: a cut inside a direction
// moves to its end, so the direction stays with its first word.
export function rowTransformRange(row, selection) {
  if (!row || !selection || row.plainDirection || !Array.isArray(row.tokens)) return null;
  const tokens = row.tokens;
  let from = tokens.findIndex(token => token.endOffset > selection.start && token.startOffset < selection.end);
  let to = tokens.findLastIndex(token => token.endOffset > selection.start && token.startOffset < selection.end) + 1;
  if (from < 0) return null;
  const snap = boundary => {
    while (boundary > 0 && boundary < tokens.length &&
      tokens[boundary - 1].spoken === false && tokens[boundary].spoken === false &&
      !/[[\]]/u.test(row.text.slice(tokens[boundary - 1].endOffset, tokens[boundary].startOffset))) boundary++;
    return boundary;
  };
  from = snap(from);
  to = snap(to);
  if (from >= to) return null;
  const first = tokens[from], last = tokens[to - 1];
  if (!first.id || !last.id) return null;
  return { startTokenId: first.id, endTokenId: last.id, first: from === 0, last: to === tokens.length,
    startOffset: first.startOffset - Number(first.spoken === false && row.text[first.startOffset - 1] === "["),
    endOffset: last.endOffset + Number(last.spoken === false && row.text[last.endOffset] === "]") };
}

export function captureRowTransform(model, snapshot, kind) {
  if (!["split", "joinprev", "joinnext"].includes(kind)) return null;
  const words = resolveSelection(model, snapshot);
  if (!words) return null;
  const blocks = model.activeDraft.blocks;
  const index = blocks.findIndex(block => block.id === snapshot.rowId);
  const row = blocks[index];
  if (row.attachedFootage) return null;
  const range = rowTransformRange(row, snapshot.selection);
  if (!range) return null;
  const { first, last } = range;
  let destination = null;
  if (kind === "split") {
    if (first === last) return null;
  } else {
    const previous = kind === "joinprev";
    if (previous ? !first : !last) return null;
    const neighbor = blocks[index + (previous ? -1 : 1)];
    if (neighbor?.type !== "narration" || neighbor.attachedFootage) return null;
    destination = captureMoveRow(model, neighbor.id);
    if (!destination) return null;
  }
  return Object.freeze({ kind, draftId: model.activeDraft.id ?? null,
    sourceSequenceId: row.primaryVisualSequence?.id ?? null, selection: snapshot, range: Object.freeze(range), destination });
}

export function resolveRowTransform(model, intent, newId) {
  if (!intent || intent.draftId !== (model?.activeDraft?.id ?? null)) return null;
  const current = captureRowTransform(model, intent.selection, intent.kind);
  if (!current || current.sourceSequenceId !== intent.sourceSequenceId ||
      JSON.stringify(current.range) !== JSON.stringify(intent.range)) return null;
  const { rowId } = current.selection;
  const { startTokenId, endTokenId, startOffset } = current.range;
  const words = { startTokenId, endTokenId };
  const undoFocus = { rowId, offset: startOffset };
  if (current.kind === "split") {
    if (intent.destination !== null) return null;
    const newRowId = newId();
    return { command: { kind: "split_row", rowId, newRowId, at: words },
      label: "Split into new row", undoFocus, focus: { rowId: newRowId, offset: 0 } };
  }
  const target = resolveMoveRow(model, intent.destination);
  if (!target || target.id !== current.destination?.rowId) return null;
  const previous = current.kind === "joinprev";
  return { command: { kind: "join_rows", rowId, direction: previous ? "previous" : "next",
    destinationRowId: target.id, words }, label: previous ? "Join to previous row" : "Join to next row",
    undoFocus, focus: { rowId: target.id, offset: previous ? target.text.length : 0 } };
}

// #2252: partial selections use the canonical word cut (including its anchor
// and direction refusals). All tokens selected uses the existing whole-row
// Stash rule, preserving row identity and the original return location.
export function captureStashSelection(model, snapshot) {
  const words = resolveSelection(model, snapshot);
  if (!words) return null;
  const row = model.activeDraft.blocks.find(block => block.id === snapshot.rowId);
  const source = captureStashWords(model, row.id, snapshot.selection);
  if (!source) return null;
  const whole = row.tokens[0]?.id === words.startTokenId && row.tokens.at(-1)?.id === words.endTokenId;
  const wholeRow = whole ? captureWholeRowStash(model, [row.id]) : null;
  if (whole && !wholeRow) return null;
  return Object.freeze({ kind: "stash", draftId: model.activeDraft.id ?? null, selection: snapshot,
    source, wholeRow, relations: whole ? JSON.stringify([model.rowTransitions, model.rowAudioSpans, model.rowReferences]) : null });
}

export function resolveStashSelection(model, intent, newId) {
  if (intent?.kind !== "stash") return null;
  const fresh = captureStashSelection(model, intent.selection);
  if (!fresh || JSON.stringify(fresh) !== JSON.stringify(intent)) return null;
  const command = fresh.wholeRow ? wholeRowStashCommand(model, fresh.wholeRow, newId)
    : stashWordsCommand(model, fresh.source, newId);
  return { command, label: "Stash words",
    undoFocus: { rowId: fresh.source.rowId, offset: fresh.selection.startOffset },
    focus: { selector: "#next-z11-row2 [data-undo]" } };
}
