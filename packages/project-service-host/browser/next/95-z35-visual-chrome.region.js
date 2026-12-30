import { mountZ35, z35Templates, z35StyleStates } from "./z35-visual-chrome.js";

export default {
  id: "z35-visual-chrome",
  styleOrder: 95,
  styles: ["z35-return-base.generated.css", "z35-addzone-base.generated.css", "z35-visual-chrome.css"],
  styleStates(ctx) {
    return z35StyleStates(z35Templates(ctx.savedProject));
  },
  mount(ctx) {
    const mounted = mountZ35(ctx.requireSlot("z20Root"), ctx.savedProject.head.document,
      ctx.viewport(), z35Templates(ctx.savedProject), ctx.edits,
      ctx.savedProject.projectSettings?.presenterImage);
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
