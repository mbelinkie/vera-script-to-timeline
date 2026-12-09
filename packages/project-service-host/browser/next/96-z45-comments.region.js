import { row2Selected } from "./z11-row2-data.js";
import { renderComments } from "./z45-comments.js";

export default {
  id: "z45-comments",
  styleOrder: 145,
  styles: ["z45-comments-header.generated.css", "z45-comments-list.generated.css"],
  async read(ctx, get, scope) {
    const { readCommentPanel } = await import("./z45-comments-model.js");
    const saved = ctx.savedProject;
    const showing = row2Selected(saved.headerContext?.role, ctx.params.get("z11-state")) === "comments";
    // Row 2 always needs the authoritative active count, but hidden panels retain no snippets.
    saved.commentPanelView = await readCommentPanel(get, saved.head, saved.headerContext?.mode, scope, showing);
  },
  mount(ctx) {
    if (row2Selected(ctx.savedProject.headerContext?.role, ctx.params.get("z11-state")) !== "comments") return;
    let owned, panel, originalLabel;
    const clear = () => {
      for (const node of owned ?? []) node.remove();
      if (panel) {
        delete panel.dataset.z45CommentsPanel;
        if (originalLabel === null) panel.removeAttribute("aria-label");
        else panel.setAttribute("aria-label", originalLabel);
      }
    };
    ctx.defer(clear);
    const render = () => {
      clear();
      panel = ctx.requireSlot("sidePanel");
      originalLabel = panel.getAttribute("aria-label");
      owned = renderComments(ctx.document, ctx.viewport(), ctx.savedProject.commentPanelView);
      panel.dataset.z45CommentsPanel = "1";
      panel.setAttribute("aria-label", "Comments");
      panel.append(...owned);
    };
    render();
    ctx.onResize(render);
  },
};
