import { mountZ43 } from "./z43-library-states.js";

export default {
  id: "z43-library-states",
  styleOrder: 143,
  styles: ["z43-empty.generated.css", "z43-media.generated.css"],
  mount(ctx) {
    // readProject currently returns the saved script and optional header/comment
    // evidence only. There is no authorized complete Library/status receipt.
    // Stay neutral until a real Library owner supplies that evidence.
    const mounted = mountZ43(ctx.requireSlot("sidePanel"), ctx.viewport(), undefined);
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.requireSlot("sidePanel"), ctx.viewport()));
  },
};
