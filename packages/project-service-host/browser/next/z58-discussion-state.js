import { sameCommentAnchor } from "../comment-model.js";
// DF-58 (#1165): the saved comments behind Z58, and a reply through the
// existing comment operations (comments-client.js, authoring-v2-comments).
import { createCommentsClient } from "../comments-client.js";
import { matchingCommentView, readCommentReply } from "./z22-data.js";
import { commentPanelView, commentTargets } from "./z45-comments-model.js";
import { typeOf } from "./comment-types.js";
export { discussionWork } from "./comment-work.js";
import { deleteRequest, editRequest, replyRequest, statusRequest, createRequest, reattachRequest } from "./z58-discussion-model.js";

function discussions(view, head) {
  const targets = commentTargets(view, head);
  return targets ? { view, openable: new Set(targets.map(({thread}) => thread.id)) } : null;
}

/**
 * Comments read after this page's script was saved again. When the page already shows that very
 * script, only its number is behind (#1979 draws words before they are saved). Otherwise each thread
 * keeps the place it had here, but its messages are always the saved ones: an edit or a deletion must
 * reach a page that has not been drawn again. New threads then wait until it is (`waiting`).
 */
export function viewForHead(fresh, {head, showsRevision}, known) {
  if (!fresh || fresh.projectId !== head.projectId || fresh.documentRevision <= head.revision) return fresh;
  if (showsRevision?.(fresh.documentRevision)) return {...fresh, documentRevision: head.revision};
  if (!known) return fresh;
  const places = new Map(known.threads.map(thread => [thread.id, thread.attachment]));
  return {...fresh, documentRevision: head.revision, waiting: true, threads: fresh.threads.filter(thread => places.has(thread.id))
    .map(thread => ({...thread, attachment: places.get(thread.id)}))};
}

/** Every newer read is also what the next script redraw is drawn with. */
const noted = (saved, fresh) => {
  if (fresh) saved.keepComments?.(fresh);
  return fresh;
};

/** What every comment region shows, from one verified read; null when it cannot be shown. */
export function projectComments(fresh, saved) {
  const view = viewForHead(fresh, saved, saved.commentDiscussions?.view);
  const next = discussions(view, saved.head);
  return next && {view, discussions: next, panelView: commentPanelView(view, saved.head)};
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
    const view = viewForHead(noted(saved, await client.read(projectId, AbortSignal.timeout(12_000)).catch(() => null)), saved, current.view);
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

export function acceptsMutationReceipt(receipt, projectId, input) {
  return Number.isSafeInteger(input?.expectedCommentRevision) && input.expectedCommentRevision >= 0 &&
    input.expectedCommentRevision < Number.MAX_SAFE_INTEGER && receipt?.projectId === projectId &&
    receipt.clientMutationId === input.clientMutationId && receipt.commentRevision === input.expectedCommentRevision + 1 &&
    typeof receipt.duplicateDelivery === "boolean" && typeof receipt.digest === "string" && /^sha256:[0-9a-f]{64}$/u.test(receipt.digest);
}

/** Status receipts prove the action, not the current status. Never synthesize
 * history or infer a successful mutation from another actor's matching state. */
export async function postStatus(saved, threadId, kind, {makeId, retry} = {}) {
  const current = saved.commentDiscussions;
  const cap = saved.commentAccount;
  const projectId = saved.head.projectId;
  if (!cap?.canStatus || cap.projectId !== projectId || !current?.openable.has(threadId) ||
      current.confirmed?.length) return {changed: false};
  const body = retry ?? statusRequest(current.view, threadId, kind, makeId);
  if (!body || body.operation.threadId !== threadId || body.operation.kind !== kind) return {changed: false};
  let receipt, conflict;
  try { receipt = await cap.status(body); }
  catch (error) {
    if (!cap.active || error?.status === 401 || error?.status === 403) return {changed: false, denied: true};
    if (error?.status !== 409 || error.body?.error !== "version_conflict" ||
        !Number.isSafeInteger(error.body.currentCommentRevision) ||
        error.body.currentCommentRevision <= body.expectedCommentRevision) return {changed: false, retry: body};
    conflict = error.body.currentCommentRevision;
  }
  const committed = acceptsMutationReceipt(receipt, projectId, body);
  if (!committed && conflict === undefined) return {changed: false, retry: body};
  const view = viewForHead(noted(saved, await cap.read().catch(() => null)), saved, current.view);
  if (!cap.active) return {changed: false, denied: true};
  const next = discussions(view, saved.head);
  if (!next?.openable.has(threadId) || view.commentRevision < Math.max(
    current.view.commentRevision, current.confirmedRevision ?? 0, conflict ?? receipt.commentRevision)) {
    return committed ? {changed: true, refreshRequired: true} : {changed: false, refreshRequired: true};
  }
  // At the exact committed revision, an opposite status means an inconsistent
  // read. At a later revision another actor may legitimately have toggled it.
  if (committed && view.commentRevision === receipt.commentRevision &&
      view.threads.find(t => t.id === threadId).resolved !== (kind === "resolve")) {
    return {changed: true, refreshRequired: true};
  }
  // An explicit CAS rejection is known not to have committed. Refresh and let
  // the user choose again rather than automatically changing a newer thread.
  return {changed: committed, view, discussions: next, panelView: commentPanelView(view, saved.head)};
}


// A create has its own immutable capture and mutation identity. Never retry a
// rejected stale anchor on a new document or invent a successful thread.
export async function postCreate(saved, capture, draft, {makeId, retry, type = "ordinary"} = {}) {
  const current = saved.commentDiscussions, cap = saved.commentAccount;
  if (cap && !cap.active) return {posted:false, denied:true};
  if (!cap || cap.projectId !== saved.head.projectId || !current || current.confirmed?.length) return {posted:false};
  const active = view => commentTargets(view,saved.head)?.find(({thread,attached}) =>
    attached && !thread.resolved && typeOf(thread) === (retry ? retry.operation.type ?? "ordinary" : type) &&
    sameCommentAnchor(thread.attachment.anchor,capture?.anchor));
  const duplicate = !retry && active(current.view);
  if (duplicate) return {posted:false, duplicateThreadId:duplicate.thread.id};
  const body = retry ?? createRequest(current.view, capture, draft, makeId, type);
  if (!body || body.operation.kind !== "create" ||
      !sameCommentAnchor(body.operation.anchor,capture?.anchor) ||
      body.operation.anchorCapture?.projectId !== cap.projectId ||
      body.operation.anchorCapture.documentRevision !== saved.head.revision) return {posted:false};
  let receipt, conflict;
  try { receipt = await cap.create(body); }
  catch (error) {
    if (!cap.active || [401,403].includes(error?.status)) return {posted:false, denied:true};
    if (error?.status === 409 && error.body?.error === "version_conflict" &&
        Number.isSafeInteger(error.body.currentCommentRevision) &&
        error.body.currentCommentRevision > body.expectedCommentRevision) conflict = error.body.currentCommentRevision;
    else if (error?.status === 409 && error.body?.commentAnchor === "selection_changed") return {posted:false, stale:true};
    else if ([400,409,422].includes(error?.status)) return {posted:false, refreshRequired:true};
    else return {posted:false, retry:body};
  }
  const committed = acceptsMutationReceipt(receipt, cap.projectId, body);
  if (!committed && !Number.isSafeInteger(conflict)) return {posted:false,retry:body};
  const view = noted(saved, await cap.read().catch(() => null));
  const minimumRevision = Math.max(current.view.commentRevision, conflict ?? receipt.commentRevision);
  // A document replacement also advances the comment CAS revision. That
  // rejection precedes the server's anchor check. A verified newer basis
  // invalidates the frozen selection, but must never be applied to old rows.
  if (!committed && cap.active &&
      view?.documentRevision > saved.head.revision && view.commentRevision >= minimumRevision &&
      matchingCommentView(view, {projectId:cap.projectId, revision:view.documentRevision})) {
    return {posted:false, stale:true, refreshRequired:true};
  }
  const next = discussions(view, saved.head);
  if (!cap.active || !next || view.commentRevision < minimumRevision)
    return {posted:committed, refreshRequired:true};
  const thread = view.threads.find(t => t.id === body.operation.threadId);
  if (committed && (!thread || !next.openable.has(thread.id) ||
      !commentTargets(view,saved.head)?.find(t => t.thread.id === thread.id)?.attached ||
      thread.attachment.quotedText !== (capture.liveText?.quote ?? null) ||
      messageIn(view,body.operation)?.body !== body.operation.body ||
      typeOf(thread) !== (body.operation.type ?? "ordinary") ||
      !sameCommentAnchor(thread.attachment.anchor,body.operation.anchor)))
    return {posted:true, refreshRequired:true};
  const existing = !committed && active(view);
  return {posted:committed, threadId:committed ? thread.id : undefined,
    duplicateThreadId:existing ? existing.thread.id : undefined, view, discussions:next,
    panelView:commentPanelView(view,saved.head)};
}

/**
 * Save a change to one of your own messages. A lost receipt is retried with the exact same request,
 * so it is never saved twice. A plain "someone else wrote first" conflict saves nothing, so the same
 * change is sent once more against the comments as they are now.
 */
export async function postOwn(saved, build, {retry} = {}) {
  const cap = saved.commentAccount, current = saved.commentDiscussions;
  if (cap && !cap.active) return {saved: false, denied: true};
  if (!cap || cap.projectId !== saved.head.projectId || !current || current.confirmed?.length) return {saved: false};
  async function submit(body, again) {
    if (!body) return {saved: false};
    let receipt, conflict;
    try { receipt = await cap.own(body); }
    catch (error) {
      if (!cap.active || [401, 403].includes(error?.status)) return {saved: false, denied: true};
      if (error?.status === 409 && error.body?.error === "version_conflict") conflict = error.body.currentCommentRevision;
      else return {saved: false, ...(error?.status !== 400 && {retry: body})};
    }
    const committed = acceptsMutationReceipt(receipt, cap.projectId, body);
    if (!committed && conflict === undefined) return {saved: false, retry: body};
    const fresh = noted(saved, await cap.read().catch(() => null));
    if (!fresh || fresh.commentRevision < (committed ? receipt.commentRevision : conflict)) {
      return {saved: committed, ...(committed && {refreshRequired: true})};
    }
    const shown = projectComments(fresh, saved);
    if (!shown) return {saved: committed, refreshRequired: true};
    if (committed) return {saved: true, ...shown};
    if (!again) return {saved: false, ...shown};
    const result = await submit(build(shown.view), false);
    return result.view ? result : {...shown, ...result};
  }
  return submit(retry ?? build(current.view), true);
}

export const saveEdit = (saved, {threadId, messageId, text, retry}) => {
  const id = crypto.randomUUID();
  return postOwn(saved, view => editRequest(view, threadId, messageId, text, () => id), {retry});
};

export const deleteOwn = (saved, {threadId, messageId, retry}) => {
  const id = crypto.randomUUID();
  return postOwn(saved, view => deleteRequest(view, threadId, messageId, () => id), {retry});
};

/** A known refusal is never retried; an unknown delivery keeps the exact request. */
export async function postReattach(saved, intent, capture, {makeId, retry} = {}) {
  const current = saved.commentDiscussions, cap = saved.commentAccount;
  if (!cap?.canStatus || cap.projectId !== saved.head.projectId || !current || current.confirmed?.length ||
      !intent || cap.projectId !== intent.projectId) return {changed:false};
  const body = retry ?? reattachRequest(intent, current.view, saved.head, capture, makeId);
  if (!body || body.operation.kind !== "reattach" || body.operation.threadId !== intent.threadId ||
      body.expectedCommentRevision !== intent.expectedCommentRevision ||
      body.operation.anchorCapture?.projectId !== cap.projectId ||
      !sameCommentAnchor(body.operation.anchor, capture?.anchor)) return {changed:false};
  let receipt, refused = false, minimum = 0;
  try { receipt = await cap.status(body); }
  catch (error) {
    if (!cap.active || [401,403].includes(error?.status)) return {changed:false, denied:true};
    if ([400,409,422].includes(error?.status)) {
      refused = true;
      if (Number.isSafeInteger(error.body?.currentCommentRevision)) minimum = error.body.currentCommentRevision;
    }
    else return {changed:false, retry:body};
  }
  const committed = acceptsMutationReceipt(receipt, cap.projectId, body);
  if (!committed && !refused) return {changed:false,retry:body};
  const fresh = noted(saved, await cap.read().catch(() => null));
  const next = discussions(fresh, saved.head);
  if (!cap.active || !next || fresh.waiting ||
      fresh.commentRevision < Math.max(current.view.commentRevision, minimum, committed ? receipt.commentRevision : 0))
    return {changed:committed, refreshRequired:true, receipt:committed ? receipt : undefined};
  if (committed && fresh.commentRevision === receipt.commentRevision &&
      !commentTargets(fresh, saved.head)?.some(({thread, attached}) => attached &&
        thread.id === intent.threadId && sameCommentAnchor(thread.attachment.anchor, body.operation.anchor)))
    return {changed:true, refreshRequired:true, receipt};
  return {changed:committed, view:fresh, discussions:next, panelView:commentPanelView(fresh,saved.head), receipt:committed ? receipt : undefined};
}

/** One external writer step. A fresh authenticated read supplies CAS, never a
 * client attachment preimage. Unknown delivery retains the exact inverse request. */
export function reattachReplay(cap, threadId, refresh, makeId = () => crypto.randomUUID()) {
  let pending = null;
  return async (originalOperationId, direction) => {
    if (!cap?.canStatus) return {ok:false, incompatible:true};
    const fresh = async minimum => {
      const view = await cap.read().catch(() => null);
      if (view?.projectId !== cap.projectId || !Number.isSafeInteger(view.commentRevision) ||
          view.commentRevision < minimum || !Array.isArray(view.threads)) return null;
      refresh(view);
      return view;
    };
    if (!pending) {
      const view = await fresh(0);
      if (!view || !cap.canStatus) return {ok:false, message:"Couldn’t read the saved discussion. Try again."};
      if (!view.threads.some(thread => thread.id === threadId && !thread.resolved)) return {ok:false, incompatible:true};
      pending = {expectedCommentRevision:view.commentRevision, clientMutationId:makeId(),
        operation:{kind:"reattach_history", threadId, originalOperationId, direction}};
    }
    if (pending.operation.direction !== direction || pending.operation.originalOperationId !== originalOperationId)
      return {ok:false, incompatible:true};
    let receipt;
    try { receipt = await cap.status(pending); }
    catch (error) {
      if ([400,401,403,404,409,422].includes(error?.status) || !cap.active) {
        pending = null;
        await fresh(0);
        return {ok:false, incompatible:true};
      }
      return {ok:false, message:"Couldn’t confirm discussion history. Try the same action again."};
    }
    if (!acceptsMutationReceipt(receipt, cap.projectId, pending))
      return {ok:false, message:"Couldn’t confirm discussion history. Try the same action again."};
    pending = null;
    const view = await fresh(receipt.commentRevision);
    return {ok:true, ...(!view && {notice:"Discussion history saved. Reload to see the latest comments."})};
  };
}
