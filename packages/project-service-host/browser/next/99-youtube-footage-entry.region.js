import { mountYouTubeFootageEntry } from "./youtube-footage-entry.js";
export default {
  id: "youtube-footage-entry",
  styleOrder: 199,
  styles: ["youtube-footage-entry.css"],
  mount(ctx) {
    if (!ctx.edits?.writable) return;
    ctx.defer(mountYouTubeFootageEntry({ root: ctx.requireSlot("z20Root"),
      frame: ctx.frame, edits: ctx.edits, savedProject: ctx.savedProject }));
  },
};
