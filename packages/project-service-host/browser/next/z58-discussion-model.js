// DF-58 (#1165): one saved discussion in r36's discussion view (S03 Comment
// Discussion r32, `cmPanel`), from the saved comment view only.
import { matchingCommentView, textAttachmentRange } from "./z22-data.js";
import { commentPanelView } from "./z45-comments-model.js";

const quote = text => "“" + text + "”";
const words = text => String(text ?? "").replace(/\[[^\]]*\]/gu, " ").split(/\s+/u).filter(Boolean);
// The comment service's own limit on a message body (comments-composer.js).
const MAX_BODY_BYTES = 20000;

function attachedRow(view, head, thread) {
  const anchor = thread.attachment?.anchor;
  if (thread.attachment?.status !== "attached" || !["text", "block"].includes(anchor?.kind)) return null;
  const row = head.document.activeDraft.blocks.find(block => block.id === anchor.blockId);
  if (!row) return null;
  // The same exact saved-token check the Comments list uses; it reads unresolved threads.
  if (anchor.kind === "text" && !textAttachmentRange(row, {...thread, resolved: false})) return null;
  return row;
}

// The three reference states (Discussion open, Reply typed, Resolved) show a
// thread on words or a whole row that is still in the script. Visuals, gaps
// and orphaned threads have other parts in r36 that are not lifted yet.
function threadsOf(view, head) {
  if (!matchingCommentView(view, head)) return new Map();
  const listed = new Map((commentPanelView(view, head)?.groups ?? []).flatMap(group => group.items.map(item => [item.id, item])));
  const result = new Map();
  for (const thread of view.threads) {
    const row = attachedRow(view, head, thread);
    if (row && listed.has(thread.id)) result.set(thread.id, {thread, row, item: listed.get(thread.id)});
  }
  return result;
}

export function openableThreads(view, head) {
  return new Set(threadsOf(view, head).keys());
}

// r36 adds a system line when a thread is resolved or reopened (cmResolve). The
// saved history gives that order; if it does not account for every message, the
// messages are shown alone. Reattachment lines need the target's name, which
// the history does not keep, so they are left out.
function entries(thread) {
  const messages = thread.messages.map(message => ({system: false, body: message.body}));
  const history = Array.isArray(thread.history) ? thread.history : [];
  const result = [];
  let next = 0;
  for (const step of history) {
    if (step?.kind === "create" || step?.kind === "reply") {
      if (next >= messages.length) return messages;
      result.push(messages[next++]);
    } else if (step?.kind === "resolve") result.push({system: true, body: "Resolved."});
    else if (step?.kind === "reopen") result.push({system: true, body: "Reopened."});
  }
  return next === messages.length ? result : messages;
}

export function discussionView(view, head, threadId) {
  const found = threadsOf(view, head).get(threadId);
  if (!found) return null;
  const {thread, row, item} = found;
  const {anchor, quotedText} = thread.attachment;
  const rowWords = words(row.text);
  const context = anchor.kind === "text" && typeof quotedText === "string" ? quote(quotedText) :
    rowWords.length ? "“" + rowWords.slice(0, 14).join(" ") + "…”" : "Empty row";
  return {
    id: thread.id, aria: "Discussion · " + item.target, kindLabel: item.target,
    resolved: thread.resolved, statusLabel: thread.resolved ? "Resolved" : "", context,
    entries: entries(thread), placeholder: thread.messages.length ? "Reply…" : "Start the discussion…",
    resolveLabel: thread.resolved ? "Reopen" : "Resolve",
  };
}

/** The exact reply r36's Post sends (cmPost: the trimmed draft), against the saved comment revision. */
export function replyRequest(view, threadId, draft, makeId = () => crypto.randomUUID()) {
  const body = String(draft ?? "").trim();
  if (!body || new TextEncoder().encode(body).length > MAX_BODY_BYTES) return null;
  if (!Number.isSafeInteger(view?.commentRevision) || !view.threads?.some(thread => thread.id === threadId)) return null;
  return {expectedCommentRevision: view.commentRevision, clientMutationId: makeId(),
    operation: {kind: "reply", threadId, messageId: makeId(), body, mentionActorIds: []}};
}
