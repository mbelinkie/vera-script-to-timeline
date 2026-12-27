import { textAttachmentRange } from "./z22-data.js";

// Evaluate saved script anchors before cropping the rows. In a three-way review,
// Resolve can only lose anchor evidence that was present in the shared snapshot.
export function reviewCommentLocations(change, sides) {
  if (!change.comments?.length) return [];
  const documents = change.base ? [change.script, change.combined] : [change.newer ?? change.older];
  const rows = documents.filter(Boolean).map(document => document.activeDraft.blocks);
  const base = change.base?.activeDraft.blocks, resolve = change.resolve?.activeDraft.blocks;
  const lost = hasAnchor => rows.some(blocks => !hasAnchor(blocks)) ||
    (base && resolve && hasAnchor(base) && !hasAnchor(resolve));
  const moved = new Set(Object.values(sides).flatMap(side => side.moved ??
    (side.structure?.kind === "moved" ? side.structure.rowIds : [])));
  return change.comments.flatMap(thread => {
    const { anchor, status, quotedText } = thread.attachment;
    const ids = anchor.kind === "between_blocks" ? [anchor.afterBlockId, anchor.beforeBlockId] : [anchor.blockId];
    const missing = ids.some(id => lost(blocks => blocks.some(row => row.id === id)));
    const movedGap = anchor.kind === "between_blocks" && lost(blocks => {
      const after = blocks.findIndex(row => row.id === ids[0]);
      return after >= 0 && blocks[after + 1]?.id === ids[1];
    });
    const edited = anchor.kind === "text" && lost(blocks =>
      textAttachmentRange(blocks.find(row => row.id === ids[0]), { ...thread, resolved: false }));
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
