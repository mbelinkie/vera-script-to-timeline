import { mountAudioActions } from "./z71-audio-actions.js";
import { mountStashPlacement } from "./z57-stash-placement.js";
import { mountRowMenu } from "./z57-stash-actions.js";

// DF-57 (#1164): Stash from a row's ⋯. Only a writable local session wires the
// menu; everyone else keeps DF-20's inert ⋯ ("Not available yet").
export default {
  id: "z57-stash-actions",
  styleOrder: 157,
  styles: ["z57-row-menu.generated.css", "z57-row-item.generated.css", "z57-stash-menu.generated.css", "z57-stash-item.generated.css",
    "z57-place-scrim.generated.css", "z57-place-dialog.generated.css", "z57-place-gap.generated.css",
    "z57-place-heading.generated.css", "z57-stash-actions.css"],
  mount(ctx) {
    if (!ctx.edits?.writable) return;
    mountAudioActions(ctx);
    const root = ctx.requireSlot("z20Root");
    const scroller = () => ctx.document.getElementById("next-page-scroller");
    ctx.defer(mountRowMenu({ root, scroller, edits: ctx.edits, viewport: ctx.viewport, onResize: ctx.onResize }));
    ctx.defer(mountStashPlacement({ host: ctx.frame, frame: ctx.frame, edits: ctx.edits,
      viewport: ctx.viewport, onResize: ctx.onResize }));
  },
};
