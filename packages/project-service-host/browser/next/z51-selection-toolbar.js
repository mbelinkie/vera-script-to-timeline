import { markUnavailable, condition } from "./unavailable-control.js";
// DF-51: the selection toolbar has no persistence authority. The owner may
// hand the immutable text/offset intent to the queued writer (phase 3).
import { captureRowTransform, resolveSelection, rowTransformRange, captureStashSelection } from "./z51-selection-model.js";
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
export function selectionActions(blocks, rowId, words, { viewer = false, writable = false, commentable = false, reattaching = false, rowTransform, structuralRange, stashIntent } = {}) {
  const index = blocks.findIndex(block => block.id === rowId);
  const row = blocks[index];
  const spoken = row?.tokens?.filter(token => token.spoken !== false) ?? [];
  if (!words || row?.type !== "narration" || row.state !== "active" || row.plainDirection || !spoken.length) return [];
  if (reattaching) return [{...action("comment", "Attach discussion here"), available: commentable, border: "next"}];
  if (viewer || !writable) return [{ ...action("comment", "Add comment"), available: commentable, border: "next" }];
  const atStart = structuralRange ? structuralRange.first : words.startOffset === spoken[0].startOffset;
  const atEnd = structuralRange ? structuralRange.last : words.endOffset === spoken.at(-1).endOffset;
  const structural = (key, label, sectionBreak = false) => {
    const item = action(key, label, sectionBreak);
    if (!rowTransform) return item;
    const intent = sectionBreak ? null : rowTransform(key);
    return { ...item, available: !!intent, disabled: !intent, intent };
  };
  const stash = action("stash", "Stash words");
  if (stashIntent !== undefined) Object.assign(stash, { available: !!stashIntent, disabled: !stashIntent, stashIntent });
  const groups = [[action("visual", "Add visual"), {...action("comment", "Add comment"), available: commentable}], [], [stash]];
  if (atStart || atEnd) {
    if (!(atStart && atEnd)) groups[1].push(structural("split", "Split into new row"));
    for (const [edge, delta, key, label] of [
      [atStart, -1, "joinprev", "Join to previous row"],
      [atEnd, 1, "joinnext", "Join to next row"],
    ]) {
      if (!edge) continue;
      let neighbor = index + delta, sectionBreak = false;
      while (blocks[neighbor]?.type === "section") { sectionBreak = true; neighbor += delta; }
      if (blocks[neighbor]) groups[1].push(structural(key, label + (sectionBreak ? " · section break" : ""), sectionBreak));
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
export function readSelection(root, selection, { caret = false } = {}) {
  if (!selection?.rangeCount || (!caret && selection.isCollapsed)) return null;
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
    if (item.disabled) button.setAttribute("aria-disabled", "true");
    else if (!item.available) markUnavailable(button, "data-z51-unwired", {
      comment: condition("script.selection.comment.no-capability"),
      stash: condition("script.selection.stash.no-controller"),
      split: condition("script.selection.row-shape.no-controller"),
      joinprev: condition("script.selection.row-shape.no-controller"),
      joinnext: condition("script.selection.row-shape.no-controller"),
    }[item.key]);
    if (item.sectionBreak) button.setAttribute("data-z51-section-break", "");
    buttons.append(button);
  }
  bar.append(buttons);
  return bar;
}

// Snap the native range without rewriting locked narration markup or counting caps.
function prosePoints(prose, words) {
  const document = prose.ownerDocument;
  const walker = document.createTreeWalker(prose, 4);
  const nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.length && !node.parentElement.closest("[data-cap]")) nodes.push(node);
  }
  const point = (offset, end) => {
    for (const node of nodes) {
      if (offset < node.length || offset === node.length && (end || node === nodes.at(-1))) return [node, offset];
      offset -= node.length;
    }
    return null;
  };
  const start = point(words.startOffset, false), end = point(words.endOffset, true);
  if (!start || !end) return null;
  return {start,end};
}

export function proseRange(prose, words) {
  const points = prosePoints(prose, words);
  if (!points) return null;
  const {start,end} = points;
  const range = prose.ownerDocument.createRange();
  range.setStart(...start);
  range.setEnd(...end);
  return range;
}

export function snapSelection(prose, selection, words) {
  const points = prosePoints(prose, words);
  if (!points) return;
  const {start,end} = points;
  const reverse = selection.anchorNode === selection.getRangeAt(0).endContainer &&
    selection.anchorOffset === selection.getRangeAt(0).endOffset;
  selection.setBaseAndExtent(...(reverse ? end : start), ...(reverse ? start : end));
}

export function mountSelectionToolbar({ root, scroller, viewport, model, viewer, writable,
  capture, onAdd, onTransform, onStash, transformable = () => true, commentable = () => false, onComment, onReattachPreview, reattaching = () => false, onSelection, onLeave, menuOpen = () => false, placementOwns = () => false, reselectOwns = () => false }) {
  const document = root.ownerDocument;
  let bar, current, generation = 0, composing = false, disposed = false;
  const close = () => {
    generation++;
    const previous = bar;
    // Relinquish ownership before removal can synchronously dispatch focusout.
    bar = undefined;
    current = undefined;
    previous?.remove();
  };
  const focusProse = prose => {
    if (!prose?.isContentEditable || !prose.isConnected || !root.contains(prose)) return false;
    prose.focus({ preventScroll: true });
    return document.activeElement === prose;
  };
  const refresh = async (snap = true) => {
    if (disposed || composing || menuOpen() || placementOwns() || reselectOwns()) return;
    const selected = readSelection(root, document.getSelection());
    close();
    const ticket = generation;
    let reattachIntent = reattaching();
    if (!selected) return;
    onSelection?.();
    // Resolve optimistic prose only through the writer's already queued edit.
    const snapshot = writable && !viewer && selected.target ? await capture(selected.target) : null;
    if (disposed || generation !== ticket || reattachIntent !== reattaching() || composing || menuOpen() || placementOwns() || reselectOwns()) return;
    const live = readSelection(root, document.getSelection());
    if (!live || JSON.stringify(live.target) !== JSON.stringify(selected.target) || live.bad !== selected.bad) return;
    const blocks = model().activeDraft.blocks;
    const row = blocks.find(block => block.id === selected.target?.rowId);
    const eligible = row?.type === "narration" && row.state === "active" && !row.plainDirection;
    const words = writable && !viewer ? resolveSelection(model(), snapshot) :
      eligible && row.text === selected.target.text ? selectedSpokenWords(row, selected.target.selection) : null;
    const bad = selected.bad ?? (!words ? "Select narration words only" : undefined);
    const structuralRange = onTransform && snapshot && !reattachIntent && transformable()
      ? rowTransformRange(row, snapshot.selection) : null;
    const actions = bad ? [] : selectionActions(blocks, row.id, words, { viewer, writable, reattaching: !!reattachIntent,
      commentable: commentable() && !!words?.startTokenId && !!words?.endTokenId,
      stashIntent: onStash ? (transformable() && !reattachIntent ? captureStashSelection(model(), snapshot) : null) : undefined,
      structuralRange, rowTransform: onTransform && (kind => transformable() ? captureRowTransform(model(), snapshot, kind) : null) });
    if (!bad && !actions.length) return;
    if (words && snap) snapSelection(selected.prose, document.getSelection(),
      actions.some(item => item.intent) ? structuralRange : words);
    if (reattachIntent?.mode === "text" && commentable() && !bad && words) {
      onReattachPreview?.({kind:"text", blockId:row.id, startTokenId:words.startTokenId, endTokenId:words.endTokenId});
      reattachIntent = reattaching();
    }
    current = { ...selected, snapshot, words };
    bar = renderSelectionToolbar(document, viewport(), { actions, bad });
    bar.setAttribute("data-audit-comment-account", String(!!commentable()));
    bar.setAttribute("data-audit-stash-words", String(!!onStash));
    bar.setAttribute("data-audit-row-shape", String(!!onTransform));
    bar.setAttribute("data-audit-comment-range", String(!!words?.startTokenId && !!words?.endTokenId));
    const pos = selectionPosition(selected.rect, scroller.getBoundingClientRect(), scroller.scrollTop, scroller.clientWidth);
    Object.assign(bar.style, { top: pos.top + "px", left: pos.left + "px" });
    bar.addEventListener("mousedown", event => event.preventDefault());
    bar.addEventListener("click", event => {
      const button = event.target.closest("[data-cmt-selbtn]");
      if (!button) return;
      event.stopPropagation();
      if (reattachIntent !== reattaching()) { close(); return; }
      const chosen = actions.find(item => item.key === button.getAttribute("data-cmt-selbtn"));
      if (chosen?.disabled) return;
      if (chosen?.stashIntent && writable && !viewer && !reattachIntent && transformable() && current?.snapshot === snapshot) {
        const live = readSelection(root, document.getSelection());
        const row = model().activeDraft.blocks.find(r => r.id === snapshot.rowId);
        const words = row && live?.target?.rowId === row.id && live.target.text === row.text &&
          selectedSpokenWords(row, live.target.selection, true);
        const original = chosen.stashIntent.selection;
        if (!words || words.startTokenId !== original.startTokenId || words.endTokenId !== original.endTokenId ||
            words.startOffset !== original.startOffset || words.endOffset !== original.endOffset) return;
        if (!onStash(chosen.stashIntent)) return;
        close();
        document.getSelection()?.removeAllRanges();
      } else if (chosen?.intent && writable && !viewer && !reattachIntent && transformable() && current?.snapshot === snapshot) {
        // The rendered intent owns the original words and neighbour. Never
        // replace it with a different range merely because the DOM changed.
        const live = readSelection(root, document.getSelection());
        const row = model().activeDraft.blocks.find(r => r.id === snapshot.rowId);
        const selected = row && live?.target?.rowId === row.id && live.target.text === row.text &&
          rowTransformRange(row, live.target.selection);
        if (!selected || JSON.stringify(selected) !== JSON.stringify(chosen.intent.range)) return;
        if (!onTransform(chosen.intent)) return;
        close();
        document.getSelection()?.removeAllRanges();
      } else if (button.getAttribute("data-cmt-selbtn") === "comment" && commentable() && current?.target && current.words) {
        const live = readSelection(root, document.getSelection());
        const row = model().activeDraft.blocks.find(r => r.id === current.target.rowId);
        const words = !!row && !!live?.target && row.state === "active" && row.type === "narration" &&
          live.target.rowId === row.id && live.target.text === row.text &&
          selectedSpokenWords(row, live.target.selection, true);
        if (!words || words.startTokenId !== current.words.startTokenId || words.endTokenId !== current.words.endTokenId ||
            words.startOffset !== current.words.startOffset || words.endOffset !== current.words.endOffset) return;
        if (!onComment?.({kind:"text", blockId:row.id, startTokenId:words.startTokenId, endTokenId:words.endTokenId})) return;
        close();
        document.getSelection()?.removeAllRanges();
      } else if (button.getAttribute("data-cmt-selbtn") === "visual" && writable && !viewer && current?.snapshot) {
        const trigger = { ...current, rect: button.getBoundingClientRect(), keyboard: event.detail === 0 };
        // Open/focus the menu before removing the focused toolbar, and preserve
        // the rect and snapshot even though its button will be detached.
        if (!onAdd?.(trigger)) { void refresh(); return; }
        close();
        document.getSelection()?.removeAllRanges();
      }
    });
    scroller.append(bar);
  };
  const inside = target => bar?.contains(target) || target?.closest?.("[data-z51-selection-menu]");
  const mouseup = event => {
    // An existing native selection must not restage while clicking the chooser.
    if (reattaching() && !root.contains(event.target)) return;
    // A card-menu mouseup may retain the native prose range. Let its click
    // reach the menu owner instead of refreshing and closing the popup.
    if (!inside(event.target) && !event.target?.closest?.('[data-menu-pop][data-df-lift="z51-menu"]') &&
        !menuOpen()) void refresh();
  };
  // Keep the moving endpoint native while Shift is held; snap once on release.
  const keyup = event => { if ((!reattaching() || root.contains(event.target)) && !inside(event.target) && (event.shiftKey || event.key === "Shift")) void refresh(!event.shiftKey); };
  const pointerdown = event => {
    if (!inside(event.target)) {
      const owned = bar?.contains(document.activeElement);
      close();
      if (owned) onLeave?.();
    }
  };
  const selectionchange = () => {
    if (document.getSelection()?.isCollapsed && !inside(document.activeElement) && !menuOpen()) close();
  };
  const keydown = event => {
    if (composing || event.isComposing || menuOpen() || placementOwns() || reselectOwns()) return;
    if (event.key === "Escape" && bar) {
      const prose = current?.prose;
      close();
      document.getSelection()?.removeAllRanges();
      focusProse(prose);
      if (!reattaching()) { event.preventDefault(); event.stopPropagation(); }
    } else if (event.key === "Tab" && !event.shiftKey && (root.contains(event.target) ||
        (event.target === document.body && current?.target)) &&
        (current?.target || readSelection(root, document.getSelection())?.target)) {
      const button = bar?.querySelector("[data-cmt-selbtn]");
      if (!button) return; // Invalid or not-yet-resolved selections must not trap Tab.
      event.preventDefault();
      event.stopPropagation();
      button.focus({ preventScroll: true });
    } else if (!event.shiftKey && !inside(event.target) &&
        !["Shift", "Control", "Alt", "Meta"].includes(event.key)) close();
  };
  const focusout = event => {
    if (bar?.contains(event.target) && !inside(event.relatedTarget)) {
      close();
      onLeave?.();
    }
  };
  const compositionstart = () => { composing = true; close(); };
  const compositionend = () => { composing = false; };
  const input = () => close();
  const scroll = () => {
    const owned = bar?.contains(document.activeElement);
    const prose = owned ? current?.prose : undefined;
    close();
    if (owned && !focusProse(prose)) onLeave?.();
  };
  const listeners = { mouseup, keyup, selectionchange, focusout, compositionstart, compositionend, input };
  for (const [name, fn] of Object.entries(listeners)) document.addEventListener(name, fn);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("keydown", keydown, true);
  scroller.addEventListener("scroll", scroll);
  return { close, refresh, dispose() {
    disposed = true;
    close();
    for (const [name, fn] of Object.entries(listeners)) document.removeEventListener(name, fn);
    document.removeEventListener("pointerdown", pointerdown, true);
    document.removeEventListener("keydown", keydown, true);
    scroller.removeEventListener("scroll", scroll);
  } };
}
