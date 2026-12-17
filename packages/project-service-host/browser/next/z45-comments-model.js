import { matchingCommentView, readCommentReply, textAttachmentRange } from "./z22-data.js";
import { z20Blocks } from "./z20-model.js";

const groupNames = Object.freeze({active: "Active", orph: "Orphaned comments", res: "Resolved"});
const kindOrder = Object.freeze({text: 0, card: 1, block: 2, between_blocks: 3});
const nonempty = value => typeof value === "string" && !!value.trim();
const quote = text => "“" + text + "”";
// r36 cuts at 108 code units; never leave half a surrogate pair before the "…".
const cut = (text, length) => /[\uD800-\uDBFF]/u.test(text[length - 1] ?? "") ? text.slice(0, length - 1) : text.slice(0, length);
const words = text => String(text ?? "").replace(/\[[^\]]*\]/gu, " ").split(/\s+/u).filter(Boolean);

/** r36's r24FirstLast: up to eight words whole, else the first three and the last five. */
export function firstLast(text) {
  const all = words(text);
  return all.length <= 8 ? all.join(" ") :
    all.slice(0, 3).join(" ").replace(/[,;:.]+$/u, "") + "… " + all.slice(-5).join(" ");
}

// r36's cmVis: a card is one of the row's own saved visuals.
function savedCard(row, cardId) {
  if (row.type === "narration") {
    return row.primaryVisualSequence?.slots?.find(slot => slot.kind === "content" && slot.id === cardId)?.payload ??
      row.unattachedVisuals?.find(visual => visual.slotId === cardId)?.payload;
  }
  if (row.type !== "visual_only") return undefined;
  if (row.payload?.payloadId === cardId) return row.payload;
  return row.additionalVisuals?.find(visual => visual.payload?.payloadId === cardId)?.payload;
}

// A single, validated target projection for the Comments list and discussion.
// A stale target remains a real discussion, never a guessed new attachment.
// Only callers that explicitly read comments use this; Z22 stays redacted.
export function commentTargets(view, head) {
  if (!matchingCommentView(view, head)) return null;
  const rows = head.document?.activeDraft?.blocks;
  if (!Array.isArray(rows) || rows.some(row => !nonempty(row?.id))) return null;
  const byId = new Map(rows.map((row, index) => [row.id, {row, index}]));
  if (byId.size !== rows.length) return null;
  const names = new Map(z20Blocks(head.document).map(block => [block.id, block.name ?? block.title]));
  const stashed = new Map((Array.isArray(head.document.stash) ? head.document.stash : [])
    .flatMap(bundle => Array.isArray(bundle?.rows) ? bundle.rows.map(row => [row?.id, row]) : []));
  const rowName = id => names.get(id) ?? "Removed row";
  const rowLabel = id => firstLast(byId.get(id)?.row.text) || rowName(id);
  const messageIds = new Set();
  const targets = [];
  for (const thread of view.threads) {
    const {attachment, messages} = thread;
    const {anchor, quotedText} = attachment;
    if (!(quotedText === null || typeof quotedText === "string") || !Array.isArray(messages) || !messages.length) return null;
    for (const message of messages) {
      if (!nonempty(message?.id) || messageIds.has(message.id) || !nonempty(message.actorId) ||
          typeof message.body !== "string") return null;
      messageIds.add(message.id);
    }
    const rowId = anchor.kind === "between_blocks" ? anchor.afterBlockId : anchor.blockId;
    const position = byId.get(rowId);
    const next = anchor.kind === "between_blocks" ? byId.get(anchor.beforeBlockId) : undefined;
    const rowState = position ? "active" : stashed.has(rowId) ? "stash" : "deleted";
    let attached = attachment.status === "attached" && !!position;
    let card;
    if (anchor.kind === "text" && attached) {
      // textAttachmentRange only represents unresolved threads; the same exact
      // saved token check is valid for resolved threads' display targets.
      attached = !!textAttachmentRange(position.row, {...thread, resolved: false});
    }
    if (anchor.kind === "card" && position) {
      card = savedCard(position.row, anchor.cardId);
      attached &&= !!card;
    }
    if (anchor.kind === "between_blocks" && attached) {
      attached = next?.index === position.index + 1;
    }
    const key = thread.resolved ? "res" : attached ? "active" : "orph";
    const why = attached ? "" : rowState === "stash" ? "Row in Stash" : rowState === "deleted" ? "Row deleted" :
      {text: "Words edited", card: card ? "Visual no longer attached" : "Visual removed",
        between_blocks: next?.index === position.index + 1 ? "Gap no longer attached" : "Rows moved apart",
        block: "Row no longer attached"}[anchor.kind];
    const target = anchor.kind === "text" ? "Words in " + quote(rowLabel(rowId)) :
      anchor.kind === "card" ? "Visual · " + (attached && nonempty(card?.displayName) ? card.displayName.trim() :
        attached ? "Visual" : "Removed visual") :
      anchor.kind === "between_blocks" ? "Gap before " + quote(rowLabel(anchor.beforeBlockId)) :
      "Whole row · " + quote(rowName(rowId));
    targets.push({thread, key, target, attached, why, rowState, position, next,
      card: attached ? card : undefined, rowName: position ? rowName(rowId) : firstLast(stashed.get(rowId)?.text),
      nextName: next ? rowName(anchor.beforeBlockId) : ""});
  }
  return targets;
}

// A separate, explicitly requested projection: Z22's evidence-only receipt
// never gains message bodies or history. A denied/stale response is not empty.
// Saved messages carry no author name or time, so the meta line is the count only.
export function commentPanelView(view, head, includeItems = true) {
  const targets = commentTargets(view, head);
  if (!targets) return null;
  const threads = [];
  for (const {thread, key, target, why, position} of targets) {
    if (!includeItems) { threads.push({ key }); continue; }
    const {attachment: {anchor, quotedText}, messages} = thread;
    const status = key === "active" ? "" : why;
    const last = messages.at(-1);
    const full = anchor.kind === "text" && quotedText ? quote(quotedText) : last.body;
    const count = messages.length + (messages.length === 1 ? " comment" : " comments");
    threads.push({id: thread.id, key, target, status,
      snippet: full.length > 110 ? cut(full, 108) + "…" : full, meta: count,
      aria: target + ". " + (status ? status + ". " : "") + count + ".",
      order: [position?.index ?? Number.MAX_SAFE_INTEGER, kindOrder[anchor.kind]]});
  }
  const groups = Object.entries(groupNames).map(([key, title]) => {
    const items = threads.filter(thread => thread.key === key);
    if (includeItems) items.sort((a, b) => a.order[0] - b.order[0] || a.order[1] - b.order[1]);
    return {key, title, count: items.length,
      items: includeItems ? items.map(({id, target, status, snippet, meta, aria}) => ({id, target, status, snippet, meta, aria})) : []};
  }).filter(group => group.key === "active" || group.count);
  return {projectId: view.projectId, documentRevision: view.documentRevision,
    commentRevision: view.commentRevision, groups};
}

export async function readCommentPanel(get, head, mode, scope, includeItems) {
  return commentPanelView(await readCommentReply(get, head, mode, scope), head, includeItems);
}
