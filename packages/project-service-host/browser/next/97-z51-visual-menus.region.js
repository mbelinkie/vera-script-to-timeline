import { mountSelectionToolbar, selectionStyles } from "./z51-selection-toolbar.js";
import { mountQuotePlacement } from "./z54-quote-placement.js";
import { mountVisualMenus } from "./z51-visual-menus.js";

// DF-51: the visual menus (card ⋯, Change type, + Visual). Only a writable local
// session wires them; everyone else keeps the inert controls the card regions draw.
export default {
  id: "z51-visual-menus",
  styleOrder: 151,
  styles: ["z51-menu.generated.css", "z51-menu-heading.generated.css", "z51-menu-item-meta.generated.css",
    "z51-menu-item.generated.css", "z51-visual-menus.css", ...selectionStyles, "z51-selection-toolbar.css", "z54-quote-placement.css"],
  mount(ctx) {
    const viewer = ctx.savedProject.headerContext?.role === "viewer";
    const writable = !!ctx.edits?.writable;
    let toolbar, placement;
    const menus = writable && !viewer ? mountVisualMenus({ root: ctx.requireSlot("z20Root"),
      frame: ctx.frame, edits: ctx.edits, savedDocument: ctx.savedProject.head.document,
      viewport: ctx.viewport, onOpen: () => toolbar?.close() }) : null;
    toolbar = mountSelectionToolbar({ root: ctx.requireSlot("z20Root"),
      scroller: ctx.document.getElementById("next-page-scroller"), viewport: ctx.viewport,
      model: () => ctx.edits?.state()?.document ?? ctx.savedProject.head.document, viewer, writable,
      capture: target => ctx.edits.captureSelection(target), onAdd: selected => menus?.openSelection(selected),
      onSelection: () => menus?.close(), menuOpen: () => menus?.isSelectionOpen(),
      onLeave: () => ctx.edits?.leave(null), placementOwns: () => placement?.owns() });
    if (writable && !viewer) {
      placement = mountQuotePlacement({ root: ctx.requireSlot("z20Root"), frame: ctx.frame, edits: ctx.edits,
        closeOthers: () => { toolbar.close(); menus?.close(); } });
      ctx.slots.set("quotePlacement", placement);
      ctx.defer(() => { ctx.slots.delete("quotePlacement"); placement.dispose(); });
      ctx.onResize(() => placement.close(false));
    }
    ctx.defer(toolbar.dispose);
    if (menus) ctx.defer(menus);
    ctx.onResize(() => { toolbar.close(); if (menus?.isSelectionOpen()) menus.close(); });
  },
};
