import { graphicTemplate, mountGraphics } from "./z33-graphics.js";
import { mountQuoteBoxes } from "./z33-quote-box.js";

export default {
  id: "z33-graphics",
  styleOrder: 83,
  styles: ["z33-graphic-base.generated.css", "z33-graphics.css"],
  styleStates: ctx => [graphicTemplate(ctx.savedProject)],
  mount(ctx) {
    const mounted = mountGraphics(ctx.requireSlot("z20Root"), ctx.savedProject.head.document,
      ctx.viewport(), graphicTemplate(ctx.savedProject));
    ctx.defer(mounted.dispose);
    // An open quote box outlives the redraw that each of its own edits causes.
    let session;
    const kept = ctx.carry?.(() => session?.carry());
    session = mountQuoteBoxes(ctx, kept);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
