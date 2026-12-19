import * as header from "./z40-library-header.generated.js";
import { renderSidePanelHeader } from "./z40-library-controls.js";
import { sidebarPanel } from "./z11-row2-data.js";
import { renderZ44Shell, z44Template } from "./z44-stash.js";

// Stash's From the script view is DF-68's region (98-z68-extras.region.js).
const selected = ctx => ctx.params.get("stash-view") === "script" ? null :
  z44Template(ctx.savedProject, sidebarPanel(ctx.params));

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
    let title, root;
    ctx.defer(() => { title?.remove(); root?.remove(); });
    const render = () => {
      const next = renderZ44Shell(ctx.document, ctx.viewport(), ctx.savedProject, template, Boolean(ctx.edits?.writable));
      const nextTitle = renderSidePanelHeader(ctx.document, ctx.viewport(), header, "Stash");
      nextTitle.querySelectorAll("button")[0].setAttribute("data-z40-unwired", "");
      ctx.requireSlot("sidePanel").append(nextTitle, next);
      title?.remove();
      root?.remove();
      title = nextTitle;
      root = next;
    };
    render();
    ctx.onResize(render);
  },
};
