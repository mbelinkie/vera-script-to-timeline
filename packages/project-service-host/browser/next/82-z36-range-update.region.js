import { createRangeUpdate } from "./z36-range-update.js";
import { canSort } from "./z56-sort-bar-model.js";
import { sortingRequested } from "./z56-sorting.js";

// #84 (F19 r3): a changed Research range on its clip card. One controller lives as
// long as the open project, so a redraw keeps its flags, messages and open dialog.
let controller;
export default {
  id: "z36-range-update",
  styleOrder: 82,
  styles: ["z36-range-update.css"],
  mount(ctx) {
    // Sorting shows no clip cards to flag, and leaving it loads the page again.
    if (sortingRequested(ctx.params) && canSort(ctx.savedProject)) return undefined;
    controller ??= createRangeUpdate({ document: ctx.document, frame: ctx.frame });
    const mounted = controller;
    ctx.defer(() => mounted.unmount(ctx.scriptRemountToken !== null));
    return mounted.mount({ root: ctx.requireSlot("z20Root"), saved: ctx.savedProject, edits: ctx.edits });
  },
  release() { controller?.dispose(); controller = undefined; },
};
