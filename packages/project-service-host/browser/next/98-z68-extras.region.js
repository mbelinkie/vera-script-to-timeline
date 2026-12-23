import { openAddress } from "./sidebar-navigation.js";
import { renderZ68, viewAddress, z68Template } from "./z68-extras.js";

// DF-68 (#1171): Stash's From the script view (TL1107 r4), on the Stash tab when
// the address says `stash-view=script`. Z44 draws the rest of Stash.
export default {
  id: "z68-extras",
  styleOrder: 168,
  styles: ["z68-extras-base.generated.css", "z68-extras.css"],
  styleStates(ctx) {
    const template = z68Template(ctx.savedProject, ctx.params);
    return template ? [template] : [];
  },
  mount(ctx) {
    if (!z68Template(ctx.savedProject, ctx.params)) return;
    const view = ctx.document.defaultView;
    // The section filter is view state only; it survives a resize and a script redraw, not a reload.
    let root, section = "all", focusFilter = false;
    section = ctx.carry?.(() => section) ?? section;
    ctx.defer(() => root?.remove());
    const render = () => {
      const next = renderZ68(ctx.document, ctx.viewport(), ctx.savedProject, {
        section,
        pick: picked => { if (picked !== "script") openAddress(ctx.savedProject, view, viewAddress(view.location.href, picked)); },
        filter: key => { section = key; focusFilter = true; render(); },
      });
      root?.remove();
      ctx.requireSlot("sidePanel").append(next);
      root = next;
      if (focusFilter) { focusFilter = false; next.querySelector("[data-xsec]")?.focus(); }
    };
    render();
    ctx.onResize(render);
  },
};
