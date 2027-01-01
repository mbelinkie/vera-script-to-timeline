import { mountThumbnailPreview } from "./view-thumbnails.js";
import { mountSectionControls } from "./z20-section-controls.js";
import { mountFirstRow } from "./z20-first-row.js";
import { mountGapControls } from "./z20-gap-controls.js";
import { mountZ20 } from "./z20-row-frame.js";
import { rowCommentAnchor } from "./z20-model.js";
import { canEditAuthoring, scriptPageRole } from "./authoring-role.js";

export default {
  id: "z20-rows",
  styleOrder: 50,
  styles: [
    "z20-section.generated.css",
    "z20-section-viewer.generated.css",
    "z20-row.generated.css",
    "z20-rowstrip.generated.css",
    "z20-rowstrip-viewer.generated.css",
    "z20-rowmarks.generated.css",
    "z20-row-frame.css",
    "z20-section-controls.css",
    "z74-transition-panel.css",
  ],
  mount(ctx) {
    const role = scriptPageRole(ctx.savedProject);
    const comments = ctx.savedProject.commentAccount ? {
      available: () => ctx.savedProject.commentAccount?.canComment === true && !!ctx.savedProject.openComment,
      open: id => {
        const anchor = rowCommentAnchor(ctx.savedProject.head.document, id);
        if (anchor) ctx.savedProject.openComment?.(anchor);
      },
    } : undefined;
    const { root, dispose } = mountZ20(ctx.requireSlot("rowMount"), ctx.savedProject.head.document, role, ctx.compact, comments);
    const disposeGaps = canEditAuthoring(role)
      ? mountGapControls(root, ctx.savedProject.head.document, ctx.edits,
        ctx.savedProject.projectSettings && (() => ctx.savedProject.projectSettings?.show("video", "trlist"))) : () => {};
    const disposeFirstRow = canEditAuthoring(role)
      ? mountFirstRow(root, ctx.savedProject.head.document, ctx.edits) : () => {};
    ctx.defer(() => {
      disposeFirstRow();
      disposeGaps();
      ctx.slots.delete("z20Root");
      dispose();
    });
    root.setAttribute("data-audit-editing", String(!!ctx.edits?.writable));
    ctx.slots.set("z20Root", root);
    if (ctx.viewPreferences) ctx.defer(mountThumbnailPreview(root, ctx.viewPreferences, () => ctx.compact.matches));
    // Its ▾ joins the divider controls mounted above, so it also closes before them.
    ctx.defer(mountSectionControls(root, ctx.savedProject.head.document, ctx.edits, role));
  },
};
