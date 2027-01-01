import { captureMoveRow, captureNarratedCard, captureWordlessCard, captureLibraryCard,
  captureWordDrop, resolveUnattachedDrop, planCardMove, captureReplacement } from "./z53-card-drag-model.js";
import { libraryWords, libraryWordsStale } from "./z41-library-selection.js";
import { proseRange, readSelection } from "./z51-selection-toolbar.js";

const cardSelector = "[data-next-card-slot][data-next-card-payload]";
const interactive = "button,a,input,select,textarea,[contenteditable=true],[role=button],[data-z52-drag],[data-flabpop],[data-flabs],[data-z33-quote-editor],.z32-still-credit";
const within = (r, x, y, margin = 0) =>
  x >= r.left - margin && x <= r.right + margin && y >= r.top - margin && y <= r.bottom + margin;
const rect = node => node.getBoundingClientRect();
export const crossedThreshold = (start, x, y) => Math.hypot(x - start.x, y - start.y) >= 6;
export function insertionBefore(cards, y) {
  return cards.find(card => y < (rect(card).top + rect(card).bottom) / 2) ?? null;
}

function cardBasis(doc, card) {
  const rowId = card.closest("[data-rowid]")?.getAttribute("data-rowid");
  const payload = card.getAttribute("data-next-card-payload");
  const slot = card.getAttribute("data-next-card-slot");
  if (!["z31", "z32", "z33"].includes(card.getAttribute("data-next-card-owner"))) return null;
  return captureNarratedCard(doc, rowId, slot, payload) ?? captureWordlessCard(doc, rowId, payload);
}

function selectedWords(document, root, doc) {
  const held = libraryWords(document, doc);
  if (held) {
    const { target } = held;
    const prose = root.querySelector("[data-prose=" + JSON.stringify(target.row.rowId) + "]");
    const range = prose && proseRange(prose, target.range);
    if (!range) return null;
    const rendered = readSelection(root, { rangeCount: 1, isCollapsed: false, getRangeAt: () => range });
    if (rendered?.target?.text !== target.range.text) return null;
    const boxes = [...range.getClientRects()].filter(box => box.width > 0 && box.height > 0);
    return boxes.length ? { target, boxes, prose, retained: true } : null;
  }
  if (libraryWordsStale(document, doc)) return null;
  const selection = document.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return null;
  const range = selection.getRangeAt(0);
  const prose = [...root.querySelectorAll("[data-prose]")].find(node => node.contains(range.commonAncestorContainer));
  const row = doc.activeDraft.blocks.find(item => item.id === prose?.getAttribute("data-prose"));
  if (!row || prose.textContent !== row.text) return null;
  const offset = (node, at) => {
    const prefix = document.createRange();
    prefix.selectNodeContents(prose);
    prefix.setEnd(node, at);
    return prefix.toString().length;
  };
  const target = captureWordDrop(doc, { rowId: row.id, text: row.text, rowVersion: row.version,
    sequenceVersion: row.primaryVisualSequence?.version, selected: true,
    selection: { start: offset(range.startContainer, range.startOffset), end: offset(range.endContainer, range.endOffset) } });
  const boxes = [...range.getClientRects()].filter(box => box.width > 0 && box.height > 0);
  return target && boxes.length ? { target, boxes, prose } : null;
}

function decoration(document, name, box) {
  const node = document.createElement("div");
  node.setAttribute(name, "");
  node.setAttribute("aria-hidden", "true");
  Object.assign(node.style, { left: box.left + "px", top: box.top + "px",
    width: box.width + "px", height: box.height + "px" });
  document.body.append(node);
  return node;
}

/** Delegated pointer lifecycle; a gesture owns only transient decorations. */
export function mountCardDrag(frame, saved, edits) {
  const document = frame.ownerDocument, view = document.defaultView;
  // Typing saved since this mount moves row versions on, so a gesture reads the writer's document.
  const current = () => edits.state?.()?.document ?? saved.head.document;
  let doc = current();
  const root = frame.querySelector("#z20-script");
  if (!root) return { dispose() {}, resize() {} };
  let drag = null, attach = null, cancelledPointer = null, suppressClick = false, clickTimer = null;
  const listeners = [], attachments = [];
  const on = (target, name, handler, options) => {
    target.addEventListener(name, handler, options);
    listeners.push(() => target.removeEventListener(name, handler, options));
  };
  const clearCue = () => {
    if (!drag) return;
    drag.cues.forEach(node => node.remove());
    drag.cues = [];
  };
  function cancel() {
    if (!drag) return;
    const active = drag;
    clearCue();
    drag = null;
    // Released in the next task, so the click that follows pointerup still finds its card.
    if (active.release) view.setTimeout(() => void active.release(), 0);
    active.card.removeAttribute("data-z53-source");
    active.ghost?.remove();
    if (active.card.hasPointerCapture?.(active.pointer)) active.card.releasePointerCapture(active.pointer);
  }
  function suppress() {
    suppressClick = true;
    view.clearTimeout(clickTimer);
    clickTimer = view.setTimeout(() => { suppressClick = false; }, 0);
  }
  const live = () => edits.writable && drag?.card.isConnected && frame.contains(drag.card);
  function start(event) {
    if (drag || !edits.writable || event.button !== 0 || event.isPrimary === false) return;
    cancelledPointer = null;
    const card = event.target.closest?.(cardSelector + ",[data-z41-card]");
    if (!card || !frame.contains(card)) return;
    const library = card.hasAttribute("data-z41-card");
    const control = event.target.closest?.(interactive);
    if (control && control !== card && !(library && control.matches("[data-ftitle],[data-fthumb]"))) return;
    if (attach) return;
    const capture = () => library ? captureLibraryCard(doc, saved.libraryFootage, {
      projectId: card.getAttribute("data-z41-project"), clipId: card.getAttribute("data-z41-card"),
      clipVersion: Number(card.getAttribute("data-z41-version")),
    }) : root.contains(card) && cardBasis(doc, card);
    doc = current();
    const source = capture();
    if (!source) return;
    // Leaving the typed row must not redraw the script under this gesture.
    drag = { card, source, capture, release: edits.holdBlurRefresh?.(), library, selection: library ? selectedWords(document, root, doc) : null,
      pointer: event.pointerId, x: event.clientX, y: event.clientY, cues: [], ghost: null };
    // Preserve the committed word selection when the Library takes the pointer.
    if (!control || drag.selection) event.preventDefault();
  }
  function targetAt(x, y, paint = false) {
    if (!live()) return null;
    doc = current();
    drag.source = drag.capture() || drag.source;
    if (drag.selection?.retained) {
      const before = drag.selection.target.range;
      const latest = selectedWords(document, root, doc);
      const after = latest?.target.range;
      // A redraw can move the highlight. A changed range must not retarget the drag.
      drag.selection = latest?.retained && after.rowId === before.rowId &&
        after.startTokenId === before.startTokenId && after.endTokenId === before.endTokenId ? latest : null;
    }
    if (drag.library && drag.selection?.prose.isConnected) {
      const over = drag.selection.boxes.some(box => within(box, x, y, 4)) &&
        root.contains(document.elementFromPoint(x, y));
      if (paint) for (const box of drag.selection.boxes) {
        const cue = decoration(document, "data-z53-words",
          { left: box.left - 2, top: box.top - 2, width: box.width + 4, height: box.height + 4 });
        cue.setAttribute("data-z53-words", over ? "on" : "avail");
        drag.cues.push(cue);
      }
      if (over) return { kind: "library-selected", source: drag.source, target: drag.selection.target };
    }
    const hit = document.elementFromPoint(x, y);
    const card = hit?.closest?.(cardSelector);
    // Replacing needs a verified cut, which these clips do not have.
    if (drag.library && !drag.source.form && edits.live && card && root.contains(card)) {
      const target = captureReplacement(doc, card.closest("[data-rowid]")?.dataset.rowid,
        card.dataset.nextCardSlot, card.dataset.nextCardPayload);
      if (target) {
        if (paint) {
          const cue = decoration(document, "data-z53-replace", rect(card));
          cue.textContent = "Replace footage";
          drag.cues.push(cue);
        }
        return { kind: "library-replace", source: drag.source, target };
      }
    }
    const band = hit?.closest?.("[data-rowband]");
    if (!band || !root.contains(band)) return null;
    const right = band.querySelector("[data-rowid]");
    if (!right) return null;
    const bounds = rect(band), column = rect(right);
    if (y < bounds.top + 14 || y > bounds.bottom - 14 || x < column.left - 10 || x > column.right) return null;
    const target = captureMoveRow(doc, right.getAttribute("data-rowid"));
    if (!target) return null;
    const cards = [...right.children].filter(node => node.matches(cardSelector) && node !== drag.card);
    let before = null;
    if (drag.library) {
      if (!resolveUnattachedDrop(doc, target)) return null;
    } else {
      if (target.rowId === drag.source.rowId && target.type !== "visual_only") return null;
      if (target.rowId === drag.source.rowId) {
        before = insertionBefore(cards, y);
        if (!planCardMove(doc, drag.source, target, { beforePayloadId: before?.getAttribute("data-next-card-payload") ?? null })) return null;
      }
    }
    if (paint) {
      const box = before ? rect(before) : cards.length ? rect(cards.at(-1)) : column;
      const edge = before ? box.top - 3 : cards.length ? box.bottom + 3 : box.top + 3;
      drag.cues.push(decoration(document, "data-z53-line", { left: box.left, top: edge, width: box.width, height: 2 }));
    }
    return { kind: drag.library ? "library-unattached" : "move", source: drag.source, target,
      beforePayloadId: before?.getAttribute("data-next-card-payload") ?? null };
  }
  function move(event) {
    if (!drag || event.pointerId !== drag.pointer) return;
    if (!live() || event.buttons === 0) { cancel(); return; }
    if (!drag.ghost && !crossedThreshold(drag, event.clientX, event.clientY)) return;
    event.preventDefault();
    if (!drag.ghost) {
      const ghost = drag.card.cloneNode(true);
      // At 0% the card shows only words, and so does its picture under the pointer (#2228).
      if (drag.card.closest('[data-view-thumbnails="zero"]')) {
        for (const node of ghost.querySelectorAll("[data-view-thumbnail]")) node.remove();
      }
      for (const node of [ghost, ...ghost.querySelectorAll("*")]) {
        for (const attr of [...node.attributes]) {
          if (attr.name === "id" || /^(data-(?!df-)|aria-|role$|contenteditable|tabindex)/u.test(attr.name)) node.removeAttribute(attr.name);
        }
      }
      ghost.setAttribute("data-z53-ghost", "");
      ghost.setAttribute("aria-hidden", "true");
      ghost.inert = true;
      ghost.style.width = rect(drag.card).width + "px";
      ghost.style.background = drag.library ? "#f0f1f3" : "#ffffff";
      drag.card.setAttribute("data-z53-source", "");
      document.body.append(ghost);
      drag.ghost = ghost;
      try { drag.card.setPointerCapture?.(drag.pointer); } catch { cancel(); return; }
    }
    drag.ghost.style.left = event.clientX + 12 + "px";
    drag.ghost.style.top = event.clientY + 12 + "px";
    clearCue();
    targetAt(event.clientX, event.clientY, true);
  }
  function end(event) {
    if (!drag || event.pointerId !== drag.pointer) {
      if (event.pointerId === cancelledPointer) {
        cancelledPointer = null;
        event.preventDefault();
        suppress();
      }
      return;
    }
    const moved = !!drag.ghost;
    const intent = moved && targetAt(event.clientX, event.clientY);
    cancel();
    if (!moved) return;
    event.preventDefault();
    suppress();
    if (intent) void edits.drag(intent);
  }
  const interrupted = (event = {}) => {
    if (drag && (event.pointerId === undefined || event.pointerId === drag.pointer)) {
      const moved = !!drag.ghost;
      if (moved) cancelledPointer = drag.pointer;
      cancel();
    }
  };
  on(document, "pointerdown", start, true);
  on(document, "dragstart", event => { if (drag) event.preventDefault(); }, true);
  on(document, "pointermove", move, true);
  on(document, "pointerup", end, true);
  on(document, "pointercancel", interrupted, true);
  on(document, "lostpointercapture", interrupted, true);
  on(document, "keydown", event => {
    if ((drag || attach) && event.key === "Escape") { event.preventDefault(); event.stopImmediatePropagation(); interrupted(event); clearAttach(); }
  }, true);
  on(document, "click", event => {
    if (suppressClick) { suppressClick = false; event.preventDefault(); event.stopImmediatePropagation(); }
  }, true);
  on(view, "blur", event => { interrupted(event); clearAttach(); });
  on(view, "resize", interrupted);
  on(document, "scroll", interrupted, true);
  function clearAttach() {
    attach?.button.removeAttribute("aria-pressed");
    if (attach) attach.button.textContent = "Attach to words";
    attach = null;
  }
  function finishAttach() {
    if (!attach || !edits.writable) return;
    doc = current();
    const selected = selectedWords(document, root, doc);
    if (selected?.target.row.rowId !== attach.source.rowId) return;
    const source = cardBasis(doc, attach.card) || attach.source;
    clearAttach();
    void edits.drag({ kind: "attach", source, target: selected.target });
  }
  on(document, "pointerup", event => {
    if (attach && event.target.closest?.("[data-prose]")) finishAttach();
  });
  on(document, "keyup", event => {
    if (attach && event.target.closest?.("[data-prose]")) finishAttach();
  });
  // Waiting cards attach to the exact selected words via the same queued writer.
  for (const card of root.querySelectorAll(cardSelector)) {
    const source = cardBasis(doc, card);
    if (!source) continue;
    card.setAttribute("data-z53-draggable", "");
    attachments.push(() => card.removeAttribute("data-z53-draggable"));
    if (source.occurrence !== "waiting") continue;
    const button = document.createElement("button");
    button.type = "button";
    button.setAttribute("data-z53-attach", "");
    button.textContent = "Attach to words";
    on(button, "pointerdown", event => event.preventDefault());
    on(button, "click", () => {
      if (!edits.writable) return;
      const was = attach?.button === button;
      clearAttach();
      if (was) return;
      attach = { source, button, card };
      button.setAttribute("aria-pressed", "true");
      button.textContent = "Select words in this row";
      finishAttach();
    });
    card.prepend(button);
    attachments.push(() => button.remove());
  }
  const unsubscribe = edits.subscribe?.(() => { if (!edits.writable) { interrupted(); clearAttach(); } });
  return { resize() { interrupted(); clearAttach(); }, dispose() {
    unsubscribe?.();
    cancel();
    clearAttach();
    view.clearTimeout(clickTimer);
    listeners.reverse().forEach(remove => remove());
    attachments.reverse().forEach(remove => remove());
  } };
}
