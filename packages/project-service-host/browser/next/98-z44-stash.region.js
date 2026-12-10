import { renderZ44Shell, z44Template } from "./z44-stash.js";

const selected = ctx => z44Template(ctx.savedProject, ctx.params.get("z11-state"));

export default {
  id: "z44-stash",
  styleOrder: 144,
  styles: ["z44-stash-base.generated.css", "z44-stash.css"],
  styleStates(ctx) {
    const template = selected(ctx);
    return template ? [template] : [];
  },
  mount(ctx) {
    const template = selected(ctx);
    if (!template) return;
    let root;
    ctx.defer(() => root?.remove());
    const render = () => {
      const next = renderZ44Shell(ctx.document, ctx.viewport(), ctx.savedProject, template);
      root?.remove();
      ctx.requireSlot("sidePanel").append(next);
      root = next;
    };
    render();
    ctx.onResize(render);
  },
};
