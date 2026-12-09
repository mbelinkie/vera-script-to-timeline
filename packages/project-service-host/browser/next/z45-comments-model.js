import { matchingCommentView, readCommentReply, textAttachmentRange } from "./z22-data.js";

const kinds = Object.freeze({text: "Words", card: "Visual", block: "Row", between_blocks: "Gap"});
const groupNames = Object.freeze({active: "Active", orph: "Orphaned comments", res: "Resolved"});
const nonempty = value => typeof value === "string" && !!value.trim();

// A separate, explicitly requested projection: Z22's evidence-only receipt
// never gains message bodies or history. A denied/stale response is not empty.
export function commentPanelView(view, head, includeItems = true) {
  if (!matchingCommentView(view, head)) return null;
  const rows = head.document?.activeDraft?.blocks;
  if (!Array.isArray(rows)) return null;
  const byId = new Map(rows.map((row, index) => [row.id, {row, index}]));
  const messageIds = new Set();
  const threads = [];
  for (const thread of view.threads) {
    const {attachment, messages} = thread;
    const {anchor, quotedText} = attachment;
    if (!(quotedText === null || typeof quotedText === "string") || !Array.isArray(messages) || !messages.length) return null;
    for (const message of messages) {
      if (!nonempty(message?.id) || messageIds.has(message.id) || !nonempty(message.actorId) ||
          typeof message.body !== "string") return null;
      messageIds.add(message.id);
    }
    const position = byId.get(anchor.blockId ?? anchor.afterBlockId);
    let attached = attachment.status === "attached" && !!position;
    if (anchor.kind === "text" && attached) {
      // textAttachmentRange only represents unresolved threads; the same exact
      // saved token check is valid for resolved threads' display targets.
      attached = !!textAttachmentRange(position.row, {...thread, resolved: false});
    }
    if (anchor.kind === "card" && attached) {
      const row = position.row;
      attached = row.type === "narration" ? !!(row.primaryVisualSequence?.slots?.some(slot => slot.kind === "content" && slot.id === anchor.cardId) ||
        row.unattachedVisuals?.some(visual => visual.slotId === anchor.cardId)) : row.type === "visual_only" &&
        (row.payload?.payloadId === anchor.cardId || !!row.additionalVisuals?.some(visual => visual.payload?.payloadId === anchor.cardId));
    }
    if (anchor.kind === "between_blocks" && attached) {
      attached = byId.get(anchor.beforeBlockId)?.index === position.index + 1;
    }
    const key = thread.resolved ? "res" : attached ? "active" : "orph";
    if (!includeItems) { threads.push({ key }); continue; }
    const label = position?.row?.text?.trim();
    const target = attached ? `${kinds[anchor.kind]}${anchor.kind === "text" && quotedText ? ": " + quotedText : label ? ": " + label : ""}` : `Original ${kinds[anchor.kind].toLowerCase()}`;
    const last = messages.at(-1);
    threads.push({id: thread.id, key, target, snippet: last.body,
      meta: `${messages.length} ${messages.length === 1 ? "comment" : "comments"}`,
      order: position?.index ?? Number.MAX_SAFE_INTEGER});
  }
  const groups = Object.entries(groupNames).map(([key, title]) => {
    const items = threads.filter(thread => thread.key === key);
    if (includeItems) items.sort((a,b) => a.order - b.order);
    return {key, title, count: items.length, items: includeItems && key === "active" ? items.map(({id,target,snippet,meta}) => ({id,target,snippet,meta})) : []};
  }).filter(group => group.key === "active" || group.count);
  return {projectId: view.projectId, documentRevision: view.documentRevision,
    commentRevision: view.commentRevision, groups};
}

export async function readCommentPanel(get, head, mode, scope, includeItems) {
  return commentPanelView(await readCommentReply(get, head, mode, scope), head, includeItems);
}
