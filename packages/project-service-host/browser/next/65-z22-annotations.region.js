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
    ctx.frame.addEventListener("vera-comments-changed", changed);
    ctx.defer(() => {
      ctx.frame.removeEventListener("vera-comments-changed", changed);
      mounted.dispose();
    });
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
