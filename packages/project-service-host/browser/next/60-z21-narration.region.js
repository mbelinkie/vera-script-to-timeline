import { narrationTemplate } from "./narration-region.js";
import { mountNarration } from "./narration-mounts.js";

export default {
  id: "z21-narration",
  styleOrder: 40,
  styles: [
    "z21-prose-default.generated.css",
    "z21-prose-text-small.generated.css",
    "z21-prose-thumbs-off.generated.css",
    "narration-region.css",
  ],
  mount(ctx) {
    const mounted = mountNarration(ctx.requireSlot("z20Root"), ctx.savedProject.head.document,
      ctx.viewport(), narrationTemplate(ctx.params));
    ctx.defer(mounted.dispose);
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
