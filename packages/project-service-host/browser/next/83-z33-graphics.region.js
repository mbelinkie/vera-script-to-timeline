import { graphicTemplate, mountGraphics } from "./z33-graphics.js";

export default {
  id: "z33-graphics",
  styleOrder: 83,
  styles: ["z33-graphic-base.generated.css"],
  styleStates: ctx => [graphicTemplate(ctx.params, ctx.savedProject)],
  mount(ctx) {
    const mounted = mountGraphics(ctx.requireSlot("z20Root"), ctx.savedProject.head.document,
      ctx.viewport(), graphicTemplate(ctx.params, ctx.savedProject));
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
