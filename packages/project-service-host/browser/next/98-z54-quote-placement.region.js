import { canEditAuthoring } from "./authoring-role.js";
import { wordElement } from "./narration-region.js";
import { mountQuotePlacement } from "./z54-quote-placement.js";

// Mount before the asynchronous Z42 card catalog binds its authorized actions.
export default {
  id: "z54-quote-placement",
  styleOrder: 154,
  styles: ["z54-quote-placement.css"],
  mount(ctx) {
    const root = ctx.requireSlot("z20Root");
    const undo = [], marks = [];
    for (const row of ctx.savedProject.head.document.activeDraft.blocks) {
      if (row.type !== "narration") continue;
      const prose = Array.from(root.querySelectorAll("[data-prose]")).find(node => node.getAttribute("data-prose") === row.id);
      if (!prose) continue;
      for (const token of row.tokens) {
        if (!token.researchQuoteProvenance) continue;
        const leaf = wordElement(prose, token.id, undo);
        if (leaf) { leaf.setAttribute("data-z54-provenance", ""); marks.push(leaf); }
      }
    }
    ctx.defer(() => {
      for (const mark of marks) mark.removeAttribute("data-z54-provenance");
      for (const restore of undo.reverse()) restore();
    });
    if (!ctx.edits?.writable || !canEditAuthoring(ctx.savedProject.headerContext?.role)) return;
    const placement = mountQuotePlacement({ root, scroller: ctx.document.getElementById("next-page-scroller"),
      frame: ctx.frame, edits: ctx.edits, closeOthers: () => ctx.slots.get("closeForQuotePlacement")?.() });
    ctx.slots.set("quotePlacement", placement);
    ctx.defer(() => { ctx.slots.delete("quotePlacement"); placement.dispose(); });
    ctx.onResize(() => placement.close(false));
  },
};
