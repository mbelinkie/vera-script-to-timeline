import { renderSidePanelHeader } from "./z40-library-controls.js";
import { renderZ44Shell, z44Template } from "./z44-stash.js";

const selected = ctx => z44Template(ctx.savedProject, ctx.params.get("z11-state"));

export default {
  id: "z44-stash",
  styleOrder: 144,
  styles: ["z44-stash-base.generated.css"],
  styleStates(ctx) {
    const template = selected(ctx);
    return template ? [template] : [];
  },
  mount(ctx) {
    const template = selected(ctx);
    if (!template) return;
    let owned = [];
    const clear = () => { for (const node of owned) node.remove(); };
    ctx.defer(clear);
    const render = () => {
      const panel = ctx.requireSlot("sidePanel");
      const viewport = ctx.viewport();
      const next = [
        renderSidePanelHeader(ctx.document, viewport, "Stash"),
        renderZ44Shell(ctx.document, viewport, ctx.savedProject, template),
      ];
      clear();
      panel.append(...next);
      owned = next;
    };
    render();
    ctx.onResize(render);
  },
};
