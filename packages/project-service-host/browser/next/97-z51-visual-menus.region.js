import { beginVisualPicker, cancelVisualPicker } from "./z51-library-picker.js";
import { resolveMoveRow } from "./z53-card-drag-model.js";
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
    let toolbar, rangePick, rangeNotice;
    const clearRange = () => {
      rangePick = undefined;
      rangeNotice?.remove();
      rangeNotice = undefined;
    };
    const openRange = (type, basis, button) => {
      if (!ctx.edits?.writable || !resolveMoveRow(ctx.edits.state()?.document, basis)) return false;
      clearRange();
      cancelVisualPicker(ctx.edits, ctx.document);
      rangePick = { type, basis };
      rangeNotice = ctx.document.createElement("div");
      rangeNotice.setAttribute("data-z51-range-pick", "");
      rangeNotice.setAttribute("role", "status");
      rangeNotice.textContent = "Select the words in this row, then choose Add visual.";
      const cancel = ctx.document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Cancel";
      cancel.addEventListener("click", () => { clearRange(); button?.focus(); });
      rangeNotice.append(cancel);
      ctx.frame.append(rangeNotice);
      ctx.requireSlot("z20Root").querySelector('[data-prose="' + CSS.escape(basis.rowId) + '"]')?.focus();
      return true;
    };
    const escapeRange = event => {
      if (rangePick && event.key === "Escape") { clearRange(); event.preventDefault(); }
    };
    ctx.document.addEventListener("keydown", escapeRange);
    ctx.defer(() => { ctx.document.removeEventListener("keydown", escapeRange); clearRange(); });
    const unsub = ctx.edits?.subscribe?.(() => {
      if (rangePick && (!ctx.edits.writable || !resolveMoveRow(ctx.edits.state()?.document, rangePick.basis))) clearRange();
    });
    if (unsub) ctx.defer(unsub);
    const view = ctx.document.defaultView, address = view.location.href;
    const reselect = writable ? mountReselect({ root: ctx.requireSlot("z20Root"),
      frame: ctx.frame, edits: ctx.edits, onOpen: () => toolbar?.close(),
      placementOwns: () => ctx.slots.get("quotePlacement")?.owns() }) : null;
    const menus = writable && !viewer ? mountVisualMenus({ root: ctx.requireSlot("z20Root"),
      frame: ctx.frame, edits: ctx.edits, savedDocument: ctx.savedProject.head.document,
      viewport: ctx.viewport, commentable: () => ctx.savedProject.commentAccount?.canComment === true && !!ctx.savedProject.openComment,
      onPicker: (type, rowId, snapshot, basis) => {
        clearRange();
        return beginVisualPicker(ctx, type, rowId, snapshot, basis);
      }, onRange: openRange,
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
      capture: target => ctx.edits.captureSelection(target), onAdd: selected => {
        if (!rangePick) return menus?.openSelection(selected);
        const { type, basis } = rangePick;
        if (selected.snapshot?.rowId !== basis.rowId || !resolveMoveRow(ctx.edits.state()?.document, basis)) return false;
        clearRange();
        if (type === "graphic") return menus?.openSelection({ ...selected, graphicOnly: true });
        void ctx.edits.visual(basis.rowId, { kind: "selected_words_visual", type, snapshot: selected.snapshot },
          type === "oc" ? "Add On Camera on selected words" : "Add Undefined on selected words",
          { rowId: basis.rowId, offset: selected.words.endOffset });
        return true;
      },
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
