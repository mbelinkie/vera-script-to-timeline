import { mountVisualMenus } from "./z51-visual-menus.js";

// DF-51: the visual menus (card ⋯, Change type, + Visual). Only a writable local
// session wires them; everyone else keeps the inert controls the card regions draw.
export default {
  id: "z51-visual-menus",
  styleOrder: 151,
  styles: ["z51-menu.generated.css", "z51-menu-heading.generated.css", "z51-menu-item-meta.generated.css",
    "z51-menu-item.generated.css", "z51-visual-menus.css"],
  mount(ctx) {
    if (!ctx.edits?.writable) return;
    ctx.defer(mountVisualMenus({ root: ctx.requireSlot("z20Root"), frame: ctx.frame, edits: ctx.edits,
      savedDocument: ctx.savedProject.head.document, viewport: ctx.viewport }));
  },
};
