// DF-54: native target capture and one mount-owned placement gesture. The
// writer, not this controller, resolves canonical quote data and saves it.
import { libraryWords, libraryWordsStale, trackLibraryWords, refreshLibraryButtons, warnLibraryPlacement, clearLibraryPlacementWarning } from "./z41-library-selection.js";
import { readSelection } from "./z51-selection-toolbar.js";
import { captureQuoteTarget, resolveQuoteTarget, quoteIdentity } from "./z54-quote-placement-model.js";
import { rowGaps } from "../row-model.js";
import { currentVisualPicker, cancelVisualPicker } from "./z51-library-picker.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";

const key = value => JSON.stringify(value);
const containsPoint = (r, x, y, pad = 0) => x >= r.left - pad && x <= r.right + pad && y >= r.top - pad && y <= r.bottom + pad;
const intersects = (rect, viewport) => rect.right >= viewport.left && rect.left < viewport.right &&
  rect.bottom > viewport.top && rect.top < viewport.bottom;
const pos = (node, r) => Object.assign(node.style, Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Math.round(v) + "px"])));
const element = (document, tag, attr, text) => {
  const node = document.createElement(tag);
  if (attr) node.setAttribute(attr, "");
  if (text !== undefined) node.textContent = text;
  return node;
};

export function quoteGapAt(root, blocks, x, y, viewport) {
  let best = null, distance = 15;
  for (const gap of rowGaps(blocks)) {
    // A heading owns the start of its own section; never infer across it.
    for (const [id, edge] of [[gap.beforeRowId, "top"], [gap.afterRowId, "bottom"]]) {
      if (!id) continue;
      const band = [...root.querySelectorAll("[data-rowband]")].find(n => n.getAttribute("data-rowband") === id);
      const r = band?.getBoundingClientRect();
      if (!r || !r.height || x < r.left || x > r.right) continue;
      if (viewport && (r[edge] < viewport.top || r[edge] >= viewport.bottom)) continue;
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

export function mountQuotePlacement({ root, frame, scroller, edits, closeOthers }) {
  const document = root.ownerDocument;
  const view = document.defaultView;
  let disposed = false, remembered, active, drag, hold, composing = false;
  const cues = [];
  const model = () => edits.state()?.document;
  const live = () => !disposed && edits.writable;
  const quotePick = () => {
    const pick = currentVisualPicker(edits);
    return pick?.media === "quote" ? pick : null;
  };
  const acquire = () => { if (!hold) hold = edits.holdBlurRefresh(); };
  const release = focus => { const fn = hold; hold = null; void fn?.(focus); };
  const clearCues = () => { for (const node of cues.splice(0)) node.remove(); };
  const capture = selected => {
    const hit = { ...selected, snapshot: null };
    hit.pending = (selected?.target ? edits.captureQuoteTarget(selected.target) : Promise.resolve(null))
      .then(snapshot => { hit.snapshot = snapshot; return snapshot; });
    return hit;
  };
  function cue(hit, snapshot, viewport) {
    clearCues();
    if (!hit || !snapshot) return false;
    const add = (attr, rect, label) => {
      const node = element(document, "div", attr, label);
      node.setAttribute("aria-hidden", "true");
      pos(node, rect);
      document.body.append(node); cues.push(node);
      return node;
    };
    if (snapshot.kind === "gap") {
      const rect = hit.rect;
      const left = viewport ? Math.max(rect.left, viewport.left) : rect.left;
      const right = viewport ? Math.min(rect.left + rect.width, viewport.right) : rect.left + rect.width;
      if (right <= left) return false;
      const gap = add("data-z54-gap", { ...rect, left, width: right - left });
      if (viewport) gap.style.clipPath = "inset(" + Math.max(0, viewport.top - rect.top + 3) +
        "px 0 " + Math.max(0, rect.top + 3 - viewport.bottom) + "px 0)";
      return true;
    }
    const prose = hit.prose;
    const row = model().activeDraft.blocks.find(b => b.id === snapshot.rowId);
    if (!prose?.isConnected || !row) return false;
    const p = prose.getBoundingClientRect();
    const rects = quoteTargetRects(prose, row, snapshot);
    const r = rects[0];
    if (!r && snapshot.kind === "selected_words") return false;
    // Fixed body cues must not extend into the header or sidebar during drag.
    const visible = rect => !viewport || intersects(rect, viewport);
    const clipped = rect => {
      if (!viewport) return rect;
      const left = Math.max(rect.left, viewport.left), top = Math.max(rect.top, viewport.top);
      return { left, top, width: Math.max(0, Math.min(rect.left + rect.width, viewport.right) - left),
        height: Math.max(0, Math.min(rect.top + rect.height, viewport.bottom) - top) };
    };
    if (snapshot.kind === "selected_words" ? !rects.some(visible) : !visible(r ?? p)) return false;
    if (snapshot.kind === "selected_words") {
      for (const line of rects.filter(visible)) add("data-z54-range", clipped({ left: line.left - 3, top: line.top - 2, width: line.width + 6, height: line.height + 4 }));
    } else {
      const x = r?.left ?? p.left + 2, y = r?.top ?? p.top + 4, h = r?.height ?? 20;
      add("data-z54-caret", clipped({ left: x - 1.5, top: y - 3, width: 3, height: h + 6 }));
    }
    const label = snapshot.kind === "selected_words" ? "Attach quote · narration unchanged" :
      snapshot.beforeTokenId === null ? "Insert quote · at the end" :
      "Insert quote · before “" + snapshot.text.slice(row.tokens.find(t => t.id === snapshot.beforeTokenId).startOffset).trimStart().split(/\s+/u).slice(0, 2).join(" ") + "…”";
    const tag = add("data-z54-tag", { left: 0, top: 0 }, label);
    tag.style.maxWidth = Math.max(120, p.width) + "px";
    const top = r?.top ?? p.top, bottom = rects.at(-1)?.bottom ?? p.bottom;
    const tagLeft = Math.max(p.left, Math.min((r?.left ?? p.left) - (snapshot.kind === "insert" ? 10 : 3), p.right - tag.offsetWidth));
    const tagTop = top - p.top <= p.bottom - bottom ? p.top - tag.offsetHeight - 2 : p.bottom + 4;
    pos(tag, { left: viewport ? Math.max(viewport.left, Math.min(tagLeft, viewport.right - tag.offsetWidth)) : tagLeft,
      top: viewport ? Math.max(viewport.top, Math.min(tagTop, viewport.bottom - tag.offsetHeight)) : tagTop });
    return true;
  }
  const native = () => {
    return readSelection(root, document.getSelection(), { caret: true });
  };
  // The picker keeps its words while someone switches between quotes, clicks
  // elsewhere or is refused. Only cancelling or placing a quote lets them go.
  const letGo = info => { if (info?.picker && quotePick() === info.picker) cancelVisualPicker(edits, document); };
  const cancelPlacement = () => { letGo(active); close(true); };
  function close(restore = true) {
    const old = active, d = drag;
    active = drag = null;
    clearCues();
    old?.dialog?.remove();
    if (d) {
      stopEdge(d);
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
    if (info.picker && quotePick() !== info.picker || !live() || !info.current() || !resolveQuoteTarget(model(), snapshot)) {
      if (snapshot.kind === "selected_words") warnLibraryPlacement(info.button, "The quote or selected words changed. Select them again.", "⚠ Words changed");
      close(true); return;
    }
    info.submitted = true;
    if (info.go) info.go.disabled = true;
    if (info.cancel) info.cancel.disabled = true;
    const undoFocus = snapshot.rowId ? { rowId: snapshot.rowId, offset: snapshot.selection.start } : null;
    try {
      const result = await edits.placeQuote(info.card, snapshot, { undoFocus,
        current: () => active === info && live() && info.cardRoot.isConnected && info.current() && (!info.picker || quotePick() === info.picker) });
      if (result?.ok || result?.committed) letGo(info);
      else if (snapshot.kind === "selected_words" && active === info) {
        warnLibraryPlacement(info.button, result?.message || "Quote could not be attached. Select the words again.",
          resolveQuoteTarget(model(), snapshot) ? "⚠ Add · try again" : "⚠ Words changed");
      }
    } finally {
      if (active === info) close(true);
    }
  }
  async function open(info) {
    if (active || drag || !start(info)) return;
    const picker = info.picker = quotePick();
    clearLibraryPlacementWarning(info.button);
    if (!picker) {
      const retained = libraryWords(document, model());
      if (libraryWordsStale(document, model())) { warnLibraryPlacement(info.button, "The selected words changed. Select them again.", "⚠ Words changed"); close(true); return; }
      if (retained) {
        const snapshot = captureQuoteTarget(model(), retained.target.range);
        if (snapshot?.kind !== "selected_words") { warnLibraryPlacement(info.button, "The selected words changed. Select them again.", "⚠ Words changed"); close(true); return; }
        await commit(info, snapshot);
        return;
      }
    }
    const hit = picker ? {
      prose: [...root.querySelectorAll("[data-prose]")].find(node => node.getAttribute("data-prose") === picker.target.rowId),
    } : remembered;
    const snapshot = picker ? picker.target : await hit?.pending;
    if (active !== info || !live() || !info.current()) { if (active === info) close(false); return; }
    const valid = snapshot && resolveQuoteTarget(model(), snapshot) ? snapshot : null;
    const attach = valid?.kind === "selected_words";
    if (!picker || hit?.prose) cue(hit, valid);
    const dialog = info.dialog = element(document, "div", "data-q30dlg");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "false");
    // claimOverlay gives this document exactly one placement dialog at a time.
    dialog.setAttribute("aria-labelledby", "q30dlg-h");
    dialog.setAttribute("aria-describedby", "q30dlg-d");
    const header = element(document, "div", "data-z54-header");
    const heading = element(document, "span", null, "Place in script");
    heading.setAttribute("id", "q30dlg-h");
    header.append(heading,
      element(document, "span", null, "“" + info.card.text + "” · " + (info.card.speaker || info.card.citation)));
    const destination = element(document, "div", "data-z54-destination");
    const title = valid ? attach ? "Attach quote · narration unchanged" : "Insert quote" : "No place chosen in the script";
    const picture = info.picture === "available" ? "its picture" : "a Need to Find background";
    const where = valid ? quoteDestinationText(model().activeDraft.blocks.find(b => b.id === valid.rowId), valid) : "";
    const sub = valid ? attach ? "Adds " + picture + " and a quote box " + where + "." :
      "Adds the quote " + where + " as spoken words in quotation marks, with " + picture + " and a quote box on those words." :
      picker ? "The selected words changed. Close and choose the words again." : hit ? "The caret is inside a sentence or the selection is not available. Click just before a sentence (or at the end of the row) to insert, or select words to attach." :
        "Click a sentence boundary in the script to insert, or select words to attach, then choose Place in script… again.";
    destination.setAttribute("id", "q30dlg-d");
    destination.append(element(document, "span", "data-q30destlabel", title), element(document, "span", null, sub));
    const actions = element(document, "div", "data-z54-actions");
    const cancel = info.cancel = element(document, "button", "data-q30cancel", valid ? "Cancel" : "Close");
    cancel.type = "button"; cancel.addEventListener("click", cancelPlacement); actions.append(cancel);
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
  function scriptViewport() {
    if (!scroller?.isConnected || !root.isConnected || !scroller.contains(root)) return null;
    const rect = scroller.getBoundingClientRect();
    const left = rect.left + scroller.clientLeft, top = rect.top + scroller.clientTop;
    return { left, top, right: left + scroller.clientWidth, bottom: top + scroller.clientHeight };
  }
  const inside = (r, x, y) => r && x >= r.left && x < r.right && y >= r.top && y < r.bottom;
  const dragCurrent = d => live() && d.cardRoot.isConnected && d.current() && !!scriptViewport();
  function hitAt(x, y, d) {
    const viewport = scriptViewport();
    if (!inside(viewport, x, y)) return null;
    const under = document.elementFromPoint(x, y);
    if (under && !scroller.contains(under)) return null;
    const current = model();
    if (!current?.activeDraft?.blocks) return null;
    const selected = d.selected;
    if (selected?.snapshot?.kind === "selected_words" && selected.prose?.isConnected &&
        resolveQuoteTarget(current, selected.snapshot)) {
      const row = current.activeDraft.blocks.find(b => b.id === selected.snapshot.rowId);
      if (quoteTargetRects(selected.prose, row, selected.snapshot).some(r => intersects(r, viewport) && containsPoint(r, x, y, 3))) return selected;
    }
    const prose = under?.closest("[data-prose]");
    if (prose && root.contains(prose)) {
      if (!intersects(prose.getBoundingClientRect(), viewport)) return null;
      const point = document.caretPositionFromPoint?.(x, y);
      let range = document.caretRangeFromPoint?.(x, y);
      if (point) { range = document.createRange(); range.setStart(point.offsetNode, point.offset); range.collapse(true); }
      if (!range) return null;
      const selected = readSelection(root, { rangeCount: 1, isCollapsed: true, getRangeAt: () => range }, { caret: true });
      return selected?.prose === prose ? selected : null;
    }
    return quoteGapAt(root, current.activeDraft.blocks, x, y, viewport);
  }
  function snapshotAt(hit, d) {
    return hit && hit === d.selected ? (resolveQuoteTarget(model(), hit.snapshot) ? hit.snapshot : null) :
      hit && captureQuoteTarget(model(), hit.target);
  }
  function preview(d) {
    const hit = hitAt(d.clientX, d.clientY, d);
    let snapshot = snapshotAt(hit, d);
    // Only a destination whose cue was actually painted is eligible for drop.
    if (!cue(hit, snapshot, scriptViewport())) snapshot = null;
    d.snapshot = snapshot;
    if (!snapshot || snapshot.kind === "gap") {
      const ghost = element(document, "div", "data-z54-ghost");
      ghost.setAttribute("aria-hidden", "true");
      const heading = element(document, "strong", null, snapshot ? "Insert quote as new row" : "Choose a quote destination");
      const excerpt = element(document, "span", null, "“" + d.card.text.slice(0, 40) + "…”");
      ghost.append(heading, excerpt);
      if (!snapshot) ghost.append(element(document, "span", null,
        "Drop at a sentence boundary or between rows to insert, or on selected words to attach."));
      document.body.append(ghost); cues.push(ghost);
      const bounds = frame.getBoundingClientRect();
      pos(ghost, { left: Math.max(bounds.left + 8, Math.min(d.clientX + 14, bounds.right - 260)),
        top: Math.max(bounds.top + 8, Math.min(d.clientY + 16, bounds.bottom - ghost.offsetHeight - 8)) });
    }
  }
  function stopEdge(d) {
    if (d.raf == null) return;
    view.cancelAnimationFrame(d.raf);
    d.raf = null;
  }
  function edgeDelta(d) {
    const bounds = scriptViewport();
    if (!inside(bounds, d.clientX, d.clientY)) return 0;
    const under = document.elementFromPoint(d.clientX, d.clientY);
    if (under && !scroller.contains(under)) return 0;
    const zone = Math.min(48, (bounds.bottom - bounds.top) / 3);
    const top = d.clientY - bounds.top, bottom = bounds.bottom - d.clientY;
    const max = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
    const speed = distance => Math.ceil(18 * (1 - distance / zone));
    if (top < zone && scroller.scrollTop > 0) return -Math.min(scroller.scrollTop, speed(top));
    if (bottom < zone && scroller.scrollTop < max) return Math.min(max - scroller.scrollTop, speed(bottom));
    return 0;
  }
  function scheduleEdge(d) {
    if (!edgeDelta(d)) { stopEdge(d); return; }
    if (d.raf != null) return;
    const id = view.requestAnimationFrame(() => {
      if (drag !== d || d.raf !== id) return;
      d.raf = null;
      if (!dragCurrent(d)) { close(false); return; }
      const delta = edgeDelta(d);
      if (!delta) return;
      const before = scroller.scrollTop;
      scroller.scrollTop += delta;
      // Scroll events may arrive later; refresh the actual moved geometry now.
      if (scroller.scrollTop === before) return;
      preview(d);
      scheduleEdge(d);
    });
    d.raf = id;
  }
  function bind(cardRoot, button, card, picture, current) {
    const info = () => ({ cardRoot, button, card, picture, current });
    button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("pointerdown", event => {
      if (event.button !== 0 || !current() || !live()) return;
      if (!quotePick()) { const selected = native(); if (selected) remembered = capture(selected); }
      event.preventDefault();
    });
    button.addEventListener("click", event => { event.stopPropagation(); void open(info()); });
    cardRoot.addEventListener("pointerdown", event => {
      if (event.button !== 0 || event.target.closest("button,a,input,select,textarea") || active || drag || quotePick() || !live() || !current()) return;
      const selected = native();
      if (selected) remembered = capture(selected);
      acquire(); event.preventDefault();
      drag = { ...info(), pointerId: event.pointerId, x: event.clientX, y: event.clientY, selected: remembered };
      try { cardRoot.setPointerCapture(event.pointerId); } catch { /* synthetic input */ }
    });
    cardRoot.addEventListener("pointermove", event => {
      const d = drag;
      if (!d || d.cardRoot !== cardRoot || d.pointerId !== event.pointerId) return;
      if (!dragCurrent(d)) { close(false); return; }
      if (!d.moving && Math.hypot(event.clientX - d.x, event.clientY - d.y) < 5) return;
      if (!d.moving) { d.moving = true; closeOthers(); claimOverlay(document, close); cardRoot.setAttribute("data-z54-dragging", ""); }
      event.preventDefault();
      d.clientX = event.clientX; d.clientY = event.clientY;
      preview(d);
      scheduleEdge(d);
    });
    cardRoot.addEventListener("pointerup", event => {
      const d = drag;
      if (!d || d.cardRoot !== cardRoot || d.pointerId !== event.pointerId) return;
      // Re-hit independently, without painting a new destination on release.
      // A target changed since the last displayed preview must fail closed.
      const snapshot = dragCurrent(d) && d.moving && snapshotAt(hitAt(event.clientX, event.clientY, d), d);
      if (!snapshot || key(snapshot) !== key(d.snapshot)) { close(true); return; }
      drag = null;
      stopEdge(d);
      cardRoot.removeAttribute("data-z54-dragging");
      try { cardRoot.releasePointerCapture(d.pointerId); } catch { /* already lost */ }
      active = d; void commit(d, snapshot);
    });
    for (const type of ["pointercancel", "lostpointercapture"]) cardRoot.addEventListener(type, event => {
      if (drag?.cardRoot === cardRoot && drag.pointerId === event.pointerId) close(false);
    });
  }
  function track() {
    if (!live() || active || drag || composing) return;
    if (root.contains(document.activeElement)) {
      const selected = native();
      remembered = selected ? capture(selected) : undefined;
      trackLibraryWords(document, root, model());
      refreshLibraryButtons(document, model());
    }
  }
  const down = event => {
    // Static dialog text and buttons can blur the focused action before click.
    // Preserve focus for an internal primary press, not for real focus departure.
    if (active?.dialog?.contains(event.target) && event.button === 0 && event.isPrimary !== false) event.preventDefault();
    if (active && !active.submitted && !active.dialog?.contains(event.target) && !active.cardRoot.contains(event.target)) close(false);
    if (!active && !drag && !event.target.closest?.("[data-z42-card]")) release();
    if (root.contains(event.target) && !event.target.closest?.("[data-cmt-selbar]")) {
      trackLibraryWords(document, root, model(), { clear: true });
      refreshLibraryButtons(document, model());
      if (!event.target.closest?.("[data-prose]")) remembered = undefined;
    }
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
      event.preventDefault(); event.stopImmediatePropagation(); if (!active?.submitted) cancelPlacement();
    }
  };
  const compositionstart = () => { composing = true; remembered = undefined; if (!active?.submitted) close(false); };
  const compositionend = () => { composing = false; track(); };
  const scroll = event => {
    if (drag?.moving && event.target === scroller) {
      const d = drag;
      if (!dragCurrent(d)) { close(false); return; }
      preview(d);
      scheduleEdge(d);
      return;
    }
    // Bringing Place into view can queue a scroll delivered after the click.
    if (active?.anchor && event?.target?.id === "next-side-panel") {
      const now = active.cardRoot.getBoundingClientRect();
      if (now.top === active.anchor.top && now.left === active.anchor.left) return;
    }
    if (active && !active.submitted || drag) close(false);
  };
  const blur = () => {
    if (active && !active.submitted || drag) close(false);
    if (!active && !drag) release();
  };
  const listeners = { selectionchange: track, keyup: track, mouseup: track, input: track, focusout, pointerdown: down, keydown: keyboard, compositionstart, compositionend };
  for (const [type, listener] of Object.entries(listeners)) document.addEventListener(type, listener, true);
  view.addEventListener("blur", blur); document.addEventListener("scroll", scroll, true);
  return { bind, close, owns: () => !!(active || drag?.moving), dispose() {
    disposed = true; close(false);
    for (const [type, listener] of Object.entries(listeners)) document.removeEventListener(type, listener, true);
    view.removeEventListener("blur", blur); document.removeEventListener("scroll", scroll, true);
  } };
}
