import { mountMusicBrackets } from "./z23-music-brackets.js";

export default {
  id: "z23-music-brackets",
  styleOrder: 62,
  styles: [
    "z23-spine.generated.css",
    "z23-tick-start.generated.css",
    "z23-tick-end.generated.css",
    "z23-face.generated.css",
    "z23-cap-start.generated.css",
    "z23-cap-end.generated.css",
    "z23-music-brackets.css",
  ],
  mount(ctx) {
    const mounted = mountMusicBrackets(ctx.requireSlot("z20Root"), ctx.savedProject, ctx.viewport(), Boolean(ctx.edits?.writable && !ctx.isolated));
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
    return mounted.ready;
  },
};
