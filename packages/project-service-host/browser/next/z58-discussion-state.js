// DF-58 (#1165): the saved comments behind Z58, and a reply through the
// existing comment operations (comments-client.js, authoring-v2-comments).
import { createCommentsClient } from "../comments-client.js";
import { matchingCommentView, readCommentReply } from "./z22-data.js";
import { commentPanelView } from "./z45-comments-model.js";
import { openableThreads, replyRequest } from "./z58-discussion-model.js";

function discussions(view, head) {
  return matchingCommentView(view, head) ? { view, openable: openableThreads(view, head) } : null;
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

/** Post the draft as a reply, then read the saved comments again. A refusal keeps the draft. */
export async function postReply(saved, threadId, draft, { request = fetch, makeId } = {}) {
  const body = replyRequest(saved.commentDiscussions?.view, threadId, draft, makeId);
  if (!body) return { posted: false };
  const client = commentsClient(saved.requestHeaders ?? {}, request);
  const projectId = saved.head.projectId;
  let posted = false;
  try {
    const receipt = await client.submit(projectId, body);
    posted = receipt?.clientMutationId === body.clientMutationId &&
      receipt.commentRevision === body.expectedCommentRevision + 1;
  } catch (error) {
    // Someone else changed the comments first: read them again, keep the draft.
    if (error?.status !== 409) return { posted: false };
  }
  let view;
  try { view = await client.read(projectId); } catch { return { posted }; }
  const next = discussions(view, saved.head);
  if (!next) return { posted };
  return { posted, view, discussions: next, panelView: commentPanelView(view, saved.head) };
}
