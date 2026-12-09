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
      if (panel) {
        delete panel.dataset.z45CommentsPanel;
        if (originalLabel === null) panel.removeAttribute("aria-label");
        else panel.setAttribute("aria-label", originalLabel);
      }
    };
    const render = () => {
      clear();
      panel = ctx.requireSlot("sidePanel");
      originalLabel = panel.getAttribute("aria-label");
      owned = renderComments(ctx.document, ctx.viewport(), ctx.savedProject.commentPanelView, expanded);
      panel.dataset.z45CommentsPanel = "1";
      panel.setAttribute("aria-label", "Comments");
      panel.append(...owned);
    };
    const toggle = event => {
      const button = event.target.closest?.("[data-cmt-grp]");
      if (!button || !owned?.some(node => node.contains(button))) return;
      const key = button.getAttribute("data-cmt-grp");
      if (expanded.has(key)) expanded.delete(key);
      else expanded.add(key);
      render();
      panel.querySelector(`[data-cmt-grp="${key}"]`)?.focus();
    };
    render();
    panel.addEventListener("click", toggle);
    ctx.defer(() => {
      panel?.removeEventListener("click", toggle);
      clear();
    });
    ctx.onResize(() => {
      const focused = ctx.document.activeElement;
      const key = focused && owned?.some(node => node.contains(focused)) ?
        [["data-cmt-item"], ["data-cmt-grp"], ["data-cmt-side-close"]].map(([name]) => [name, focused.getAttribute(name)])
          .find(([, value]) => value !== null) : null;
      render();
      if (key) panel.querySelector(`[${key[0]}="${CSS.escape(key[1])}"]`)?.focus();
    });
    // Opening the panel puts focus on its first thread or group, as r36's
    // cmToggleView does (`cmFocus("[data-cmt-item], [data-cmt-grp]")`).
    panel.querySelector("[data-cmt-item], [data-cmt-grp]")?.focus();
  },
};
