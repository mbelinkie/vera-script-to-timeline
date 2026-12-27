import { textAttachmentRange } from "./z22-data.js";

// Evaluate saved script anchors against the proposed documents before cropping
// the rows. The older snapshot may predate a comment's original words.
export function reviewCommentLocations(change, sides) {
  if (!change.comments?.length) return [];
  const documents = change.base ? [change.script, change.resolve, change.combined] : [change.newer ?? change.older];
  const rows = documents.filter(Boolean).map(document => document.activeDraft.blocks);
  const moved = new Set(Object.values(sides).flatMap(side => side.moved ??
    (side.structure?.kind === "moved" ? side.structure.rowIds : [])));
  return change.comments.flatMap(thread => {
    const { anchor, status, quotedText } = thread.attachment;
    const ids = anchor.kind === "between_blocks" ? [anchor.afterBlockId, anchor.beforeBlockId] : [anchor.blockId];
    const missing = rows.some(blocks => ids.some(id => !blocks.some(row => row.id === id)));
    const movedGap = anchor.kind === "between_blocks" && rows.some(blocks =>
      blocks[blocks.findIndex(row => row.id === ids[0]) + 1]?.id !== ids[1]);
    const edited = anchor.kind === "text" && rows.some(blocks =>
      !textAttachmentRange(blocks.find(row => row.id === ids[0]), { ...thread, resolved: false }));
    const movedRow = ids.some(id => moved.has(id));
    if (!missing && !movedGap && !movedRow && !edited && status !== "stale") return [];
    // Use the saved quote/message even if identical words exist in another row.
    const row = quotedText ? "“" + quotedText + "”" : thread.messages?.find(message => !message.deleted)?.body ?? "";
    const explanation = missing ? "Original row deleted." : movedGap ? "These rows are no longer next to each other." :
      !movedRow && edited ? "The selected words were edited, so the discussion isn’t attached to anything." :
      "The discussion is no longer attached to its row.";
    return [{ key: missing ? "deleted" : movedGap ? "moved" : edited ? "edited" : "detached", title: thread.resolved ?
      "No longer in the script" : "Not attached to the script", explanation, row }];
  });
}

