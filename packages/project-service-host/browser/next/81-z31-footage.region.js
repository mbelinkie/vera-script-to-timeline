import { footageFrameRequest, footageOccurrences } from "./z31-footage-model.js";
import { footageTemplate, jumpToFootage, mountFootage } from "./z31-footage.js";
import { matchingCommentView, readCommentReply } from "./z22-data.js";

// The shared read validates the entire receipt, but its Z22 projection retains
// text anchors only. Keep just counts for exact saved standalone card anchors.
function commentCounts(saved) {
  const evidence = saved.footageCommentCounts;
  return saved.headerContext?.mode === "account" && evidence && evidence.projectId === saved.head.projectId &&
    evidence.documentRevision === saved.head.revision ? evidence.counts : undefined;
}

export default {
  id: "z31-footage",
  styleOrder: 81,
  styles: ["z31-footage-base.generated.css", "z31-footage.css"],
  async read(ctx, get, scope) {
    const saved = ctx.savedProject;
    const { head, headerContext } = saved;
    const reply = await readCommentReply(get, head, headerContext?.mode, scope);
    saved.footageCommentCounts = null;
    if (!matchingCommentView(reply, head)) return;
    const byAnchor = new Map(footageOccurrences(head.document).filter(card => card.kind === "visual_only")
      .map(card => [JSON.stringify([card.rowId, card.payloadId]), card.key]));
    const counts = new Map();
    for (const { resolved, attachment } of reply.threads) {
      const { anchor, status } = attachment;
      if (resolved || status !== "attached" || anchor.kind !== "card") continue;
      const key = byAnchor.get(JSON.stringify([anchor.blockId, anchor.cardId]));
      if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    saved.footageCommentCounts = { projectId: reply.projectId, documentRevision: reply.documentRevision, counts };
  },
  styleStates(ctx) {
    const { head, headerContext } = ctx.savedProject;
    return [...new Set(footageOccurrences(head.document, commentCounts(ctx.savedProject)).map(card => footageTemplate(card, headerContext?.role)))];
  },
  mount(ctx) {
    const { head, headerContext, project, pictures } = ctx.savedProject;
    // The first selected source frame through the existing research-media route.
    const picture = pictures && (card => {
      const body = footageFrameRequest(card, project?.projectId, head);
      return body ? pictures.load("/authoring/research-media", body) : null;
    });
    const root = ctx.requireSlot("z20Root");
    const mounted = mountFootage(root, head.document, ctx.viewport(), headerContext?.role, commentCounts(ctx.savedProject), picture);
    ctx.defer(mounted.dispose);
    // The footage jump's landing (r36 r12Goto). A Library "Used N times" or previous/next use
    // control (DF-41) asks for it with { clipId, index }; index counts uses in script order.
    const document = root.ownerDocument;
    const jump = event => jumpToFootage(root, event.detail?.clipId, event.detail?.index);
    document.addEventListener("vera:footage-jump", jump);
    ctx.defer(() => document.removeEventListener("vera:footage-jump", jump));
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
