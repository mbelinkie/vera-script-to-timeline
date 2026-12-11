import { mountBracketDrag } from "./z52-bracket-drag.js";

// DF-52 (#1159): dragging a range bracket. Only a writable local session can
// move one; everyone else keeps Z22's brackets as inert marks.
export default {
  id: "z52-bracket-drag",
  styleOrder: 93,
  styles: ["z52-wash-still.generated.css", "z52-wash-clip.generated.css", "z52-cap-open-focus.generated.css",
    "z52-cap-close-focus.generated.css", "z52-clip-cap-open-focus.generated.css", "z52-clip-cap-close-focus.generated.css",
    "z52-bracket-drag.css"],
  mount(ctx) {
    const edits = ctx.edits;
    if (!edits?.writable) return;
    const mounted = mountBracketDrag(ctx.requireSlot("z20Root"), ctx.savedProject, edits, ctx.viewport);
    ctx.defer(mounted.dispose);
    ctx.onResize(mounted.resize);
  },
};
