import { createBlankNarrationRow, rowGaps } from "./row-model.js";
import { moveVisualBracket, proposeVisualRange, stepVisualBracket } from "./range-proposal.js";
import { soundCrowdMessage, soundCrowds } from "./next/z23-music-model.js";
import { ADD_VISUAL_TYPES, selectedSpokenWords } from "./visual-selection.js";

const FOCUS_HINT = "Return: paragraph · Tab: split row · Esc: leave text";

/** Pure clipboard grammar: a single LF stays within a row; a blank line separates rows. */
export function pasteParagraphBlocks(text) {
  if (typeof text !== "string") throw new TypeError("Plain-text paste requires text.");
  return text.replace(/\r\n?/gu, "\n").split(/\n{2,}/u);
}

function newId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === "function") globalThis.crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = bytes[6] & 0x0f | 0x40;
  bytes[8] = bytes[8] & 0x3f | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function element(document, tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function narrationRow(documentModel, root) {
  const rowId = root.closest("[data-row-id]")?.dataset.rowId;
  if (!rowId) return null;
  const blocks = documentModel?.activeDraft?.blocks;
  if (!Array.isArray(blocks)) return null;
  const row = blocks.find((block) => block && block.id === rowId);
  if (row?.type === "narration") return row;
  return row?.type === "visual_only" && row.clearedNarration ? { ...row, type: "narration", text: "", tokens: [] } : null;
}

function textAtPoint(root, node, offset) {
  if (!node || !root.contains(node) && node !== root) return null;
  try {
    const range = root.ownerDocument.createRange();
    range.selectNodeContents(root);
    range.setEnd(node, Math.max(0, offset));
    return range.toString().length;
  } catch {
    return null;
  }
}

function pointAtTextOffset(root, wanted) {
  const document = root.ownerDocument;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let node;
  let cursor = 0;
  let last = null;
  while ((node = walker.nextNode())) {
    last = node;
    const end = cursor + node.nodeValue.length;
    if (wanted <= end) return { node, offset: Math.max(0, wanted - cursor) };
    cursor = end;
  }
  if (last) return { node: last, offset: last.nodeValue.length };
  return { node: root, offset: 0 };
}

function selectionInside(root, selection) {
  if (!selection || selection.rangeCount === 0) return false;
  return root.contains(selection.anchorNode) && root.contains(selection.focusNode);
}

function rangeSelection(root) {
  const selection = root.ownerDocument.getSelection();
  if (!selectionInside(root, selection) || selection.isCollapsed) return null;
  const anchor = textAtPoint(root, selection.anchorNode, selection.anchorOffset);
  const focus = textAtPoint(root, selection.focusNode, selection.focusOffset);
  if (anchor === null || focus === null || anchor === focus) return null;
  return {
    start: Math.min(anchor, focus),
    end: Math.max(anchor, focus),
    backward: anchor > focus,
  };
}

// Share the narration offset mapping with the read-only discussion layer.
export function commentSelectionIn(root, row) {
  if (!root || row?.type !== "narration" || root.textContent !== row.text) return null;
  const selection = rangeSelection(root);
  if (!selection) return null;
  const tokens = row.tokens.filter(token => token.endOffset > selection.start && token.startOffset < selection.end);
  if (!tokens.length || !tokens[0].id || !tokens.at(-1).id) return null;
  return { kind: "text", blockId: row.id, startTokenId: tokens[0].id, endTokenId: tokens.at(-1).id };
}

export function commentDOMRange(root, row, anchor) {
  if (!root || row?.type !== "narration" || root.textContent !== row.text) return null;
  const start = row.tokens.findIndex(token => token.id === anchor.startTokenId);
  const end = row.tokens.findIndex(token => token.id === anchor.endTokenId);
  if (start < 0 || end < start) return null;
  const from = pointAtTextOffset(root, row.tokens[start].startOffset);
  const to = pointAtTextOffset(root, row.tokens[end].endOffset);
  const range = root.ownerDocument.createRange();
  range.setStart(from.node, from.offset);
  range.setEnd(to.node, to.offset);
  return range;
}

function setSelection(root, start, end, backward = false) {
  const selection = root.ownerDocument.getSelection();
  if (!selection) return;
  const from = pointAtTextOffset(root, start);
  const to = pointAtTextOffset(root, end);
  try {
    selection.removeAllRanges();
    if (typeof selection.setBaseAndExtent === "function") {
      if (backward) selection.setBaseAndExtent(to.node, to.offset, from.node, from.offset);
      else selection.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
      return;
    }
    const range = root.ownerDocument.createRange();
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    selection.addRange(range);
  } catch {
    // A browser may discard a selection while a command rerenders the row.
  }
}

export { setSelection as setNarrationSelection };
const liveSelections = new WeakMap();

export function liveNarrationSelection(editor, text) {
  return liveSelections.get(editor)?.(text) ?? null;
}

function setCaret(root, offset) {
  setSelection(root, offset, offset);
}

function directionRuns(row) {
  if (!row || row.plainDirection === true) return [];
  const text = typeof row.text === "string" ? row.text : "";
  const tokens = Array.isArray(row.tokens) ? row.tokens : [];
  const runs = [];
  for (let index = 0; index < tokens.length;) {
    if (tokens[index]?.spoken !== false) {
      index += 1;
      continue;
    }
    const startIndex = index;
    index += 1;
    while (index < tokens.length && tokens[index]?.spoken === false &&
      !/[\[\]]/u.test(text.slice(tokens[index - 1].endOffset, tokens[index].startOffset))) index += 1;
    const endIndexExclusive = index;
    const first = tokens[startIndex];
    const last = tokens[endIndexExclusive - 1];
    const openOffset = first.startOffset - 1;
    const closeOffset = last.endOffset;
    if (text[openOffset] === "[" && text[closeOffset] === "]") {
      runs.push({ startIndex, endIndexExclusive, openOffset, closeOffset });
    }
  }
  return runs;
}

function appendNarration(editor, row) {
  const document = editor.ownerDocument;
  const text = typeof row.text === "string" ? row.text : "";
  const tokens = Array.isArray(row.tokens) ? row.tokens : [];
  let cursor = 0;
  for (const token of tokens) {
    const start = Number.isSafeInteger(token?.startOffset) ? Math.max(cursor, Math.min(token.startOffset, text.length)) : cursor;
    const end = Number.isSafeInteger(token?.endOffset) ? Math.max(start, Math.min(token.endOffset, text.length)) : start;
    if (start > cursor) editor.append(document.createTextNode(text.slice(cursor, start)));
    if (end > start) {
      const value = text.slice(start, end);
      if (token.spoken === false) editor.append(element(document, "span", "narration-token--direction", value));
      else editor.append(document.createTextNode(value));
    }
    cursor = Math.max(cursor, end);
  }
  if (cursor < text.length) editor.append(document.createTextNode(text.slice(cursor)));
  if (!editor.childNodes.length) editor.append(document.createTextNode(""));
}

function renderEditor(editor, row) {
  editor.replaceChildren();
  appendNarration(editor, row);
  const text = typeof row.text === "string" ? row.text : "";
  const label = text.trim() || (row.plainDirection ? "Empty stage direction" : "Empty narration");
  editor.setAttribute("aria-label", `${row.plainDirection ? "Stage direction" : "Narration"}: ${label}`);
}

function lexicalTokens(text, directionRanges = []) {
  const words = [...text.matchAll(/[^\s[\]]+/gu)];
  // Match the model's literal-punctuation fallback: when a row has no
  // ordinary lexeme, standalone brackets remain editable token text instead
  // of disappearing from the optimistic selection model.
  const matches = words.length > 0 ? words : [...text.matchAll(/\S+/gu)];
  return matches.map((match) => {
    const startOffset = match.index;
    const endOffset = startOffset + match[0].length;
    const direction = directionRanges.some(({ openOffset, closeOffset }) =>
      openOffset < startOffset && endOffset <= closeOffset);
    return { value: match[0], startOffset, endOffset, ...(direction ? { spoken: false } : {}) };
  });
}

function translateDirectionRanges(row, startOffset, endOffset, insertedText) {
  const delta = insertedText.length - (endOffset - startOffset);
  return directionRuns(row).flatMap(({ openOffset, closeOffset }) => {
    const removesOpen = startOffset <= openOffset && openOffset < endOffset;
    const removesClose = startOffset <= closeOffset && closeOffset < endOffset;
    if (removesOpen || removesClose) return [];
    return [{
      openOffset: openOffset < startOffset ? openOffset : openOffset + delta,
      closeOffset: closeOffset < startOffset ? closeOffset : closeOffset + delta,
    }];
  });
}

export function normalizedTextEdit(row, startOffset, endOffset, insertedText) {
  let editStart = startOffset;
  let editEnd = endOffset;
  let replacement = insertedText;
  for (const { openOffset, closeOffset } of directionRuns(row)) {
    if (openOffset < editStart && editEnd <= closeOffset) {
      const inner = row.text.slice(openOffset + 1, editStart) + replacement + row.text.slice(editEnd, closeOffset);
      if (!inner.trim()) {
        editStart = openOffset;
        editEnd = closeOffset + 1;
        replacement = "";
        continue;
      }
      if (editStart === openOffset + 1) {
        replacement = replacement.trimStart();
        if (!replacement) while (/\s/u.test(row.text[editEnd] ?? "")) editEnd += 1;
      }
      if (editEnd === closeOffset) {
        replacement = replacement.trimEnd();
        if (!replacement) while (/\s/u.test(row.text[editStart - 1] ?? "")) editStart -= 1;
      }
    }
  }
  return { startOffset: editStart, endOffset: editEnd, insertedText: replacement };
}

function localTextEdit(row, startOffset, endOffset, insertedText) {
  const edit = normalizedTextEdit(row, startOffset, endOffset, insertedText);
  const rawText = row.text.slice(0, edit.startOffset) + edit.insertedText + row.text.slice(edit.endOffset);
  const text = rawText.trim() ? rawText : "";
  const directions = translateDirectionRanges(row, edit.startOffset, edit.endOffset, edit.insertedText);
  return { ...row, text, tokens: lexicalTokens(text, directions) };
}

function localSpokenEdit(row, run) {
  const text = `${row.text.slice(0, run.openOffset)}${row.text.slice(run.openOffset + 1, run.closeOffset)}${row.text.slice(run.closeOffset + 1)}`;
  const directions = directionRuns(row)
    .filter((item) => item.openOffset !== run.openOffset || item.closeOffset !== run.closeOffset)
    .map(({ openOffset, closeOffset }) => ({
      openOffset: openOffset > run.closeOffset ? openOffset - 2 : openOffset,
      closeOffset: closeOffset > run.closeOffset ? closeOffset - 2 : closeOffset,
    }));
  return { ...row, text, tokens: lexicalTokens(text, directions) };
}

function localStageEdit(row, action) {
  if (action.kind === "make_stage_direction") {
    if (row.plainDirection === true) {
      const next = { ...row, tokens: lexicalTokens(row.text).map((token) => ({ ...token, spoken: false })) };
      delete next.plainDirection;
      return next;
    }
    if (row.text[action.startOffset] === "[" && row.text[action.endOffset - 1] === "]") {
      const directions = [...translateDirectionRanges(row, action.startOffset, action.endOffset, row.text.slice(action.startOffset, action.endOffset)),
        { openOffset: action.startOffset, closeOffset: action.endOffset - 1 }];
      return { ...row, tokens: lexicalTokens(row.text, directions) };
    }
    const text = `${row.text.slice(0, action.startOffset)}[${row.text.slice(action.startOffset, action.endOffset)}]${row.text.slice(action.endOffset)}`;
    const startOffset = action.startOffset;
    const endOffset = action.endOffset + 2;
    const directions = [...translateDirectionRanges(row, action.startOffset, action.endOffset, `[${row.text.slice(action.startOffset, action.endOffset)}]`),
      { openOffset: startOffset, closeOffset: endOffset - 1 }];
    return { ...row, text, tokens: lexicalTokens(text, directions) };
  }
  if (action.kind === "make_spoken") {
    const run = directionRuns(row).find(({ openOffset, closeOffset }) =>
      openOffset === action.startOffset && closeOffset + 1 === action.endOffset);
    if (!run) return { ...row, plainDirection: undefined, tokens: lexicalTokens(row.text) };
    return localSpokenEdit(row, run);
  }
  return row;
}

function textRangeForSelection(row, selection) {
  if (!selection || !Array.isArray(row.tokens)) return null;
  const tokens = row.tokens.filter((token) => Number.isSafeInteger(token?.startOffset) && Number.isSafeInteger(token?.endOffset));
  const selected = tokens.filter((token) => token.endOffset > selection.start && token.startOffset < selection.end);
  if (!selected.length) return null;
  return {
    start: selected[0].startOffset,
    end: selected[selected.length - 1].endOffset,
    firstIndex: row.tokens.indexOf(selected[0]),
    lastIndex: row.tokens.indexOf(selected[selected.length - 1]),
  };
}

function includeLiteralDirectionPair(row, range) {
  if (range.start <= 0 || range.end >= row.text.length ||
      row.text[range.start - 1] !== "[" || row.text[range.end] !== "]") return range;
  const expanded = { ...range, start: range.start - 1, end: range.end + 1 };
  // Do not turn a nested or unmatched literal bracket sequence into a
  // semantic pair; the model deliberately refuses those ranges.
  if (row.text[expanded.start - 1] === "[" || row.text[expanded.end] === "]") return null;
  return expanded;
}

function snapSelection(root, row, savedSelection) {
  const selection = rangeSelection(root);
  if (!selection) return savedSelection;
  const snapped = textRangeForSelection(row, selection);
  if (!snapped) return { ...selection };
  const next = { ...selection, start: snapped.start, end: snapped.end };
  if (next.start !== selection.start || next.end !== selection.end) setSelection(root, next.start, next.end, next.backward);
  return next;
}

function selectedAction(row, selection) {
  if (!selection || !Array.isArray(row.tokens)) return null;
  if (row.plainDirection === true) {
    const first = row.tokens[0];
    const last = row.tokens[row.tokens.length - 1];
    if (first && last && selection.start <= first.startOffset && selection.end >= last.endOffset) {
      return { kind: "make_spoken", startOffset: 0, endOffset: row.text.length, text: row.text };
    }
    return null;
  }
  const range = textRangeForSelection(row, selection);
  if (!range) return null;
  const runs = directionRuns(row);
  const direction = runs.find((run) => run.startIndex === range.firstIndex && run.endIndexExclusive - 1 === range.lastIndex);
  if (direction) {
    const text = row.text.slice(direction.openOffset, direction.closeOffset + 1);
    return { kind: "make_spoken", startOffset: direction.openOffset, endOffset: direction.closeOffset + 1, text };
  }
  const chosen = row.tokens.slice(range.firstIndex, range.lastIndex + 1);
  if (chosen.length && chosen.every((token) => token.spoken !== false)) {
    if (chosen.some((token) => /[\[\]]/u.test(token.value))) return null;
    // A stage selection may wrap one adjacent literal pair, but it must never
    // reinterpret brackets embedded between otherwise spoken words.
    if (/[\[\]]/u.test(row.text.slice(range.start, range.end))) return null;
    const stageRange = includeLiteralDirectionPair(row, range);
    if (!stageRange) return null;
    const hasOpen = row.text[range.start - 1] === "[";
    const hasClose = row.text[range.end] === "]";
    if (hasOpen !== hasClose) return null;
    return { kind: "make_stage_direction", startOffset: stageRange.start, endOffset: stageRange.end, text: row.text.slice(stageRange.start, stageRange.end) };
  }
  return null;
}

/** Mirror the model's stage-direction boundary snapping before offering row actions. */
function selectionWords(row, selection) {
  if (row.plainDirection || !Array.isArray(row.tokens)) return null;
  const range = textRangeForSelection(row, selection);
  if (!range) return null;
  const runs = directionRuns(row);
  const snap = (boundary) => runs.find((run) =>
    run.startIndex < boundary && boundary < run.endIndexExclusive)?.endIndexExclusive ?? boundary;
  const from = snap(range.firstIndex);
  const to = snap(range.lastIndex + 1);
  if (from >= to) return null;
  return { from, to, first: from === 0, last: to === row.tokens.length };
}

function selectionRowActions(row, selection, documentModel) {
  const range = selectionWords(row, selection);
  if (!range || !range.first && !range.last) return [];
  const blocks = documentModel?.activeDraft?.blocks ?? [];
  const index = blocks.findIndex((block) => block.id === row.id);
  if (index < 0) return [];
  const options = [];
  if (!(range.first && range.last)) options.push({ kind: "split_row" });
  for (const [direction, edge, neighbour] of [
    ["previous", range.first, blocks[index - 1]],
    ["next", range.last, blocks[index + 1]],
  ]) {
    if (!edge || !neighbour) continue;
    if (neighbour.type === "section") options.push({ kind: `join_${direction}`, disabled: true });
    else if (neighbour.type === "narration") options.push({ kind: `join_${direction}` });
  }
  return options;
}

function directionDelimiterAt(row, start, end, text) {
  if (end - start !== 1) return null;
  const removed = text.slice(start, end);
  if (removed !== "[" && removed !== "]") return null;
  return directionRuns(row).some((run) => run.openOffset === start || run.closeOffset === start) ? start : null;
}

export function changedRange(oldText, newText) {
  let start = 0;
  while (start < oldText.length && start < newText.length && oldText[start] === newText[start]) start += 1;
  let oldEnd = oldText.length;
  let newEnd = newText.length;
  while (oldEnd > start && newEnd > start && oldText[oldEnd - 1] === newText[newEnd - 1]) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  // Diffing UTF-16 code units can stop between the two units of a shared
  // surrogate pair (for example, 😀 -> 😃). Expand both sides before emitting
  // the replacement so the model always receives scalar-aligned old spans and
  // complete inserted text.
  const scalarStart = (text, offset) => offset > 0 && offset < text.length &&
    /[\uD800-\uDBFF]/u.test(text[offset - 1]) && /[\uDC00-\uDFFF]/u.test(text[offset]) ? offset - 1 : offset;
  const scalarEnd = (text, offset) => offset > 0 && offset < text.length &&
    /[\uD800-\uDBFF]/u.test(text[offset - 1]) && /[\uDC00-\uDFFF]/u.test(text[offset]) ? offset + 1 : offset;
  start = Math.min(scalarStart(oldText, start), scalarStart(newText, start));
  oldEnd = scalarEnd(oldText, oldEnd);
  newEnd = scalarEnd(newText, newEnd);
  return { startOffset: start, endOffset: oldEnd, insertedText: newText.slice(start, newEnd) };
}

function targetRange(event, editor) {
  try {
    const range = event.getTargetRanges?.()[0];
    if (range) {
      const start = textAtPoint(editor, range.startContainer, range.startOffset);
      const end = textAtPoint(editor, range.endContainer, range.endOffset);
      if (start !== null && end !== null) return { startOffset: start, endOffset: end };
    }
  } catch {
    // Fall through to the live selection.
  }
  const selection = editor.ownerDocument.getSelection();
  if (!selectionInside(editor, selection)) return null;
  const start = textAtPoint(editor, selection.anchorNode, selection.anchorOffset);
  const end = textAtPoint(editor, selection.focusNode, selection.focusOffset);
  if (start === null || end === null) return null;
  return { startOffset: Math.min(start, end), endOffset: Math.max(start, end) };
}

function deletionRange(event, editor, oldText) {
  const range = targetRange(event, editor);
  if (!range) return null;
  if (range.startOffset !== range.endOffset) return range;
  if (event.inputType === "deleteContentBackward" && range.startOffset > 0) {
    const candidate = range.startOffset - 1;
    const startOffset = candidate > 0 && /[\uDC00-\uDFFF]/u.test(oldText[candidate]) && /[\uD800-\uDBFF]/u.test(oldText[candidate - 1])
      ? candidate - 1 : candidate;
    return { startOffset, endOffset: range.endOffset };
  }
  if (event.inputType === "deleteContentForward" && range.endOffset < oldText.length) {
    const candidate = range.endOffset + 1;
    const endOffset = candidate < oldText.length && /[\uD800-\uDBFF]/u.test(oldText[range.endOffset]) && /[\uDC00-\uDFFF]/u.test(oldText[candidate])
      ? candidate + 1 : candidate;
    return { startOffset: range.startOffset, endOffset };
  }
  return range;
}

/** Range handles live above the editable text, never inside its DOM or offsets. */
function mountRangeBrackets(surface, editor, row, projectedRow, visualCommand) {
  if (!projectedRow?.renderable || !projectedRow.brackets?.length ||
      typeof visualCommand !== "function") return () => undefined;
  const words = projectedRow.tokens;
  const byId = new Map(row.tokens.filter((token) => token.spoken !== false).map((token) => [token.id, token]));
  if (!words.length || words.some((word) => !byId.has(word.tokenId))) return () => undefined;
  const document = editor.ownerDocument;
  const overlay = element(document, "div", "narration-range-overlay");
  overlay.setAttribute("aria-label", "Visual range brackets");
  overlay.contentEditable = "false";
  const handles = [];
  let mounted = true;
  let pending = null;
  let dragging = null;

  function boundary(index, edge) {
    const word = words[edge === "start" ? index : index - 1];
    const token = byId.get(word?.tokenId);
    if (!token) return null;
    const offset = edge === "start" ? token.startOffset : token.endOffset;
    const point = pointAtTextOffset(editor, offset);
    const range = document.createRange();
    range.setStart(point.node, point.offset);
    range.collapse(true);
    const box = range.getBoundingClientRect();
    if (!box.height) return null;
    return { x: box.left, y: box.top, height: box.height };
  }

  function positions() {
    if (!mounted) return;
    const container = surface.getBoundingClientRect();
    // getBoundingClientRect is in viewport pixels, but absolute CSS offsets
    // inside the zoomed script are in pre-zoom layout pixels. Without this
    // conversion long rows overflow their parent and unstick the app header.
    const scale = surface.offsetWidth ? container.width / surface.offsetWidth : 1;
    for (const { bracket, edge, button } of handles) {
      const selected = pending?.slotId === bracket.slotId ? pending.range : {
        startIndex: bracket.startTokenIndex, endIndexExclusive: bracket.endTokenIndexExclusive,
      };
      const index = edge === "start" ? selected.startIndex : selected.endIndexExclusive;
      const box = boundary(index, edge);
      if (!box) { button.hidden = true; continue; }
      button.hidden = false;
      button.style.left = `${(box.x - container.left) / scale}px`;
      button.style.top = `${(box.y - container.top - 6) / scale}px`;
      button.style.height = `${(box.height + 12) / scale}px`;
      button.dataset.wordIndex = String(index);
      button.dataset.pending = String(pending?.slotId === bracket.slotId);
      button.setAttribute("aria-valuenow", String(index));
      button.setAttribute("aria-valuetext", `${edge === "start" ? "Starts" : "Ends"} at word ${edge === "start" ? index + 1 : index} of ${words.length}`);
    }
  }

  function setPending(bracket, edge, range) {
    pending = { slotId: bracket.slotId, edge, range };
    positions();
  }

  function reset() {
    pending = null;
    dragging = null;
    positions();
  }

  function commit(bracket) {
    const selection = pending?.slotId === bracket.slotId ? pending.range : null;
    reset();
    if (!selection) return;
    const proposal = proposeVisualRange(projectedRow, bracket.slotId, selection.startIndex, selection.endIndexExclusive);
    if (!proposal.ok) return;
    // A queued text edit may have arrived while the pointer was down. Refuse
    // stale gestures instead of substituting newer token identities.
    void visualCommand((latest) => {
      const actual = latest.activeDraft.blocks.find((block) => block.id === row.id);
      if (actual?.type !== "narration" || actual.text !== row.text ||
          actual.primaryVisualSequence?.version !== row.primaryVisualSequence?.version ||
          !actual.tokens.some((token) => token.id === proposal.setCommand.startTokenId) ||
          !actual.tokens.some((token) => token.id === proposal.setCommand.endTokenId)) {
        throw new Error("The narration changed; adjust this bracket again.");
      }
      return proposal.setCommand;
    }, "Adjust visual range");
  }

  function nearestBoundary(edge, x, y) {
    const min = edge === "start" ? 0 : 1;
    const max = edge === "start" ? words.length - 1 : words.length;
    let chosen = min;
    let distance = Infinity;
    for (let index = min; index <= max; index += 1) {
      const point = boundary(index, edge);
      if (!point) continue;
      const dx = x - point.x;
      const dy = y - (point.y + point.height / 2);
      const score = dx * dx + dy * dy * 4;
      if (score < distance) { distance = score; chosen = index; }
    }
    return chosen;
  }

  for (const bracket of projectedRow.brackets) {
    if (!Number.isInteger(bracket.startTokenIndex) || !Number.isInteger(bracket.endTokenIndexExclusive) ||
        bracket.startTokenIndex < 0 || bracket.endTokenIndexExclusive > words.length ||
        bracket.startTokenIndex >= bracket.endTokenIndexExclusive) continue;
    const bracketContext = { originalRange: bracket, brackets: projectedRow.brackets };
    for (const edge of ["start", "end"]) {
      const button = element(document, "button", `narration-range-handle narration-range-handle--${edge}`);
      button.type = "button";
      button.dataset.rangeSlot = bracket.slotId;
      button.dataset.rangeEdge = edge;
      button.setAttribute("role", "slider");
      button.setAttribute("aria-label", `${edge === "start" ? "Start" : "End"} bracket for visual ${projectedRow.brackets.indexOf(bracket) + 1}`);
      button.setAttribute("aria-valuemin", String(edge === "start" ? 0 : 1));
      button.setAttribute("aria-valuemax", String(edge === "start" ? words.length - 1 : words.length));
      button.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight Home End Enter Escape");
      button.addEventListener("pointerdown", (event) => {
        if (event.button !== 0 || !mounted) return;
        event.preventDefault();
        event.stopPropagation();
        button.focus();
        dragging = { pointerId: event.pointerId, bracket, edge };
        setPending(bracket, edge, {
          startIndex: bracket.startTokenIndex, endIndexExclusive: bracket.endTokenIndexExclusive,
        });
        button.setPointerCapture(event.pointerId);
      });
      button.addEventListener("pointermove", (event) => {
        if (!dragging || dragging.pointerId !== event.pointerId || dragging.bracket !== bracket) return;
        event.preventDefault();
        const index = nearestBoundary(edge, event.clientX, event.clientY);
        setPending(bracket, edge, moveVisualBracket({
          startTokenIndex: pending.range.startIndex, endTokenIndexExclusive: pending.range.endIndexExclusive,
        }, edge, index, words.length, bracketContext));
      });
      button.addEventListener("pointerup", (event) => {
        if (!dragging || dragging.pointerId !== event.pointerId || dragging.bracket !== bracket) return;
        event.preventDefault();
        if (button.hasPointerCapture(event.pointerId)) button.releasePointerCapture(event.pointerId);
        commit(bracket);
      });
      button.addEventListener("pointercancel", reset);
      button.addEventListener("lostpointercapture", () => { if (dragging?.bracket === bracket) reset(); });
      button.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault(); event.stopPropagation(); reset(); return;
        }
        if (event.key === "Enter") {
          event.preventDefault(); event.stopPropagation(); commit(bracket); return;
        }
        if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        const current = pending?.slotId === bracket.slotId ? pending.range : {
          startIndex: bracket.startTokenIndex, endIndexExclusive: bracket.endTokenIndexExclusive,
        };
        const delta = event.key === "ArrowLeft" ? -1 : event.key === "ArrowRight" ? 1 :
          event.key === "Home" ? -words.length : words.length;
        setPending(bracket, edge, stepVisualBracket({
          startTokenIndex: current.startIndex, endTokenIndexExclusive: current.endIndexExclusive,
        }, edge, delta, words.length, bracketContext));
      });
      button.addEventListener("blur", () => { if (!dragging && pending?.slotId === bracket.slotId) reset(); });
      overlay.append(button);
      handles.push({ bracket, edge, button });
    }
  }
  surface.append(overlay);
  const observer = new ResizeObserver(positions);
  observer.observe(surface);
  const mutations = new MutationObserver(positions);
  mutations.observe(editor, { childList: true, characterData: true, subtree: true });
  document.defaultView?.addEventListener("resize", positions);
  positions();
  return () => {
    mounted = false;
    observer.disconnect();
    mutations.disconnect();
    document.defaultView?.removeEventListener("resize", positions);
    overlay.remove();
  };
}

/** Saved audio pins overlay the Draft without modifying narration text. */
export function mountMusicBrackets(root, model, command) {
  const spans = model.rowAudioSpans ?? [];
  const musicSpans = spans.filter(span => (span.role ?? "music") === "music");
  if (!spans.length) return () => undefined;
  const doc = root.ownerDocument;
  const overlay = element(doc, "div", "music-bracket-overlay");
  overlay.contentEditable = "false";
  const review = element(doc, "div", "music-bracket-review");
  review.setAttribute("role", "status");
  const handles = [];
  const targets = [];
  const rows = new Map([...root.querySelectorAll(".script-row[data-row-id]")].map(row => [row.dataset.rowId, row]));
  const samePoint = (a, b) => a?.kind === b?.kind && (a?.kind === "word"
    ? a.anchor.blockId === b.anchor.blockId && a.anchor.tokenId === b.anchor.tokenId &&
      a.anchor.affinity === b.anchor.affinity && a.anchor.quotedWord === b.anchor.quotedWord
    : a?.kind === "row_edge" && a.blockId === b.blockId && a.edge === b.edge);
  for (const row of model.activeDraft.blocks) {
    const cell = rows.get(row.id)?.querySelector(".narration-cell");
    if (!cell) continue;
    const words = row.type === "narration" && row.state === "active" && !row.plainDirection
      ? row.tokens.filter(token => token.spoken !== false) : [];
    const editor = cell.querySelector("[data-narration-editor], .narration-text");
    if (row.type !== "visual_only" && !words.length) continue;
    const label = words.length ? `“${words[0].value} … ${words.at(-1).value}”`
      : `“${rows.get(row.id).querySelector(".visual-card__label")?.textContent || "Visual-only row"}”`;
    function wordBox(offset) {
      if (!editor || editor.textContent !== row.text) return null;
      const point = pointAtTextOffset(editor, offset);
      const range = doc.createRange();
      range.setStart(point.node, point.offset);
      range.collapse(true);
      const box = range.getBoundingClientRect();
      return box.height ? { x: box.left, y: box.top, height: box.height } : null;
    }
    for (const edge of ["start", "end"]) {
      targets.push({ point: { kind: "row_edge", blockId: row.id, edge }, cell,
        label: `the ${edge} of ${label}`, box: () => {
          if (words.length) return wordBox(edge === "start" ? words[0].startOffset : words.at(-1).endOffset);
          const rect = cell.getBoundingClientRect();
          return { x: edge === "start" ? rect.left + 24 : rect.right - 24, y: rect.top + 8, height: 24 };
        }, wordless: !words.length });
      // Row edge targets precede or follow the word targets in document order.
      if (edge === "start") for (const token of words) {
        for (const affinity of ["before", "after"]) {
          if (row.text.slice(token.startOffset, token.endOffset) !== token.value) continue;
          targets.push({ point: { kind: "word", anchor: { blockId: row.id, tokenId: token.id,
            quotedWord: token.value, affinity, anchorVersion: row.version } }, cell,
          label: `${affinity} “${token.value}” in ${label}`, box: () => wordBox(affinity === "before" ? token.startOffset : token.endOffset) });
        }
      }
    }
  }
  const candidates = handle => targets.filter(target => (handle.music && target.wordless) ||
    target.point.kind === "word" && target.point.anchor.affinity === (handle.endpoint === "timelineIn" ? "before" : "after") ||
    samePoint(target.point, handle.saved.point));
  function position(handle) {
    const { button, pending, saved } = handle;
    const target = pending ?? saved;
    const box = target.box();
    const frame = overlay.getBoundingClientRect();
    const scale = overlay.offsetWidth ? frame.width / overlay.offsetWidth : 1;
    if (!box || !scale) { button.hidden = true; return; }
    button.hidden = false;
    button.style.left = `${(box.x - frame.left) / scale}px`;
    // Separate the music markers vertically from the visual range brackets.
    button.style.top = `${(box.y - frame.top + box.height - 1) / scale}px`;
    button.dataset.pending = String(Boolean(pending));
    const prefix = handle.music ? "music" : "audio";
    button.dataset[prefix + "Row"] = target.point.kind === "word" ? target.point.anchor.blockId : target.point.blockId;
    button.dataset[prefix + "Token"] = target.point.kind === "word" ? target.point.anchor.tokenId : "";
    button.dataset[prefix + "Affinity"] = target.point.kind === "word" ? target.point.anchor.affinity : target.point.edge;
    button.setAttribute("aria-label", `${handle.name} ${handle.endpoint === "timelineIn" ? "starts" : "ends"} at ${target.label}`);
    button.querySelector(".music-bracket-label").textContent = button.getAttribute("aria-label");
  }
  function positions() {
    const coincident = new Map();
    for (const handle of handles) {
      position(handle);
      const { button } = handle;
      button.style.removeProperty("--music-bracket-shift");
      if (button.hidden) continue;
      const key = `${button.style.left}:${button.style.top}`;
      if (!coincident.has(key)) coincident.set(key, []);
      coincident.get(key).push(handle);
    }
    // Touching cues can share one exact anchor. Keep the anchor coordinates
    // intact and arrange only the rendered hit areas around that boundary,
    // with outgoing handles on the left and incoming handles on the right.
    for (const group of coincident.values()) {
      if (group.length < 2) continue;
      group.sort((a, b) => Number(a.endpoint === "timelineIn") - Number(b.endpoint === "timelineIn"));
      const widths = group.map(({ button }) => button.offsetWidth);
      const gap = 2;
      let left = -(widths.reduce((sum, width) => sum + width, 0) + gap * (group.length - 1)) / 2;
      group.forEach(({ button }, index) => {
        button.style.setProperty("--music-bracket-shift", `${left + widths[index] / 2}px`);
        left += widths[index] + gap;
      });
    }
  }
  function reset(handle) {
    handle.pending = null;
    handle.drag = null;
    positions();
  }
  function commit(handle) {
    const next = handle.pending;
    reset(handle);
    if (!next || samePoint(next.point, handle.saved.point)) return;
    if (handle.music) {
      void command({ kind: "move_music_cue_endpoint", cueId: handle.cueId, endpoint: handle.endpoint,
        point: next.point, expectedRevision: model.rowEditRevision ?? 0 }, "Adjust music bracket");
    } else {
      void command({ kind: "edit_saved_row_audio", cueId: handle.cueId, expectedRevision: model.rowEditRevision ?? 0,
        edit: { kind: "move_endpoint", endpoint: handle.endpoint, point: next.point } }, "Adjust " + handle.name);
    }
  }
  function nearest(handle, event) {
    let best = null, distance = Infinity;
    for (const target of candidates(handle)) {
      const cell = target.cell.getBoundingClientRect();
      if (event.clientY < cell.top || event.clientY > cell.bottom ||
          event.clientX < cell.left || event.clientX > cell.right) continue;
      const box = target.box();
      if (!box) continue;
      const score = (event.clientX - box.x) ** 2 + 4 * (event.clientY - box.y - box.height / 2) ** 2;
      if (score < distance) { best = target; distance = score; }
    }
    return best;
  }
  // Sort a copy by the same document-order targets used by the markers, not
  // by the order in which the writer happened to place the sounds.
  const pointOrder = (point, rowId) => {
    const index = targets.findIndex(target => samePoint(target.point, point));
    if (index >= 0) return index;
    const fallback = targets.findIndex(target => target.point.kind === "row_edge" &&
      target.point.blockId === rowId && target.point.edge === "start");
    return fallback >= 0 ? fallback : Infinity;
  };
  const anchorLabel = point => {
    if (point?.kind === "word") return `“${point.anchor.quotedWord}”`;
    if (point?.kind === "row_edge") return targets.find(target => samePoint(target.point, point))?.label ?? `row ${point.edge}`;
    if (point?.kind === "frame") return `frame ${point.frame}`;
    return "";
  };
  const placedAudio = spans.filter(item => item.role && item.role !== "music").sort((a, b) => {
    const startA = pointOrder(a.timing?.timelineIn ?? a.timing?.timelineOut, a.startRowId);
    const startB = pointOrder(b.timing?.timelineIn ?? b.timing?.timelineOut, b.startRowId);
    const endA = pointOrder(a.timing?.timelineOut ?? a.timing?.timelineIn, a.endRowId);
    const endB = pointOrder(b.timing?.timelineOut ?? b.timing?.timelineIn, b.endRowId);
    return startA - startB || endA - endB;
  });
  const audioNames = new Map();
  const labelCounts = new Map();
  const controls = element(doc, "div", "row-audio-controls");
  const levelControl = (span, panel) => {
    const group = element(doc, "fieldset", "row-audio-level");
    group.append(element(doc, "legend", "", "Audio level"));
    const saved = span.settings.level ?? "full";
    for (const [level, text] of [["full", "Full"], ["low", "Low"]]) {
      const label = element(doc, "label", "");
      const input = element(doc, "input", "");
      input.type = "radio"; input.name = `audio-level-${span.id}`; input.value = level;
      input.checked = saved === level;
      input.addEventListener("change", async () => {
        group.disabled = true;
        const accepted = await command({ kind: "edit_saved_row_audio", cueId: span.id,
          expectedRevision: model.rowEditRevision ?? 0, edit: { kind: "level", level } }, "Audio level " + text);
        // An accepted edit redraws this panel; a refused one shows the saved level again.
        if (accepted) return;
        group.disabled = false;
        for (const other of group.querySelectorAll("input")) other.checked = other.value === saved;
      });
      label.append(input, ` ${text}`);
      group.append(label);
    }
    panel.append(group);
  };
  const musicName = span => musicSpans.length === 1 ? "Sound" : `Sound ${musicSpans.indexOf(span) + 1}`;
  for (const span of musicSpans) {
    const panel = element(doc, "section", "row-audio-control");
    panel.dataset.audioOccurrence = span.id;
    panel.append(element(doc, "strong", "", `${musicName(span)}: ${span.source.researchSelection?.title ?? "Saved sound"}`));
    levelControl(span, panel);
    controls.append(panel);
  }
  for (const span of placedAudio) {
    const role = "Sound";
    const source = span.source.researchSelection?.title || span.source.researchClipAudio?.snapshot.video.title;
    const start = anchorLabel(span.timing?.timelineIn);
    const end = anchorLabel(span.timing?.timelineOut);
    const anchor = start && end ? `${start} to ${end}` : start || end || "an unplaced anchor";
    const base = `${source ? role + ": " + source : role} at ${anchor}`;
    const count = (labelCounts.get(base) ?? 0) + 1;
    labelCounts.set(base, count);
    const name = count === 1 ? base : `${base} (${count})`;
    audioNames.set(span.id, name);
    const panel = element(doc, "section", "row-audio-control");
    panel.dataset.audioOccurrence = span.id;
    panel.append(element(doc, "strong", "", name));
    const submitEdit = (edit, label) => command({ kind: "edit_saved_row_audio", cueId: span.id,
      expectedRevision: model.rowEditRevision ?? 0, edit }, label);
    function editForm(label, fields, makeEdit) {
      const form = element(doc, "form", "row-audio-form");
      form.setAttribute("aria-label", label);
      const inputs = fields.map(({ name, value, min, max, step }) => {
        const field = element(doc, "label", "", name + " ");
        const input = element(doc, "input", "");
        input.type = "number"; input.required = true; input.defaultValue = String(value);
        input.min = String(min); input.max = String(max); input.step = String(step);
        field.append(input); form.append(field);
        return input;
      });
      const save = element(doc, "button", "", "Save " + label);
      save.type = "submit";
      const cancel = element(doc, "button", "", "Cancel");
      cancel.type = "reset";
      form.append(save, cancel);
      form.addEventListener("submit", async event => {
        event.preventDefault();
        if (!form.reportValidity() || save.disabled) return;
        save.disabled = true;
        try { await submitEdit(makeEdit(inputs.map(input => input.valueAsNumber)), label); }
        finally { save.disabled = false; }
      });
      panel.append(form);
    }
    levelControl(span, panel);
    if ((span.role === "effects" || span.role === "dialogue") && Number.isSafeInteger(span.timing?.sourceInFrame) && Number.isSafeInteger(span.timing?.sourceOutFrame)) {
      const start = span.timing.sourceInFrame, end = span.timing.sourceOutFrame;
      editForm(role + " trim", [{ name: "Source in (frame)", value: start, min: 0, max: Number.MAX_SAFE_INTEGER, step: 1 },
        { name: "Source out (frame)", value: end, min: 1, max: Number.MAX_SAFE_INTEGER, step: 1 }],
        ([sourceInFrame, sourceOutFrame]) => ({ kind: "trim", sourceInFrame, sourceOutFrame }));
    }
    if (span.role === "ambience" && Number.isSafeInteger(span.timing?.sourceInFrame)) {
      editForm(role + " trim", [{ name: "Source in (frame)", value: span.timing.sourceInFrame, min: 0, max: Number.MAX_SAFE_INTEGER, step: 1 }],
        ([sourceInFrame]) => ({ kind: "trim", sourceInFrame }));
    }
    const remove = element(doc, "button", "", "Remove " + role);
    remove.type = "button";
    remove.addEventListener("click", async () => {
      if (remove.disabled) return;
      remove.disabled = true;
      try { await submitEdit({ kind: "delete" }, "Remove " + role); }
      finally { remove.disabled = false; }
    });
    panel.append(remove);
    controls.append(panel);
  }
  spans.forEach(span => {
    // Keep the existing Music names and selectors independent of other roles.
    const music = (span.role ?? "music") === "music";
    const name = music ? musicName(span) : audioNames.get(span.id);
    const timing = span.timing ?? (music ? { timelineIn: { kind: "row_edge", blockId: span.startRowId, edge: "start" },
      timelineOut: { kind: "row_edge", blockId: span.endRowId, edge: "end" } } : {});
    for (const endpoint of ["timelineIn", "timelineOut"]) {
      const point = timing[endpoint];
      if (!point || point.kind === "frame") continue; // no authored word/row anchor to display
      const saved = targets.find(target => samePoint(target.point, point));
      if (!saved) {
        review.append(element(doc, "p", "", `${name}: ${endpoint === "timelineIn" ? "start" : "end"} anchor needs review; the saved position is no longer current.`));
        continue;
      }
      const button = element(doc, "button", `music-bracket music-bracket--${endpoint}`, endpoint === "timelineIn" ? "⌈♪" : "♪⌋");
      button.type = "button";
      if (music) {
        button.dataset.musicCue = span.id;
        button.dataset.musicEndpoint = endpoint;
      } else {
        button.dataset.audioCue = span.id;
        button.dataset.audioEndpoint = endpoint;
      }
      button.setAttribute("aria-keyshortcuts", "ArrowLeft ArrowRight Home End Enter Escape");
      button.append(element(doc, "span", "music-bracket-label"));
      const handle = { button, saved, name, music, endpoint, cueId: span.id, pending: null, drag: null };
      handles.push(handle);
      overlay.append(button);
      button.addEventListener("pointerdown", event => {
        if (event.button !== 0) return;
        event.preventDefault(); event.stopPropagation();
        reset(handle);
        // The pointer and word boxes use viewport coordinates. Focusing a
        // handle must not scroll the document out from under the drag.
        button.focus({ preventScroll: true });
        handle.drag = { id: event.pointerId, x: event.clientX, y: event.clientY, moved: false };
        button.setPointerCapture(event.pointerId);
      });
      button.addEventListener("pointermove", event => {
        if (handle.drag?.id !== event.pointerId) return;
        if (Math.hypot(event.clientX - handle.drag.x, event.clientY - handle.drag.y) < 3 && !handle.drag.moved) return;
        handle.drag.moved = true;
        handle.pending = nearest(handle, event);
        positions();
      });
      button.addEventListener("pointerup", event => {
        if (handle.drag?.id !== event.pointerId) return;
        if (handle.drag.moved) handle.pending = nearest(handle, event);
        handle.drag = null;
        if (button.hasPointerCapture(event.pointerId)) button.releasePointerCapture(event.pointerId);
        commit(handle);
      });
      button.addEventListener("pointercancel", () => reset(handle));
      button.addEventListener("lostpointercapture", () => { if (handle.drag) reset(handle); });
      button.addEventListener("keydown", event => {
        if (!["ArrowLeft", "ArrowRight", "Home", "End", "Enter", "Escape"].includes(event.key)) return;
        event.preventDefault(); event.stopPropagation();
        if (event.key === "Escape") { reset(handle); return; }
        if (event.key === "Enter") { if (!handle.drag) commit(handle); return; }
        if (handle.drag) return;
        const list = candidates(handle);
        const index = list.indexOf(handle.pending ?? saved);
        const next = event.key === "Home" ? 0 : event.key === "End" ? list.length - 1 :
          Math.min(list.length - 1, Math.max(0, index + (event.key === "ArrowLeft" ? -1 : 1)));
        handle.pending = list[next];
        positions();
      });
      button.addEventListener("blur", () => { if (!handle.drag) reset(handle); });
    }
  });
  for (const crowd of soundCrowds(model)) {
    const note = element(doc, "p", "", soundCrowdMessage(crowd));
    note.dataset.soundCrowd = crowd.rowId;
    review.append(note);
  }
  if (review.childElementCount) root.append(review);
  if (controls.childElementCount) root.append(controls);
  root.append(overlay);
  const observer = new ResizeObserver(positions);
  observer.observe(root);
  for (const cell of new Set(targets.map(target => target.cell))) observer.observe(cell);
  const mutations = new MutationObserver(positions);
  for (const editor of root.querySelectorAll("[data-narration-editor]")) mutations.observe(editor, { childList: true, characterData: true, subtree: true });
  const cancel = () => handles.forEach(reset);
  doc.defaultView?.addEventListener("resize", positions);
  doc.defaultView?.addEventListener("blur", cancel);
  positions();
  return () => {
    observer.disconnect(); mutations.disconnect();
    doc.defaultView?.removeEventListener("resize", positions);
    doc.defaultView?.removeEventListener("blur", cancel);
    overlay.remove();
    controls.remove(); review.remove();
  };
}

/** Reselect is a local proposal only; it never changes the editable text or document. */
function mountReselectEditor(surface, editor, row, projectedRow, state, cancel, commit, preview) {
  const doc = editor.ownerDocument;
  // A queued row edit temporarily invalidates derived projection. Preserve
  // the pending review while the fresh projection is in flight; this is not
  // a user cancellation or a malformed stored range.
  if (!projectedRow) return null;
  const words = projectedRow?.tokens ?? [];
  const tokens = new Map(row.tokens.filter((token) => token.spoken !== false).map((token) => [token.id, token]));
  const bracket = projectedRow?.brackets?.find((item) => item.slotId === state.slotId);
  const valid = bracket && words.length && words.every((word) => tokens.has(word.tokenId));
  if (!valid) { queueMicrotask(cancel); return null; }

  const overlay = element(doc, "div", "narration-reselect-highlights");
  overlay.setAttribute("aria-hidden", "true");
  surface.append(overlay);
  const panel = element(doc, "div", "narration-reselect-panel");
  panel.dataset.reselectPanel = "true";
  const message = element(doc, "p", "narration-reselect-panel__message");
  message.id = `reselect-message-${row.id}`;
  message.setAttribute("role", "status");
  message.setAttribute("aria-live", "polite");
  editor.setAttribute("aria-describedby", message.id);
  editor.setAttribute("aria-keyshortcuts", "Alt+Shift+ArrowRight Alt+Shift+ArrowLeft Enter Escape");
  const controls = element(doc, "div", "narration-reselect-panel__controls");
  const swap = element(doc, "button", "narration-reselect-panel__primary", "Swap ranges");
  swap.type = "button";
  swap.dataset.reselectSwap = "true";
  const set = element(doc, "button", "narration-reselect-panel__primary", "Set range");
  set.type = "button";
  set.dataset.reselectSet = "true";
  const cancelButton = element(doc, "button", "narration-reselect-panel__cancel", "Cancel");
  cancelButton.type = "button";
  cancelButton.dataset.reselectCancel = "true";
  controls.append(swap, set, cancelButton);
  panel.append(message, controls);
  surface.parentElement.append(panel);
  let mounted = true;
  let pending = state.pending ?? null;
  let reviewing = state.review === true;
  let proposal = pending ? proposeVisualRange(projectedRow, state.slotId, pending.startIndex, pending.endIndexExclusive) : null;
  let impact = state.impact ?? "";
  let previewed = state.previewed === true;
  let availableSet = state.availableSet === true;
  let availableSwap = state.availableSwap === true;

  function display() {
    controls.hidden = !reviewing;
    cancelButton.hidden = !reviewing;
    set.hidden = !reviewing;
    swap.hidden = !reviewing || !proposal?.swapCommand;
    set.disabled = !previewed || !availableSet;
    swap.disabled = !previewed || !availableSwap;
    if (reviewing && proposal?.ok) {
      message.textContent = `${proposal.wordCount} ${proposal.wordCount === 1 ? "word" : "words"} selected · ` +
        (impact || "Checking projected On Camera and returns…");
    } else if (pending) {
      const count = pending.endIndexExclusive - pending.startIndex;
      message.textContent = `${count} ${count === 1 ? "word" : "words"} selected · Enter to review · Esc cancels`;
    } else {
      message.textContent = "Select new words · Enter to review · Esc keeps the current range";
    }
  }

  function highlight() {
    if (!mounted) return;
    const boxes = [];
    if (pending) {
      const surfaceRect = surface.getBoundingClientRect();
      const scale = surface.offsetWidth ? surfaceRect.width / surface.offsetWidth : 1;
      for (let i = pending.startIndex; i < pending.endIndexExclusive; i += 1) {
        const token = tokens.get(words[i]?.tokenId);
        if (!token) continue;
        const range = doc.createRange();
        const start = pointAtTextOffset(editor, token.startOffset);
        const end = pointAtTextOffset(editor, token.endOffset);
        range.setStart(start.node, start.offset);
        range.setEnd(end.node, end.offset);
        for (const box of range.getClientRects()) {
          if (!box.width || !box.height) continue;
          const marker = element(doc, "span", "narration-reselect-highlight");
          marker.dataset.reselectHighlight = String(i);
          marker.style.left = `${(box.left - surfaceRect.left) / scale}px`;
          marker.style.top = `${(box.top - surfaceRect.top) / scale}px`;
          marker.style.width = `${box.width / scale}px`;
          marker.style.height = `${box.height / scale}px`;
          boxes.push(marker);
        }
      }
    }
    overlay.replaceChildren(...boxes);
  }

  function selectionProposal() {
    const selection = rangeSelection(editor);
    if (!selection) return null;
    const selected = words.map((word, index) => ({ index, token: tokens.get(word.tokenId) }))
      .filter(({ token }) => token && token.endOffset > selection.start && token.startOffset < selection.end);
    if (!selected.length) return null;
    return { startIndex: selected[0].index, endIndexExclusive: selected[selected.length - 1].index + 1 };
  }

  function updateSelection() {
    if (!mounted || reviewing) return;
    const next = selectionProposal();
    // A delayed selectionchange can report the same words after Enter shows a refusal.
    if (next?.startIndex === pending?.startIndex && next?.endIndexExclusive === pending?.endIndexExclusive) return;
    pending = next;
    state.pending = pending;
    proposal = null;
    display();
    highlight();
  }

  function checkPreview() {
    if (!proposal?.ok) return;
    // Both options are checked by the real model on a private snapshot; a
    // review refusal cannot create an Undo entry or save a document.
    const choices = [
      { label: "Set range", command: proposal.setCommand },
      ...(proposal.swapCommand ? [{ label: "Swap ranges", command: proposal.swapCommand }] : []),
    ];
    void Promise.all(choices.map(async ({ label, command }) => {
      try { return { label, ok: true, message: `${label}: ${await preview(command)}` }; }
      catch (error) { return { label, ok: false, message: `${label} refused: ${error.message || "Invalid visual range."}` }; }
    })).then((descriptions) => {
      if (!mounted || !reviewing) return;
      impact = descriptions.map((entry) => entry.message).join(" ");
      state.impact = impact;
      previewed = true;
      state.previewed = true;
      availableSet = descriptions.some((entry) => entry.label === "Set range" && entry.ok);
      availableSwap = descriptions.some((entry) => entry.label === "Swap ranges" && entry.ok);
      state.availableSet = availableSet;
      state.availableSwap = availableSwap;
      display();
      (availableSwap ? swap : availableSet ? set : cancelButton).focus();
    });
  }

  function review() {
    if (reviewing) return;
    updateSelection();
    if (!pending) { message.textContent = "Select at least one spoken word, then press Enter to review."; return; }
    proposal = proposeVisualRange(projectedRow, state.slotId, pending.startIndex, pending.endIndexExclusive);
    if (!proposal.ok) { message.textContent = proposal.reason; return; }
    reviewing = true;
    state.review = true;
    previewed = false;
    state.previewed = false;
    availableSet = false;
    availableSwap = false;
    impact = "";
    display();
    highlight();
    checkPreview();
  }

  async function confirm(kind) {
    if (!reviewing || !proposal?.ok || !previewed ||
        (kind === "swap" ? !availableSwap : !availableSet)) return;
    const intent = kind === "swap" ? proposal.swapCommand : proposal.setCommand;
    if (!intent) return;
    swap.disabled = true;
    set.disabled = true;
    const accepted = await commit(intent, kind === "swap" ? "Swap visual ranges" : "Set visual range");
    if (mounted && !accepted) {
      message.textContent = "The range was refused; the original brackets and Undo history are unchanged. " +
        "Check the reason in Save status or Cancel to start again.";
      swap.disabled = false;
      set.disabled = false;
    }
  }

  function onKeydown(event) {
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); cancel(); return true;
    }
    if (reviewing) {
      if (event.target === editor) { event.preventDefault(); return true; }
      return false;
    }
    if (event.key === "Enter") {
      event.preventDefault(); event.stopPropagation(); review(); return true;
    }
    // The exact r25 six-step action is word-stepping (Option/Alt+Shift+Arrow).
    // Use model word offsets, not character or pixel guesses.
    if (event.shiftKey && event.altKey && ["ArrowRight", "ArrowLeft"].includes(event.key)) {
      event.preventDefault(); event.stopPropagation();
      const anchor = bracket.startTokenIndex;
      // The normalized proposal retains the focus on either side of the
      // opening anchor, including after a projection remount.
      const focus = pending?.startIndex === anchor ? pending.endIndexExclusive
        : pending?.endIndexExclusive === anchor ? pending.startIndex : anchor;
      const nextFocus = Math.max(0, Math.min(words.length, focus + (event.key === "ArrowRight" ? 1 : -1)));
      const anchorOffset = tokens.get(words[anchor].tokenId).startOffset;
      if (nextFocus < anchor) {
        const start = tokens.get(words[nextFocus].tokenId).startOffset;
        setSelection(editor, start, anchorOffset, true);
      } else {
        const end = nextFocus > anchor ? tokens.get(words[nextFocus - 1].tokenId).endOffset : anchorOffset;
        setSelection(editor, anchorOffset, end);
      }
      updateSelection();
      return true;
    }
    return false;
  }

  function onPointerup(event) {
    if (!reviewing && event.button === 0) queueMicrotask(() => {
      if (mounted && selectionProposal()) review();
    });
  }
  function onPanelKeydown(event) {
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancel(); }
  }
  function onGlobalKeydown(event) {
    if (event.key === "Escape" && mounted) {
      event.preventDefault(); event.stopPropagation(); cancel();
    }
  }
  doc.addEventListener("keydown", onGlobalKeydown, true);
  panel.addEventListener("keydown", onPanelKeydown);
  cancelButton.addEventListener("click", cancel);
  swap.addEventListener("click", () => { void confirm("swap"); });
  set.addEventListener("click", () => { void confirm("set"); });
  const resize = new ResizeObserver(highlight);
  resize.observe(surface);
  const observer = new MutationObserver(highlight);
  observer.observe(editor, { childList: true, characterData: true, subtree: true });
  doc.defaultView?.addEventListener("resize", highlight);
  display();
  highlight();
  // Another row may have triggered a rerender during an async preflight.
  // The previous mount discards its response; restart against the current
  // immutable snapshot rather than leaving Set/Swap disabled indefinitely.
  if (reviewing && !previewed) checkPreview();
  queueMicrotask(() => {
    if (!mounted) return;
    editor.focus();
    const start = tokens.get(words[bracket.startTokenIndex].tokenId).startOffset;
    if (pending) {
      const first = tokens.get(words[pending.startIndex].tokenId).startOffset;
      const backward = pending.endIndexExclusive === bracket.startTokenIndex;
      const last = backward ? start : tokens.get(words[pending.endIndexExclusive - 1].tokenId).endOffset;
      setSelection(editor, first, last, backward);
    } else setSelection(editor, start, start);
    highlight();
  });
  return {
    onKeydown, onPointerup, updateSelection,
    cleanup() {
      mounted = false;
      observer.disconnect();
      resize.disconnect();
      doc.defaultView?.removeEventListener("resize", highlight);
      panel.removeEventListener("keydown", onPanelKeydown);
      doc.removeEventListener("keydown", onGlobalKeydown, true);
      overlay.remove();
      panel.remove();
    },
  };
}

/** Install the writing controls for one existing narration cell. */
export function mountNarration(root, scriptDocument, command, options = {}) {
  if (!root || !root.ownerDocument || typeof command !== "function") return () => undefined;
  const row = narrationRow(scriptDocument, root);
  if (!row) return () => undefined;
  const { compositionChange, requestRender, projection, visualCommand, reselect, cancelReselect, commitReselect, previewReselect,
    attaching, finishAttach, cancelAttach, chooseFootage, chooseStill, chooseGraphic, stashWords, watchLiveText, commentWords,
    textRefused, captureAttemptedText } =
    options && typeof options === "object" ? options : {};
  const document = root.ownerDocument;
  const editor = element(document, "p", "narration-text narration-editor");
  editor.dataset.narrationEditor = "true";
  editor.contentEditable = "true";
  editor.setAttribute("role", "textbox");
  editor.setAttribute("aria-multiline", "true");
  editor.spellcheck = false;
  editor.dataset.veraSpelling = "narration";
  renderEditor(editor, row);

  const hint = element(document, "p", "narration-focus-hint", FOCUS_HINT);
  hint.hidden = true;
  hint.setAttribute("aria-live", "polite");

  const actions = element(document, "div", "narration-editor__actions");
  actions.hidden = true;
  actions.setAttribute("role", "toolbar");
  actions.setAttribute("aria-label", "Selected words");
  const visualButton = element(document, "button", "narration-editor__action", "Add visual");
  visualButton.type = "button";
  const attachButton = element(document, "button", "narration-editor__action narration-editor__attach", "Attach visual");
  attachButton.type = "button";
  attachButton.hidden = true;
  visualButton.setAttribute("aria-haspopup", "menu");
  visualButton.setAttribute("aria-expanded", "false");
  const visualMenu = element(document, "div", "narration-editor__visual-menu");
  visualMenu.hidden = true;
  visualMenu.setAttribute("role", "menu");
  visualMenu.setAttribute("aria-label", "Visual type");
  const visualChoices = ADD_VISUAL_TYPES.map(({ type, label }) => {
    const button = element(document, "button", "narration-editor__visual-choice", label);
    button.type = "button";
    button.dataset.visualType = type;
    button.setAttribute("role", "menuitem");
    visualMenu.append(button);
    return button;
  });
  if (typeof chooseFootage === "function") {
    const footage = element(document, "button", "narration-editor__visual-choice narration-editor__visual-choice--footage", "Footage…");
    footage.type = "button";
    footage.dataset.visualType = "footage";
    footage.setAttribute("role", "menuitem");
    visualMenu.append(footage);
    visualChoices.push(footage);
  }
  if (typeof chooseStill === "function") {
    const still = element(document, "button", "narration-editor__visual-choice narration-editor__visual-choice--still", "Saved Research still…");
    still.type = "button";
    still.dataset.visualType = "research-still";
    still.setAttribute("role", "menuitem");
    visualMenu.append(still);
    visualChoices.push(still);
  }
  if (typeof chooseGraphic === "function") {
    const graphic = element(document, "button", "narration-editor__visual-choice", "Graphic…");
    graphic.type = "button";
    graphic.dataset.visualType = "graphic-template";
    graphic.setAttribute("role", "menuitem");
    visualMenu.append(graphic);
    visualChoices.push(graphic);
  }
  const stageButton = element(document, "button", "narration-editor__action", "Make stage direction");
  stageButton.type = "button";
  const spokenButton = element(document, "button", "narration-editor__action", "Make spoken");
  spokenButton.type = "button";
  const actionDivider = element(document, "span", "narration-editor__divider");
  actionDivider.setAttribute("aria-hidden", "true");
  const rowButtons = [
    ["split_row", "Split into new row"],
    ["join_previous", "Join to previous row"],
    ["join_next", "Join to next row"],
  ].map(([kind, label]) => {
    const button = element(document, "button", "narration-editor__action", label);
    button.type = "button";
    button.dataset.rowSelectionAction = kind;
    return button;
  });
  const stashButton = element(document, "button", "narration-editor__action", "Stash words");
  stashButton.type = "button";
  stashButton.hidden = true;
  const commentButton = element(document, "button", "narration-editor__action", "Add comment");
  commentButton.type = "button";
  commentButton.hidden = true;
  commentButton.dataset.commentSelection = "";
  actions.append(visualButton, attachButton, commentButton, stageButton, spokenButton, actionDivider, ...rowButtons, stashButton, visualMenu);
  const surface = element(document, "div", "narration-editor__surface");
  surface.append(editor);
  root.replaceChildren(surface, actions, hint);
  const unmountBrackets = mountRangeBrackets(surface, editor, row, projection, visualCommand);
  if (reselect) {
    surface.querySelectorAll("[data-range-slot]").forEach((handle) => { handle.disabled = true; });
  }
  const reselectEditor = reselect && typeof cancelReselect === "function" && typeof commitReselect === "function"
    ? mountReselectEditor(surface, editor, row, projection, reselect, cancelReselect, commitReselect, previewReselect) : null;

  let knownText = typeof row.text === "string" ? row.text : "";
  let localRow = { ...row, tokens: Array.isArray(row.tokens) ? row.tokens.map((token) => ({ ...token })) : [] };
  let composing = false;
  let compositionText = knownText;
  let compositionRange = null;
  let liveTextBasis = watchLiveText?.(row.id, knownText);
  let savedSelection = null;
  let selectionGuard = false;
  let editingBlocked = false;
  // A refused edit blocks every command, but its words live only in this
  // editor. Typing continues in that unsaved draft instead of being swallowed.
  let refusedDraft = false;
  const textBlocked = () => editingBlocked && !refusedDraft;
  // The browser cannot cancel an IME composition, so one can begin while a paste
  // or split is pending. A refusal then waits until the composed words are final.
  let blockedComposition = false;
  let afterComposition = null;
  let pendingSplit = null;
  let mounted = true;
  const typingSession = newId();
  let typingBoundary = 0;
  let expectedCaret = null;
  let pendingEdgeSpace = null;
  let visualMenuOpen = false;

  if (watchLiveText) liveSelections.set(editor, (text) => {
    const selection = document.getSelection();
    if (!selectionInside(editor, selection)) return null;
    const anchor = textAtPoint(editor, selection.anchorNode, selection.anchorOffset);
    const focus = textAtPoint(editor, selection.focusNode, selection.focusOffset);
    if (anchor === null || focus === null) return null;
    const start = Math.min(anchor, focus);
    const end = Math.max(anchor, focus);
    const mapped = liveTextBasis?.basis === knownText && liveTextBasis.map(start, end, false);
    return mapped ? { ...mapped, backward: anchor > focus } :
      knownText === text ? { start, end, backward: anchor > focus } : null;
  });

  function currentSelection() {
    const selection = rangeSelection(editor);
    if (selection) savedSelection = snapSelection(editor, localRow, selection);
    return savedSelection;
  }

  function updateActions() {
    if (reselect) { actions.hidden = true; return; }
    const action = selectedAction(localRow, savedSelection);
    const visual = !composing && selectedSpokenWords(localRow, savedSelection);
    const rowActions = selectionRowActions(localRow, savedSelection, scriptDocument);
    if (!visual) closeVisualMenu();
    const comment = !composing && typeof commentWords === "function" && savedSelection &&
      localRow.tokens.some(token => token.endOffset > savedSelection.start && token.startOffset < savedSelection.end);
    commentButton.hidden = !comment;
    actions.hidden = !visual && !action && !comment && rowActions.length === 0;
    visualButton.hidden = !visual || Boolean(attaching);
    stashButton.hidden = !visual || Boolean(attaching) || typeof stashWords !== "function";
    attachButton.hidden = !visual || !attaching;
    stageButton.hidden = !action || action.kind !== "make_stage_direction";
    spokenButton.hidden = !action || action.kind !== "make_spoken";
    actionDivider.hidden = (!action && !visual) || rowActions.length === 0;
    rowButtons.forEach((button) => {
      const option = rowActions.find((entry) => entry.kind === button.dataset.rowSelectionAction);
      button.hidden = !option;
      button.disabled = option?.disabled === true;
      button.title = option?.disabled ? "Rows cannot be joined across a section break." : "";
      if (option?.disabled) button.setAttribute("aria-label", `${button.textContent} — unavailable across a section break`);
      else button.removeAttribute("aria-label");
    });
    if (!action) return;
    const quoted = action.text.trim().replace(/\s+/gu, " ").slice(0, 80);
    const suffix = quoted ? ` for “${quoted}”` : "";
    (action.kind === "make_spoken" ? spokenButton : stageButton).setAttribute(
      "aria-label", `${action.kind === "make_spoken" ? "Make spoken" : "Make stage direction"}${suffix}`,
    );
  }

  function closeVisualMenu(restoreFocus = false) {
    if (!visualMenuOpen) return;
    visualMenuOpen = false;
    visualMenu.hidden = true;
    visualButton.setAttribute("aria-expanded", "false");
    if (restoreFocus && !visualButton.hidden && mounted) visualButton.focus();
  }

  function openVisualMenu() {
    currentSelection();
    if (editingBlocked || composing || !selectedSpokenWords(localRow, savedSelection)) return;
    visualMenuOpen = true;
    visualMenu.hidden = false;
    visualButton.setAttribute("aria-expanded", "true");
    visualChoices[0].focus();
  }

  function performAddVisual(type) {
    if (!ADD_VISUAL_TYPES.some((entry) => entry.type === type) || editingBlocked || composing) return;
    const selection = savedSelection && { ...savedSelection };
    const before = localRow;
    if (!selectedSpokenWords(before, selection)) return;
    // Allocate identities once, but resolve token IDs from the latest document
    // after queued edits; the optimistic tokenizer deliberately has no IDs.
    const slotId = newId();
    const payloadId = newId();
    const intent = (latest) => {
      const actual = latest.activeDraft.blocks.find((item) => item.id === before.id);
      if (!actual || actual.type !== "narration" || !actual.primaryVisualSequence) {
        throw new Error("The selected row changed before the visual was added.");
      }
      const words = selectedSpokenWords(actual, selection, true);
      if (!words) throw new Error("The selected spoken words are no longer available.");
      return { kind: "add_visual_on_selection", blockId: actual.id, slotId, payloadId,
        startTokenId: words.startTokenId, endTokenId: words.endTokenId, visualType: type };
    };
    closeVisualMenu();
    actions.hidden = true;
    const pending = dispatch(intent, "Add visual", before, { structural: true });
    editingBlocked = true;
    void pending.then((accepted) => { if (!accepted) editingBlocked = false; });
  }

  function performAttachVisual() {
    if (!attaching || editingBlocked || composing) return;
    currentSelection();
    const selection = savedSelection && { ...savedSelection };
    const before = localRow;
    if (!selectedSpokenWords(before, selection)) return;
    const intent = (latest) => {
      const actual = latest.activeDraft.blocks.find((item) => item.id === before.id);
      if (actual?.type !== "narration" || !actual.unattachedVisuals?.some((item) => item.slotId === attaching.slotId)) {
        throw new Error("The waiting visual is no longer available. Start Attach again.");
      }
      const words = selectedSpokenWords(actual, selection, true);
      if (!words) throw new Error("The chosen spoken words are no longer available.");
      return { kind: "attach_visual_to_words", blockId: actual.id, slotId: attaching.slotId,
        startTokenId: words.startTokenId, endTokenId: words.endTokenId };
    };
    actions.hidden = true;
    const pending = dispatch(intent, "Attach visual", before, { structural: true });
    editingBlocked = true;
    void pending.then((accepted) => {
      if (accepted) finishAttach?.(attaching);
      else editingBlocked = false;
    });
  }

  function expectedRow(rowSnapshot) {
    return {
      id: rowSnapshot.id,
      text: rowSnapshot.text,
      plainDirection: rowSnapshot.plainDirection === true,
    };
  }

  function dispatch(payload, label, rowSnapshot, meta = {}) {
    if (editingBlocked) return Promise.resolve(false);
    let result;
    try {
      // Invoke the app command immediately at the input event. The app owns
      // serialization and the document-wide refusal/render policy.
      result = command(payload, label, { expectedRow: expectedRow(rowSnapshot), ...meta,
        // The detached Stash editor can reject a queued command before its
        // private model has these words. Opt in without changing live edits.
        ...(captureAttemptedText && localRow.id === rowSnapshot.id && localRow.text !== rowSnapshot.text
          ? { attemptedText: localRow.text } : {}),
      });
    } catch {
      blockRefusedText();
      return Promise.resolve(false);
    }
    return Promise.resolve(result).then((accepted) => {
      if (accepted === false && !meta.structural) blockRefusedText();
      return accepted === true;
    }, () => {
      if (!meta.structural) blockRefusedText();
      return false;
    });
  }

  function blockRefusedText() {
    editingBlocked = true;
    // Only while the app holds this text for copy or discard: a redraw would
    // silently drop a draft that the app does not know about.
    if (!textRefused?.()) return;
    if (blockedComposition) afterComposition = adoptRefusedDraft;
    else adoptRefusedDraft();
  }

  function adoptRefusedDraft() {
    if (!mounted) return;
    refusedDraft = true;
    // Words composed while the edit was pending are only on screen so far.
    const shown = editor.textContent ?? "";
    if (composing || shown === knownText) return;
    const edit = changedRange(knownText, shown);
    localRow = localTextEdit(localRow, edit.startOffset, edit.endOffset, edit.insertedText);
    knownText = localRow.text;
    if (knownText === shown) return;
    const focused = document.activeElement === editor;
    renderEditor(editor, localRow);
    if (focused) setCaret(editor, Math.min(edit.startOffset + edit.insertedText.length, knownText.length));
  }

  function replaceText(startOffset, endOffset, insertedText, label = "Edit narration", {
    sourceText: oldText = editor.textContent ?? "", mayRebase = true, composition = false, edgeTyping = false,
  } = {}) {
    if (startOffset < 0 || endOffset < startOffset || endOffset > oldText.length) {
      pendingEdgeSpace = null;
      return;
    }
    const priorRow = localRow;
    const pending = pendingEdgeSpace;
    pendingEdgeSpace = null;
    let trailingSeparator = 0;
    let committedSeparator = false;
    if (edgeTyping && startOffset === endOffset && oldText === priorRow.text) {
      // Keep the saved brackets tight: a space typed at an inner edge is
      // editor-only until a word can be inserted with it in one model splice.
      if (insertedText === " ") {
        const run = directionRuns(priorRow).find(({ openOffset, closeOffset }) =>
          startOffset === openOffset + 1 || startOffset === closeOffset);
        if (run) {
          pendingEdgeSpace = { text: oldText, offset: startOffset, opening: startOffset === run.openOffset + 1 };
          if (editor.textContent !== oldText) renderEditor(editor, priorRow);
          expectedCaret = startOffset;
          setCaret(editor, startOffset);
          savedSelection = null;
          updateActions();
          return;
        }
      } else if (pending?.text === oldText && pending.offset === startOffset && /\S/u.test(insertedText)) {
        insertedText = pending.opening ? insertedText + " " : " " + insertedText;
        // At the opening bracket, subsequent letters belong BEFORE the space.
        trailingSeparator = pending.opening ? 1 : 0;
        committedSeparator = true;
        typingBoundary += 1;
      }
    }
    const delimiterOffset = directionDelimiterAt(priorRow, startOffset, endOffset, oldText);
    if (delimiterOffset !== null && insertedText === "") {
      typingBoundary += 1;
      const run = directionRuns(priorRow).find(({ openOffset, closeOffset }) =>
        openOffset === delimiterOffset || closeOffset === delimiterOffset);
      if (!run) return;
      // The model's delimiter command removes only the paired brackets; the
      // words between them remain ordinary narration in the optimistic view.
      localRow = localSpokenEdit(priorRow, run);
      knownText = localRow.text;
      renderEditor(editor, localRow);
      setCaret(editor, startOffset <= run.openOffset ? startOffset : Math.max(0, startOffset - 2));
      savedSelection = null;
      updateActions();
      return dispatch({ kind: "delete_direction_delimiter", blockId: priorRow.id, offset: delimiterOffset }, "Remove stage direction", priorRow);
    }
    const nextText = oldText.slice(0, startOffset) + insertedText + oldText.slice(endOffset);
    if (nextText === oldText) return;
    localRow = localTextEdit(priorRow, startOffset, endOffset, insertedText);
    // Match the model's direction-edge whitespace normalization and blank-row
    // canonicalization before the next input is diffed against this draft.
    if (localRow.text === priorRow.text) {
      knownText = priorRow.text;
      renderEditor(editor, priorRow);
      const noOpEdit = normalizedTextEdit(priorRow, startOffset, endOffset, insertedText);
      setCaret(editor, Math.min(noOpEdit.startOffset + noOpEdit.insertedText.length, priorRow.text.length));
      savedSelection = null;
      updateActions();
      return;
    }
    knownText = localRow.text;
    renderEditor(editor, localRow);
    const localEdit = normalizedTextEdit(priorRow, startOffset, endOffset, insertedText);
    expectedCaret = Math.min(localEdit.startOffset + localEdit.insertedText.length - trailingSeparator, localRow.text.length);
    setCaret(editor, expectedCaret);
    savedSelection = null;
    updateActions();
    const draft = localRow;
    const liveText = watchLiveText && {
      mayRebase, composition,
      edit: localEdit,
      basis: () => liveTextBasis?.basis === priorRow.text ? liveTextBasis : null,
      accepted(row, caret) {
        if (!mounted) return;
        const accepted = row.type === "narration" ? row : { ...row, type: "narration", text: "", tokens: [] };
        liveTextBasis?.close();
        liveTextBasis = watchLiveText(row.id, accepted.text);
        if (composing || localRow !== draft) return;
        const redraw = knownText !== accepted.text;
        localRow = accepted;
        knownText = accepted.text;
        if (redraw) renderEditor(editor, accepted);
        const nextCaret = caret - trailingSeparator;
        if (pendingEdgeSpace && (redraw || nextCaret !== pendingEdgeSpace.offset)) pendingEdgeSpace = null;
        if (document.activeElement === editor && (redraw || nextCaret !== expectedCaret)) {
          expectedCaret = nextCaret;
          setCaret(editor, nextCaret);
        }
      },
    };
    const result = dispatch({
      kind: "edit_narration_text", rowId: priorRow.id, startOffset, endOffset, insertedText, editId: newId(),
    }, nextText === "" ? "Cleared narration" : label, priorRow,
    { ...(liveText && { liveText }), ...(label === "Edit narration" && { typingSession, typingBoundary }) });
    // The combined separator and first character are one independent Undo.
    if (committedSeparator) typingBoundary += 1;
    return result;
  }

  function fallbackInput(event) {
    if (composing || textBlocked()) return;
    const nextText = editor.textContent ?? "";
    if (nextText === knownText) return;
    const oldText = knownText;
    const caret = targetRange({}, editor);
    const inserted = event.data;
    if (watchLiveText && event.inputType === "insertText" && caret && typeof inserted === "string" &&
        caret.startOffset === caret.endOffset && caret.startOffset >= inserted.length) {
      const at = caret.startOffset - inserted.length;
      if (nextText === oldText.slice(0, at) + inserted + oldText.slice(at)) {
        replaceText(at, at, inserted, "Edit narration", { sourceText: oldText, edgeTyping: true });
        return;
      }
    }
    const edit = changedRange(oldText, nextText);
    replaceText(edit.startOffset, edit.endOffset, edit.insertedText, "Edit narration", {
      sourceText: oldText, mayRebase: false, edgeTyping: event.inputType === "insertText",
    });
  }

  function paragraphBreakOffset(row, offset) {
    return row.tokens.find((token) => token.startOffset < offset && offset < token.endOffset)?.startOffset ?? offset;
  }

  function paragraphBreak(range) {
    if (!range || textBlocked()) return;
    let { startOffset, endOffset } = range;
    if (startOffset === endOffset) {
      startOffset = endOffset = paragraphBreakOffset(localRow, startOffset);
      // At the first character Return only offers the Tab hint (S03 D114).
      if (startOffset === 0) return;
    }
    void replaceText(startOffset, endOffset, "\n", "New paragraph");
  }

  function pastePlainText(text) {
    if (textBlocked() || composing || !text) return;
    const range = targetRange({}, editor);
    if (!range) return;
    const blocks = pasteParagraphBlocks(text);
    const insertedText = blocks.join("\n\n");
    const priorRow = localRow;
    const nextRow = localTextEdit(priorRow, range.startOffset, range.endOffset, insertedText);
    if (nextRow.text === priorRow.text && blocks.length === 1) return;
    localRow = nextRow;
    knownText = nextRow.text;
    renderEditor(editor, localRow);
    setCaret(editor, Math.min(range.startOffset + insertedText.length, localRow.text.length));
    savedSelection = null;
    updateActions();
    // A structural paste may replace this editor with several rows. Prevent
    // further local typing until the model has accepted and rendered it;
    // refusals retain this visible draft for explicit discard.
    void dispatch({ kind: "paste_plain_text", rowId: priorRow.id,
      startOffset: range.startOffset, endOffset: range.endOffset, blocks },
    "Paste text", priorRow, { paste: true });
    editingBlocked = true;
  }

  function splitIntent(before, newRowId, offset) {
    // Resolve token identity *after* queued typing has been accepted. The
    // optimistic tokenizer does not own IDs and must not invent them.
    return (currentDocument) => {
      const blocks = currentDocument.activeDraft.blocks;
      const actual = blocks.find((block) => block.id === before.id);
      if (!actual || actual.type !== "narration") throw new Error("The row changed before the split.");
      const index = actual.tokens.findIndex((token) => token.endOffset > offset);
      const boundary = index < 0 ? actual.tokens.length : index;
      if (boundary === 0 || boundary === actual.tokens.length) {
        const atStart = boundary === 0;
        const gap = rowGaps(blocks).find((item) => atStart
          ? item.beforeRowId === before.id : item.afterRowId === before.id);
        if (!gap) throw new Error("The insertion gap changed before the split.");
        return { kind: "create_row", row: createBlankNarrationRow({ id: newRowId }), destination: gap };
      }
      return { kind: "split_row", rowId: before.id, newRowId, at: { beforeTokenId: actual.tokens[boundary].id } };
    };
  }

  function splitAtCaret(offset) {
    if (editingBlocked) return;
    const before = localRow;
    const newRowId = newId();
    const handoff = { original: before, originalOffset: offset, target: null, offset: 0,
      failure: null, typingSession: newId(), inputs: [] };
    pendingSplit = handoff;
    const pending = dispatch(splitIntent(before, newRowId, offset), "Split row", before, {
      structural: true, splitCaret: offset, focusAfter: { rowId: newRowId, offset: 0 },
      onSplitApplied: (latest, focus) => acceptSplitFocus(handoff, latest, focus),
      onSplitRefused: (error) => { handoff.failure = error.message || "Split row was refused."; },
    });
    editingBlocked = true;
    void pending.then((accepted) => {
      if (!accepted && pendingSplit === handoff) {
        // An earlier edit was refused, so the inputs typed after Tab never ran.
        if (textRefused?.()) {
          showRefusedSplitDraft(handoff, { draft: handoff.original, offset: handoff.originalOffset }, [handoff.originalOffset]);
          return;
        }
        pendingSplit = null;
        editingBlocked = false;
      }
    });
  }

  function acceptSplitFocus(handoff, latest, focus) {
    const target = latest.activeDraft.blocks.find((block) => block.id === focus?.rowId);
    handoff.target = target?.type === "narration" ? target
      : target?.type === "visual_only" && target.clearedNarration ? { ...target, type: "narration", text: "", tokens: [] } : null;
    handoff.offset = Math.min(focus?.offset ?? 0, handoff.target?.text.length ?? 0);
  }

  // The old DOM remains mounted while the command queue is busy. Queue the
  // input now, not in a later render callback (which could overtake Undo or
  // another edit). Resolve its caret and row from the preceding model result.
  function splitTextEdit(before, offset, input) {
    let start = offset, end = offset;
    let text = input.text ?? "";
    if (input.kind === "backspace") {
      if (!offset) return null;
      start -= Array.from(before.text.slice(0, offset)).at(-1).length;
    } else if (input.kind === "delete") {
      if (offset === before.text.length) return null;
      end += Array.from(before.text.slice(offset))[0].length;
    } else if (input.kind === "paragraph") {
      start = end = paragraphBreakOffset(before, offset);
      if (!start) return null;
      text = "\n";
    } else if (input.kind === "paste") {
      text = pasteParagraphBlocks(text).join("\n\n");
    }
    const delimiter = directionDelimiterAt(before, start, end, before.text);
    if (delimiter !== null && text === "") {
      const run = directionRuns(before).find(({ openOffset, closeOffset }) => openOffset === delimiter || closeOffset === delimiter);
      if (!run) return null;
      return { command: { kind: "delete_direction_delimiter", blockId: before.id, offset: delimiter },
        label: "Remove stage direction", draft: localSpokenEdit(before, run),
        offset: start <= run.openOffset ? start : Math.max(0, start - 2) };
    }
    const draft = localTextEdit(before, start, end, text);
    if (draft.text === before.text) return null;
    const normalized = normalizedTextEdit(before, start, end, text);
    return { command: { kind: "edit_narration_text", rowId: before.id, startOffset: start, endOffset: end,
      insertedText: text, editId: newId() }, draft,
      label: input.kind === "paragraph" ? "New paragraph"
        : before.text.slice(0, start) + text + before.text.slice(end) === "" ? "Cleared narration" : "Edit narration",
      offset: Math.min(normalized.startOffset + normalized.insertedText.length, draft.text.length) };
  }

  function showRefusedSplitDraft(handoff, edit, splits = []) {
    // Keep the rejected draft copyable, including typing already queued
    // behind this failed edit, just as the ordinary optimistic editor does.
    if (!mounted) return;
    if (blockedComposition) {
      afterComposition = () => showRefusedSplitDraft(handoff, edit, splits);
      return;
    }
    let draft = edit.draft, caret = edit.offset;
    // Offsets of the Tabs that made no row. Backspace there takes back the Tab,
    // never the letter before it.
    const tabs = [...splits];
    for (const later of handoff.inputs) {
      if (later.kind === "split") { tabs.push(caret); continue; }
      if (later.kind === "backspace" && tabs.at(-1) === caret) { tabs.pop(); continue; }
      const next = splitTextEdit(draft, caret, later);
      if (next) { draft = next.draft; caret = next.offset; }
    }
    pendingSplit = null;
    editingBlocked = true;
    refusedDraft = true;
    localRow = draft;
    knownText = draft.text;
    // The writer may already be typing in another row.
    const focused = document.activeElement === editor;
    renderEditor(editor, draft);
    if (focused) setCaret(editor, caret);
  }

  function queueSplitInput(input) {
    const handoff = pendingSplit;
    if (!handoff) return;
    const boundary = typingBoundary;
    handoff.inputs.push(input);
    void command(null, "Continue after split", { structural: true, prepareSplitInput() {
      handoff.inputs.splice(handoff.inputs.indexOf(input), 1);
      if (handoff.failure) {
        // No destination was created. Never apply a queued key to the old
        // row, but retain entered text for copy/discard if the split failed.
        const before = handoff.target ?? handoff.original;
        const offset = handoff.target ? handoff.offset : handoff.originalOffset;
        const edit = ["text", "paste"].includes(input.kind) ? splitTextEdit(before, offset, input) : null;
        if (!edit) throw new Error(handoff.failure);
        return { command: () => { throw new Error(handoff.failure); }, label: edit.label,
          options: { expectedRow: expectedRow(before),
            onSplitRefused: () => showRefusedSplitDraft(handoff, edit, handoff.target ? [] : [offset]) } };
      }
      const before = handoff.target;
      if (!before) return null;
      const offset = handoff.offset;
      const options = { expectedRow: expectedRow(before),
        onSplitApplied: (latest, focus) => acceptSplitFocus(handoff, latest, focus) };
      if (input.kind === "backspace" && offset === 0) {
        return { command: { kind: "join_rows", rowId: before.id, direction: "previous", words: null },
          label: "Join rows", options: { ...options, structural: true, focusPrevious: true } };
      }
      if (input.kind === "split") {
        const newRowId = newId();
        return { command: splitIntent(before, newRowId, offset), label: "Split row",
          options: { ...options, structural: true, splitCaret: offset, focusAfter: { rowId: newRowId, offset: 0 },
            onSplitRefused: (error) => { handoff.failure = error.message || "Split row was refused."; } } };
      }
      const edit = splitTextEdit(before, offset, input);
      if (!edit) return null;
      if (input.kind === "paste") {
        return { command: { kind: "paste_plain_text", rowId: before.id, startOffset: offset, endOffset: offset,
          blocks: pasteParagraphBlocks(input.text) }, label: "Paste text",
          options: { ...options, paste: true, onSplitRefused: () => showRefusedSplitDraft(handoff, edit) } };
      }
      return { command: edit.command, label: edit.label, options: { ...options,
        focusAfter: { rowId: before.id, offset: edit.offset },
        ...(edit.command.kind === "edit_narration_text" && input.kind !== "paragraph"
          ? { typingSession: handoff.typingSession, typingBoundary: boundary } : {}),
        onSplitRefused: () => showRefusedSplitDraft(handoff, edit) } };
    } });
  }

  function joinPrevious() {
    if (editingBlocked) return;
    const before = localRow;
    // A neighbouring section is a hard boundary. Let the model give the
    // exact refusal, without changing the optimistic editor's text.
    void dispatch({ kind: "join_rows", rowId: before.id, direction: "previous", words: null },
      "Join rows", before, { structural: true, focusPrevious: true });
  }

  function onStructuralKey(event) {
    if (reselect) {
      if (reselectEditor?.onKeydown(event)) return;
      if (!reselectEditor && event.key === "Escape") cancelReselect?.();
      event.preventDefault(); return;
    }
    if (["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(event.key)) {
      typingBoundary += 1;
      if (!composing && !event.isComposing) pendingEdgeSpace = null;
    }
    if (!composing && !event.isComposing &&
        (((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "z") ||
         ["Escape", "Enter", "Tab", "Backspace", "Delete"].includes(event.key))) pendingEdgeSpace = null;
    if (event.key === "Escape") return leaveText(event);
    if (pendingSplit && !composing && !event.isComposing && !event.altKey && !event.metaKey && !event.ctrlKey) {
      const kind = event.key === "Backspace" ? "backspace" : event.key === "Delete" ? "delete"
        : event.key === "Enter" ? "paragraph" : event.key === "Tab" && !event.shiftKey ? "split" : null;
      if (kind) { event.preventDefault(); queueSplitInput({ kind }); }
      return;
    }
    // A refused draft cannot split, but the words typed after Tab still belong to it.
    if (refusedDraft && event.key === "Tab" && !event.shiftKey && !event.isComposing &&
        !event.altKey && !event.metaKey && !event.ctrlKey) { event.preventDefault(); return; }
    if (editingBlocked || composing || event.isComposing || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === "Enter") {
      event.preventDefault();
      paragraphBreak(targetRange(event, editor));
    } else if (event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      const range = targetRange(event, editor);
      if (range) splitAtCaret(range.endOffset);
    } else if (event.key === "Backspace") {
      const range = targetRange(event, editor);
      if (range?.startOffset === 0 && range.endOffset === 0) {
        event.preventDefault();
        joinPrevious();
      }
    }
  }

  function onBeforeInput(event) {
    if (reselect) { event.preventDefault(); return; }
    if (pendingSplit) {
      event.preventDefault();
      if (composing || event.isComposing) return;
      const type = event.inputType;
      if (type === "insertText" || type === "insertReplacementText") {
        let text = event.data;
        if (text == null && type === "insertReplacementText") {
          try { text = event.dataTransfer?.getData?.("text/plain"); } catch { return; }
        }
        if (typeof text === "string" && text) queueSplitInput({ kind: "text", text });
      } else if (type === "insertFromPaste") {
        const text = event.dataTransfer?.getData?.("text/plain");
        if (typeof text === "string" && text) queueSplitInput({ kind: "paste", text });
      } else if (type === "deleteContentBackward") queueSplitInput({ kind: "backspace" });
      else if (type === "deleteContentForward") queueSplitInput({ kind: "delete" });
      else if (type === "insertParagraph" || type === "insertLineBreak") queueSplitInput({ kind: "paragraph" });
      return;
    }
    const type = event.inputType || "";
    if (textBlocked() || refusedDraft && type.startsWith("history")) {
      event.preventDefault();
      return;
    }
    if (composing || event.isComposing) return;
    if (type !== "insertText") pendingEdgeSpace = null;
    if (type === "insertLineBreak" || type === "insertParagraph") {
      event.preventDefault();
      paragraphBreak(targetRange(event, editor));
      return;
    }
    if (type === "insertFromPaste" || type === "insertFromDrop") {
      event.preventDefault();
      if (type === "insertFromPaste") {
        const plain = event.dataTransfer?.getData?.("text/plain");
        if (typeof plain === "string" && plain) pastePlainText(plain);
      }
      return;
    }
    const insertion = type === "insertText" || type === "insertReplacementText";
    const deletion = type.startsWith("delete");
    if (!insertion && !deletion) return;
    const oldText = editor.textContent ?? "";
    const range = deletion ? deletionRange(event, editor, oldText) : targetRange(event, editor);
    if (!range) return;
    let insertedText = "";
    if (insertion) {
      insertedText = event.data;
      if (insertedText === null || insertedText === undefined) {
        if (type !== "insertReplacementText") return;
        try {
          const transferred = event.dataTransfer?.getData?.("text/plain");
          if (typeof transferred !== "string" || !transferred) return;
          insertedText = transferred;
        } catch {
          return;
        }
      }
    }
    event.preventDefault();
    replaceText(range.startOffset, range.endOffset, insertedText, "Edit narration", { edgeTyping: type === "insertText" });
  }

  function onCompositionStart() {
    if (textBlocked()) { blockedComposition = true; return; }
    typingBoundary += 1;
    composing = true;
    compositionText = knownText;
    compositionRange = targetRange({}, editor);
    if (typeof compositionChange === "function") compositionChange(row.id, true);
  }

  function finishBlockedComposition() {
    blockedComposition = false;
    if (pendingSplit) {
      // Like every other key after Tab, the composed words go to the new row.
      const { insertedText: text } = changedRange(knownText, editor.textContent ?? "");
      // Leaving the row also ends a composition; do not pull the caret back.
      const focused = document.activeElement === editor;
      renderEditor(editor, localRow);
      if (focused) setCaret(editor, Math.min(pendingSplit.originalOffset, localRow.text.length));
      if (text) queueSplitInput({ kind: "text", text });
    }
    const settle = afterComposition;
    afterComposition = null;
    settle?.();
    if (!pendingSplit) fallbackInput({});
  }

  function onCompositionEnd() {
    if (blockedComposition) { finishBlockedComposition(); return; }
    const wasComposing = composing;
    composing = false;
    if (textBlocked()) {
      if (wasComposing && typeof compositionChange === "function") compositionChange(row.id, false);
      return;
    }
    const nextText = editor.textContent ?? "";
    if (nextText !== compositionText) {
      // The composition starts on the browser's selection. Retain that
      // exact range even when the same characters occur beside it.
      const prefix = compositionRange && compositionText.slice(0, compositionRange.startOffset);
      const suffix = compositionRange && compositionText.slice(compositionRange.endOffset);
      const exact = compositionRange && nextText.length >= prefix.length + suffix.length &&
        nextText.startsWith(prefix) && nextText.endsWith(suffix);
      const edit = exact ? { ...compositionRange, insertedText: nextText.slice(prefix.length, nextText.length - suffix.length) } :
        changedRange(compositionText, nextText);
      knownText = compositionText;
      replaceText(edit.startOffset, edit.endOffset, edit.insertedText, "Edit narration", {
        sourceText: compositionText, mayRebase: Boolean(exact), composition: true, edgeTyping: Boolean(exact),
      });
    }
    typingBoundary += 1;
    if (wasComposing && typeof compositionChange === "function") compositionChange(row.id, false);
  }

  function onPaste(event) {
    pendingEdgeSpace = null;
    event.preventDefault();
    if (reselect) return;
    const plain = event.clipboardData?.getData("text/plain");
    if (typeof plain === "string") {
      if (pendingSplit && plain && !composing) queueSplitInput({ kind: "paste", text: plain });
      else pastePlainText(plain);
    }
  }

  function performAction(action) {
    if (!action || editingBlocked) return;
    const priorRow = localRow;
    localRow = localStageEdit(priorRow, action);
    knownText = localRow.text;
    renderEditor(editor, localRow);
    if (action.kind === "make_stage_direction") {
      const existingPair = priorRow.text[action.startOffset] === "[" && priorRow.text[action.endOffset - 1] === "]";
      setSelection(editor, action.startOffset + 1, existingPair ? action.endOffset - 1 : action.endOffset + 1);
    }
    else if (action.kind === "make_spoken") {
      const removedPair = directionRuns(priorRow).some(({ openOffset, closeOffset }) =>
        openOffset === action.startOffset && closeOffset + 1 === action.endOffset);
      setSelection(editor, action.startOffset, removedPair ? Math.max(action.startOffset, action.endOffset - 2) : action.endOffset);
    }
    const payload = { kind: action.kind, blockId: priorRow.id, startOffset: action.startOffset, endOffset: action.endOffset };
    void dispatch(payload, action.kind === "make_spoken" ? "Make spoken" : "Make stage direction", priorRow);
    actions.hidden = true;
  }

  function performRowSelection(kind) {
    if (editingBlocked || composing || !savedSelection) return;
    const selection = { ...savedSelection };
    const options = selectionRowActions(localRow, selection, scriptDocument);
    if (!options.some((option) => option.kind === kind && !option.disabled)) return;
    const before = localRow;
    const newRowId = newId();
    const index = scriptDocument.activeDraft.blocks.findIndex((block) => block.id === before.id);
    const neighbour = scriptDocument.activeDraft.blocks[index + (kind === "join_previous" ? -1 : 1)];
    const focusAfter = kind === "split_row" ? { rowId: newRowId, offset: 0 }
      : { rowId: neighbour.id, offset: kind === "join_previous" ? neighbour.text.length : 0 };
    // Use the committed model's IDs, never IDs from the optimistic tokenizer.
    // Resolution runs in app.js after earlier queued typing has committed.
    const intent = (latest) => {
      const actual = latest.activeDraft.blocks.find((block) => block.id === before.id);
      if (!actual || actual.type !== "narration") throw new Error("The selected row changed.");
      const current = selectionWords(actual, selection);
      const allowed = selectionRowActions(actual, selection, latest);
      if (!current || !allowed.some((option) => option.kind === kind && !option.disabled)) {
        throw new Error("The selection is no longer available.");
      }
      const words = { startTokenId: actual.tokens[current.from].id, endTokenId: actual.tokens[current.to - 1].id };
      return kind === "split_row" ? { kind, rowId: before.id, newRowId, at: words }
        : { kind: "join_rows", rowId: before.id, direction: kind === "join_previous" ? "previous" : "next", words };
    };
    const label = kind === "split_row" ? "Split selection" : "Join selected words";
    void dispatch(intent, label, before, { structural: true, focusAfter }).then((accepted) => {
      if (!accepted) editingBlocked = false;
    });
    editingBlocked = true;
    actions.hidden = true;
  }

  function preserveActionSelection(event) {
    event.preventDefault();
    currentSelection();
  }

  function onVisualMenuKey(event) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      closeVisualMenu(true);
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const index = visualChoices.indexOf(document.activeElement);
      const next = event.key === "Home" ? 0 : event.key === "End" ? visualChoices.length - 1 :
        (index + (event.key === "ArrowUp" ? -1 : 1) + visualChoices.length) % visualChoices.length;
      visualChoices[next].focus();
    }
  }

  function dismissVisualMenu(event) {
    if (visualMenuOpen && !actions.contains(event.target)) closeVisualMenu();
  }

  function onVisualMenuFocusOut() {
    queueMicrotask(() => {
      if (mounted && visualMenuOpen && !actions.contains(document.activeElement)) closeVisualMenu();
    });
  }

  function activateAction() {
    const action = selectedAction(localRow, savedSelection);
    performAction(action);
  }

  function leaveText(event) {
    if (event.key !== "Escape" || composing) return;
    event.preventDefault();
    event.stopPropagation();
    if (attaching) { cancelAttach?.(); return; }
    editor.blur();
    hint.hidden = true;
    const rowElement = root.closest("[data-row-id]");
    const card = rowElement?.querySelector(".visual-card");
    if (card) {
      if (!card.hasAttribute("tabindex")) card.tabIndex = 0;
      card.focus();
    } else {
      root.tabIndex = -1;
      root.focus();
    }
  }

  function onFocus() {
    hint.hidden = false;
  }

  let spellingHold = 0;
  function onBlur() {
    pendingEdgeSpace = null;
    hint.hidden = true;
    const rowElement = root.closest("[data-row-id]");
    const requestIfExternal = () => {
      if (!mounted || spellingHold || rowElement?.contains(document.activeElement)) return;
      savedSelection = null;
      updateActions();
      if (typeof requestRender === "function") requestRender();
    };
    // Let Escape/card and toolbar focus transitions settle before deciding
    // whether the row is really leaving the editor.
    queueMicrotask(requestIfExternal);
  }

  function onSelectionChange() {
    if (reselect) { reselectEditor?.updateSelection(); actions.hidden = true; return; }
    if (composing || selectionGuard) return;
    if (pendingEdgeSpace) {
      const caret = targetRange({}, editor);
      if (caret?.startOffset !== pendingEdgeSpace.offset || caret.endOffset !== pendingEdgeSpace.offset) pendingEdgeSpace = null;
    }
    if (!selectionInside(editor, document.getSelection())) return;
    const selection = rangeSelection(editor);
    if (!selection) {
      const focusInEditor = document.activeElement === editor || editor.contains(document.activeElement);
      if (focusInEditor) savedSelection = null;
      updateActions();
      return;
    }
    if (expectedCaret !== null && (selection.startOffset !== expectedCaret || selection.endOffset !== expectedCaret)) {
      typingBoundary += 1;
    }
    expectedCaret = selection.endOffset;
    selectionGuard = true;
    try { savedSelection = snapSelection(editor, localRow, selection); }
    finally { selectionGuard = false; }
    updateActions();
  }

  function onTypingPointer() {
    typingBoundary += 1;
  }

  function prepareSpelling(event) {
    const hit = event.detail?.hit;
    if (hit?.field !== editor || event.detail.adapter) return;
    const valid = () => mounted && editor.isConnected && editor.isContentEditable &&
      !editingBlocked && !refusedDraft && !reselect && !pendingSplit && !composing &&
      editor.textContent === hit.text && localRow.text === hit.text && knownText === hit.text;
    if (!valid()) return;
    spellingHold++;
    event.detail.adapter = { valid, release() {
      spellingHold--;
      if (!spellingHold && document.activeElement !== editor) onBlur();
    }, replace(edit) {
      if (!valid()) return false;
      typingBoundary++;
      // A spelling correction is deliberately not grouped with adjacent typing.
      void replaceText(edit.start, edit.end, edit.text, "Correct spelling", { sourceText: hit.text, mayRebase: false });
      typingBoundary++;
      return true;
    } };
  }
  editor.addEventListener("vera-spelling-prepare", prepareSpelling);
  editor.addEventListener("beforeinput", onBeforeInput);
  editor.addEventListener("input", fallbackInput);
  editor.addEventListener("compositionstart", onCompositionStart);
  editor.addEventListener("compositionend", onCompositionEnd);
  editor.addEventListener("keydown", onStructuralKey);
  editor.addEventListener("pointerdown", onTypingPointer);
  if (reselectEditor) editor.addEventListener("pointerup", reselectEditor.onPointerup);
  editor.addEventListener("focus", onFocus);
  editor.addEventListener("blur", onBlur);
  editor.addEventListener("paste", onPaste);
  const onStashWords = () => {
    if (editingBlocked || composing || !selectedSpokenWords(localRow, savedSelection)) return;
    stashWords?.(localRow.id, { ...savedSelection }, localRow.text);
  };
  commentButton.addEventListener("mousedown", preserveActionSelection);
  commentButton.addEventListener("click", () => {
    if (composing || editingBlocked) return;
    const selection = currentSelection();
    if (selection) commentWords?.(localRow.id, localRow.text, { ...selection });
  });
  stashButton.addEventListener("mousedown", preserveActionSelection);
  stashButton.addEventListener("click", onStashWords);
  stageButton.addEventListener("mousedown", preserveActionSelection);
  spokenButton.addEventListener("mousedown", preserveActionSelection);
  visualButton.addEventListener("mousedown", preserveActionSelection);
  attachButton.addEventListener("mousedown", preserveActionSelection);
  visualButton.addEventListener("click", openVisualMenu);
  attachButton.addEventListener("click", performAttachVisual);
  visualMenu.addEventListener("keydown", onVisualMenuKey);
  actions.addEventListener("focusout", onVisualMenuFocusOut);
  document.addEventListener("pointerdown", dismissVisualMenu, true);
  const visualListeners = visualChoices.map((button) => {
    const onClick = () => {
      if (!["footage", "research-still", "graphic-template"].includes(button.dataset.visualType)) {
        performAddVisual(button.dataset.visualType); return;
      }
      const selection = savedSelection && { ...savedSelection };
      if (!selectedSpokenWords(localRow, selection)) return;
      closeVisualMenu();
      actions.hidden = true;
      if (button.dataset.visualType === "graphic-template") {
        chooseGraphic?.({ rowId: localRow.id, text: localRow.text, selection, from: editor });
      } else if (button.dataset.visualType === "research-still") {
        chooseStill?.({ rowId: localRow.id, text: localRow.text, selection, from: editor });
      } else {
        chooseFootage?.({ rowId: localRow.id, text: localRow.text, selection,
          seed: localRow.text.slice(selection.start, selection.end), from: editor });
      }
    };
    button.addEventListener("mousedown", preserveActionSelection);
    button.addEventListener("click", onClick);
    return { button, onClick };
  });
  stageButton.addEventListener("click", activateAction);
  spokenButton.addEventListener("click", activateAction);
  const rowActionListeners = rowButtons.map((button) => {
    const onClick = () => performRowSelection(button.dataset.rowSelectionAction);
    button.addEventListener("mousedown", preserveActionSelection);
    button.addEventListener("click", onClick);
    return { button, onClick };
  });
  document.addEventListener("selectionchange", onSelectionChange);

  return () => {
    mounted = false;
    liveSelections.delete(editor);
    liveTextBasis?.close();
    unmountBrackets();
    if (reselectEditor) {
      editor.removeEventListener("pointerup", reselectEditor.onPointerup);
      reselectEditor.cleanup();
    }
    closeVisualMenu();
    editor.removeEventListener("vera-spelling-prepare", prepareSpelling);
    editor.removeEventListener("beforeinput", onBeforeInput);
    editor.removeEventListener("input", fallbackInput);
    editor.removeEventListener("compositionstart", onCompositionStart);
    editor.removeEventListener("compositionend", onCompositionEnd);
    editor.removeEventListener("keydown", onStructuralKey);
    editor.removeEventListener("pointerdown", onTypingPointer);
    editor.removeEventListener("focus", onFocus);
    editor.removeEventListener("blur", onBlur);
    editor.removeEventListener("paste", onPaste);
    document.removeEventListener("selectionchange", onSelectionChange);
    stashButton.removeEventListener("mousedown", preserveActionSelection);
    stashButton.removeEventListener("click", onStashWords);
    stageButton.removeEventListener("mousedown", preserveActionSelection);
    visualButton.removeEventListener("mousedown", preserveActionSelection);
    attachButton.removeEventListener("mousedown", preserveActionSelection);
    visualButton.removeEventListener("click", openVisualMenu);
    attachButton.removeEventListener("click", performAttachVisual);
    visualMenu.removeEventListener("keydown", onVisualMenuKey);
    actions.removeEventListener("focusout", onVisualMenuFocusOut);
    document.removeEventListener("pointerdown", dismissVisualMenu, true);
    for (const { button, onClick } of visualListeners) {
      button.removeEventListener("mousedown", preserveActionSelection);
      button.removeEventListener("click", onClick);
    }
    spokenButton.removeEventListener("mousedown", preserveActionSelection);
    stageButton.removeEventListener("click", activateAction);
    spokenButton.removeEventListener("click", activateAction);
    for (const { button, onClick } of rowActionListeners) {
      button.removeEventListener("mousedown", preserveActionSelection);
      button.removeEventListener("click", onClick);
    }
    if (composing && typeof compositionChange === "function") compositionChange(row.id, false);
  };
}


/** Match each authored cue to its own numbered route in the Sorting gutter. */
export function mountVisualConnectors(row, block) {
  const editor = row.querySelector("[data-narration-editor]");
  if (!editor) return () => {};
  const cell = row.querySelector(".visuals-cell");
  const cards = [...cell.querySelectorAll(".visual-card[data-cue-start]")].filter((card) =>
    card.dataset.kind !== "on-camera" && card.dataset.kind !== "undefined" && card.dataset.slotId);
  if (!cards.length) return () => {};
  const doc = row.ownerDocument;
  const layer = element(doc, "div", "sorting-connectors");
  cell.prepend(layer);
  const links = cards.map((card, index) => {
    const lane = element(doc, "div", "sorting-connector");
    lane.dataset.lane = card.dataset.slotId;
    const pin = element(doc, "button", "sorting-connector__pin", String(index + 1));
    const number = element(doc, "span", "sorting-connector__number", String(index + 1));
    pin.type = "button";
    pin.setAttribute("aria-label", `Visual ${index + 1}. ${card.getAttribute("aria-label")}`);
    number.setAttribute("aria-hidden", "true");
    card.prepend(number);
    const activate = () => {
      row.querySelector(".sorting-connector--active")?.classList.remove("sorting-connector--active");
      row.querySelector(".sorting-connected-card")?.classList.remove("sorting-connected-card");
      lane.classList.add("sorting-connector--active");
      card.classList.add("sorting-connected-card");
    };
    const deactivate = () => {
      lane.classList.remove("sorting-connector--active");
      card.classList.remove("sorting-connected-card");
    };
    for (const target of [pin, card]) {
      target.addEventListener("focusin", activate);
      target.addEventListener("focusout", deactivate);
      target.addEventListener("pointerenter", activate);
      target.addEventListener("pointerleave", deactivate);
    }
    pin.addEventListener("click", () => card.focus());
    const lines = ["start", "vertical", "end"].map((piece) => {
      const line = element(doc, "span", `sorting-connector__${piece}`);
      line.setAttribute("aria-hidden", "true");
      return line;
    });
    lane.append(pin, ...lines);
    layer.append(lane);
    return { lane, card };
  });
  const spoken = block.tokens.filter((token) => token.spoken !== false);
  function position() {
    const box = cell.getBoundingClientRect();
    if (!box.width || !cell.offsetWidth) return;
    const scale = box.width / cell.offsetWidth;
    const gutter = parseFloat(getComputedStyle(cell).paddingLeft);
    const step = Math.min(8, (gutter - 24) / Math.max(1, links.length - 1));
    let previousTop = 0;
    for (const [index, { lane, card }] of links.entries()) {
      const cueWord = spoken[Number(card.dataset.cueStart)];
      if (!cueWord) { lane.hidden = true; continue; }
      const start = pointAtTextOffset(editor, cueWord.startOffset);
      const finish = pointAtTextOffset(editor, cueWord.endOffset);
      const range = doc.createRange();
      range.setStart(start.node, start.offset);
      range.setEnd(finish.node, finish.offset);
      const word = range.getBoundingClientRect();
      const target = card.getBoundingClientRect();
      if (!word.height || !target.height) { lane.hidden = true; continue; }
      lane.hidden = false;
      const from = Math.max(previousTop + 18, (word.top + word.height / 2 - box.top) / scale);
      previousTop = from;
      const priorMargin = parseFloat(card.style.marginTop) || 0;
      const port = (target.top - box.top) / scale - priorMargin + 9;
      // Keep routes downward and in card order, even when narration wraps
      // onto a line below the card's natural starting point.
      const margin = Math.max(0, Math.ceil(from - port));
      if (margin !== priorMargin) card.style.marginTop = `${margin}px`;
      const end = port + margin;
      lane.style.setProperty("--from", `${from}px`);
      lane.style.setProperty("--to", `${end}px`);
      lane.style.setProperty("--track", `${gutter - 8 - index * step}px`);
      lane.style.setProperty("--port", `${gutter}px`);
    }
  }
  const resize = new ResizeObserver(position);
  resize.observe(row);
  resize.observe(editor);
  resize.observe(cell);
  for (const card of cards) resize.observe(card);
  position();
  return () => resize.disconnect();
}
