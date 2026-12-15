// DF-51: the selection toolbar has no persistence authority. The owner may
// hand the immutable text/offset intent to the queued writer (phase 3).
import { selectedSpokenWords } from "../visual-selection.js";
import * as shell from "./z51-selection-shell.generated.js";
import * as strip from "./z51-selection-strip.generated.js";
import * as first from "./z51-selection-first.generated.js";
import * as next from "./z51-selection-next.generated.js";
import * as group from "./z51-selection-group.generated.js";
import * as status from "./z51-selection-status.generated.js";

export const selectionStyles = [shell, strip, first, next, group, status].map(template => template.name + ".generated.css");

const action = (key, label, sectionBreak = false) => ({ key, label, sectionBreak, available: key === "visual" });

// r36 group boundaries depend on the range, not on its sampled text. A whole
// row can join but cannot split; a section break leaves the join visible.
export function selectionActions(blocks, rowId, words, { viewer = false, writable = false } = {}) {
  const index = blocks.findIndex(block => block.id === rowId);
  const row = blocks[index];
  const spoken = row?.tokens?.filter(token => token.spoken !== false) ?? [];
  if (!words || row?.type !== "narration" || row.state !== "active" || row.plainDirection || !spoken.length) return [];
  if (viewer || !writable) return [{ ...action("comment", "Add comment"), border: "next" }];
  const atStart = words.startOffset === spoken[0].startOffset;
  const atEnd = words.endOffset === spoken.at(-1).endOffset;
  const groups = [[action("visual", "Add visual"), action("comment", "Add comment")], [], [action("stash", "Stash words")]];
  if (atStart || atEnd) {
    if (!(atStart && atEnd)) groups[1].push(action("split", "Split into new row"));
    for (const [edge, delta, key, label] of [
      [atStart, -1, "joinprev", "Join to previous row"],
      [atEnd, 1, "joinnext", "Join to next row"],
    ]) {
      if (!edge) continue;
      let neighbor = index + delta, sectionBreak = false;
      while (blocks[neighbor]?.type === "section") { sectionBreak = true; neighbor += delta; }
      if (blocks[neighbor]) groups[1].push(action(key, label + (sectionBreak ? " · section break" : ""), sectionBreak));
    }
  }
  return groups.filter(items => items.length).flatMap((items, i) => items.map((item, j) =>
    ({ ...item, border: j ? "next" : i ? "group" : "first" })));
}

const elementOf = node => node?.nodeType === 1 ? node : node?.parentElement;
const proseOf = node => elementOf(node)?.closest("[data-prose]");
function narrationText(fragment) {
  fragment.querySelectorAll("[data-cap]").forEach(node => node.remove());
  return fragment.textContent;
}

// Read native ranges in UTF-16; no token DOM indexing or substring searching.
// The actual saved token boundaries are resolved separately, including repeats.
export function readSelection(root, selection) {
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const a = proseOf(range.startContainer), b = proseOf(range.endContainer);
  const within = node => node && root.contains(node);
  if (!within(a) && !within(b)) return null;
  const rect = range.getBoundingClientRect();
  if (a !== b || !within(a)) return { bad: "Select words within one row", rect };
  if (elementOf(range.startContainer)?.closest("[data-cap]") || elementOf(range.endContainer)?.closest("[data-cap]")) {
    return { bad: "Select narration words only", rect };
  }
  const offset = (node, at) => {
    const prefix = a.ownerDocument.createRange();
    prefix.selectNodeContents(a);
    prefix.setEnd(node, at);
    return narrationText(prefix.cloneContents()).length;
  };
  return { target: Object.freeze({ rowId: a.getAttribute("data-prose"), text: narrationText(a.cloneNode(true)),
    selection: Object.freeze({ start: offset(range.startContainer, range.startOffset), end: offset(range.endContainer, range.endOffset) }) }), rect, prose: a };
}

export function selectionPosition(rect, scroller, scrollTop, width) {
  return { top: Math.round(rect.bottom - scroller.top + scrollTop + 6),
    left: Math.round(Math.max(8, Math.min(rect.left - scroller.left, width - 330))) };
}

function instance(template, document, viewport, values) {
  // Each lifted element's only dynamic content is its own label/key.
  const bindings = Object.fromEntries(template.variants[viewport].slots.map(slot => {
    const value = values[slot.kind];
    if (typeof value !== "string") throw Error("Unexpected selected words slot: " + slot.kind);
    return [slot.key, value];
  }));
  return template.instantiate(document, viewport, bindings);
}

export function renderSelectionToolbar(document, viewport, { actions, bad }) {
  const bar = instance(shell, document, viewport, { "data-cmt-selbar": "1", "aria-label": "Selected words" });
  if (bad) {
    bar.append(instance(status, document, viewport, { text: bad }));
    return bar;
  }
  const buttons = instance(strip, document, viewport, {});
  for (const item of actions) {
    const template = { first, next, group }[item.border];
    const button = instance(template, document, viewport, { "data-cmt-selbtn": item.key, text: item.label });
    if (!item.available) button.setAttribute("data-z51-unwired", "");
    if (item.sectionBreak) button.setAttribute("data-z51-section-break", "");
    buttons.append(button);
  }
  bar.append(buttons);
  return bar;
}

export function mountSelectionToolbar({ root, scroller, viewport, model, viewer, writable, onAdd }) {
  const document = root.ownerDocument;
  let bar, current;
  const close = () => { bar?.remove(); bar = undefined; current = undefined; };
  const refresh = () => {
    const selected = readSelection(root, document.getSelection());
    if (!selected) { close(); return; }
    const blocks = model().activeDraft.blocks;
    const row = blocks.find(block => block.id === selected.target?.rowId);
    const eligible = row?.type === "narration" && row.state === "active" && !row.plainDirection;
    const words = eligible && row.text === selected.target.text ? selectedSpokenWords(row, selected.target.selection) : null;
    const bad = selected.bad ?? (!words ? "Select narration words only" : undefined);
    const actions = bad ? [] : selectionActions(blocks, row.id, words, { viewer, writable });
    close();
    if (!bad && !actions.length) return;
    current = selected;
    bar = renderSelectionToolbar(document, viewport(), { actions, bad });
    const pos = selectionPosition(selected.rect, scroller.getBoundingClientRect(), scroller.scrollTop, scroller.clientWidth);
    Object.assign(bar.style, { top: pos.top + "px", left: pos.left + "px" });
    bar.addEventListener("mousedown", event => event.preventDefault());
    bar.addEventListener("click", event => {
      const button = event.target.closest("[data-cmt-selbtn]");
      if (!button) return;
      event.stopPropagation();
      if (button.getAttribute("data-cmt-selbtn") === "visual" && writable && !viewer) {
        onAdd?.(current, button.getBoundingClientRect());
      }
    });
    scroller.append(bar);
  };
  const mouseup = event => { if (!bar?.contains(event.target)) refresh(); };
  const keyup = event => { if (event.shiftKey || event.key === "Shift") refresh(); };
  document.addEventListener("mouseup", mouseup);
  document.addEventListener("keyup", keyup);
  return { close, refresh, dispose() {
    close();
    document.removeEventListener("mouseup", mouseup);
    document.removeEventListener("keyup", keyup);
  } };
}
