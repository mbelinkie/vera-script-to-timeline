import { footageOccurrences } from "./z31-footage-model.js";
import { footageTemplate, mountFootage } from "./z31-footage.js";

export default {
  id: "z31-footage",
  styleOrder: 81,
  styles: ["z31-footage-base.generated.css"],
  styleStates(ctx) {
    const { head, headerContext } = ctx.savedProject;
    return [...new Set(footageOccurrences(head.document).map(card => footageTemplate(card, headerContext?.role)))];
  },
  mount(ctx) {
    const { head, headerContext } = ctx.savedProject;
    const mounted = mountFootage(ctx.requireSlot("z20Root"), head.document, ctx.viewport(), headerContext?.role);
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
