import { claimOverlay, releaseOverlay } from "./z64-overlays.js";
// DF-50 (#1157): r36's recent-actions menu, the ▾ next to Undo. It lists this
// session's Undo steps, newest first; picking one undoes everything through it
// (r36 undoThrough). Lifted from r36: the menu's own box (a shell), its heading,
// and one menu item, repeated per step.
import * as heading from "./z50-undo-heading.generated.js";
import * as item from "./z50-undo-item.generated.js";
import * as shell from "./z50-undo-menu.generated.js";

const headingText = "Undo through — newest first";

/** `labels` are the Undo steps, oldest first, as the writer keeps them. */
export function renderUndoMenu(document, viewport, labels) {
  const menu = shell.instantiate(document, viewport,
    { "0:data-undolist": "1", "0:aria-label": "Recent actions, newest first" });
  menu.append(heading.instantiate(document, viewport, { "0.0:text": headingText }));
  labels.slice().reverse().slice(0, 20).forEach((label, index) => {
    const entry = item.instantiate(document, viewport,
      { "0.0.0.0:text": String(index + 1), "0.1.0.0:text": label });
    entry.setAttribute("data-z50-steps", String(index + 1));
    menu.append(entry);
  });
  return menu;
}

/** The ▾ toggles the menu; it closes on a pick, Escape, or a press outside it. */
export function mountUndoMenu(host, edits, compact) {
  const document = host.ownerDocument;
  let open = false, renderedLabels = null, renderedSize = null, releaseBlur = null;
  let outside = null, outsideTimer = null;
  const caret = () => host.querySelector("[data-undomenu]");
  const decorate = () => {
    const button = caret();
    if (!button) return;
    button.setAttribute("data-audit-controller", "true");
    button.removeAttribute("data-z11-unwired");
    button.setAttribute("aria-expanded", String(open));
    const existing = host.querySelector("[data-undolist]");
    const size = compact.matches ? "1024x768" : "1280x800";
    const labels = edits.state()?.undo.map(entry => entry.label) ?? [];
    // A writer change must not silently retarget the menu item under the pointer.
    if (open && existing && JSON.stringify(labels) !== renderedLabels) { close(true); return; }
    if (open && existing && renderedSize === size) return;
    existing?.remove();
    if (open) {
      renderedLabels = JSON.stringify(labels);
      renderedSize = size;
      button.parentElement.append(renderUndoMenu(document, size, labels));
    }
  };
  const close = (restore, deferRelease = false) => {
    releaseOverlay(document, close);
    open = false; decorate();
    const button = caret();
    if (restore) button?.focus({ preventScroll: true });
    const release = releaseBlur;
    releaseBlur = null;
    // A pick or outside pointer gesture must finish before a blur refresh.
    if (deferRelease) return release;
    void release?.(restore && button ? { selector: "#next-z11-row2 [data-undomenu]", ifActive: button } : undefined);
  };
  const toggle = (next) => {
    if (!next) { close(true); return; }
    claimOverlay(document, close);
    // Pointerdown deliberately keeps narration focused until the click arrives.
    // Transfer focus now, holding the dirty-prose refresh until dismissal or Undo.
    releaseBlur = edits.holdBlurRefresh();
    open = true; decorate();
    caret()?.focus({ preventScroll: true });
  };
  const click = (event) => {
    if (event.target.closest?.("[data-undomenu]")) {
      if (!open && edits.state()?.lock?.on && !edits.writable) return;
      toggle(!open);
      if (open && event.detail === 0) host.querySelector("[data-z50-steps]")?.focus();
      return;
    }
    const item = event.target.closest?.("[data-undolist] [data-z50-steps]");
    if (!item) return;
    const release = close(false, true);
    void edits.undo("menu", Number(item.getAttribute("data-z50-steps"))).finally(() => release?.());
  };
  const finishOutside = () => {
    if (outsideTimer !== null) document.defaultView.clearTimeout(outsideTimer);
    outsideTimer = null;
    const release = outside?.release;
    outside = null;
    void release?.();
  };
  const pointerdown = (event) => {
    if (!open || event.target.closest?.("[data-undolist], [data-undomenu]")) return;
    finishOutside();
    // Don't replace the newly pressed control before its native click arrives.
    const release = close(false, true);
    if (release) outside = { pointerId: event.pointerId, release };
  };
  const pointerup = (event) => {
    if (outside?.pointerId === event.pointerId && outsideTimer === null)
      outsideTimer = document.defaultView.setTimeout(finishOutside, 0);
  };
  const pointercancel = (event) => { if (outside?.pointerId === event.pointerId) finishOutside(); };
  const focusin = (event) => {
    if (open && !(caret()?.contains(event.target) || host.querySelector("[data-undolist]")?.contains(event.target))) close(false);
  };
  const keydown = (event) => {
    if (!open || !(caret()?.contains(event.target) || host.querySelector("[data-undolist]")?.contains(event.target))) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
    if (event.key === "Tab") { close(true); return; }
    if (!/^(ArrowDown|ArrowUp|Home|End)$/u.test(event.key)) return;
    const items = [...host.querySelectorAll("[data-z50-steps]")];
    if (!items.length) return;
    event.preventDefault();
    const at = items.indexOf(document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 :
      event.key === "ArrowDown" ? (at + 1) % items.length : at <= 0 ? items.length - 1 : at - 1;
    items[next].focus();
  };
  host.addEventListener("click", click);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("pointerup", pointerup, true);
  document.addEventListener("pointercancel", pointercancel, true);
  document.addEventListener("focusin", focusin);
  document.defaultView?.addEventListener("blur", finishOutside);
  document.addEventListener("keydown", keydown);
  return {
    decorate,
    stop() {
      close(false);
      finishOutside();
      host.removeEventListener("click", click);
      document.removeEventListener("pointerdown", pointerdown, true);
      document.removeEventListener("pointerup", pointerup, true);
      document.removeEventListener("pointercancel", pointercancel, true);
      document.removeEventListener("focusin", focusin);
      document.defaultView?.removeEventListener("blur", finishOutside);
      document.removeEventListener("keydown", keydown);
    },
  };
}
