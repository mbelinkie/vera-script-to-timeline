import { row2Selected } from "./z11-row2-data.js";
import { renderComments } from "./z45-comments.js";

export default {
  id: "z45-comments",
  styleOrder: 145,
  styles: ["z45-comments-header.generated.css", "z45-comments-list.generated.css", "z45-comments.css"],
  mount(ctx) {
    if (row2Selected(ctx.savedProject.headerContext?.role, ctx.params.get("z11-state")) !== "comments") return;
    let owned, panel, originalLabel;
    // Orphaned and Resolved start collapsed (r36 `cmGrp`); opening one is view state only.
    const expanded = new Set();
    const clear = () => {
      for (const node of owned ?? []) node.remove();
      owned = undefined;
      if (panel) {
        delete panel.dataset.z45CommentsPanel;
        if (originalLabel === null) panel.removeAttribute("aria-label");
        else panel.setAttribute("aria-label", originalLabel);
      }
    };
    // Z12 rebuilds the side panel on a resize before this region renders again,
    // so the reader's place is kept here, not read back from the old nodes.
    let place = null;
    const placeOf = node => [["data-cmt-item"], ["data-cmt-grp"], ["data-cmt-side-close"]]
      .map(([name]) => [name, node.getAttribute?.(name)]).find(([, value]) => value != null) ?? null;
    const focusPlace = () => {
      if (place) panel.querySelector(`[${place[0]}="${CSS.escape(place[1])}"]`)?.focus();
    };
    const focusin = event => { place = placeOf(event.target); };
    const focusout = event => {
      if (event.relatedTarget && !owned?.some(node => node.contains(event.relatedTarget))) place = null;
    };
    const click = event => {
      const button = event.target.closest?.("[data-cmt-grp]");
      if (!button) return;
      const key = button.getAttribute("data-cmt-grp");
      if (expanded.has(key)) expanded.delete(key);
      else expanded.add(key);
      render();
      place = ["data-cmt-grp", key];
      focusPlace();
    };
    const render = () => {
      clear();
      panel = ctx.requireSlot("sidePanel");
      originalLabel = panel.getAttribute("aria-label");
      owned = renderComments(ctx.document, ctx.viewport(), ctx.savedProject.commentPanelView, expanded);
      for (const node of owned) {
        node.addEventListener("click", click);
        node.addEventListener("focusin", focusin);
        node.addEventListener("focusout", focusout);
      }
      panel.dataset.z45CommentsPanel = "1";
      panel.setAttribute("aria-label", "Comments");
      panel.append(...owned);
    };
    render();
    ctx.defer(clear);
    ctx.onResize(() => {
      const active = ctx.document.activeElement;
      const lost = !active || active === ctx.document.body || owned?.some(node => node.contains(active));
      render();
      if (lost) focusPlace();
    });
    // Opening the panel puts focus on its first thread or group, as r36's
    // cmToggleView does (`cmFocus("[data-cmt-item], [data-cmt-grp]")`).
    panel.querySelector("[data-cmt-item], [data-cmt-grp]")?.focus();
  },
};
