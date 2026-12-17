// DF-54: native target capture and one mount-owned placement gesture. The
// writer, not this controller, resolves canonical quote data and saves it.
import { readSelection } from "./z51-selection-toolbar.js";
import { captureQuoteTarget, resolveQuoteTarget, quoteIdentity } from "./z54-quote-placement-model.js";
import { rowGaps } from "../rows-editor.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";

const key = value => JSON.stringify(value);
const containsPoint = (r, x, y, pad = 0) => x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
const pos = (node, r) => Object.assign(node.style, Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v) + "px"])));
const element = (document, tag, attr, text) => {
  const node = document.createElement(tag);
  if (attr) node.setAttribute(attr, "");
  if (text !== undefined) node.textContent = text;
  return node;
};

export function quoteGapAt(root, blocks, x, y) {
  let best = null, distance = 15;
  for (const gap of rowGaps(blocks)) {
    // A heading owns the start of its own section; never infer across it.
    for (const [id, edge] of [[gap.beforeRowId, "top"], [gap.afterRowId, "bottom"]]) {
      if (!id) continue;
      const band = [...root.querySelectorAll("[data-rowband]")].find(n => n.getAttribute("data-rowband") === id);
      const r = band?.getBoundingClientRect();
      if (!r || !r.height || x < r.left || x > r.right) continue;
      const d = Math.abs(y - r[edge]);
      if (d >= distance) continue;
      distance = d;
      best = { target: { kind: "gap", destination: gap }, rect: { left: r.left, top: r[edge], width: r.width, height: 6 } };
    }
  }
  return best;
}

// Measure the actual spoken tokens, not a partial native mouse selection.
export function quoteTargetRects(prose, row, snapshot) {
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
  const measure = (start, end) => {
    const a = point(start, false), b = point(end, true);
    if (!a || !b) return [];
    const range = document.createRange();
    range.setStart(...a); range.setEnd(...b);
    return Array.from(range.getClientRects()).filter(r => r.height > 0);
  };
  const words = row.tokens.filter(t => t.spoken !== false);
  if (snapshot.kind === "insert") {
    const word = words.find(t => t.id === snapshot.beforeTokenId);
    const last = words.at(-1);
    const rects = word ? measure(word.startOffset, word.endOffset) : last ? measure(last.startOffset, last.endOffset) : [];
    const r = word ? rects[0] : rects.at(-1);
    if (!r) return [];
    const x = word ? r.left : r.right;
    return [{ left: x, right: x, top: r.top, bottom: r.bottom, width: 0, height: r.height }];
  }
  const first = words.findIndex(t => t.id === snapshot.startTokenId), last = words.findIndex(t => t.id === snapshot.endTokenId);
  if (first < 0 || last < first) return [];
  const lines = [];
  for (const word of words.slice(first, last + 1)) {
    for (const r of measure(word.startOffset, word.endOffset)) {
      const line = lines.find(l => Math.abs(l.top - r.top) < 3);
      if (line) {
        line.left = Math.min(line.left, r.left); line.right = Math.max(line.right, r.right);
        line.top = Math.min(line.top, r.top); line.bottom = Math.max(line.bottom, r.bottom);
      } else lines.push({ left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    }
  }
  return lines.map(r => ({ ...r, width: r.right - r.left, height: r.bottom - r.top }));
}

// Keep the confirmation explicit about the exact saved destination, without
// exposing prototype labels, internal UUIDs, or a guessed sentence index.
export function quoteDestinationText(row, snapshot) {
  const words = row.tokens.filter(t => t.spoken !== false);
  const excerpt = tokens => tokens.map(t => t.value).join(" ");
  if (snapshot.kind === "insert") {
    if (!words.length) return "in the new blank row";
    if (snapshot.beforeTokenId === null) return "at the end of “" + excerpt(words.slice(0, 3)) + "…”";
    const i = words.findIndex(t => t.id === snapshot.beforeTokenId);
    return "before “" + excerpt(words.slice(i, i + 3)) + "…”";
  }
  const a = words.findIndex(t => t.id === snapshot.startTokenId), b = words.findIndex(t => t.id === snapshot.endTokenId);
  const selected = words.slice(a, b + 1);
  const preview = selected.length <= 6 ? excerpt(selected) : excerpt(selected.slice(0, 3)) + " … " + excerpt(selected.slice(-2));
  return "on “" + preview + "” (" + selected.length + (selected.length === 1 ? " word)" : " words)");
}

export function quoteDialogPosition(card, sidebar, frame, height) {
  const width = Math.max(240, Math.min(340, sidebar.width - 16));
  const top = Math.max(frame.top, sidebar.top) + 8, bottom = Math.min(frame.bottom, sidebar.bottom) - 8;
  let left = sidebar.right - width - 8, y;
  if (card.bottom < top || card.top > bottom) y = Math.max(top, bottom - height);
  else if (card.bottom + 8 + height <= bottom) y = card.bottom + 8;
  else if (card.top - 8 - height >= top) y = card.top - 8 - height;
  else { left = Math.max(frame.left + 8, sidebar.left - width - 8); y = Math.max(top, Math.min(card.top, bottom - height)); }
  return { width, left, top: y };
}

export function mountQuotePlacement({ root, frame, edits, closeOthers }) {
  const document = root.ownerDocument;
  const view = document.defaultView;
  let disposed = false, remembered, active, drag, hold, composing = false;
  const cues = [];
  const model = () => edits.state()?.document;
  const live = () => !disposed && edits.writable;
  const acquire = () => { if (!hold) hold = edits.holdBlurRefresh(); };
  const release = focus => { const fn = hold; hold = null; void fn?.(focus); };
  const clearCues = () => { for (const node of cues.splice(0)) node.remove(); };
  const capture = selected => {
    const hit = { ...selected, snapshot: null };
    hit.pending = (selected?.target ? edits.captureQuoteTarget(selected.target) : Promise.resolve(null))
      .then(snapshot => { hit.snapshot = snapshot; return snapshot; });
    return hit;
  };
  function cue(hit, snapshot) {
    clearCues();
    if (!hit || !snapshot) return;
    const add = (attr, rect, label) => {
      const node = element(document, "div", attr, label);
      node.setAttribute("aria-hidden", "true");
      pos(node, rect);
      document.body.append(node); cues.push(node);
      return node;
    };
    if (snapshot.kind === "gap") { add("data-z54-gap", hit.rect); return; }
    const prose = hit.prose;
    const row = model().activeDraft.blocks.find(b => b.id === snapshot.rowId);
    if (!prose?.isConnected || !row) return;
    const p = prose.getBoundingClientRect();
    const rects = quoteTargetRects(prose, row, snapshot);
    const r = rects[0];
    if (!r && snapshot.kind === "selected_words") return;
    if (snapshot.kind === "selected_words") {
      for (const line of rects) add("data-z54-range", { left: line.left - 3, top: line.top - 2, width: line.width + 6, height: line.height + 4 });
    } else {
      const x = r?.left ?? p.left + 2, y = r?.top ?? p.top + 4, h = r?.height ?? 20;
      add("data-z54-caret", { left: x - 1.5, top: y - 3, width: 3, height: h + 6 });
    }
    const label = snapshot.kind === "selected_words" ? "Attach quote · narration unchanged" :
      snapshot.beforeTokenId === null ? "Insert quote · at the end" :
      "Insert quote · before “" + snapshot.text.slice(row.tokens.find(t => t.id === snapshot.beforeTokenId).startOffset).trimStart().split(/\s+/u).slice(0, 2).join(" ") + "…”";
    const tag = add("data-z54-tag", { left: 0, top: 0 }, label);
    tag.style.maxWidth = Math.max(120, p.width) + "px";
    const top = r?.top ?? p.top, bottom = rects.at(-1)?.bottom ?? p.bottom;
    pos(tag, { left: Math.max(p.left, Math.min((r?.left ?? p.left) - (snapshot.kind === "insert" ? 10 : 3), p.right - tag.offsetWidth)),
      top: top - p.top <= p.bottom - bottom ? p.top - tag.offsetHeight - 2 : p.bottom + 4 });
  }
  const native = () => {
    return readSelection(root, document.getSelection(), { caret: true });
  };
  function close(restore = true) {
    const old = active, d = drag;
    active = drag = null;
    clearCues();
    old?.dialog?.remove();
    if (d) {
      d.cardRoot.removeAttribute("data-z54-dragging");
      try { d.cardRoot.releasePointerCapture(d.pointerId); } catch { /* capture already lost */ }
    }
    releaseOverlay(document, close);
    if (restore && !disposed) {
      if (old?.button?.isConnected) old.button.focus({ preventScroll: true });
      else if (d?.selected?.prose?.isConnected) d.selected.prose.focus({ preventScroll: true });
    }
    release(restore && old?.button?.isConnected ? { selector: '[data-z42-card=' + JSON.stringify(old.card.itemId) + '] [data-q30place]', ifActive: old.button } : null);
  }
  function start(info) {
    if (!live() || !info.current() || !quoteIdentity(info.card)) { release(); return false; }
    acquire(); closeOthers(); claimOverlay(document, close);
    active = info;
    return true;
  }
  async function commit(info, snapshot) {
    if (active !== info || info.submitted) return;
    if (!live() || !info.current() || !resolveQuoteTarget(model(), snapshot)) { close(true); return; }
    info.submitted = true;
    if (info.go) info.go.disabled = true;
    if (info.cancel) info.cancel.disabled = true;
    const undoFocus = snapshot.rowId ? { rowId: snapshot.rowId, offset: snapshot.selection.start } : null;
    try {
      await edits.placeQuote(info.card, snapshot, { undoFocus,
        current: () => active === info && live() && info.cardRoot.isConnected && info.current() });
    } finally {
      if (active === info) close(true);
    }
  }
  async function open(info) {
    if (active || drag || !start(info)) return;
    const hit = remembered, snapshot = await hit?.pending;
    if (active !== info || !live() || !info.current()) { if (active === info) close(false); return; }
    const valid = snapshot && resolveQuoteTarget(model(), snapshot) ? snapshot : null;
    const attach = valid?.kind === "selected_words";
    cue(hit, valid);
    const dialog = info.dialog = element(document, "div", "data-q30dlg");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "false");
    dialog.setAttribute("aria-label", "Place in script");
    const header = element(document, "div", "data-z54-header");
    header.append(element(document, "strong", null, "Place in script"),
      element(document, "span", null, "“" + info.card.text + "” · " + (info.card.speaker || info.card.citation)));
    const destination = element(document, "div", "data-z54-destination");
    const title = valid ? attach ? "Attach quote · narration unchanged" : "Insert quote" : "No place chosen in the script";
    const picture = info.picture === "available" ? "its picture" : "a Need to Find background";
    const where = valid ? quoteDestinationText(model().activeDraft.blocks.find(b => b.id === valid.rowId), valid) : "";
    const sub = valid ? attach ? "Adds " + picture + " and a quote box " + where + "." :
      "Adds the quote " + where + " as spoken words in quotation marks, with " + picture + " and a quote box on those words." :
      hit ? "The caret is inside a sentence or the selection is not available. Click just before a sentence (or at the end of the row) to insert, or select words to attach." :
        "Click a sentence boundary in the script to insert, or select words to attach, then choose Place in script… again.";
    destination.append(element(document, "strong", "data-q30destlabel", title), element(document, "span", null, sub));
    const actions = element(document, "div", "data-z54-actions");
    const cancel = info.cancel = element(document, "button", "data-q30cancel", valid ? "Cancel" : "Close");
    cancel.type = "button"; cancel.addEventListener("click", () => close(true)); actions.append(cancel);
    if (valid) {
      const go = info.go = element(document, "button", "data-q30go", attach ? "Attach quote" : "Insert quote");
      go.type = "button"; go.addEventListener("click", () => void commit(info, valid)); actions.append(go);
    }
    dialog.append(header, destination, element(document, "span", "data-z54-hint", valid ? "Enter places · Esc cancels" : "Esc closes"), actions);
    document.body.append(dialog);
    const sidebar = info.cardRoot.closest("[data-cmt-sidebar]") ?? document.getElementById("next-side-panel");
    const bounds = sidebar?.getBoundingClientRect() ?? frame.getBoundingClientRect();
    const f = frame.getBoundingClientRect(), c = info.cardRoot.getBoundingClientRect();
    info.anchor = c;
    pos(dialog, { width: quoteDialogPosition(c, bounds, f, 0).width });
    pos(dialog, quoteDialogPosition(c, bounds, f, dialog.offsetHeight));
    (info.go ?? cancel).focus({ preventScroll: true });
  }
  function hitAt(x, y, d) {
    const selected = d.selected;
    if (selected?.snapshot?.kind === "selected_words" && selected.prose?.isConnected &&
        resolveQuoteTarget(model(), selected.snapshot)) {
      const row = model().activeDraft.blocks.find(b => b.id === selected.snapshot.rowId);
      if (quoteTargetRects(selected.prose, row, selected.snapshot).some(r => containsPoint(r, x, y, 3))) return selected;
    }
    const prose = document.elementFromPoint(x, y)?.closest("[data-prose]");
    if (prose && root.contains(prose)) {
      const point = document.caretPositionFromPoint?.(x, y);
      let range = document.caretRangeFromPoint?.(x, y);
      if (point) { range = document.createRange(); range.setStart(point.offsetNode, point.offset); range.collapse(true); }
      if (!range) return null;
      const selected = readSelection(root, { rangeCount: 1, isCollapsed: true, getRangeAt: () => range }, { caret: true });
      return selected?.prose === prose ? selected : null;
    }
    return quoteGapAt(root, model().activeDraft.blocks, x, y);
  }
  function bind(cardRoot, button, card, picture, current) {
    const info = () => ({ cardRoot, button, card, picture, current });
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !current() || !live()) return;
      const selected = native(); if (selected) remembered = capture(selected);
      event.preventDefault();
    });
    button.addEventListener("click", event => { event.stopPropagation(); void open(info()); });
    cardRoot.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.target.closest("button,a,input,select,textarea") || active || drag || !live() || !current()) return;
      const selected = native();
      if (selected) remembered = capture(selected);
      acquire(); event.preventDefault();
      drag = { ...info(), pointerId: event.pointerId, x: event.clientX, y: event.clientY, selected: remembered };
      try { cardRoot.setPointerCapture(event.pointerId); } catch { /* synthetic input */ }
    });
    cardRoot.addEventListener("pointermove", event => {
      const d = drag;
      if (!d || d.cardRoot !== cardRoot || d.pointerId !== event.pointerId) return;
      if (!live() || !current()) { close(false); return; }
      if (!d.moving && Math.hypot(event.clientX - d.x, event.clientY - d.y) < 5) return;
      if (!d.moving) { d.moving = true; closeOthers(); claimOverlay(document, close); cardRoot.setAttribute("data-z54-dragging", ""); }
      event.preventDefault();
      const hit = hitAt(event.clientX, event.clientY, d);
      const snapshot = hit && hit === d.selected ? (resolveQuoteTarget(model(), hit.snapshot) ? hit.snapshot : null) :
        hit && captureQuoteTarget(model(), hit.target);
      d.hit = snapshot ? hit : null; d.snapshot = snapshot; cue(hit, snapshot);
      if (!snapshot || snapshot.kind === "gap") {
        const ghost = element(document, "div", "data-z54-ghost");
        ghost.setAttribute("aria-hidden", "true");
        const heading = element(document, "strong", null, snapshot ? "Insert quote as new row" : "Choose a quote destination");
        const excerpt = element(document, "span", null, "“" + card.text.slice(0, 40) + "…”");
        ghost.append(heading, excerpt);
        if (!snapshot) ghost.append(element(document, "span", null,
          "Drop at a sentence boundary or between rows to insert, or on selected words to attach."));
        document.body.append(ghost); cues.push(ghost);
        const bounds = frame.getBoundingClientRect();
        pos(ghost, { left: Math.max(bounds.left + 8, Math.min(event.clientX + 14, bounds.right - 260)),
          top: Math.max(bounds.top + 8, Math.min(event.clientY + 16, bounds.bottom - ghost.offsetHeight - 8)) });
      }
    });
    cardRoot.addEventListener("pointerup", event => {
      const d = drag;
      if (!d || d.cardRoot !== cardRoot || d.pointerId !== event.pointerId) return;
      const hit = d.moving && hitAt(event.clientX, event.clientY, d);
      const snapshot = hit && hit === d.selected ? (resolveQuoteTarget(model(), hit.snapshot) ? hit.snapshot : null) :
        hit && captureQuoteTarget(model(), hit.target);
      if (!snapshot || key(snapshot) !== key(d.snapshot) || !live() || !current()) { close(true); return; }
      drag = null;
      cardRoot.removeAttribute("data-z54-dragging");
      try { cardRoot.releasePointerCapture(d.pointerId); } catch { /* already lost */ }
      active = d; void commit(d, snapshot);
    });
    for (const type of ["pointercancel", "lostpointercapture"]) cardRoot.addEventListener(type, () => {
      if (drag?.cardRoot === cardRoot) close(false);
    });
  }
  function track() {
    if (!live() || active || drag || composing) return;
    if (root.contains(document.activeElement)) {
      const selected = native();
      remembered = selected ? capture(selected) : undefined;
    }
  }
  const down = event => {
    // Static dialog text and buttons can blur the focused action before click.
    // Preserve focus for an internal primary press, not for real focus departure.
    if (active?.dialog?.contains(event.target) && event.button === 0 && event.isPrimary !== false) event.preventDefault();
    if (active && !active.submitted && !active.dialog?.contains(event.target) && !active.cardRoot.contains(event.target)) close(false);
    if (!active && !drag && !event.target.closest?.("[data-z42-card]")) release();
    if (root.contains(event.target) && !event.target.closest?.("[data-prose]")) remembered = undefined;
  };
  const focusout = event => {
    if (root.contains(event.target) && event.target.closest?.("[data-prose]")) {
      track();
      // Stash shares the side panel and needs the pending typing refresh.
      if (event.relatedTarget?.closest?.("[data-z42-card]")) acquire();
    }
    if (active?.dialog?.contains(event.target) && !active.dialog.contains(event.relatedTarget) && !active.submitted) close(false);
    if (!active && !drag && event.target.closest?.("[data-z42-card]") && !event.relatedTarget?.closest?.("[data-z42-card]")) release();
  };
  const keyboard = event => {
    if (event.key === "Escape" && (active || drag)) {
      event.preventDefault(); event.stopImmediatePropagation(); if (!active?.submitted) close(true);
    }
  };
  const compositionstart = () => { composing = true; remembered = undefined; if (!active?.submitted) close(false); };
  const compositionend = () => { composing = false; track(); };
  const scroll = event => {
    // Bringing Place into view can queue a scroll delivered after the click.
    if (active?.anchor && event?.target?.id === "next-side-panel") {
      const now = active.cardRoot.getBoundingClientRect();
      if (now.top === active.anchor.top && now.left === active.anchor.left) return;
    }
    if (active && !active.submitted || drag) close(false);
  };
  const blur = () => { scroll(); if (!active && !drag) release(); };
  const listeners = { selectionchange: track, keyup: track, mouseup: track, input: track, focusout, pointerdown: down, keydown: keyboard, compositionstart, compositionend };
  for (const [type, listener] of Object.entries(listeners)) document.addEventListener(type, listener, true);
  view.addEventListener("blur", blur); document.addEventListener("scroll", scroll, true);
  return { bind, close, owns: () => !!(active || drag?.moving), dispose() {
    disposed = true; close(false);
    for (const [type, listener] of Object.entries(listeners)) document.removeEventListener(type, listener, true);
    view.removeEventListener("blur", blur); document.removeEventListener("scroll", scroll, true);
  } };
}
