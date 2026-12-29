import * as template from "./z64-toast-undo.generated.js";
import { createToastClock, toastCanUndo } from "./z64-overlay-model.js";

export function renderToast(document, viewport, receipt, actionable) {
  const values = {
    "0:aria-live": "polite", "0:data-cmt-toast": "1",
    "0.0.0.0:text": receipt.message, "0.1:data-cmt-undo": "1", "0.1.0:text": "Undo",
    "0.2:data-cmt-toast-x": "1", "0.2:aria-label": "Dismiss notification", "0.2.0:text": "×",
  };
  const root = template.instantiate(document, viewport, values, { shallow: true });
  root.append(template.instantiate(document, viewport, values, { path: "0.0" }));
  if (receipt.addNote) {
    const button = template.instantiate(document, viewport, { ...values, "0.1.0:text": "Add note" }, { path: "0.1" });
    button.removeAttribute("data-cmt-undo");
    button.dataset.takesToastNote = "";
    root.append(button);
  }
  if (actionable) root.append(template.instantiate(document, viewport, values, { path: "0.1" }));
  root.append(template.instantiate(document, viewport, values, { path: "0.2" }));
  return root;
}

// Receipts arrive after the action's redraw. Subsequent script remounts dispose
// the visible toast and its timer; resize also dismisses the live toast.
export function mountToast({ document, frame, edits, viewport, onResize }, clockOptions = {}) {
  let root, receipt, priorFocus, disposed = false;
  const clock = createToastClock({ ...clockOptions, expire: dismiss });
  const usable = node => node?.isConnected && node !== document.body &&
    node !== document.documentElement && !node.disabled && typeof node.focus === "function";
  function restoreFocus(prior) {
    if (usable(prior)) {
      prior.focus({ preventScroll: true });
      if (document.activeElement === prior) return;
    }
    const fallback = document.querySelector("[data-vs-btn]");
    if (usable(fallback)) fallback.focus({ preventScroll: true });
  }
  function dismiss(restore = false) {
    const node = root, prior = priorFocus;
    const ownedFocus = restore && node?.contains(document.activeElement);
    // Removal can itself fire focusout. Retire the node before that happens.
    root = receipt = priorFocus = undefined;
    clock.clear();
    node?.remove();
    if (ownedFocus) restoreFocus(prior);
  }
  function show(next) {
    if (disposed) return;
    dismiss();
    receipt = next;
    if (usable(document.activeElement)) priorFocus = document.activeElement;
    root = renderToast(document, viewport(), next, toastCanUndo(next, edits.state()));
    const node = root;
    const live = () => !disposed && root === node;
    root.addEventListener("pointerenter", () => { if (live()) clock.hold("pointer", true); });
    root.addEventListener("pointerleave", () => { if (live()) clock.hold("pointer", false); });
    root.addEventListener("focusin", event => {
      if (!live()) return;
      if (!node.contains(event.relatedTarget) && usable(event.relatedTarget)) priorFocus = event.relatedTarget;
      clock.hold("focus", true);
    });
    root.addEventListener("focusout", event => { if (live() && !node.contains(event.relatedTarget)) clock.hold("focus", false); });
    root.addEventListener("keydown", event => {
      if (live() && event.key === "Escape") { event.preventDefault(); event.stopPropagation(); dismiss(true); }
    });
    root.addEventListener("click", event => {
      if (!live()) return;
      if (event.target.closest("[data-cmt-toast-x]")) dismiss(true);
      else if (event.target.closest("[data-takes-toast-note]")) {
        const addNote = receipt.addNote;
        dismiss(true);
        addNote?.();
      } else if (event.target.closest("[data-cmt-undo]")) {
        const target = receipt;
        if (!node.contains(event.target) || !toastCanUndo(target, edits.state())) return;
        dismiss(true);
        void edits.undoAction(target.undoToken);
      }
    });
    frame.append(root);
    clock.show(next.kind);
  }
  const unsubscribeReceipt = edits.subscribeReceipt(show);
  const unsubscribeState = edits.subscribe(state => {
    if (receipt?.kind === "action" && !toastCanUndo(receipt, state)) {
      const button = root?.querySelector("[data-cmt-undo]");
      if (button?.contains(document.activeElement)) {
        const close = root.querySelector("[data-cmt-toast-x]");
        close?.focus({ preventScroll: true });
        if (document.activeElement !== close) restoreFocus(priorFocus);
      }
      button?.remove();
    }
  });
  onResize(() => dismiss(true));
  return () => { disposed = true; unsubscribeReceipt(); unsubscribeState(); dismiss(); };
}
