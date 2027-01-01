import { wordElement, tokenAtPoint } from "./narration-region.js";
// DF-52 (#1159): dragging a range bracket, as S03 r29 (carried in r36) does it.
// Z22 draws the brackets; this wires the ones in a writable session.
// - Hover, keyboard focus and a drag wash the bracket's range (r36 hoverSlot:
//   the segment's TYPE_ACC wash). Keyboard focus also draws r36's focus ring.
// - Pressing a bracket and moving over the words moves that end word by word
//   (r36 moveEndpoint); release saves it, Escape puts it back.
// - ← and → move a focused bracket's end one word and save (r36 keyOpen/keyClose).
// The range rules are the app's own (z52-bracket-model.js); every save is one
// set_visual_range through the DF-50 writer, so Undo restores it.
import { isFootage } from "./z20-card-order.js";
import { bracketEndpoints } from "./z22-data.js";
import { bracketTarget, moveBracket, rangeCommand, rangeLabel } from "./z52-bracket-model.js";
import { refreshConnectorRow } from "./z34-connectors.js";
import * as washStill from "./z52-wash-still.generated.js";
import * as washClip from "./z52-wash-clip.generated.js";
import * as focusOpen from "./z52-cap-open-focus.generated.js";
import * as focusClose from "./z52-cap-close-focus.generated.js";
import * as focusClipOpen from "./z52-clip-cap-open-focus.generated.js";
import * as focusClipClose from "./z52-clip-cap-close-focus.generated.js";

const liftAttributes = ["data-df-lift", "data-df-family", "data-df-node", "data-df-variant"];

/** Where Z22 puts a bracket: ⟦ before its word, ⟧ after the word's trailing space. */
function anchorOf(word) {
  const wrapper = word.parentElement;
  return wrapper?.dataset.z22Highlight !== undefined && wrapper.firstElementChild === word ? wrapper : word;
}
function place(cap, edge, word) {
  const anchor = anchorOf(word);
  if (edge === "start") { anchor.before(cap); return; }
  const gap = anchor.nextElementSibling;
  if (gap && gap.dataset.w === undefined && !gap.querySelector("[data-w]") && /^\s+$/u.test(gap.textContent)) gap.after(cap);
  else anchor.after(cap);
}

/** The siblings from `first` to `last` under their closest shared parent. */
function span(first, last) {
  let parent = first.parentElement;
  while (parent && !parent.contains(last)) parent = parent.parentElement;
  const child = node => { while (node.parentElement !== parent) node = node.parentElement; return node; };
  const nodes = [];
  for (let node = child(first); node; node = node.nextSibling) {
    nodes.push(node);
    if (node === child(last)) break;
  }
  return nodes;
}

/** `size()` is the current viewport variant; a resize re-reads it. */
export function mountBracketDrag(root, saved, edits, size) {
  const document = root.ownerDocument;
  const view = document.defaultView;
  const disposers = [];
  let drag = null;
  // Hover is read from what is under the pointer, not enter/leave on the
  // bracket: washing a range re-parents the words, which resets those events.
  let hover = null;
  const repaints = new Map();
  const over = (event) => {
    const cap = event.target?.closest?.("[data-z52-drag]") ?? null;
    if (cap === hover) return;
    const before = hover;
    hover = cap;
    repaints.get(before)?.();
    repaints.get(cap)?.();
  };
  document.addEventListener("pointerover", over);
  disposers.push(() => document.removeEventListener("pointerover", over));
  for (const row of saved.head.document.activeDraft.blocks) {
    const prose = root.querySelector(`[data-prose="${CSS.escape(row.id)}"][data-z22-row]`);
    if (!prose) continue;
    const brackets = bracketEndpoints(row);
    const spoken = row.tokens.filter(token => token.spoken !== false);
    const index = new Map(spoken.map((token, i) => [token.id, i]));
    const splits = [];
    const restoreRuns = () => { while (splits.length) splits.pop()(); };
    disposers.push(restoreRuns);
    const word = i => spoken[i] ? wordElement(prose, spoken[i].id, splits) : null;
    const slots = new Map((row.primaryVisualSequence?.slots ?? []).map(slot => [slot.id, slot]));
    for (const bracket of brackets) {
      const caps = {
        start: prose.querySelector(`[data-z22-cap="start"][data-z22-slot="${CSS.escape(bracket.slotId)}"]`),
        end: prose.querySelector(`[data-z22-cap="end"][data-z22-slot="${CSS.escape(bracket.slotId)}"]`),
      };
      if (!caps.start || !caps.end) continue;
      const clip = isFootage(slots.get(bracket.slotId)?.payload);
      const focusLook = { start: clip ? focusClipOpen : focusOpen, end: clip ? focusClipClose : focusClose };
      let wash = null, focused = null;
      // Wrapping or unwrapping the range re-parents a focused bracket, which
      // blurs it; focus is put back, and those focus changes are not the user's.
      let painting = false;
      const keepFocus = (change) => {
        const active = document.activeElement;
        const wasPainting = painting;
        painting = true;
        try { change(); } finally {
          if (active && active !== document.activeElement && active.isConnected) active.focus({ preventScroll: true });
          painting = wasPainting;
        }
      };
      const unwash = () => {
        if (!wash) return;
        const node = wash;
        wash = null;
        keepFocus(() => node.replaceWith(...node.childNodes));
      };
      const paint = () => {
        unwash();
        const hovered = hover === caps.start || hover === caps.end;
        if (!hovered && !focused && drag?.bracket !== bracket) return;
        wash = (clip ? washClip : washStill).instantiate(document, size(), {}, { shallow: true });
        wash.dataset.z52Wash = bracket.slotId;
        const nodes = span(caps.start, caps.end);
        keepFocus(() => { nodes[0].before(wash); wash.append(...nodes); });
      };
      const save = (next, focus) => {
        const command = rangeCommand(row, bracket, next);
        if (command) void edits.visual(row.id, command, rangeLabel, focus);
        return !!command;
      };
      for (const edge of ["start", "end"]) {
        const cap = caps[edge];
        const original = [...liftAttributes].map(name => [name, cap.getAttribute(name)]);
        if (cap.getAttribute("contenteditable") !== "false") cap.setAttribute("contenteditable", "false");
        cap.setAttribute("tabindex", "0");
        cap.dataset.z52Drag = "";
        const look = on => {
          for (const [name] of original) cap.removeAttribute(name);
          if (on) {
            // Only the lifted look is taken: the bracket keeps its own label, id and glyph.
            const template = focusLook[edge];
            const blank = Object.fromEntries(template.variants[size()].slots.map(slot => [slot.key, ""]));
            const lifted = template.instantiate(document, size(), blank, { shallow: true });
            for (const name of liftAttributes) if (lifted.hasAttribute(name)) cap.setAttribute(name, lifted.getAttribute(name));
            cap.dataset.z52Focus = "";
          } else {
            for (const [name, value] of original) if (value !== null) cap.setAttribute(name, value);
            delete cap.dataset.z52Focus;
          }
        };
        // Keep the last visible preview's splits until the drag ends. A new
        // endpoint may be unavailable after native typing; resolve both before
        // moving either cap, and undo only the splits made by this attempt.
        const resolve = (next) => {
          const checkpoint = splits.length;
          const start = word(next.startIndex);
          const end = start && word(next.endIndexExclusive - 1);
          if (!start || !end) {
            while (splits.length > checkpoint) splits.pop()();
            return null;
          }
          return { start, end };
        };
        const position = (next) => {
          const words = resolve(next);
          if (!words) return false;
          const { start, end } = words;
          place(caps.start, "start", start);
          place(caps.end, "end", end);
          return true;
        };
        // When both caps and the new endpoint share the wash's inline parent,
        // change only the boundary siblings. Cross-style/chunk moves use the
        // original structural paint path to preserve the locked range look.
        const adjustWash = (words) => {
          if (!wash || !wash.contains(caps.start) || !wash.contains(caps.end)) return false;
          const childOf = (node, parent) => {
            while (node && node.parentElement !== parent) node = node.parentElement;
            return node;
          };
          const anchor = anchorOf(words[edge]);
          if (!childOf(anchor, wash) && !childOf(anchor, wash.parentElement)) return false;
          place(cap, edge, words[edge]);
          let boundary = childOf(cap, wash);
          const opposite = childOf(caps[edge === "start" ? "end" : "start"], wash);
          // If both caps now share an inner wrapper, the canonical wash
          // belongs inside that wrapper instead of at this level.
          if (boundary === opposite) return false;
          if (!boundary) {
            boundary = childOf(cap, wash.parentElement);
            if (!boundary || boundary === wash) return false;
            const added = [];
            if (edge === "start") {
              for (let node = boundary; node && node !== wash; node = node.nextSibling) added.push(node);
              if (added.at(-1)?.nextSibling !== wash) return false;
              const first = wash.childNodes[0];
              for (const node of added) wash.insertBefore(node, first);
            } else {
              for (let node = wash.nextSibling; node; node = node.nextSibling) {
                added.push(node);
                if (node === boundary) break;
              }
              if (added.at(-1) !== boundary) return false;
              wash.append(...added);
            }
          }
          if (edge === "start") {
            while (wash.childNodes[0] !== boundary) wash.before(wash.childNodes[0]);
          } else {
            const removed = [];
            for (let node = boundary.nextSibling; node; node = node.nextSibling) removed.push(node);
            for (const node of removed.reverse()) wash.after(node);
          }
          return true;
        };
        const preview = (next) => {
          keepFocus(() => {
            const words = resolve(next);
            if (!words) return;
            if (!adjustWash(words)) {
              unwash();
              place(caps.start, "start", words.start);
              place(caps.end, "end", words.end);
              paint();
            }
            drag.next = next;
          });
          if (drag.next === next) refreshConnectorRow(root, row.id);
        };
        const flush = () => {
          const sample = drag.pending;
          if (drag.frame !== null) view.cancelAnimationFrame(drag.frame);
          drag.frame = null;
          drag.pending = null;
          if (!sample) return;
          const at = index.get(tokenAtPoint(prose, sample.x, sample.y));
          if (at === undefined) return;
          const next = moveBracket(bracket, edge, bracketTarget(edge, at), spoken.length, brackets);
          if (next.startIndex !== drag.next.startIndex || next.endIndexExclusive !== drag.next.endIndexExclusive) preview(next);
        };
        // While dragging, the page's pointer and Escape go to the drag. Pointer
        // capture is not used: washing the range re-parents the bracket, which drops it.
        const during = {
          pointermove: (event) => {
            if (event.pointerId !== drag.pointerId) return;
            event.preventDefault();
            drag.pending = { x: event.clientX, y: event.clientY };
            if (drag.frame === null) drag.frame = view.requestAnimationFrame(flush);
          },
          pointerup: (event) => { if (event.pointerId === drag.pointerId) { event.preventDefault(); end(true); } },
          pointercancel: (event) => { if (event.pointerId === drag.pointerId) end(false); },
          keydown: (event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            end(false);
          },
        };
        const listen = (on) => {
          for (const [name, listener] of Object.entries(during)) {
            if (on) document.addEventListener(name, listener, true);
            else document.removeEventListener(name, listener, true);
          }
        };
        const end = (commit) => {
          if (commit) flush();
          const current = drag;
          if (current.frame !== null) view.cancelAnimationFrame(current.frame);
          drag = null;
          listen(false);
          if (commit && save(current.next)) return;
          if (current.next !== current.from) {
            // Nothing saved: the brackets go back to the saved words.
            unwash();
            keepFocus(() => {
              // The original cap parents belong to Z22, not the drag's
              // temporary splits. Restore their exact positions even when an
              // original word was edited again and no longer resolves.
              const intact = current.places.every(({ parent, next }) =>
                parent.isConnected && (!next || next.parentElement === parent));
              if (intact) {
                for (const { cap, parent, next } of current.places) parent.insertBefore(cap, next);
                restoreRuns();
              } else if (position(current.from)) restoreRuns();
            });
          }
          paint();
          refreshConnectorRow(root, row.id);
        };
        const listeners = {
          focus: () => { if (painting) return; focused = edge; look(true); paint(); },
          blur: () => { if (painting) return; focused = null; look(false); paint(); },
          pointerdown: (event) => {
            if (event.button !== 0 || drag) return;
            // r36 dragOpen/dragClose: the press starts a drag; it neither focuses nor selects.
            event.preventDefault();
            event.stopPropagation();
            const from = { startIndex: bracket.startTokenIndex, endIndexExclusive: bracket.endTokenIndexExclusive };
            unwash();
            const places = [caps.start, caps.end].map(cap => ({ cap, parent: cap.parentElement, next: cap.nextSibling }));
            drag = { bracket, cap, rowId: row.id, pointerId: event.pointerId, from, next: from, places, pending: null, frame: null, cancel: () => end(false) };
            listen(true);
            paint();
            refreshConnectorRow(root, row.id);
          },
          keydown: (event) => {
            // The bracket is not text: keys typed on it never reach the row's typing (DF-50).
            event.stopPropagation();
            if (event.key === "Tab" || event.metaKey || event.ctrlKey) return;
            event.preventDefault();
            if (drag || event.altKey || event.shiftKey || !["ArrowLeft", "ArrowRight"].includes(event.key)) return;
            const at = edge === "start" ? bracket.startTokenIndex : bracket.endTokenIndexExclusive;
            const next = moveBracket(bracket, edge, at + (event.key === "ArrowLeft" ? -1 : 1), spoken.length, brackets);
            save(next, { selector: "#" + CSS.escape(cap.id) });
          },
        };
        for (const [name, listener] of Object.entries(listeners)) cap.addEventListener(name, listener);
        repaints.set(cap, () => { if (!drag) paint(); });
        disposers.push(() => {
          for (const [name, listener] of Object.entries(listeners)) cap.removeEventListener(name, listener);
          if (drag?.cap === cap) { drag = null; listen(false); }
        });
      }
      disposers.push(unwash);
    }
  }
  return {
    dispose() { drag?.cancel(); while (disposers.length) disposers.pop()(); drag = null; },
    resize() {
      for (const node of root.querySelectorAll("[data-z52-wash], [data-z52-focus]")) node.dataset.dfVariant = size();
      if (drag) refreshConnectorRow(root, drag.rowId);
    },
  };
}
