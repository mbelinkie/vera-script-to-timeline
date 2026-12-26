import { restoreExtra } from "./z57-stash-placement.js";
import { renderZ68, viewAddress, z68Template } from "./z68-extras.js";
import * as header from "./z40-library-header.generated.js";
import { renderSidePanelHeader } from "./z40-library-controls.js";
import { closeExtrasAddress, openAddress, rememberArrival } from "./sidebar-navigation.js";
import { requestSortExit, sortingRequested } from "./z56-sorting.js";

// DF-68 (#1171): Stash's From the script view (TL1107 r4), on the Stash tab when
// the address says `stash-view=script`. Z44 draws the rest of Stash.
export default {
  id: "z68-extras",
  styleOrder: 168,
  shouldLoadStyles: ctx => Boolean(z68Template(ctx.savedProject, ctx.params)),
  styles: ["z68-extras-base.generated.css", "z68-extras.css"],
  sharedStyles: ["z40-library-header.generated.css", "z40-library.css"],
  styleStates(ctx) {
    const template = z68Template(ctx.savedProject, ctx.params);
    return template ? [template] : [];
  },
  mount(ctx) {
    if (!z68Template(ctx.savedProject, ctx.params)) return;
    const view = ctx.document.defaultView;
    // The section filter is view state only; it survives a resize and a script redraw, not a reload.
    let title, root, viewport, section = "all", focusFilter = false;
    section = ctx.carry?.(() => section) ?? section;
    ctx.defer(() => { title?.remove(); root?.remove(); });
    const close = () => {
      const go = () => {
        const destination = closeExtrasAddress(view.location.href);
        // The approved close action returns focus to the Stash toolbar tab.
        rememberArrival(view, "stash", destination);
        openAddress(ctx.savedProject, view, destination);
      };
      if (sortingRequested(ctx.params)) requestSortExit(view, ctx.savedProject, go);
      else go();
    };
    const render = () => {
      const size = ctx.viewport();
      const next = renderZ68(ctx.document, size, ctx.savedProject, {
        section,
        writable: Boolean(ctx.edits?.writable),
        restore: (intent, item) => restoreExtra(ctx.edits, intent, item),
        pick: picked => { if (picked !== "script") openAddress(ctx.savedProject, view, viewAddress(view.location.href, picked)); },
        filter: key => { section = key; focusFilter = true; render(); },
      });
      const slot = ctx.requireSlot("sidePanel");
      if (!title || viewport !== size) {
        const nextTitle = renderSidePanelHeader(ctx.document, size, header, "Stash");
        nextTitle.querySelector("[data-cmt-side-close]").addEventListener("click", close);
        title?.remove();
        slot.append(nextTitle);
        title = nextTitle;
        viewport = size;
      }
      root?.remove();
      slot.append(next);
      root = next;
      if (focusFilter) { focusFilter = false; next.querySelector("[data-xsec]")?.focus(); }
    };
    render();
    ctx.onResize(render);
  },
};
