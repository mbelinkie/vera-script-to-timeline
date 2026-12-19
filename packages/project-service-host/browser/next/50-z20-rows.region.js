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
    "z20-rowmarks.generated.css",
    "z20-row-frame.css",
  ],
  mount(ctx) {
    const { root, dispose } = mountZ20(ctx.requireSlot("rowMount"), ctx.savedProject.head.document, ctx.savedProject.headerContext?.role);
    ctx.defer(() => {
      ctx.slots.delete("z20Root");
      dispose();
    });
    ctx.slots.set("z20Root", root);
  },
};
