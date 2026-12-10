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
  let open = false;
  const caret = () => host.querySelector("[data-undomenu]");
  const decorate = () => {
    const button = caret();
    if (!button) return;
    button.removeAttribute("data-z11-unwired");
    button.setAttribute("aria-expanded", String(open));
    host.querySelector("[data-undolist]")?.remove();
    if (open) {
      const labels = edits.state()?.undo.map(entry => entry.label) ?? [];
      button.parentElement.append(renderUndoMenu(document, compact.matches ? "1024x768" : "1280x800", labels));
    }
  };
  const toggle = (next) => { open = next; decorate(); };
  const click = (event) => {
    if (event.target.closest?.("[data-undomenu]")) { toggle(!open); return; }
    const item = event.target.closest?.("[data-undolist] [data-z50-steps]");
    if (!item) return;
    toggle(false);
    void edits.undo("menu", Number(item.getAttribute("data-z50-steps")));
  };
  const pointerdown = (event) => { if (open && !event.target.closest?.("[data-undolist], [data-undomenu]")) toggle(false); };
  const keydown = (event) => {
    if (!open || event.key !== "Escape") return;
    toggle(false);
    caret()?.focus();
  };
  host.addEventListener("click", click);
  document.addEventListener("pointerdown", pointerdown, true);
  document.addEventListener("keydown", keydown);
  return {
    decorate,
    stop() {
      host.removeEventListener("click", click);
      document.removeEventListener("pointerdown", pointerdown, true);
      document.removeEventListener("keydown", keydown);
    },
  };
}
