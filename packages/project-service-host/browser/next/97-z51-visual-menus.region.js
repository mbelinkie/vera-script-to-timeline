import { openAddress, tabAddress } from "./sidebar-navigation.js";
import { pinnedTableSchema } from "./z73-pinned-schema.js";
import { pinnedLowerThirdSchema } from "./z72-pinned-schema.js";
import { isAuthoringReadOnly, scriptPageRole } from "./authoring-role.js";
import { mountReselect } from "./z51-reselect.js";
import { mountSelectionToolbar, selectionStyles } from "./z51-selection-toolbar.js";
import { mountCardComments } from "./z51-card-comments.js";
import { mountVisualMenus } from "./z51-visual-menus.js";

// DF-51: the visual menus (card ⋯, Change type, + Visual). Only a writable local
// session wires them; everyone else keeps the inert controls the card regions draw.
export default {
  id: "z51-visual-menus",
  styleOrder: 151,
  styles: ["z51-menu.generated.css", "z51-menu-heading.generated.css", "z51-menu-item-meta.generated.css",
    "z51-menu-item.generated.css", "z51-visual-menus.css", ...selectionStyles, "z51-selection-toolbar.css", "z51-reselect.css"],
  mount(ctx) {
    const viewer = isAuthoringReadOnly(scriptPageRole(ctx.savedProject));
    const writable = !viewer && !!ctx.edits?.writable;
    let toolbar;
    const view = ctx.document.defaultView, address = view.location.href;
    const reselect = writable ? mountReselect({ root: ctx.requireSlot("z20Root"),
      frame: ctx.frame, edits: ctx.edits, onOpen: () => toolbar?.close(),
      placementOwns: () => ctx.slots.get("quotePlacement")?.owns() }) : null;
    const menus = writable && !viewer ? mountVisualMenus({ root: ctx.requireSlot("z20Root"),
      frame: ctx.frame, edits: ctx.edits, savedDocument: ctx.savedProject.head.document,
      viewport: ctx.viewport, commentable: () => ctx.savedProject.commentAccount?.canComment === true && !!ctx.savedProject.openComment,
      onComment: anchor => ctx.savedProject.openComment?.(anchor), onStashed: () => {
        if (view.location.href === address && ctx.edits?.state()?.document?.id === ctx.savedProject.head.document.id) {
          const destination = tabAddress(address, "stash");
          if (destination !== address) openAddress(ctx.savedProject, view, destination);
        }
      }, onOpen: () => toolbar?.close(), onReselect: reselect?.begin,
      onLowerThird: pinnedLowerThirdSchema && !ctx.params.get("float")
        ? (snapshot, from) => ctx.slots.get("openLowerThird")?.(snapshot, from) : undefined,
      onTable: pinnedTableSchema ? snapshot => ctx.slots.get("tablePanel")?.begin(snapshot) : undefined }) : null;
    toolbar = mountSelectionToolbar({ root: ctx.requireSlot("z20Root"),
      scroller: ctx.document.getElementById("next-page-scroller"), viewport: ctx.viewport,
      model: () => ctx.edits?.state()?.document ?? ctx.savedProject.head.document, viewer, writable,
      capture: target => ctx.edits.captureSelection(target), onAdd: selected => menus?.openSelection(selected),
      commentable: () => ctx.savedProject.commentAccount?.canComment === true && !!ctx.savedProject.openComment,
      onComment: anchor => ctx.savedProject.openComment?.(anchor),
      onSelection: () => menus?.close(), menuOpen: () => menus?.isSelectionOpen(),
      onLeave: () => ctx.edits?.leave(null), placementOwns: () => ctx.slots.get("quotePlacement")?.owns(), reselectOwns: () => reselect?.owns() });
    if (writable && !viewer) {
      ctx.slots.set("closeForQuotePlacement", () => { toolbar.close(); menus?.close(); reselect?.close(); });
      ctx.defer(() => ctx.slots.delete("closeForQuotePlacement"));
    }
    ctx.defer(mountCardComments({root: ctx.requireSlot("z20Root"), frame: ctx.frame, saved: () => ctx.savedProject}));
    ctx.defer(toolbar.dispose);
    if (menus) ctx.defer(menus);
    if (reselect) ctx.defer(reselect.dispose);
    ctx.onResize(() => { toolbar.close(); if (menus?.isSelectionOpen() || menus?.isRenameOpen()) menus.close(); reselect?.resize(); });
  },
};
