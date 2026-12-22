import { capTemplates, mountAnnotations } from "./z22-annotations.js";

export default {
  id: "z22-annotations",
  styleOrder: 60,
  styles: [
    "z22-cap-open-base.generated.css",
    "z22-cap-close-base.generated.css",
    "z22-clip-cap-open-base.generated.css",
    "z22-clip-cap-close-base.generated.css",
    "z22-highlight-head.generated.css",
    "z22-highlight-continuation.generated.css",
    "z22-annotations.css",
  ],
  async read(ctx, get, scope) {
    const { readCommentEvidence } = await import("./z22-data.js");
    const saved = ctx.savedProject;
    saved.commentView = await readCommentEvidence(get, saved.head, saved.headerContext?.mode, scope);
  },
  styleStates: ctx => capTemplates(ctx.savedProject.headerContext?.role),
  mount(ctx) {
    let mounted = mountAnnotations(ctx.requireSlot("z20Root"), ctx.savedProject, ctx.viewport());
    const changed = () => {
      mounted.dispose();
      mounted = mountAnnotations(ctx.requireSlot("z20Root"), ctx.savedProject, ctx.viewport());
    };
    // Opening a thread, or choosing a type for a new one, only repaints its words.
    for (const type of ["vera-comments-changed", "vera-comment-opened"]) ctx.frame.addEventListener(type, changed);
    const openAt = event => {
      const opens = event.target.closest?.("[data-z22-opens]")?.getAttribute("data-z22-opens");
      if (!opens || opens === "new" || ctx.document.getSelection()?.isCollapsed === false) return false;
      return ctx.savedProject.openCommentThread(opens);
    };
    const keydown = event => {
      if ((event.key === "Enter" || event.key === " ") && event.target.matches?.('[data-z22-opens][role="button"]') && openAt(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    ctx.frame.addEventListener("click", openAt);
    ctx.frame.addEventListener("keydown", keydown);
    ctx.defer(() => {
      ctx.frame.removeEventListener("click", openAt);
      ctx.frame.removeEventListener("keydown", keydown);
      for (const type of ["vera-comments-changed", "vera-comment-opened"]) ctx.frame.removeEventListener(type, changed);
      mounted.dispose();
    });
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
