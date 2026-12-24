import { isAuthoringReadOnly, scriptPageRole } from "./authoring-role.js";
import { mountSelectionToolbar, selectionStyles } from "./z51-selection-toolbar.js";
import { mountVisualMenus } from "./z51-visual-menus.js";

// DF-51: the visual menus (card ⋯, Change type, + Visual). Only a writable local
// session wires them; everyone else keeps the inert controls the card regions draw.
export default {
  id: "z51-visual-menus",
  styleOrder: 151,
  styles: ["z51-menu.generated.css", "z51-menu-heading.generated.css", "z51-menu-item-meta.generated.css",
    "z51-menu-item.generated.css", "z51-visual-menus.css", ...selectionStyles, "z51-selection-toolbar.css"],
  mount(ctx) {
    const viewer = isAuthoringReadOnly(scriptPageRole(ctx.savedProject));
    const writable = !viewer && !!ctx.edits?.writable;
    let toolbar;
    const menus = writable && !viewer ? mountVisualMenus({ root: ctx.requireSlot("z20Root"),
      frame: ctx.frame, edits: ctx.edits, savedDocument: ctx.savedProject.head.document,
      viewport: ctx.viewport, onOpen: () => toolbar?.close() }) : null;
    toolbar = mountSelectionToolbar({ root: ctx.requireSlot("z20Root"),
      scroller: ctx.document.getElementById("next-page-scroller"), viewport: ctx.viewport,
      model: () => ctx.edits?.state()?.document ?? ctx.savedProject.head.document, viewer, writable,
      capture: target => ctx.edits.captureSelection(target), onAdd: selected => menus?.openSelection(selected),
      commentable: () => ctx.savedProject.commentAccount?.active === true && !!ctx.savedProject.openComment,
      onComment: anchor => ctx.savedProject.openComment?.(anchor),
      onSelection: () => menus?.close(), menuOpen: () => menus?.isSelectionOpen(),
      onLeave: () => ctx.edits?.leave(null), placementOwns: () => ctx.slots.get("quotePlacement")?.owns() });
    if (writable && !viewer) {
      ctx.slots.set("closeForQuotePlacement", () => { toolbar.close(); menus?.close(); });
      ctx.defer(() => ctx.slots.delete("closeForQuotePlacement"));
    }
    ctx.defer(toolbar.dispose);
    if (menus) ctx.defer(menus);
    ctx.onResize(() => { toolbar.close(); if (menus?.isSelectionOpen()) menus.close(); });
  },
};
