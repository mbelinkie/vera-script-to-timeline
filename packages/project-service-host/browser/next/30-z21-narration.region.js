import { narrationTemplate, renderNarration } from "./narration-region.js";

export default {
  id: "z21-narration",
  styleOrder: 40,
  styles: [
    "z21-prose-default.generated.css",
    "z21-prose-text-small.generated.css",
    "z21-prose-thumbs-off.generated.css",
    "narration-region.css",
  ],
  prepare(ctx) {
    const host = ctx.anchor("narration", "section", "next-narration");
    host.setAttribute("aria-label", "Saved script narration");
  },
  mount(ctx) {
    const host = ctx.requireSlot("narration");
    const template = narrationTemplate(ctx.params);
    const render = () => renderNarration(host, ctx.savedProject.head.document, ctx.viewport(), template);
    ctx.defer(() => host.replaceChildren());
    render();
    ctx.onResize(render);
  },
};
