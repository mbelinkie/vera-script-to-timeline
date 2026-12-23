import { makeReselectButton } from "./z51-reselect-hover.js";
import { canReselect, currentReselectTarget } from "./z51-reselect-model.js";
import { readSelection, snapSelection } from "./z51-selection-toolbar.js";
import { resolveSelection } from "./z51-selection-model.js";
import { selectedSpokenWords } from "../visual-selection.js";
import { projectReturnCards } from "./z35-data.js";
import { claimOverlay, releaseOverlay } from "./z64-overlays.js";

const instructions = "Select new words · Enter to review · Esc keeps the current range";
const navigationKeys = /^(ArrowLeft|ArrowRight|ArrowUp|ArrowDown|Home|End|PageUp|PageDown|Shift|Control|Alt|Meta)$/u;

// This owner never edits prose or the saved sequence. The writer admits only
// opaque intents from an acknowledged, exact-head preview.
export function reselectImpact(row, blocks, projection) {
  const before = projectReturnCards(row, blocks).cards;
  const after = projection?.rows?.find(r => r.blockId === row.id)?.cards;
  if (!after) return "Projected coverage is unavailable.";
  const returns = cards => cards.filter(c => c.compact).map(c => c.slotId);
  const oldReturns = returns(before), newReturns = returns(after);
  const removed = oldReturns.filter(id => !newReturns.includes(id)).length;
  const created = newReturns.filter(id => !oldReturns.includes(id)).length;
  const oc = cards => cards.filter(c => c.kind === "on_camera").reduce((n, c) =>
    n + c.endTokenIndexExclusive - c.startTokenIndex, 0);
  const parts = [];
  if (created) parts.push(created + (created === 1 ? " return point is added." : " return points are added."));
  if (removed) parts.push(removed + (removed === 1 ? " return point is removed." : " return points are removed."));
  if (oc(before) !== oc(after)) parts.push("On Camera changes from " + oc(before) + " to " + oc(after) + " spoken words.");
  return parts.join(" ") || "On Camera and return coverage remains coherent.";
}

export function mountReselect({ root, frame, edits, onOpen, placementOwns = () => false }) {
  const document = root.ownerDocument, window = document.defaultView;
  let active = null, disposed = false, gesture = null;
  const owns = () => !!active;
  const live = state => !disposed && active === state && edits.writable &&
    root.contains(state.prose) && (!state.basis || !!currentReselectTarget(edits.state(), state.basis));
  const make = (tag, marker, text) => {
    const node = document.createElement(tag);
    node.setAttribute(marker, "");
    if (text) node.textContent = text;
    return node;
  };
  const focusFor = (rowId, slotId, hover) => {
    const card = '[data-rowid="' + CSS.escape(rowId) + '"] [data-slot="' + CSS.escape(slotId) + '"]';
    return { find: () => {
      const node = document.querySelector(card);
      if (!node) return null;
      if (!hover) return node.querySelector("[data-vmore]");
      node.focus({ preventScroll: true });
      return node.querySelector("[data-reselect]") ?? node;
    } };
  };
  function setInstruction(state, text) {
    state.message.textContent = text;
    state.controlLabel.textContent = text;
    state.control.setAttribute("aria-label", text);
  }
  function resetControl(state) {
    state.control.setAttribute("aria-pressed", "false");
    state.control.removeAttribute("data-z51-reselect-control");
    if (state.originalId === null) state.control.removeAttribute("id");
    else state.control.setAttribute("id", state.originalId);
    state.controlLabel.textContent = state.originalText;
    if (state.originalLabel === null) state.control.removeAttribute("aria-label");
    else state.control.setAttribute("aria-label", state.originalLabel);
    if (state.temporaryControl) state.control.remove();
  }
  function finish(restore = false, cancelled = true) {
    const state = active;
    if (!state || state.stage === "committing") return;
    active = null;
    releaseOverlay(document, finish);
    state.abort.abort();
    if (state.basis) edits.cancelReselect(state.basis);
    resetControl(state);
    state.panel.remove();
    state.overlay.remove();
    root.removeAttribute("data-z51-reselect-active");
    if (state.description === null) state.prose.removeAttribute("aria-describedby");
    else state.prose.setAttribute("aria-describedby", state.description);
    document.getSelection()?.removeAllRanges();
    if (restore) {
      const control = state.focus.find();
      control?.focus({ preventScroll: true });
      if (cancelled) {
        // The announcement remains outside the removed transient panel.
        status.textContent = "Reselect cancelled. The range didn’t change.";
      }
      void state.release({ ...state.focus, ifActive: control });
    } else void state.release();
  }
  const status = make("div", "data-z51-reselect-announcement");
  status.setAttribute("role", "status");
  frame.append(status);
  function layout() {
    const state = active;
    if (!state) return;
    const at = state.card.getBoundingClientRect();
    const scroller = document.getElementById("next-page-scroller")?.getBoundingClientRect();
    const width = Math.min(300, window.innerWidth - 16), left = Math.max(8, Math.min(at.right - width, window.innerWidth - width - 8));
    const height = state.panel.getBoundingClientRect().height;
    Object.assign(state.panel.style, { left: left + "px", width: width + "px",
      top: Math.max(scroller?.top ?? 8, Math.min(at.bottom + 6, (scroller?.bottom ?? window.innerHeight) - height - 8)) + "px" });
    const rects = state.range ? [...state.range.getClientRects()] : [];
    const boxes = rects.filter(box => box.width && box.height && (!scroller || box.bottom > scroller.top && box.top < scroller.bottom))
      .map(box => {
        const node = make("span", "data-z51-reselect-highlight");
        const top = Math.max(box.top, scroller?.top ?? 0), bottom = Math.min(box.bottom, scroller?.bottom ?? window.innerHeight);
        Object.assign(node.style, { left: box.left + "px", top: top + "px", width: box.width + "px", height: Math.max(0, bottom - top) + "px" });
        return node;
      });
    state.overlay.replaceChildren(...boxes);
  }
  function selection(state) {
    const selected = readSelection(root, document.getSelection());
    if (!selected?.target || selected.prose !== state.prose || selected.target.rowId !== state.rowId) return null;
    const row = edits.state().document.activeDraft.blocks.find(b => b.id === state.rowId);
    const words = row?.text === selected.target.text && selectedSpokenWords(row, selected.target.selection, true);
    return words ? { selected, words } : null;
  }
  function update() {
    const state = active;
    if (state?.stage !== "selecting") return;
    if (!live(state)) { finish(false); return; }
    const next = selection(state);
    const row = edits.state().document.activeDraft.blocks.find(b => b.id === state.rowId);
    const count = next && row.tokens.filter(t => t.spoken !== false && t.startOffset >= next.words.startOffset && t.endOffset <= next.words.endOffset).length;
    setInstruction(state, count ? count + (count === 1 ? " word" : " words") + " selected · Enter to review · Esc cancels" : instructions);
  }
  async function review() {
    const state = active;
    if (state?.stage !== "selecting" || !live(state)) return;
    const next = selection(state);
    if (!next) { setInstruction(state, "Select spoken words within this row."); return; }
    state.stage = "reviewing";
    snapSelection(state.prose, document.getSelection(), next.words);
    state.range = document.getSelection().getRangeAt(0).cloneRange();
    document.getSelection()?.removeAllRanges();
    state.panel.hidden = false;
    state.title.textContent = "Checking new range…";
    state.message.textContent = "Checking projected On Camera and returns…";
    state.cancel.focus({ preventScroll: true });
    layout();
    const snapshot = await edits.captureSelection(next.selected.target);
    if (!live(state)) { if (active === state) finish(false); return; }
    const words = resolveSelection(edits.state().document, snapshot);
    if (!words || words.startTokenId !== next.words.startTokenId || words.endTokenId !== next.words.endTokenId) {
      state.message.textContent = "The selected words changed; cancel and start again.";
      return;
    }
    const result = await edits.previewReselect(state.basis, snapshot, state.abort.signal);
    if (!live(state)) { if (active === state) finish(false); return; }
    if (!result.ok) { state.message.textContent = result.reason; return; }
    state.result = result;
    const blocks = edits.state().document.activeDraft.blocks;
    const row = blocks.find(b => b.id === state.rowId);
    const countLabel = result.wordCount + (result.wordCount === 1 ? " word" : " words");
    state.title.textContent = "New range highlighted in the script · " + countLabel;
    const visual = currentReselectTarget(edits.state(), state.basis);
    const name = visual?.kind === "clip" ? "this footage" : "this still";
    const first = row.tokens.filter(t => t.spoken !== false).findIndex(t => t.id === words.startTokenId);
    const swapCard = result.swap?.ok && projectReturnCards(row, blocks).cards.find(c =>
      c.slotId !== state.slotId && !c.compact && c.startTokenIndex === first &&
      c.endTokenIndexExclusive === first + result.wordCount);
    const swapSlot = swapCard && row.primaryVisualSequence.slots.find(slot => slot.id === swapCard.slotId);
    const other = swapSlot?.payload?.source?.title || "another visual";
    state.message.textContent = result.swap?.ok
      ? "That’s exactly the range of " + other + ". Swap ranges exchanges only the two placements’ words; sources, trims and comments stay with each visual. Set range makes room instead."
      : "Set range moves " + name + " to the highlighted words and makes room for the visuals around it.";
    if (result.set?.ok) state.message.textContent += " " + reselectImpact(row, blocks, result.set.projection);
    state.controlLabel.textContent = countLabel + " selected";
    state.control.setAttribute("aria-label", countLabel + " selected");
    for (const [key, button] of [["swap", state.swap], ["set", state.set]]) {
      button.hidden = !result[key]?.ok;
      button.disabled = !result[key]?.ok;
    }
    layout();
    (result.swap?.ok ? state.swap : state.set).focus({ preventScroll: true });
  }
  async function confirm(state, choice) {
    if (state.stage !== "reviewing" || !live(state) || !state.result?.[choice]?.ok) return;
    state.stage = "committing";
    state.swap.disabled = state.set.disabled = state.cancel.disabled = true;
    state.message.textContent = "Saving range…";
    // Do not abort or cancel a dispatched command on the subsequent remount.
    let result;
    try {
      result = await edits.visual(state.rowId, state.result[choice].intent,
        choice === "swap" ? "Swap ranges" : "Reselect visual range", state.focus);
    } catch {
      result = { ok: false, message: "Could not verify the save. Check the current range before trying again." };
    }
    if (active === state) {
      state.stage = "finished";
      finish(true, false);
      if (!result?.ok) status.textContent = result?.message || "The range could not be saved.";
    }
  }
  async function begin(rowId, slotId, opener) {
    if (disposed || !edits.writable || placementOwns() || active?.stage === "committing" ||
        !canReselect(edits.state()?.document, rowId, slotId)) return false;
    const prose = root.querySelector('[data-prose="' + CSS.escape(rowId) + '"]');
    const card = opener.closest("[data-slot]");
    const payloadId = card?.getAttribute("data-next-card-payload");
    if (!prose?.isContentEditable || !root.contains(opener) || !payloadId ||
        card.getAttribute("data-slot") !== slotId ||
        card.closest("[data-rowid]")?.getAttribute("data-rowid") !== rowId) return false;
    const release = edits.holdBlurRefresh();
    finish(false);
    claimOverlay(document, finish);
    onOpen?.();
    let control = card.querySelector("[data-reselect]");
    const temporaryControl = !control;
    if (!control) {
      control = makeReselectButton(document, window.innerWidth <= 1024 ? "1024x768" : "1280x800", slotId, "Reselect range");
      card.insertBefore(control, card.children[1]);
    }
    const controlLabel = control.children[0] ?? control;
    const originalText = controlLabel.textContent, originalLabel = control.getAttribute("aria-label"), originalId = control.getAttribute("id");
    control.setAttribute("aria-pressed", "true");
    control.setAttribute("data-z51-reselect-control", "");
    const panel = make("div", "data-z51-reselect-panel"), overlay = make("div", "data-z51-reselect-overlay");
    overlay.setAttribute("aria-hidden", "true");
    panel.hidden = true;
    panel.setAttribute("role", "alertdialog");
    panel.setAttribute("aria-labelledby", "z51-reselect-title");
    panel.setAttribute("aria-describedby", "z51-reselect-message");
    const title = make("p", "data-z51-reselect-title");
    title.id = "z51-reselect-title";
    const message = make("p", "data-z51-reselect-message", instructions);
    message.id = "z51-reselect-message";
    message.setAttribute("role", "status");
    const swap = make("button", "data-z51-reselect-swap", "Swap ranges");
    const set = make("button", "data-z51-reselect-set", "Set range");
    const cancel = make("button", "data-z51-reselect-cancel", "Cancel");
    for (const b of [swap, set, cancel]) b.type = "button";
    swap.hidden = set.hidden = swap.disabled = set.disabled = true;
    const actions = make("div", "data-z51-reselect-actions");
    actions.append(swap, set, cancel);
    panel.append(title, message, actions);
    const state = { rowId, slotId, prose, card, control, controlLabel, originalText, originalLabel, originalId, temporaryControl, title, panel, overlay, message, swap, set, cancel, release,
      focus: focusFor(rowId, slotId, opener.hasAttribute("data-reselect")), abort: new window.AbortController(),
      stage: "opening", description: prose.getAttribute("aria-describedby") };
    active = state;
    setInstruction(state, instructions);
    root.setAttribute("data-z51-reselect-active", "");
    frame.append(overlay, panel);
    control.setAttribute("id", "z51-reselect-instruction");
    prose.setAttribute("aria-describedby", "z51-reselect-instruction");
    status.textContent = "";
    cancel.addEventListener("click", () => finish(true));
    set.addEventListener("click", () => void confirm(state, "set"));
    swap.addEventListener("click", () => void confirm(state, "swap"));
    layout();
    await edits.settled();
    if (!live(state)) { if (active === state) finish(false); return false; }
    state.basis = edits.captureReselect(rowId, slotId);
    if (!state.basis || state.basis.payloadId !== payloadId) {
      finish(true, false); status.textContent = "The saved visual changed or is not acknowledged. Start Reselect again."; return false;
    }
    state.stage = "selecting";
    document.getSelection()?.removeAllRanges();
    prose.focus({ preventScroll: true });
    return true;
  }
  const hoverButton = target => target?.closest?.("[data-reselect]");
  const endGesture = () => { const held = gesture; gesture = null; if (held) { window.clearTimeout(held.timer); void held.release(); } };
  const stop = event => { event.preventDefault(); event.stopImmediatePropagation(); };
  const pointerdown = event => {
    const button = hoverButton(event.target);
    if (button && root.contains(button) && event.isPrimary && event.button === 0) {
      endGesture();
      gesture = { id: event.pointerId, release: edits.holdBlurRefresh() };
      return;
    }
    if (!active) return;
    if (active.panel.contains(event.target)) return;
    if (active.stage === "selecting" && active.prose.contains(event.target)) {
      if (event.target.closest?.("[data-cap]") || event.target.closest?.("[data-z52-drag]")) stop(event);
      return;
    }
    if (active.stage === "committing") { if (root.contains(event.target)) stop(event); return; }
    // Review stays frozen until explicit confirmation or cancellation.
    if (active.prose.contains(event.target)) { stop(event); return; }
    if (active.stage === "selecting" && event.target.closest?.("[data-prose]")) { stop(event); setInstruction(active, "Select spoken words within this row."); return; }
    finish(false);
  };
  const pointerup = event => {
    if (gesture?.id === event.pointerId) gesture.timer = window.setTimeout(endGesture, 0);
  };
  const click = event => {
    if (active?.stage === "committing" && root.contains(event.target)) { stop(event); endGesture(); return; }
    const button = hoverButton(event.target);
    if (!button || !root.contains(button)) return;
    stop(event);
    const rowId = button.closest("[data-rowid]")?.getAttribute("data-rowid");
    if (active?.control === button) finish(true);
    else if (rowId) void begin(rowId, button.getAttribute("data-reselect"), button);
    endGesture();
  };
  const keydown = event => {
    const state = active;
    if (!state) return;
    if (event.key === "Escape") { stop(event); finish(true); return; }
    if (state.panel.contains(event.target)) {
      if (state.stage === "selecting" && event.key === "Tab" && event.shiftKey) {
        stop(event); state.prose.focus({ preventScroll: true });
      }
      return;
    }
    if (!root.contains(event.target)) return;
    if (event.target === state.control && state.stage === "selecting") {
      if (event.key === "Tab" && event.shiftKey) { stop(event); state.prose.focus({ preventScroll: true }); }
      else if (event.key === "Enter" || event.key === " ") { stop(event); finish(true); }
      return;
    }
    if (state.stage === "selecting" && state.prose.contains(event.target)) {
      if (event.key === "Enter") { stop(event); void review(); return; }
      if (event.key === "Tab") { stop(event); state.control.focus({ preventScroll: true }); return; }
      if (navigationKeys.test(event.key) && !event.isComposing) return;
    }
    stop(event);
  };
  const guardInput = event => { if (active && root.contains(event.target)) stop(event); };
  const mouseup = event => { if (active?.stage === "selecting" && active.prose.contains(event.target)) void review(); };
  const changed = () => { if (active && active.stage !== "committing" && !live(active)) finish(false); };
  const blur = () => { endGesture(); finish(false); };
  const listeners = { pointerdown, pointerup, pointercancel: endGesture, click, keydown, beforeinput: guardInput,
    paste: guardInput, cut: guardInput, drop: guardInput, input: guardInput, compositionstart: guardInput, compositionend: guardInput };
  for (const [name, listener] of Object.entries(listeners)) document.addEventListener(name, listener, true);
  document.addEventListener("mouseup", mouseup);
  document.addEventListener("selectionchange", update);
  document.addEventListener("scroll", layout, true);
  window.addEventListener("blur", blur);
  const unsubscribe = edits.subscribe?.(changed);
  return { begin, owns, close: () => finish(false), resize: layout, dispose() {
    disposed = true;
    endGesture();
    if (active?.stage === "committing") {
      // The queued writer owns the dispatch, but the disposed mount owns its DOM/hold.
      const state = active;
      active = null;
      releaseOverlay(document, finish);
      resetControl(state);
      state.panel.remove(); state.overlay.remove();
      root.removeAttribute("data-z51-reselect-active");
      void state.release();
    } else finish(false);
    status.remove();
    unsubscribe?.();
    for (const [name, listener] of Object.entries(listeners)) document.removeEventListener(name, listener, true);
    document.removeEventListener("mouseup", mouseup);
    document.removeEventListener("selectionchange", update);
    document.removeEventListener("scroll", layout, true);
    window.removeEventListener("blur", blur);
  } };
}
