import { mountCardDrag } from "./z53-card-drag.js";

export default {
  id: "z53-card-drag",
  styleOrder: 153,
  styles: ["z53-card-drag.css"],
  mount(ctx) {
    if (!ctx.edits?.writable) return;
    const mounted = mountCardDrag(ctx.frame, ctx.savedProject, ctx.edits);
    ctx.defer(mounted.dispose);
    ctx.onResize(mounted.resize);
  },
};
