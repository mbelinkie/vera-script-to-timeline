import { reattachCards } from "./z58-discussion-model.js";
import { discussionWork } from "./comment-work.js";
import { pinnedTableSchema } from "./z73-pinned-schema.js";
import { pinnedLowerThirdSchema } from "./z72-pinned-schema.js";
import { isAuthoringReadOnly, scriptPageRole } from "./authoring-role.js";
import { mountReselect } from "./z51-reselect.js";
import { mountSelectionToolbar, selectionStyles } from "./z51-selection-toolbar.js";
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
    const reselect = writable ? mountReselect({ root: ctx.requireSlot("z20Root"),
      frame: ctx.frame, edits: ctx.edits, onOpen: () => toolbar?.close(),
      placementOwns: () => ctx.slots.get("quotePlacement")?.owns() }) : null;
    const menus = writable && !viewer ? mountVisualMenus({ root: ctx.requireSlot("z20Root"),
      frame: ctx.frame, edits: ctx.edits, savedDocument: ctx.savedProject.head.document,
      viewport: ctx.viewport, onOpen: () => toolbar?.close(), onReselect: reselect?.begin,
      onLowerThird: pinnedLowerThirdSchema && !ctx.params.get("float")
        ? (snapshot, from) => ctx.slots.get("openLowerThird")?.(snapshot, from) : undefined,
      onTable: pinnedTableSchema ? snapshot => ctx.slots.get("tablePanel")?.begin(snapshot) : undefined }) : null;
    const reattach = () => discussionWork(ctx.savedProject.commentAccount).reattach;
    const pick = (anchor, preview = false) => {
      const intent = reattach();
      if (!intent) return ctx.savedProject.openComment?.(anchor);
      if (intent.mode !== anchor.kind || !ctx.savedProject.commentAccount?.canStatus) return false;
      ctx.frame.dispatchEvent(new CustomEvent("vera-reattach-pick", {detail:{intent,anchor,preview}}));
      return true;
    };
    // Capture phase owns explicit card picks before normal card/menu handlers.
    const cardPick = event => {
      if (reattach()?.mode !== "card" || !ctx.savedProject.commentAccount?.canStatus ||
          event.type === "keydown" && !["Enter", " "].includes(event.key)) return;
      const card = event.target.closest?.("[data-slot]:is([data-z30-card],[data-z31-footage],[data-z32-occurrence],[data-z33-card])");
      const row = card?.closest("[data-rowband]");
      if (!row || !ctx.requireSlot("z20Root").contains(row) ||
          event.target.closest("button") && event.target.closest("button") !== card) return;
      const standalone = row.getAttribute("data-z20-row-kind") === "visual_only";
      const cardId = standalone && card.hasAttribute("data-z31-footage") ? card.getAttribute("data-z31-payload") :
        standalone && card.hasAttribute("data-z33-card") ? card.getAttribute("data-z33-payload") : card.getAttribute("data-slot");
      const blockId = row.getAttribute("data-rowband");
      if (!cardId || !reattachCards(ctx.savedProject.head).some(({anchor}) => anchor.blockId === blockId && anchor.cardId === cardId)) return;
      event.preventDefault(); event.stopImmediatePropagation();
      pick({kind:"card",blockId,cardId});
    };
    for (const type of ["click","keydown"]) {
      ctx.frame.addEventListener(type, cardPick, true);
      ctx.defer(() => ctx.frame.removeEventListener(type, cardPick, true));
    }
    toolbar = mountSelectionToolbar({ root: ctx.requireSlot("z20Root"),
      scroller: ctx.document.getElementById("next-page-scroller"), viewport: ctx.viewport,
      model: () => ctx.edits?.state()?.document ?? ctx.savedProject.head.document, viewer, writable,
      capture: target => ctx.edits.captureSelection(target), onAdd: selected => menus?.openSelection(selected),
      commentable: () => reattach() ? reattach().mode === "text" && ctx.savedProject.commentAccount?.canStatus :
        ctx.savedProject.commentAccount?.canComment === true && !!ctx.savedProject.openComment,
      reattaching: reattach,
      onComment: pick, onReattachPreview: anchor => pick(anchor, true),
      onSelection: () => menus?.close(), menuOpen: () => menus?.isSelectionOpen(),
      onLeave: () => ctx.edits?.leave(null), placementOwns: () => ctx.slots.get("quotePlacement")?.owns(), reselectOwns: () => reselect?.owns() });
    if (writable && !viewer) {
      ctx.slots.set("closeForQuotePlacement", () => { toolbar.close(); menus?.close(); reselect?.close(); });
      ctx.defer(() => ctx.slots.delete("closeForQuotePlacement"));
    }
    ctx.defer(toolbar.dispose);
    if (menus) ctx.defer(menus);
    if (reselect) ctx.defer(reselect.dispose);
    ctx.onResize(() => { toolbar.close(); if (menus?.isSelectionOpen()) menus.close(); reselect?.resize(); });
  },
};
