import { scriptPageRole } from "./authoring-role.js";
import { footageCommentAnchorId, footageFrameRequest, footageOccurrences } from "./z31-footage-model.js";
import { footageTemplate, jumpToFootage, jumpToFootageUse, mountFootage } from "./z31-footage.js";
import { matchingCommentView, readCommentReply } from "./z22-data.js";
import { cardCommentCount } from "../comment-model.js";
import { cardCommentEvidence } from "./z45-comments-model.js";
import { localFileStore } from "./z46-local-files-store.js";
import { researchClipPicture } from "./clip-pictures.js";

// The shared read validates the entire receipt, but its Z22 projection retains
// text anchors only. Keep just counts for exact supported saved card anchors.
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
    saved.footageCommentCounts = null;
    saved.cardCommentEvidence = null;
    const reply = await readCommentReply(get, head, headerContext?.mode, scope);
    if (!matchingCommentView(reply, head)) return;
    saved.cardCommentEvidence = cardCommentEvidence(reply, head);
    const counts = new Map();
    for (const card of footageOccurrences(head.document)) {
      const cardId = footageCommentAnchorId(card);
      if (!cardId) continue;
      // Same count as comments-authoring.js paint(): the saved script threads,
      // not a presumed Research discussion merely because a clip is pinned.
      const count = cardCommentCount(reply, card.rowId, cardId);
      if (count) counts.set(card.key, count);
    }
    saved.footageCommentCounts = { projectId: reply.projectId, documentRevision: reply.documentRevision, counts };
  },
  styleStates(ctx) {
    const { head } = ctx.savedProject;
    return [...new Set(footageOccurrences(head.document, commentCounts(ctx.savedProject)).map(card => footageTemplate(card, scriptPageRole(ctx.savedProject))))];
  },
  mount(ctx) {
    const { head, project, pictures } = ctx.savedProject;
    const localFiles = localFileStore(ctx.savedProject);
    // A clip with a saved range shows its selected start frame, or its YouTube thumbnail
    // when that frame can't be read. Any other Research clip shows its logged clip's picture.
    const picture = (pictures || localFiles) && (card => {
      if (card.localVideoId) return card.hasLocalPicture ? localFiles.picture(card.localVideoId) : null;
      const body = footageFrameRequest(card, project?.projectId, head);
      if (body) return pictures?.load("/authoring/research-media", body)
        .then(frame => frame ?? pictures.loadThumbnail?.(card.youtubeVideoId) ?? null);
      return card.clipKey ? researchClipPicture(pictures, project?.projectId, {
        researchProjectId: JSON.parse(card.clipKey)[0], clipId: card.clipId, clipVersion: card.clipVersion,
        youtubeVideoId: card.youtubeVideoId, plain: Boolean(card.plain),
      }) : null;
    });
    const root = ctx.requireSlot("z20Root");
    const mounted = mountFootage(root, head.document, ctx.viewport(), scriptPageRole(ctx.savedProject),
      commentCounts(ctx.savedProject), picture, !!ctx.edits?.writable, localFiles);
    ctx.defer(mounted.dispose);
    // The footage jump's landing (r36 r12Goto). A Library "Used N times" or previous/next use
    // control (DF-41) asks for it with { clipId, index }; index counts uses in script order.
    const document = root.ownerDocument;
    const jump = event => event.detail?.use
      ? jumpToFootageUse(root, ctx.edits?.state()?.document ?? head.document, event.detail.use)
      : jumpToFootage(root, event.detail?.clipId, event.detail?.index);
    if (!ctx.isolated) {
      document.addEventListener("vera:footage-jump", jump);
      ctx.defer(() => document.removeEventListener("vera:footage-jump", jump));
    }
    ctx.onResize(() => mounted.resize(ctx.viewport()));
  },
};
