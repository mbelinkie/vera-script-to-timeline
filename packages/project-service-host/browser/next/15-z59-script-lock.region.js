import { mountScriptLock } from "./z59-script-lock.js";

// #2046: the strip above the script. A local session has nobody else in it, so it has no
// strip. Everything here is presentation: the host refuses the edits (project-authorization).
export default {
  id: "z59-script-lock",
  // It follows the lock by itself, so a redraw of the script never takes focus from it.
  persistOnScriptRemount: true,
  styleOrder: 25,
  shouldLoadStyles: ctx => ctx.savedProject.headerContext?.mode === "account",
  styles: ["z59-script-lock.css"],
  mount(ctx) {
    if (ctx.savedProject.headerContext?.mode !== "account" || !ctx.edits?.live) return;
    ctx.defer(mountScriptLock(ctx.requireSlot("header"), ctx.edits));
  },
};
