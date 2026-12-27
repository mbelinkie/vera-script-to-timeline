import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
import { beginRowRange, chooseRowRange, sameRowIntent, staleRangeMessage, rowDeleteNeedsConfirmation } from "./z57-row-range.js";

// A selection belongs to this mount only. The writer independently validates
// the exact confirmed intent when the queued command actually executes.
export function mountRowRange({ root, edits, buttonFor, dispatch, busy }) {
  const document = root.ownerDocument;
  let selection = null, toolbar = null, status, remove, stash;
  const labels = new Map();
  const bands = () => [...root.querySelectorAll("[data-rowband]")];
  const model = () => edits.state()?.document;
  const close = (focus = false) => {
    releaseOverlay(document, close);
    const anchor = selection?.anchorId;
    selection = null;
    toolbar?.remove();
    toolbar = null;
    for (const band of bands()) band.removeAttribute("data-z57-range-selected");
    for (const [button, { label, popup }] of labels) {
      button.removeAttribute("data-z57-range-end");
      if (label === null) button.removeAttribute("aria-label");
      else button.setAttribute("aria-label", label);
      if (popup !== null) button.setAttribute("aria-haspopup", popup);
    }
    labels.clear();
    if (focus && anchor) buttonFor(anchor)?.focus();
  };
  const render = () => {
    const count = selection.intent?.rowIds.length ?? 0;
    const ids = new Set(selection.intent?.rowIds);
    for (const band of bands()) {
      if (ids.has(band.getAttribute("data-rowband"))) band.setAttribute("data-z57-range-selected", "");
      else band.removeAttribute("data-z57-range-selected");
    }
    status.textContent = selection.message || (selection.confirmed
      ? count + (count === 1 ? " row selected." : " rows selected.")
      : "Choose the last row in this section. Use ↑/↓ and Enter, or click a row.");
    remove.textContent = count > 1 ? "Delete group" : "Delete row";
    remove.disabled = !selection.confirmed || !count;
    stash.disabled = !selection.confirmed || count < 2;
  };
  const live = () => {
    if (!selection) return false;
    if (!edits.writable || !sameRowIntent(model(), selection.intent)) {
      // Keep a useful refusal visible until dismissal; never rebase implicitly.
      if (!edits.writable) close(false);
      else {
        selection = { ...selection, intent: null, confirmed: false, message: staleRangeMessage };
        render();
      }
      return false;
    }
    return true;
  };
  const choose = (id, confirmed) => {
    if (!live()) return;
    selection = chooseRowRange(model(), selection, id, confirmed);
    render();
    if (selection.confirmed) remove.focus();
    else buttonFor(selection.focusId)?.focus();
  };
  const makeButton = (text, key, action) => {
    const owner = toolbar;
    const button = document.createElement("button");
    button.setAttribute("type", "button");
    button.setAttribute("data-z57-range-action", key);
    button.textContent = text;
    button.addEventListener("click", () => { if (toolbar === owner && !button.disabled) action(); });
    return button;
  };
  const act = action => {
    if (!live() || busy() || !selection.confirmed ||
        (action === "stash-group" && selection.intent.rowIds.length < 2)) return;
    const { intent, anchorId } = selection;
    const ask = intent.rowIds.length > 1 || rowDeleteNeedsConfirmation(
      model().activeDraft.blocks.find(row => row.id === intent.rowIds[0]));
    close(false);
    dispatch(action, intent, anchorId, ask);
  };
  const start = (id, basis) => {
    if (!edits.writable || busy() || !sameRowIntent(model(), basis)) return false;
    const initial = beginRowRange(model(), id);
    if (!initial) return false;
    close(false);
    claimOverlay(document, close);
    selection = initial;
    toolbar = document.createElement("div");
    toolbar.setAttribute("data-z57-range", "");
    toolbar.setAttribute("role", "group");
    toolbar.setAttribute("aria-label", "Script row range");
    status = document.createElement("span");
    status.setAttribute("role", "status");
    remove = makeButton("Delete row", "delete", () => act("delete"));
    stash = makeButton("Stash group", "stash-group", () => act("stash-group"));
    const cancel = makeButton("Cancel", "cancel", () => close(true));
    toolbar.append(status, remove, stash, cancel);
    if (root.children[0]) root.children[0].before(toolbar);
    else root.append(toolbar);
    for (const band of bands()) {
      const button = buttonFor(band.getAttribute("data-rowband"));
      if (!button) continue;
      const label = button.getAttribute("aria-label");
      labels.set(button, { label, popup: button.getAttribute("aria-haspopup") });
      button.removeAttribute("aria-haspopup");
      button.setAttribute("data-z57-range-end", "");
      button.setAttribute("aria-label", "Choose range endpoint: " + (label ?? band.getAttribute("data-rowband")));
    }
    render();
    buttonFor(id)?.focus();
    return true;
  };
  const endpoint = target => {
    const band = target.closest?.("[data-rowband]");
    if (!band || !root.contains(band)) return null;
    // Explicit endpoint buttons and non-control row surfaces select; other
    // authoring controls keep their own behavior and dismiss the range.
    const control = target.closest?.("button, input, textarea, select, a, [role=\"button\"], [role=\"menuitem\"]");
    return !control || control === buttonFor(band.getAttribute("data-rowband")) ? band : null;
  };
  const click = event => {
    if (!selection || toolbar.contains(event.target)) return false;
    const band = endpoint(event.target);
    if (!band) { close(false); return false; }
    event.preventDefault();
    event.stopPropagation();
    choose(band.getAttribute("data-rowband"), true);
    return true;
  };
  const pointerdown = event => {
    if (!selection || toolbar.contains(event.target)) return;
    const band = endpoint(event.target);
    if (!band) close(false);
    else if (!event.target.closest?.("[data-z57-range-end]")) event.preventDefault();
  };
  const focusin = event => {
    if (selection && !toolbar.contains(event.target) &&
        !event.target.closest?.("[data-z57-range-end]")) close(false);
  };
  const keydown = event => {
    if (!selection || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
    const trigger = event.target.closest?.("[data-z57-range-end]");
    const inToolbar = toolbar.contains(event.target);
    if (!trigger && !inToolbar) return;
    if (event.key === "Escape") {
      event.preventDefault(); event.stopPropagation(); close(true); return;
    }
    if (!trigger || !["ArrowUp", "ArrowDown", "Enter"].includes(event.key)) return;
    event.preventDefault(); event.stopPropagation();
    const id = trigger.getAttribute("data-rowmenu");
    if (event.key === "Enter") { choose(id, true); return; }
    const ids = bands().map(band => band.getAttribute("data-rowband"));
    const next = ids[ids.indexOf(id) + (event.key === "ArrowUp" ? -1 : 1)];
    if (next) choose(next, false);
  };
  const unsubscribe = edits.subscribe?.(() => { if (selection) live(); });
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("focusin", focusin, true);
  document.addEventListener("keydown", keydown, true);
  return { start, click, close, dispose() {
    close(false);
    unsubscribe?.();
    document.removeEventListener("pointerdown", pointerdown, true);
    document.removeEventListener("focusin", focusin, true);
    document.removeEventListener("keydown", keydown, true);
  } };
}
