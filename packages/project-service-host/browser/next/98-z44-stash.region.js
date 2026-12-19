import { sidebarPanel } from "./z11-row2-data.js";
import { renderZ44Shell, z44Template } from "./z44-stash.js";

// Stash's From the script view is DF-68's region (98-z68-extras.region.js).
const selected = ctx => ctx.params.get("stash-view") === "script" ? null :
  z44Template(ctx.savedProject, sidebarPanel(ctx.params));

export default {
  id: "z44-stash",
  styleOrder: 144,
  shouldLoadStyles: ctx => Boolean(selected(ctx)),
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
      const next = renderZ44Shell(ctx.document, ctx.viewport(), ctx.savedProject, template, Boolean(ctx.edits?.writable));
      root?.remove();
      ctx.requireSlot("sidePanel").append(next);
      root = next;
    };
    render();
    ctx.onResize(render);
  },
};
