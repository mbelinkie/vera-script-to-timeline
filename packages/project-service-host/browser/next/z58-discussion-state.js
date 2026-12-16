// DF-58 (#1165): the saved comments behind Z58, and a reply through the
// existing comment operations (comments-client.js, authoring-v2-comments).
import { createCommentsClient } from "../comments-client.js";
import { readCommentReply } from "./z22-data.js";
import { commentPanelView, commentTargets } from "./z45-comments-model.js";
import { replyRequest } from "./z58-discussion-model.js";

function discussions(view, head) {
  const targets = commentTargets(view, head);
  return targets ? { view, openable: new Set(targets.map(({thread}) => thread.id)) } : null;
}

/** The same single comments read Z22 and Z45 use; only an account session reads comments. */
export async function readDiscussions(get, head, mode, scope) {
  return discussions(await readCommentReply(get, head, mode, scope), head);
}

// The verified read's headers (account CSRF), on the authoring route the host proxies.
export function commentsClient(headers, request = fetch) {
  return createCommentsClient((path, options) => request(path.replace(/^\/v1\/projects\//u, "/authoring/projects/"), {
    ...options, headers: { ...headers, ...options.headers }, credentials: "same-origin", cache: "no-store", redirect: "error",
  }));
}

// The receipt confirms this message, but supplies neither actors nor anchors.
// Keep it separate from the last verified snapshot until a read includes it.
function confirmedReply(current, body) {
  const { threadId, messageId, body: text } = body.operation;
  // A read from another discussion may already have picked up a lost delivery.
  if (messageIn(current.view, body.operation)?.body === text) return { posted: true, discussions: current };
  const confirmed = [...(current.confirmed ?? []), { threadId, messageId, body: text }];
  const confirmedRevision = Math.max(current.confirmedRevision ?? current.view.commentRevision, body.expectedCommentRevision + 1);
  return { posted: true, discussions: { ...current, confirmed, confirmedRevision } };
}

function messageIn(view, reply) {
  return view.threads.find(thread => thread.id === reply.threadId)?.messages.find(message => message.id === reply.messageId);
}

/** Only a new draft starts a new mutation. A lost receipt needs the exact last request. */
export async function postReply(saved, threadId, draft, { request = fetch, makeId, retry } = {}) {
  const current = saved.commentDiscussions;
  const body = retry ?? replyRequest(current?.view, threadId, draft, makeId);
  if (!body) return { posted: false };
  if (!retry && current.confirmedRevision) body.expectedCommentRevision = current.confirmedRevision;
  const client = commentsClient(saved.requestHeaders ?? {}, request);
  const projectId = saved.head.projectId;
  async function submit(input, canRetry) {
    const { expectedCommentRevision, operation } = input;
    let posted = false, conflict = null;
    try {
      const receipt = await client.submit(projectId, input);
      posted = receipt?.projectId === projectId && receipt.clientMutationId === input.clientMutationId &&
        receipt.commentRevision === expectedCommentRevision + 1;
    } catch (error) {
      if (error?.status !== 409) return { posted: false, retry: input };
      conflict = error.body;
    }
    const view = await client.read(projectId, AbortSignal.timeout(12_000)).catch(() => null);
    const next = discussions(view, saved.head);
    // Do not replace the composer with a stale view or one that would close it.
    const safe = next?.openable.has(threadId) && view.commentRevision > expectedCommentRevision &&
      view.commentRevision >= (current.confirmedRevision ?? current.view.commentRevision) &&
      (current.confirmed ?? []).every(reply => messageIn(view, reply)?.body === reply.body);
    const message = safe && messageIn(view, operation);
    if (posted && message?.body !== operation.body) return confirmedReply(current, input);
    if (!safe) return { posted: false, retry: input };
    const refreshed = { view, discussions: next, panelView: commentPanelView(view, saved.head) };
    if (message?.body === operation.body) return { posted: true, ...refreshed };
    if (!message && conflict?.error === "version_conflict" && view.commentRevision >= conflict.currentCommentRevision) {
      // A rejected write records no mutation. Reuse both IDs and change only the revision.
      const updated = { ...input, expectedCommentRevision: view.commentRevision };
      if (canRetry) return submit(updated, false);
      return { posted: false, retry: updated, ...refreshed };
    }
    return { posted: false, retry: input, ...refreshed };
  }
  return submit(body, true);
}
