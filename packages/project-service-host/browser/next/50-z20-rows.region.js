import { mountZ20 } from "./z20-row-frame.js";

export default {
  id: "z20-rows",
  styleOrder: 50,
  styles: [
    "z20-section.generated.css",
    "z20-section-viewer.generated.css",
    "z20-row.generated.css",
    "z20-rowstrip.generated.css",
    "z20-rowstrip-viewer.generated.css",
  ],
  mount(ctx) {
    ctx.defer(mountZ20(ctx.requireSlot("rowMount"), ctx.savedProject.head.document));
  },
};
