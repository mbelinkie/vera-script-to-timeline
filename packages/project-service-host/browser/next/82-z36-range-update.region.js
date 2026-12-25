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
    // Sorting shows no clip cards to flag, so nothing asks Research there. Leaving it starts afresh.
    if (sortingRequested(ctx.params) && canSort(ctx.savedProject)) {
      this.release();
      return undefined;
    }
    controller ??= createRangeUpdate({ document: ctx.document, frame: ctx.frame });
    const mounted = controller;
    ctx.defer(() => mounted.unmount(ctx.scriptRemountToken !== null));
    const reads = mounted.mount({ root: ctx.requireSlot("z20Root"), saved: ctx.savedProject, edits: ctx.edits });
    if (!ctx.readyAfter?.(reads)) return reads;
  },
  release() { controller?.dispose(); controller = undefined; },
};
