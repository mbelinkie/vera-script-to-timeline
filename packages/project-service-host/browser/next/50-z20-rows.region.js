import { mountGapControls } from "./z20-gap-controls.js";
import { mountZ20 } from "./z20-row-frame.js";
import { mountSectionControls } from "./z20-section-controls.js";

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
    "z20-section-controls.css",
  ],
  mount(ctx) {
    const role = ctx.savedProject.headerContext?.role;
    const { root, dispose } = mountZ20(ctx.requireSlot("rowMount"), ctx.savedProject.head.document, role);
    const disposeGaps = role !== "viewer"
      ? mountGapControls(root, ctx.savedProject.head.document, ctx.edits) : () => {};
    const disposeSections = mountSectionControls(root, ctx.savedProject.head.document, ctx.edits);
    ctx.defer(() => {
      disposeSections();
      disposeGaps();
      ctx.slots.delete("z20Root");
      dispose();
    });
    ctx.slots.set("z20Root", root);
  },
};
