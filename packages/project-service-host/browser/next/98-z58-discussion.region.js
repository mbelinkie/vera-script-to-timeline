import { rowCommentAnchor } from "./z20-model.js";
import { proseRange } from "./z51-selection-toolbar.js";
import { cardCommentEvidence, cardCommentThreads } from "./z45-comments-model.js";
import { sameCommentAnchor } from "../comment-model.js";
import { matchingCommentView } from "./z22-data.js";
import { canEditAuthoring } from "./authoring-role.js";
import { commentTargets, firstLast } from "./z45-comments-model.js";
import { row2Tab, row2Selected, sidebarPanel } from "./z11-row2-data.js";
import { canSaveEdit, commentToast, discussionTemplates, renderDiscussion, paintDiscussionPicture } from "./z58-discussion.js";
import { TYPE_ORDER, typeOf } from "./comment-types.js";
import { commentDestination, discussionView, discussionPictureRequest, newDiscussionView, initialDiscussionFocus, takenTypes, beginReattach, reattachCurrent, reattachCards } from "./z58-discussion-model.js";
import { postReply, postStatus, postCreate, postReattach, readDiscussions, saveEdit, deleteOwn, discussionWork, reattachReplay } from "./z58-discussion-state.js";

// DF-58 (#1165): a saved discussion opened from the Comments list (Z45), in
// r36's discussion view, with a real reply. It shares Z45's side panel.
const showing = ctx => row2Tab(row2Selected(ctx.savedProject.headerContext?.role, sidebarPanel(ctx.params))) === "comments";
const CONTROLS = ["data-cmt-composer", "data-cmt-close", "data-cmt-post", "data-cmt-discard", "data-cmt-resolve", "data-cmt-typeopt"];
// Controls that repeat, so a redraw returns to the same message or thread.
const KEYED = ["data-cmt-also-go", "data-cmt-edited", "data-cmt-editbtn", "data-cmt-edit", "data-cmt-editsave", "data-cmt-editcancel",
  "data-cmt-delbtn", "data-cmt-delok", "data-cmt-delcancel", "data-cmt-deleted"];

export function canFocusReopen(status) {
  return !!status && !status.disabled && status.getAttribute("aria-disabled") !== "true" &&
    !status.hasAttribute("data-z58-unwired");
}

// Earlier regions can remove the focused discussion during a resize; an
// unrelated, still-connected active element must never lose focus to Z58.
export function restoredDiscussionFocus(active, body, node, place) {
  const lost = !active || active === body || !active.isConnected || node?.contains(active);
  return lost && place ? place : null;
}

export default {
  id: "z58-discussion",
  // An open discussion and every unsent draft stay as they are while the script is redrawn.
  persistOnScriptRemount: true,
  view: "panel",
  styleOrder: 158,
  styles: ["z58-panel-base.generated.css", "z58-message-base.generated.css", "z58-composer-base.generated.css", "z58-discussion.css"],
  styleStates: ctx => showing(ctx) ? discussionTemplates : [],
  async read(ctx, get, scope) {
    if (!showing(ctx)) return;
    const saved = ctx.savedProject;
    saved.commentDiscussions = await readDiscussions(get, saved.head, saved.headerContext?.mode, scope);
  },
  mount(ctx) {
    if (!showing(ctx)) return;
    let follow = ctx.savedProject.commentDiscussions && mountDiscussion(ctx);
    ctx.onScriptRedraw?.(() => {
      if (follow) follow();
      else if (ctx.savedProject.commentDiscussions) follow = mountDiscussion(ctx);
    });
  },
};

function mountDiscussion(ctx) {
  const { document } = ctx;
  let saved = ctx.savedProject;
  // What the reader has written outlives a redraw of the page around it. `work.editing` is their own
  // message being changed, `work.deleting` the one they are deleting; `versions` the messages whose earlier versions are open.
  const work = discussionWork(saved.commentAccount), {drafts, failedReplies, versions, unsaved} = work;
  let openId = work.reattach?.threadId ?? null, node = null, place = null, alive = true;
  let statusRetry = null, statusNotice = "", refreshRequired = !!work.reattachRefreshRequired;
  let reattachPicking = false;
  // An unsent comment keeps its words while another panel is showing (#1982).
  let {createCapture = null, createRetry = null, createNotice = "", createStale = false, createType = "ordinary"} = work.creating ?? {};
  ctx.defer(() => { work.creating = {createCapture, createRetry, createNotice, createStale, createType}; });
  let dropToast = () => {};
  const toast = text => {
    dropToast();
    dropToast = commentToast(document, document.getElementById("next-page-scroller") ?? ctx.frame, text);
  };
  ctx.defer(() => dropToast());
  const newId = "new";
  let drawnView = "", knownThen = saved.commentDiscussions, denied = false, createdUnseen = false;
  // An answer is checked against the script as the page has it when the answer comes.
  const page = Object.defineProperties({}, Object.fromEntries(["head", "commentDiscussions", "commentAccount", "requestHeaders", "showsRevision", "keepComments"]
    .map(key => [key, { get: () => saved[key] }])));
  ctx.defer(() => { alive = false; if (!work.reattach?.retry && !work.sending) work.reattach = null; });
  const statusAvailable = () => saved.commentAccount?.canStatus === true;
  const statusBlocked = () => work.sending || !!work.reattach || !!createRetry || refreshRequired || !!saved.commentDiscussions.confirmed?.length ||
    (!!statusRetry && statusRetry.operation.threadId !== openId);
  const panel = () => ctx.requireSlot("sidePanel");
  const list = () => panel().querySelector(':scope > [data-df-lift="z45-comments-list"]');
  const control = target => CONTROLS.find(name => target?.closest?.(`[${name}]`)?.closest("[data-z58-discussion]") === node && node);
  // The chosen type is the group's one tab stop; a citation has no composer to return to.
  const focus = name => (name === "data-cmt-typeopt" ? node?.querySelector('[data-cmt-typeopt][aria-checked="true"]') :
    node?.querySelector(`[${name}]`) ?? node?.querySelector(name === "data-cmt-composer" ? "[data-cmt-close]" :
      // The edit box closed by itself: back to that message's Edit.
      `[${name.replace(/^data-cmt-(?:edit|editsave|editcancel)=/u, "data-cmt-editbtn=")}]`))?.focus();
  const keyed = target => {
    for (const name of KEYED) {
      const found = target?.closest?.(`[${name}]`);
      if (found && node?.contains(found)) return {name, id: found.getAttribute(name)};
    }
    return null;
  };
  const at = (name, id) => `${name}="${CSS.escape(id)}"`;
  // Only an answer on its way holds back the refresh. A page that waits for a retry or a reload
  // still has to take out what someone else has changed.
  const busy = () => work.sending;
  saved.commentsBusy = busy;
  ctx.defer(() => { saved.commentsBusy = undefined; });
  const taken = () => createCapture ? takenTypes(saved.commentDiscussions.view, readBasis(), createCapture.anchor) : [];
  // The script shows which thread is open, and the look of the type being chosen (r2).
  const showOpen = () => {
    const next = openId === newId && createCapture ? {anchor: createCapture.anchor, type: createType} : openId ? {threadId: openId} : undefined;
    if (JSON.stringify(next) === JSON.stringify(saved.commentOpen)) return;
    saved.commentOpen = next;
    ctx.frame.dispatchEvent(new CustomEvent("vera-comment-opened"));
  };

  // After a thread is gone: the next one in the list, or the panel's own control.
  const focusList = () => (panel().querySelector("[data-cmt-item]") ?? panel().querySelector("[data-cmt-side-close]"))?.focus();

  const clear = () => {
    node?.remove();
    node = null;
    const shown = list();
    shown?.removeAttribute("data-z58-hidden");
  };
  // The comments belong to one saved revision, and the page can already be a revision ahead:
  // until it has newer ones, an open discussion is read against the script they were read with.
  let basis = saved.head;
  const readBasis = () => {
    if (saved.commentDiscussions.view.documentRevision === saved.head.revision) basis = saved.head;
    return basis;
  };
  const viewOf = id => discussionView(saved.commentDiscussions.view, readBasis(), id, saved.commentAccount?.actorId);
  const openView = () => openId === newId && createCapture
    ? newDiscussionView(createCapture, saved.head, createType, saved.commentDiscussions.view, readBasis())
    : openId && viewOf(openId);
  const navigation = () => !!saved.commentAccount?.active && !!saved.showCommentDestination &&
    !!commentDestination(saved.commentDiscussions.view, saved.head, openId, saved.headerContext?.role);
  const canReattach = () => statusAvailable() && canEditAuthoring(saved.headerContext?.role) && !refreshRequired && !statusRetry && !createRetry &&
    !saved.commentDiscussions.confirmed?.length && !!saved.captureReattachment && !!saved.submitReattachment;
  const paintReattach = () => {
    const highlights = document.defaultView?.CSS?.highlights;
    const Highlight = document.defaultView?.Highlight;
    highlights?.delete("vera-reattach-selection");
    const anchor = work.reattach?.capture?.anchor;
    if (!highlights || !Highlight || anchor?.kind !== "text") return;
    const row = saved.head.document.activeDraft.blocks.find(block => block.id === anchor.blockId);
    const prose = ctx.frame.querySelector(`[data-prose="${CSS.escape(anchor.blockId)}"]`);
    const first = row?.tokens?.find(token => token.id === anchor.startTokenId);
    const last = row?.tokens?.find(token => token.id === anchor.endTokenId);
    if (!prose || !first || !last || first.startOffset >= last.endOffset) return;
    const range = proseRange(prose, {startOffset:first.startOffset, endOffset:last.endOffset});
    if (range?.toString() === row.text.slice(first.startOffset,last.endOffset))
      highlights.set("vera-reattach-selection", new Highlight(range));
  };
  ctx.defer(() => document.defaultView?.CSS?.highlights?.delete("vera-reattach-selection"));
  const cancelReattach = () => {
    if (!work.reattach?.retry && !work.sending) {
      if (work.reattach?.mode === "text") document.getSelection()?.removeAllRanges();
      work.reattach = null; paintReattach();
    }
  };
  const validReattach = () => {
    const intent = work.reattach;
    if (!intent || work.sending) return;
    if (!canReattach() || intent.threadId !== openId ||
        !intent.retry && !reattachCurrent(intent, saved.commentDiscussions.view, saved.head)) {
      if (intent.retry) { refreshRequired = true; knownThen = saved.commentDiscussions; }
      work.reattach = null;
      reattachPicking = false;
      statusNotice = "The discussion or script changed. Review it before choosing a new target.";
    }
  };
  const render = () => {
    validReattach();
    paintReattach();
    clear();
    const view = openView();
    if (work.editing?.threadId === openId) {
      const entry = view?.entries.find(item => item.message?.id === work.editing.messageId);
      // Gone, or saved after all: the answer was lost, but the text is there now.
      if (!entry || work.editing.status === "failed" && entry.body === work.editing.text.trim()) work.editing = null;
      else work.editing.unseen = false;
    }
    if (work.deleting?.threadId === openId) {
      if (!view?.entries.some(entry => entry.message?.id === work.deleting.messageId && !entry.deleted)) work.deleting = null;
      else work.deleting.unseen = false;
    }
    drawnView = shownOf(view);
    if (!view) {
      if (work.reattach?.retry) { work.reattach = null; refreshRequired = true; work.reattachRefreshRequired = true; }
      else cancelReattach();
      openId = null; place = null; showOpen(); return;
    }
    showOpen();
    const confirmed = saved.commentDiscussions.confirmed?.filter(reply => reply.threadId === openId) ?? [];
    for (const reply of confirmed) view.entries.push({ system: false, body: reply.body });
    const draft = drafts.get(openId);
    node = renderDiscussion(document, ctx.viewport(), view, draft?.text ?? "", {
      status: statusAvailable(), statusBlocked: statusBlocked(),
      navigation: navigation(),
      canReattach: canReattach() && (openId === work.reattach?.threadId || !!beginReattach(saved.commentDiscussions.view, saved.head, openId)),
      reattach: work.reattach,
      reattachBusy: work.sending, cards: work.reattach?.mode === "card" ? reattachCards(saved.head) : [],
      stashNavigation: canEditAuthoring(saved.headerContext?.role),
      hideStatus: !!saved.commentAccount?.active && !saved.commentAccount.canStatus,
      postBlocked: work.sending || !!work.reattach || refreshRequired || !!statusRetry || (openId === newId ? createStale || !createRetry && taken().includes(createType) : !!createRetry),
      readOnly: saved.commentAccount?.readOnly === true,
      lockDraft: openId === newId && (work.sending || !!createRetry || refreshRequired),
      own: {editing: work.editing, deleting: work.deleting, versions, canChange: !!saved.commentAccount?.canComment && !refreshRequired && !work.reattach},
    });
    const notify = text => {
      const alert = document.createElement("div");
      alert.setAttribute("role", "alert");
      alert.textContent = text;
      node.querySelector("[data-cmt-choice], [data-cmt-composer], [data-cmt-noreply]").before(alert);
      return alert;
    };
    if (statusNotice) notify(statusNotice);
    if (work.reattach?.retry && (!view.location || view.resolved)) {
      const button = document.createElement("button");
      button.type = "button";
      button.setAttribute("data-cmt-act", "attach");
      button.textContent = "Confirm previous reattachment";
      button.disabled = work.sending || !canReattach();
      notify("The previous reattachment was not confirmed. Check the same request.").append(button);
    }
    if (openId === newId && createNotice) notify(createNotice);
    if (saved.commentDiscussions.confirmed?.length) notify("Reply saved. Couldn’t refresh the discussion. Reload to see the latest comments.");
    const failed = failedReplies.get(openId);
    if (failed) {
      // Keep an intervening edit in the composer and the failed text available to copy.
      notify(failed === draft ? "Couldn’t post your reply. Please try again." :
        "Couldn’t post this reply: " + failed.text).setAttribute("data-z58-failed", "");
    }
    node.setAttribute("data-z58-discussion", "");
    // The discussion takes the list's place under the title row (r36 `cmVDisc`).
    list()?.setAttribute("data-z58-hidden", "");
    const title = panel().querySelector(':scope > [data-df-lift="z45-comments-header"]');
    if (title) title.after(node);
    else panel().prepend(node);
    // Never paint an asynchronously loaded frame into a different discussion.
    const drawn = node;
    const body = saved.pictures && discussionPictureRequest(view, saved.head);
    if (body) void saved.pictures.load("/authoring/research-media", body).then(url => {
      if (node === drawn && drawn.isConnected) paintDiscussionPicture(document, drawn, url);
    });
    return view;
  };
  // What a view shows, with the replies known only from their receipt and what the panel says.
  // "Just now" becoming a time is no reason to draw again under someone who is writing.
  const shownOf = view => JSON.stringify([view, saved.commentDiscussions.confirmed ?? [], refreshRequired, statusNotice, createNotice,
    work.sending, work.reattach, saved.commentAccount?.active, saved.commentAccount?.readOnly, statusAvailable(), navigation(), [...versions], failedReplies.get(openId)?.text,
    ...[work.editing, work.deleting].map(own => own && [own.messageId, own.status, own.denied])],
    (key, value) => ["statusTimeLabel", "timeLabel", "time", "edited"].includes(key) ? undefined : key === "versions" ? value.map(({body}) => body) : value);
  // Deliberate open focuses Reply, or the available Reopen action for an empty resolved thread.
  // Ordinary redraws instead retain the active control and caret.
  // Opened by a click in words being edited, the discussion leaves focus and caret there.
  const open = (id, keepCaret = false) => {
    if (openId !== id) { if (work.reattach?.retry || work.sending && work.reattach) return; cancelReattach(); leave(); }
    openId = id;
    resumeEdit();
    place = null;
    const view = render();
    if (keepCaret) return;
    const status = node?.querySelector("[data-cmt-resolve]");
    const name = initialDiscussionFocus(view, drafts.get(id)?.text ?? "", canFocusReopen(status));
    if (name) focus(name);
    place = control(document.activeElement) || null;
  };
  // Leaving a thread keeps an unfinished edit for when it is opened again, as an unsent reply is
  // kept. One still being saved, or that failed after the reader left, stays as it is.
  const leave = () => {
    if (work.editing?.status !== "saving" && !work.editing?.unseen) setAsideEdit();
    if (work.deleting?.status !== "deleting" && !work.deleting?.unseen) work.deleting = null;
  };
  const bodyOf = ({threadId, messageId}) => saved.commentDiscussions.view.threads.find(({id}) => id === threadId)?.messages.find(({id}) => id === messageId)?.body;
  const setAsideEdit = () => {
    const edit = work.editing;
    if (edit && canSaveEdit(edit, bodyOf(edit))) unsaved.set(edit.messageId, edit.text);
    work.editing = null;
  };
  const resumeEdit = () => {
    if (work.editing?.status === "saving" || [work.editing, work.deleting].some(own => own?.threadId === openId)) return;
    const kept = saved.commentDiscussions.view.threads.find(({id}) => id === openId)?.messages.find(({id, deleted}) => !deleted && unsaved.has(id));
    if (!kept) return;
    setAsideEdit();
    work.editing = {threadId: openId, messageId: kept.id, text: unsaved.get(kept.id), status: "editing"};
    unsaved.delete(kept.id);
  };
  // A save settles whenever it settles: only move focus that is still on it, or was lost.
  const settle = name => {
    const active = document.activeElement;
    if (!active || active === document.body || active.closest?.("[data-cmt-msg]") && node?.contains(active)) redraw(name);
    else if (place) redraw(place);
    else render();
  };
  const back = () => {
    const id = openId;
    if (work.reattach?.retry || work.sending && work.reattach) return;
    cancelReattach();
    if (id === newId && (work.sending || createRetry || refreshRequired)) return;
    openId = null;
    leave();
    place = null;
    clear();
    showOpen();
    panel().querySelector(`[data-cmt-item="${CSS.escape(id)}"]`)?.focus();
  };
  const redraw = name => {
    const field = /^data-cmt-(?:composer$|edit=)/u.test(name) ? `[${name}]` : null;
    const typing = field && node?.querySelector(field);
    const caret = typing ? [typing.selectionStart, typing.selectionEnd, typing.selectionDirection] : null;
    render();
    focus(name);
    if (caret) node?.querySelector(field)?.setSelectionRange(...caret);
  };
  const openCapture = event => {
    const capture = event.detail;
    if (!alive || work.reattach || work.sending || refreshRequired || statusRetry || !saved.commentAccount?.canComment ||
        capture?.projectId !== saved.head.projectId || capture.documentRevision !== saved.head.revision ||
        !(capture.anchor?.kind === "text" && capture.liveText || capture.anchor?.kind === "card" && !capture.liveText ||
          capture.anchor?.kind === "block" && !capture.liveText && rowCommentAnchor(saved.head.document, capture.anchor.blockId))) return;
    if (createCapture && (createRetry || drafts.get(newId)?.text.trim()) &&
        !sameCommentAnchor(createCapture.anchor,capture.anchor)) {
      createNotice = "Finish or discard this draft before starting another discussion.";
      open(newId);
      return;
    }
    const used = takenTypes(saved.commentDiscussions.view, readBasis(), capture.anchor);
    const free = TYPE_ORDER.filter(type => !used.includes(type));
    // Every type already has its one open thread on these words: open the oldest (r2).
    if (!free.length && !createRetry && !drafts.get(newId)?.text.trim()) {
      const existing = commentTargets(saved.commentDiscussions.view,readBasis()).find(({thread,attached}) =>
        attached && !thread.resolved && sameCommentAnchor(thread.attachment.anchor,capture.anchor));
      open(existing.thread.id);
      return;
    }
    if (!createRetry) {
      const again = createCapture && sameCommentAnchor(createCapture.anchor, capture.anchor);
      if (free.length && !(again && free.includes(createType))) createType = free[0];
      createCapture = capture; createStale = false; createNotice = "";
    }
    open(newId);
  };
  const openThread = event => {
    const { threadId: id, keepCaret, cardAnchor } = event.detail;
    if (cardAnchor && !cardCommentThreads(cardCommentEvidence(saved.commentDiscussions.view, saved.head), saved.head, cardAnchor).includes(id)) return;
    if (!alive || !saved.commentDiscussions.openable.has(id) || openId === newId && (work.sending || createRetry || refreshRequired)) return;
    // While a message here is being edited, a click in words that can be edited only places the caret.
    if (work.reattach || keepCaret && openId && work.editing?.threadId === openId) return;
    // A second click on the open thread's words closes it (r2), unless it is moving the caret.
    if (openId !== id) open(id, keepCaret);
    else if (!keepCaret && !cardAnchor) back();
  };
  ctx.frame.addEventListener("vera-open-thread",openThread);
  ctx.defer(() => ctx.frame.removeEventListener("vera-open-thread",openThread));
  ctx.frame.addEventListener("vera-open-comment",openCapture);
  ctx.defer(() => ctx.frame.removeEventListener("vera-open-comment",openCapture));

  // The script may have been saved many times since these words were chosen, and again
  // while this is posted. Only a change to the words themselves refuses the comment.
  const createOnTheseWords = async draft => {
    for (let attempt = 0, retry = createRetry; alive && attempt < 3; attempt++, retry = null) {
      if (!retry && saved.freshComment) {
        const fresh = await saved.freshComment(createCapture);
        if (!alive) break;
        if (!fresh) return {posted:false, stale:true};
        createCapture = fresh;
      }
      const result = await postCreate(page,createCapture,draft.text,{retry,type:createType});
      if (!result.stale || result.refreshRequired || !saved.freshComment) return result;
    }
    return {posted:false, keepsChanging:true};
  };
  // A post can finish after the writer has already placed the caret in the script.
  const afterPost = () => {
    const name = restoredDiscussionFocus(document.activeElement, document.body, node, "data-cmt-composer");
    if (name) redraw(name);
    else render();
  };
  const create = async () => {
    const draft = drafts.get(newId);
    if (!createCapture || createStale || work.sending || refreshRequired || statusRetry || !draft?.text.trim()) return;
    work.sending = true;
    createNotice = "";
    redraw("data-cmt-composer");
    try {
      const result = await createOnTheseWords(draft);
      if (!alive) return;
      createdUnseen = !!result.posted && !result.threadId;
      createRetry = result.retry ?? null;
      refreshRequired = !!result.refreshRequired || !!result.denied;
      denied ||= !!result.denied;
      if (refreshRequired) knownThen = saved.commentDiscussions;
      createStale = !!result.stale;
      createNotice = result.denied ? "Comment access changed. Reload before trying again." :
        result.stale && result.refreshRequired ? (createCapture.anchor.kind === "block" ? "The script changed. Copy your draft, reload and choose the row again." : "The script changed. Copy your draft, reload and select the words again.") :
        result.refreshRequired ? (result.posted ? "Comment saved. Reload to see it." : "Couldn’t refresh comments. Reload before trying again.") :
        result.stale ? (createCapture.anchor.kind === "block" ? "This row is no longer available. Copy your draft and choose a row again." : createCapture.anchor.kind === "card" ? "This visual changed. Copy your draft and select the visual again." : "These words changed. Copy your draft and select the words again.") :
        createRetry ? "Couldn’t confirm your comment. Try the same Post again." :
        result.keepsChanging ? "The script kept changing while this was posted. Post it again." :
        result.posted ? "" : "Comments changed. Review the latest discussion before trying again.";
      if (result.discussions) saved.commentDiscussions = result.discussions;
      if (result.view) {
        saved.commentPanelView = result.panelView;
        saved.commentView = matchingCommentView(result.view, saved.head);
        ctx.frame.dispatchEvent(new CustomEvent("vera-comments-changed"));
      }
      if (result.threadId) {
        drafts.delete(newId); createCapture = null; createRetry = null;
        if (openId === newId) openId = result.threadId;
      } else if (result.duplicateThreadId) {
        // Never silently send this text as a reply. Keep it in the new draft.
        const full = taken().length === TYPE_ORDER.length;
        createStale = full;
        const wholeRow = createCapture.anchor.kind === "block";
        createNotice = full ? (wholeRow ? "This row already has" : "These words already have") +
          " a comment, a citation and a production note. Copy your draft and open one of them." :
          "Someone just added this type on " + (wholeRow ? "this row" : "these words") + ". Choose another type.";
      }
    } finally {
      work.sending = false;
      if (alive && openId) afterPost();
    }
  };

  const post = async () => {
    if (openId === newId) return create();
    const id = openId;
    const draft = drafts.get(id);
    if (work.reattach || work.sending || refreshRequired || statusRetry || createRetry || !id || !draft?.text.trim()) return;
    work.sending = true;
    try {
      const result = await postReply(page, id, draft.text, { retry: draft.retry });
      // An input event creates a new draft, even if the author retypes the same text.
      if (result.posted) {
        if (failedReplies.get(id) === draft) failedReplies.delete(id);
        if (drafts.get(id) === draft) drafts.delete(id);
      } else {
        draft.retry = result.retry;
        failedReplies.set(id, draft);
      }
      if (!alive) return;
      if (result.discussions) saved.commentDiscussions = result.discussions;
      if (result.view) {
        saved.commentPanelView = result.panelView;
        saved.commentView = matchingCommentView(result.view, saved.head);
        // Z45 lists the saved threads again; the discussion keeps the list's place.
        ctx.frame.dispatchEvent(new CustomEvent("vera-comments-changed"));
      }
    } finally {
      work.sending = false;
      if (alive && openId === id) afterPost();
      else if (alive && openId) render();
    }
  };

  const changeStatus = async () => {
    const id = openId;
    if (!id || id === newId || !statusAvailable() || statusBlocked() || createRetry) return;
    const view = viewOf(id);
    if (!view) return;
    const kind = statusRetry?.operation.kind ?? (view.resolved ? "reopen" : "resolve");
    work.sending = true;
    statusNotice = "";
    redraw("data-cmt-resolve");
    try {
      const result = await postStatus(page, id, kind, {retry: statusRetry});
      if (!alive) return;
      statusRetry = result.retry ?? null;
      refreshRequired = !!result.refreshRequired || !!result.denied;
      denied ||= !!result.denied;
      if (refreshRequired) knownThen = saved.commentDiscussions;
      statusNotice = result.denied ? "Comment editing access changed. Reload before trying again." :
        result.refreshRequired ? (result.changed ? "Status saved. Reload to refresh the discussion." : "Couldn’t refresh the discussion. Reload before trying again.") :
        result.retry ? "Couldn’t confirm the status change. Try the same action again." :
        result.changed ? "" : "The discussion changed. Review its latest status before trying again.";
      if (result.discussions) saved.commentDiscussions = result.discussions;
      if (result.view) {
        saved.commentPanelView = result.panelView;
        saved.commentView = matchingCommentView(result.view, saved.head);
        ctx.frame.dispatchEvent(new CustomEvent("vera-comments-changed"));
      }
    } finally {
      work.sending = false;
      if (alive && openId) {
        const focused = document.activeElement;
        if (node?.contains(focused) || focused === document.body) redraw(place ?? "data-cmt-resolve");
        else render();
      }
    }
  };

  const startEdit = messageId => {
    const message = saved.commentDiscussions.view.threads.find(thread => thread.id === openId)?.messages.find(item => item.id === messageId);
    // A deletion on its way must still be able to say that it failed.
    if (work.reattach || !message || work.editing?.status === "saving" || work.deleting?.status === "deleting") return;
    setAsideEdit();
    work.deleting = null;
    work.editing = {threadId: openId, messageId, text: unsaved.get(messageId) ?? message.body, status: "editing"};
    unsaved.delete(messageId);
    redraw(at("data-cmt-edit", messageId));
  };
  const cancelEdit = () => {
    if (!work.editing || work.editing.status === "saving") return;
    const {messageId} = work.editing;
    work.editing = null;
    redraw(at("data-cmt-editbtn", messageId));
  };
  const saveOwnEdit = async () => {
    const edit = work.editing;
    const body = saved.commentDiscussions.view.threads.find(thread => thread.id === edit?.threadId)?.messages.find(item => item.id === edit.messageId)?.body;
    if (work.reattach || !edit || edit.denied || work.sending || refreshRequired || !canSaveEdit(edit, body)) return;
    edit.status = "saving";
    work.sending = true;
    redraw(at("data-cmt-editsave", edit.messageId));
    try {
      const result = await saveEdit(page, {...edit, retry: edit.retryText === edit.text ? edit.retry : undefined});
      if (result.saved) {
        if (work.editing === edit) work.editing = null;
        if (result.refreshRequired) { refreshRequired = true; knownThen = saved.commentDiscussions; statusNotice = "Edit saved. Reload to see it."; }
      } else Object.assign(edit, {status: "failed", denied: !!result.denied, retry: result.retry, retryText: edit.text});
      if (alive) showComments(result);
    } finally {
      work.sending = false;
      if (edit.status === "saving" && work.editing === edit) edit.status = "failed";
      if (alive && openId === edit.threadId) {
        settle(at(work.editing === edit ? "data-cmt-editsave" : "data-cmt-editbtn", edit.messageId));
      } else {
        settleElsewhere(work.editing === edit ? edit : null, "Couldn’t save your edit. Open the comment to try again.");
      }
    }
  };
  const startDelete = messageId => {
    if (work.reattach || work.sending || work.editing?.status === "saving") return;
    setAsideEdit();
    work.deleting = {threadId: openId, messageId, status: "asking"};
    redraw(at("data-cmt-delcancel", messageId));
  };
  const cancelDelete = () => {
    if (!work.deleting || work.deleting.status === "deleting") return;
    const {messageId} = work.deleting;
    work.deleting = null;
    redraw(at("data-cmt-delbtn", messageId));
  };
  const confirmDeletion = async () => {
    const target = work.deleting;
    if (work.reattach || !target || target.denied || work.sending || refreshRequired) return;
    target.status = "deleting";
    work.sending = true;
    redraw(at("data-cmt-delok", target.messageId));
    try {
      const result = await deleteOwn(page, target);
      if (result.saved) {
        versions.delete(target.messageId);
        unsaved.delete(target.messageId);
        if (work.deleting === target) work.deleting = null;
        if (result.refreshRequired) { refreshRequired = true; knownThen = saved.commentDiscussions; statusNotice = "Comment deleted. Reload to refresh the discussion."; }
      } else Object.assign(target, {status: "failed", denied: !!result.denied, retry: result.retry});
      if (!alive) return;
      const wasOpen = openId === target.threadId;
      if (wasOpen && result.saved && result.view && !result.discussions.openable.has(target.threadId)) {
        // The whole thread went with its last message.
        drafts.delete(target.threadId); failedReplies.delete(target.threadId);
        openId = null; place = null;
        clear(); showOpen();
        showComments(result);
        toast("Comment deleted.");
        focusList();
      } else showComments(result);
    } finally {
      work.sending = false;
      if (target.status === "deleting" && work.deleting === target) target.status = "failed";
      if (alive && openId === target.threadId) {
        const message = at("data-cmt-deleted", target.messageId);
        const left = saved.commentDiscussions.view.threads.find(thread => thread.id === target.threadId)
          ?.messages.some(item => item.id === target.messageId);
        settle(work.deleting === target ? at("data-cmt-delok", target.messageId) : left ? message : "data-cmt-composer");
      } else {
        // Never let someone believe their words are gone when they are not.
        settleElsewhere(work.deleting === target ? target : null, "Couldn’t delete your comment. Open it to try again.");
      }
    }
  };
  // The reader left the thread, or the page was redrawn, before a save settled. Whatever is on screen
  // now draws the outcome; a failure nobody can see there is said out loud.
  const settleElsewhere = (failed, text) => {
    if (failed) failed.unseen = true;
    if (!alive) ctx.frame.dispatchEvent(new CustomEvent("vera-comments-changed"));
    if (failed?.unseen) toast(text);
  };
  // One read refreshes the list, the marked words and this thread together.
  const showComments = result => {
    if (!result.view) return;
    saved.commentDiscussions = result.discussions;
    saved.commentPanelView = result.panelView;
    saved.commentView = matchingCommentView(result.view, saved.head);
    ctx.frame.dispatchEvent(new CustomEvent("vera-comments-changed"));
  };

  const pickReattach = async (intent, anchor, preview = false) => {
    if (!alive || !intent || work.reattach !== intent || !canReattach() || work.sending || intent.retry ||
        anchor?.kind !== intent.mode && (preview || anchor?.kind !== "text") || !reattachCurrent(intent, saved.commentDiscussions.view, saved.head)) return;
    // Live selection previews are read-only. Only an explicit toolbar click
    // attaches words; the panel button can confirm the same captured proof.
    const same = sameCommentAnchor(intent.selectionAnchor, anchor);
    if (preview && same && (intent.capture || reattachPicking)) return;
    if (!preview && anchor.kind === "text" && same && intent.capture && !reattachPicking) {
      await confirmReattach();
      return;
    }
    // A second selection supersedes the first even while its capture is pending.
    const staged = {...intent, mode:anchor.kind, capture:null, preview:null, selectionAnchor:anchor};
    work.reattach = staged;
    reattachPicking = true;
    render();
    try {
      const capture = await saved.captureReattachment(anchor, staged);
      if (!alive || work.reattach !== staged) return;
      if (!capture || !reattachCurrent(staged, saved.commentDiscussions.view, saved.head) ||
          !sameCommentAnchor(capture.anchor, anchor)) {
        statusNotice = "Couldn’t capture that target. Select it again.";
      } else {
        const card = anchor.kind === "card" && reattachCards(saved.head).find(item => sameCommentAnchor(item.anchor, anchor));
        if (anchor.kind === "card" && !card) return;
        staged.capture = capture;
        const row = saved.head.document.activeDraft.blocks.find(block => block.id === anchor.blockId);
        staged.preview = card ? card.label : "“" + capture.liveText.quote + "” in “" + firstLast(row?.text ?? "") + "”";
        statusNotice = "";
      }
    } catch {
      if (alive && work.reattach === staged) statusNotice = "Couldn’t capture that target. Select it again.";
    } finally {
      if (alive && work.reattach === staged) {
        reattachPicking = false;
        render();
        if (!preview && anchor.kind === "text" && staged.capture) await confirmReattach();
        else if (!preview) focus('data-cmt-act="attach"');
      }
    }
  };
  const receivePick = event => void pickReattach(event.detail.intent, event.detail.anchor, event.detail.preview);
  ctx.frame.addEventListener("vera-reattach-pick", receivePick);
  ctx.defer(() => ctx.frame.removeEventListener("vera-reattach-pick", receivePick));
  const confirmReattach = async () => {
    const intent = work.reattach;
    if (!intent?.capture || reattachPicking || !canReattach() || work.sending ||
        !intent.retry && !reattachCurrent(intent, saved.commentDiscussions.view, saved.head)) return;
    work.sending = true;
    statusNotice = "";
    redraw('data-cmt-act="attach"');
    let attached = false;
    try {
      const result = await saved.submitReattachment(intent, () => postReattach(page, intent, intent.capture, {retry:intent.retry}), reattachReplay);
      work.reattach = result.retry ? {...intent, retry:result.retry} : null;
      if (!alive) {
        if (result.refreshRequired || result.denied) work.reattachRefreshRequired = true;
        return;
      }
      refreshRequired = !!result.refreshRequired || !!result.denied;
      denied ||= !!result.denied;
      if (refreshRequired) knownThen = saved.commentDiscussions;
      statusNotice = result.retry ? "Couldn’t confirm reattachment. Try the same Attach again." :
        result.denied ? "Comment editing access changed. Reload before trying again." :
        result.refreshRequired ? (result.changed ? "Discussion attached. Reload to see it." : "Couldn’t refresh the discussion. Reload before trying again.") :
        result.changed ? "" : "The discussion or selection changed. Review it and choose again.";
      attached = result.changed && !result.refreshRequired && !result.denied && !result.retry;
      showComments(result);
    } finally {
      work.sending = false;
      if (alive && openId) redraw(work.reattach ? 'data-cmt-act="attach"' : attached ? "data-cmt-composer" : "data-cmt-close");
      else if (!alive) ctx.frame.dispatchEvent(new CustomEvent("vera-comments-changed"));
    }
  };

  const chooseType = type => {
    if (openId !== newId || work.sending || createRetry || refreshRequired || taken().includes(type)) return;
    createType = type;
    createNotice = "";
    redraw("data-cmt-typeopt");
  };

  const click = event => {
    const item = event.target.closest?.("[data-cmt-item]");
    if (item && panel().contains(item) && saved.commentDiscussions.openable.has(item.getAttribute("data-cmt-item"))) {
      open(item.getAttribute("data-cmt-item"));
      return;
    }
    const jump = event.target.closest?.("[data-cmt-act]");
    const action = jump?.getAttribute("data-cmt-act");
    if (jump && node?.contains(jump) && ["reattach","choose-text","choose-card","attach","cancel"].includes(action)) {
      if (jump.getAttribute("aria-disabled") === "true") return;
      if (action === "reattach" && canReattach() && !work.sending) {
        if (work.reattach) cancelReattach();
        else work.reattach = beginReattach(saved.commentDiscussions.view, saved.head, openId);
        reattachPicking = false;
        redraw('data-cmt-act="reattach"');
      } else if (action === "cancel") {
        cancelReattach(); reattachPicking = false; redraw('data-cmt-act="reattach"');
      } else if (action === "attach") void confirmReattach();
      else if (work.reattach && !work.reattach.retry && !work.sending && canReattach()) {
        if (work.reattach.mode === "text") document.getSelection()?.removeAllRanges();
        work.reattach = {...work.reattach, mode:action === "choose-card" ? "card" : "text", capture:null, preview:null, selectionAnchor:null};
        reattachPicking = false;
        redraw('data-cmt-act="' + action + '"');
      }
      return;
    }
    const option = event.target.closest?.("[data-cmt-reat-opt]");
    if (option && node?.contains(option)) {
      const card = reattachCards(saved.head)[Number(option.getAttribute("data-cmt-reat-opt"))];
      if (card && option.getAttribute("aria-disabled") !== "true") void pickReattach(work.reattach, card.anchor);
      return;
    }
    if (jump && node?.contains(jump) && ["show-row", "show-stash"].includes(action)) {
      if (work.reattach?.retry || work.sending && work.reattach) return;
      const destination = commentDestination(saved.commentDiscussions.view, saved.head, openId, saved.headerContext?.role);
      if (!saved.commentAccount?.active || !destination || "show-" + destination.kind !== action ||
          !saved.showCommentDestination) toast("The original location is no longer available.");
      else void saved.showCommentDestination(destination, saved.commentDiscussions.view, commentDestination).then(shown => {
        if (!shown && alive) toast("The original location is no longer available.");
      }).catch(() => { if (alive) toast("The original location is no longer available."); });
      return;
    }
    const own = keyed(event.target);
    if (own) {
      if (own.name === "data-cmt-also-go") {
        if (openId !== newId || !(work.sending || createRetry || refreshRequired)) open(own.id);
      } else if (own.name === "data-cmt-edited") {
        if (!versions.delete(own.id)) versions.add(own.id);
        redraw(at(own.name, own.id));
      } else if (own.name === "data-cmt-editbtn") startEdit(own.id);
      else if (own.name === "data-cmt-editcancel") cancelEdit();
      else if (own.name === "data-cmt-editsave") void saveOwnEdit();
      else if (own.name === "data-cmt-delbtn") startDelete(own.id);
      else if (own.name === "data-cmt-delcancel") cancelDelete();
      else if (own.name === "data-cmt-delok") void confirmDeletion();
      return;
    }
    const name = control(event.target);
    if (name === "data-cmt-typeopt") chooseType(event.target.closest("[data-cmt-typeopt]").getAttribute("data-cmt-typeopt"));
    else if (name === "data-cmt-close") back();
    else if (name === "data-cmt-post") void post();
    else if (name === "data-cmt-resolve") void changeStatus();
    else if (name === "data-cmt-discard") {
      if (openId === newId && (work.sending || createRetry || refreshRequired)) return;
      if (openId === newId) {
        drafts.delete(newId); createCapture = null; createStale = false; createNotice = "";
        back(); return;
      }
      if (failedReplies.get(openId) === drafts.get(openId)) failedReplies.delete(openId);
      drafts.delete(openId);
      redraw("data-cmt-composer");
    }
  };
  const input = event => {
    if (work.editing && keyed(event.target)?.name === "data-cmt-edit") {
      work.editing.text = event.target.value;
      const message = saved.commentDiscussions.view.threads.find(thread => thread.id === openId).messages.find(item => item.id === work.editing.messageId);
      node.querySelector("[data-cmt-editsave]").setAttribute("aria-disabled", String(!canSaveEdit(work.editing, message.body)));
      return;
    }
    if (control(event.target) !== "data-cmt-composer" || (openId === newId && (work.sending || createRetry || refreshRequired))) return;
    const previous = drafts.get(openId);
    const had = !!previous?.text.trim();
    if (previous && failedReplies.get(openId) === previous) {
      failedReplies.delete(openId);
      node.querySelector("[data-z58-failed]")?.remove();
    }
    drafts.set(openId, { text: event.target.value });
    // Post turns gold and Discard draft appears once there is something to post.
    if (had !== !!event.target.value.trim()) redraw("data-cmt-composer");
  };
  const keydown = event => {
    if (event.key === "Escape" && work.reattach && !work.reattach.retry && !work.sending) {
      event.preventDefault(); event.stopPropagation(); cancelReattach(); reattachPicking = false;
      redraw('data-cmt-act="reattach"'); return;
    }
    // Esc answers the open question from anywhere in the discussion. While a deletion is on its way it only stays put.
    if (work.deleting && event.key === "Escape" && node?.contains(event.target) &&
        (work.deleting.status !== "deleting" || event.target.closest("[data-cmt-delconfirm]"))) {
      event.preventDefault(); event.stopPropagation(); cancelDelete();
      return;
    }
    if (work.editing && event.target.closest?.("[data-cmt-editbox]") && node?.contains(event.target)) {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancelEdit(); }
      else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); void saveOwnEdit(); }
      return;
    }
    if (control(event.target) === "data-cmt-typeopt") {
      const step = /^Arrow(?:Right|Down)$/u.test(event.key) ? 1 : /^Arrow(?:Left|Up)$/u.test(event.key) ? -1 : 0;
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); back(); }
      if (!step) return;
      event.preventDefault();
      const used = taken(), free = TYPE_ORDER.filter(type => !used.includes(type));
      if (free.length) chooseType(free[(free.indexOf(createType) + step + free.length) % free.length]);
      return;
    }
    if (control(event.target) !== "data-cmt-composer") return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); back(); }
    else if ((event.metaKey || event.ctrlKey) && event.key === "Enter") { event.preventDefault(); void post(); }
  };
  const focusin = event => {
    const action = event.target.closest?.("[data-cmt-act]"), own = keyed(event.target);
    place = own ? at(own.name, own.id) : action && action.closest("[data-z58-discussion]") === node
      ? 'data-cmt-act="' + CSS.escape(action.getAttribute("data-cmt-act")) + '"'
      : control(event.target) ?? null;
  };
  const focusout = event => {
    if (event.relatedTarget) {
      if (!node?.contains(event.relatedTarget)) place = null;
    } else {
      const left = event.target;
      // A blank click/blur is different from an old node being removed during a redraw.
      queueMicrotask(() => {
        if (left.isConnected && !node?.contains(document.activeElement)) place = null;
      });
    }
  };
  for (const [type, handler] of [["click", click], ["input", input], ["keydown", keydown], ["focusin", focusin], ["focusout", focusout]]) {
    ctx.frame.addEventListener(type, handler);
    ctx.defer(() => ctx.frame.removeEventListener(type, handler));
  }
  // Z45 and Z12 rebuild the side panel first; the open discussion keeps its place and focus.
  const drawAgain = () => {
    if (!openId) return;
    const name = restoredDiscussionFocus(document.activeElement, document.body, node, place);
    const id = openId, replying = !!drafts.get(id)?.text.trim();
    if (name) redraw(name);
    else render();
    if (openId || id === newId) return;
    // Someone deleted the thread this reader had open.
    // The list is drawn again too, before or after this: focus it once that is done.
    if (name) queueMicrotask(() => { if (alive && !openId && restoredDiscussionFocus(document.activeElement, document.body, node, name)) focusList(); });
    if (replying) toast("This comment was deleted, so your reply can’t be posted.");
  };
  // The script was redrawn, by this person's edit or someone else's. The discussion is not
  // drawn again unless what it says has changed, so writing in it is never interrupted.
  const follow = () => {
    const before = saved.commentDiscussions, next = ctx.savedProject;
    const confirmedRevision = before.confirmedRevision ?? before.view.commentRevision;
    saved = next;
    saved.commentsBusy = busy;
    // The page's own copy of the comments can be older than the last answer here, or not
    // be for this revision yet. Neither takes away what is already known.
    if (!next.commentDiscussions || next.commentDiscussions.view.commentRevision < confirmedRevision) next.commentDiscussions = before;
    if (openId && node) again();
    else caughtUp();
  };
  // Comments newer than those known when a reload was asked for are what it would have shown.
  const caughtUp = () => {
    const before = knownThen, now = saved.commentDiscussions;
    // Something whose answer was lost, and which is there now, was posted after all.
    const arrived = ({threadId, messageId}) => now.view.threads.find(({id}) => id === threadId)?.messages.some(({id}) => id === messageId);
    for (const [id, draft] of failedReplies) {
      if (!draft.retry || !arrived(draft.retry.operation)) continue;
      failedReplies.delete(id);
      if (drafts.get(id) === draft) drafts.delete(id);
    }
    if (createRetry && arrived(createRetry.operation)) {
      if (openId === newId) openId = createRetry.operation.threadId;
      drafts.delete(newId); createCapture = null; createRetry = null; createNotice = "";
    }
    if (!refreshRequired || denied || now.view.commentRevision <= before.view.commentRevision) return;
    const created = createdUnseen && now.view.threads.find(thread =>
      typeOf(thread) === createType && thread.messages[0]?.body === drafts.get(newId)?.text.trim() && !before.view.threads.some(known => known.id === thread.id));
    if (created) {
      drafts.delete(newId); createCapture = null; createdUnseen = false;
      if (openId === newId) openId = created.id;
    }
    if (!createdUnseen && !createStale) { refreshRequired = false; work.reattachRefreshRequired = false; statusNotice = createNotice = ""; }
  };
  const again = () => {
    caughtUp();
    validReattach();
    paintReattach();
    if (openId && node && shownOf(openView()) === drawnView) {
      list()?.setAttribute("data-z58-hidden", "");
      // The redrawn script has not been told which words are open.
      showOpen();
    } else drawAgain();
  };
  ctx.onResize(drawAgain);
  ctx.frame.addEventListener("vera-comments-changed", again);
  ctx.defer(() => ctx.frame.removeEventListener("vera-comments-changed", again));
  ctx.defer(clear);
  if (openId) render();
  return follow;
}
