import { createCommentsClient } from "./comments-client.js";
import { activeDiscussionFor, mountCommentComposer, sameCommentAnchor } from "./comments-composer.js";
import { cardCommentCount, mountCommentsPanel, scriptCommentLabel } from "./comments-panel.js";
import { commentDOMRange, commentSelectionIn } from "./narration-editor.js";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// A new saved document revision changes the capture/CAS basis, not the
// visible discussion controls when every other view field is unchanged.
const sameDiscussionView = (a, b) => !!a && !!b &&
  same({ ...a, documentRevision: 0 }, { ...b, documentRevision: 0 });
const keyOf = intent => intent.kind === "create" ? JSON.stringify(["create", intent.anchor]) :
  JSON.stringify([intent.kind, intent.threadId]);

// A saved gap points to the following block, which may be a section heading.
export function discussionBlockElement(rows, block) {
  if (!block) return undefined;
  return block.type === "section"
    ? [...rows.querySelectorAll(".script-section-heading[data-section-id]")].find(el => el.dataset.sectionId === block.id)
    : [...rows.querySelectorAll("[data-row-id]")].find(el => el.dataset.rowId === block.id);
}

// Discussion UI has its own revision and lifetime. Nothing here writes the
// authoring document or changes the operation log of a provisional Sorting trial.
export function mountAuthoringComments({ sidebar, root, toggle, closeButton, feedback, rows, request,
  getContext, getModel, capture, focusTarget, onOpen }) {
  const doc = root.ownerDocument;
  const client = createCommentsClient(request);
  const drafts = new Map();
  let projectKey = null, context = {}, view = null, directory = [], failure = false;
  let requestEpoch = 0, inFlight, captureEpoch = 0, currentCapture = null, selected = null;
  let pendingOpen = null, activeActions = new Map(), painted = [], viewerButton = null;
  let pendingRefresh = false;
  const button = (label, handler) => {
    const el = doc.createElement("button");
    el.type = "button"; el.textContent = label; el.addEventListener("click", handler);
    return el;
  };
  const rowElement = id => [...rows.querySelectorAll("[data-row-id]")].find(el => el.dataset.rowId === id);
  const cardElement = (row, id) => [...(row?.querySelectorAll(".visual-card") ?? [])]
    .find(el => (el.dataset.slotId || el.dataset.payloadId) === id);
  const modelRow = (model, id) => model?.activeDraft?.blocks.find(row => row.id === id);
  const narration = row => row?.querySelector(".narration-text");
  function labelForAnchor(anchor, attachment) {
    const model = getModel();
    if (anchor.kind === "card") {
      const card = cardElement(rowElement(anchor.blockId), anchor.cardId);
      return scriptCommentLabel(model, anchor, () => card?.querySelector(".visual-card__label")?.textContent ||
        card?.getAttribute("aria-label") || "Visual");
    }
    return scriptCommentLabel(model, anchor, undefined, attachment);
  }
  const composerContext = () => ({ projectId: context.projectId ?? null, canComment: !!context.canComment,
    canEdit: !!context.canEdit, liveSequence: context.liveSequence, view: failure ? null : view });
  const authorized = () => context.canComment && view && !failure;
  function canNavigate(threadId, anchor) {
    const now = getContext();
    if (!authorized() || !now.canComment || now.projectId !== context.projectId ||
        now.actorId !== context.actorId) return false;
    const thread = view.threads.find(item => item.id === threadId);
    return Boolean(thread && thread.attachment.status === "attached" &&
      same(thread.attachment.anchor, anchor) && labelForAnchor(anchor, thread.attachment));
  }
  function open() {
    if (!context.canComment) return;
    onOpen?.(); sidebar.hidden = false; toggle.setAttribute("aria-expanded", "true");
    void refresh();
  }
  function close(focus = false) {
    sidebar.hidden = true; toggle.setAttribute("aria-expanded", "false");
    if (focus) toggle.focus();
  }
  toggle.onclick = () => sidebar.hidden ? open() : close(true);
  closeButton.onclick = () => close(true);
  sidebar.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); close(true); }
  });
  const panel = mountCommentsPanel({ root, view, labelForAnchor, canComment: false, canEdit: false,
    focusTarget(anchor, id) { focusTarget(anchor, id); paint(); },
    renderComposer(parent, intent) {
      const draft = getDraft(intent);
      beginIdleReply(draft);
      parent.append(draft.root);
    },
    renderActions(parent, threadId) {
      const action = activeActions.get(threadId);
      if (action && action.root.parentNode !== parent) parent.append(action.root);
    },
    actionPending: threadId => activeActions.has(threadId),
    hasReplyDraft: threadId => {
      const { draft } = drafts.get(keyOf({ kind: "reply", threadId }))?.controller.snapshot() ?? {};
      return draft?.kind === "reply" && !!draft.body?.trim();
    },
    // Unposted discussions must stay reachable even when their target is gone.
    listDrafts: () => [...drafts.values()].flatMap(entry => {
      const { draft } = entry.controller.snapshot();
      return entry.intent.kind === "create" && draft?.kind === "create" && draft.body?.trim()
        ? [{ anchor: entry.intent.anchor, body: draft.body }] : [];
    }),
    onAction(intent) {
      if (!context.canEdit || !authorized()) return;
      if (activeActions.has(intent.threadId)) return;
      const draft = getDraft(intent);
      activeActions.set(intent.threadId, draft);
      if (!draft.controller.snapshot().draft) draft.controller.begin(intent);
      if (intent.kind !== "reattach") void draft.controller.submit();
      publish();
    },
  });

  function getDraft(intent) {
    const key = keyOf(intent);
    if (drafts.has(key)) return drafts.get(key);
    const container = doc.createElement("div");
    container.className = "comments-panel__composer";
    const entry = { intent, root: container, basis: null };
    entry.controller = mountCommentComposer({
      root: container, client, directory: () => directory, selection: () => currentCapture,
      captureSelection: apply => void captureCurrent(entry, apply),
      recaptureLabel: intent.anchor?.kind === "block" ? "Use original row" :
        intent.anchor?.kind === "card" ? "Use original visual" : "Use current selection",
      onMoveDraft: threadId => moveDraftToReply(entry, threadId),
      onCancel() {
        if (entry.intent.kind === "reply") entry.controller.begin(entry.intent);
        if (entry.intent.kind === "create" && root.contains(entry.root)) panel.closeThread();
      },
      onChange(state) {
        // Controller reads after a confirmed receipt and after a 409 are just
        // as authoritative as a sidebar read. Don't echo older revisions.
        if (context.canComment && state.view && state.view.projectId === context.projectId &&
            state.view.commentRevision >= (view?.commentRevision ?? -1) &&
            state.view.documentRevision >= (view?.documentRevision ?? -1) && !same(view, state.view)) {
          view = state.view; schedulePublish();
        }
        if (activeActions.get(intent.threadId) === entry) schedulePublish();
        if (intent.kind === "reply" && state.status === "idle" && root.contains(entry.root)) schedulePublish();
      },
      onAccepted(accepted, receipt) {
        // A closed or temporarily unavailable panel may still have this
        // create selected. Clear it when the accepted thread becomes visible;
        // a late receipt must not pull the panel off another draft.
        if (accepted.kind === "create" && sameCommentAnchor(panel.creatingAnchor(), accepted.selected?.anchor)) {
          pendingOpen = { threadId: accepted.threadId, anchor: accepted.selected.anchor, entry };
        }
        // A durable write may be visible to other readers before its receipt
        // and refreshed CAS basis reach this panel. Keep the action slot
        // owned until the accepted revision has actually been observed here.
        if (activeActions.get(accepted.threadId) === entry) entry.acceptedRevision = receipt.commentRevision;
        schedulePublish();
      },
    });
    drafts.set(key, entry);
    entry.basis = composerContext();
    entry.directory = directory;
    entry.controller.setContext(entry.basis);
    return entry;
  }
  function moveDraftToReply(entry, threadId) {
    const now = getContext();
    const { draft, duplicateThreadId } = entry.controller.snapshot();
    const thread = activeDiscussionFor(view, draft?.selected?.anchor);
    if (!authorized() || !now.canComment || now.projectId !== context.projectId || now.actorId !== context.actorId ||
        duplicateThreadId !== threadId || thread?.id !== threadId || !root.contains(entry.root) ||
        !sameCommentAnchor(panel.creatingAnchor(), entry.intent.anchor) ||
        !sameCommentAnchor(entry.intent.anchor, draft?.selected?.anchor) ||
        drafts.get(keyOf(entry.intent)) !== entry || !labelForAnchor(thread.attachment.anchor, thread.attachment)) return;
    const reply = getDraft({ kind: "reply", threadId });
    if (!reply.controller.receiveReplyDraft(threadId, draft)) {
      feedback.textContent = "Cannot move this draft: a reply draft already exists or the target has changed. Your draft is retained.";
      return;
    }
    // duplicateThreadId is exposed only for a nonpending editable create.
    // No asynchronous operation intervenes between receiving and cancelling.
    entry.controller.cancel();
    feedback.textContent = "";
    panel.openThread(threadId);
  }
  function schedulePublish() {
    if (pendingRefresh) return;
    pendingRefresh = true;
    queueMicrotask(() => { pendingRefresh = false; publish(); });
  }
  function beginIdleReply(entry) {
    const { draft, status } = entry.controller.snapshot();
    if (entry.intent.kind === "reply" && !draft && status === "idle") entry.controller.begin(entry.intent);
  }
  function syncComposers(preserveRevision = false) {
    const next = composerContext();
    for (const entry of drafts.values()) {
      if (!same(entry.basis, next) || entry.directory !== directory) {
        const quiet = entry.directory === directory && entry.basis &&
          same({ ...entry.basis, liveSequence: 0, view: null }, { ...next, liveSequence: 0, view: null }) &&
          (same(entry.basis.view, next.view) || (preserveRevision && sameDiscussionView(entry.basis.view, next.view)));
        entry.basis = next; entry.directory = directory; entry.controller.setContext(next, { quiet: !!quiet });
      }
      // The panel deliberately retains the mounted composer on refresh.
      // After a successful reply and its CAS refresh, start the next draft
      // here too, without moving the root or replacing an active textarea.
      if (root.contains(entry.root)) beginIdleReply(entry);
    }
  }
  function publish() {
    for (const [id, entry] of activeActions) {
      const state = entry.controller.snapshot();
      if (!state.draft && (entry.acceptedRevision === undefined ||
          (view?.commentRevision ?? -1) >= entry.acceptedRevision)) {
        activeActions.delete(id);
        entry.acceptedRevision = undefined;
      }
    }
    syncComposers();
    const active = doc.activeElement;
    const caret = active?.matches("textarea") ? [active.selectionStart, active.selectionEnd] : null;
    panel.update({ view, error: failure, canComment: !!context.canComment, canEdit: !!context.canEdit });
    if (pendingOpen && view?.threads.some(thread => thread.id === pendingOpen.threadId)) {
      // The follow-up read can land long after the receipt. Switch only if
      // the posted composer is still the visible, selected, empty create
      // panel; otherwise the person has moved on (e.g. is typing draft B).
      const { threadId, anchor, entry } = pendingOpen; pendingOpen = null;
      if (!entry.controller.snapshot().draft &&
          sameCommentAnchor(panel.creatingAnchor(), anchor) &&
          sameCommentAnchor(entry.intent.anchor, anchor) && drafts.get(keyOf(entry.intent)) === entry) {
        if (!sidebar.hidden && root.contains(entry.root)) panel.openThread(threadId);
        else panel.clearSpentCreate(anchor);
      }
    }
    if (caret && active.isConnected && doc.activeElement !== active) {
      active.focus({ preventScroll: true }); active.setSelectionRange(...caret);
    }
    paint();
  }
  function refresh() {
    if (inFlight) return inFlight.task;
    if (!context.canComment || !context.projectId) return Promise.resolve();
    const projectId = context.projectId, epoch = requestEpoch;
    const abort = new AbortController();
    const flight = { abort, task: null };
    inFlight = flight;
    flight.task = (async () => {
    try {
      const fresh = await client.read(projectId, abort.signal);
      if (epoch !== requestEpoch || !context.canComment) return;
      if (fresh.projectId !== projectId || fresh.commentRevision < (view?.commentRevision ?? -1) ||
          fresh.documentRevision < (view?.documentRevision ?? -1)) return;
      if (failure || !same(view, fresh)) {
        const revisionOnly = !failure && sameDiscussionView(view, fresh) &&
          !pendingOpen && activeActions.size === 0 && panel.creatingAnchor();
        view = fresh; failure = false;
        if (revisionOnly) {
          // Keep the actual create controls mounted while adopting the fresh
          // basis. Submission still checks the captured revision and sequence.
          syncComposers(true);
          panel.update({ view }, { preserveCreate: true });
          paint();
        } else publish();
      }
      // Labels are not presently available from the trusted identity store.
      // Use the authorized member code, never a guessed person or role.
      if (!sidebar.hidden) {
        try {
        const targets = [];
        let afterActorId;
        do {
          const result = await client.mentionTargets(projectId, { limit: 100, afterActorId }, abort.signal);
          targets.push(...result.targets.map(item => ({ actorId: item.actorId, label: item.label || item.actorId })));
          afterActorId = result.nextAfterActorId ?? undefined;
        } while (afterActorId && !abort.signal.aborted);
        if (epoch === requestEpoch && !same(directory, targets)) { directory = targets; publish(); }
        } catch { if (epoch === requestEpoch && directory.length) { directory = []; publish(); } }
      }
    } catch {
      if (epoch === requestEpoch && !abort.signal.aborted) {
        failure = true; directory = []; publish();
      }
    } finally { if (inFlight === flight) inFlight = null; }
    })();
    return flight.task;
  }
  function sync() {
    const next = getContext();
    const key = next.projectId ? JSON.stringify([next.projectId, next.actorId]) : null;
    const switched = key !== projectKey;
    const accessChanged = switched || next.canComment !== context.canComment || next.canEdit !== context.canEdit;
    const changed = !same(context, next);
    // A collaborator's synced edit only advances liveSequence. Rebuilding the
    // panel would detach the focused control and cut off IME composition.
    const sequenceOnly = changed && !accessChanged && same({ ...context, liveSequence: 0 }, { ...next, liveSequence: 0 });
    if (accessChanged) {
      requestEpoch++; inFlight?.abort.abort(); inFlight = null;
      captureEpoch++; currentCapture = selected = null; directory = [];
    }
    if (switched) {
      for (const entry of drafts.values()) entry.controller.setContext({ projectId: null, canComment: false, canEdit: false, view: null });
      drafts.clear(); activeActions.clear(); pendingOpen = null; panel.reset(); view = null; failure = false; close();
      projectKey = key;
    }
    context = next;
    toggle.hidden = !context.canComment;
    if (!context.canComment) { view = null; close(); }
    if (sequenceOnly) { syncComposers(); paint(); void refresh(); }
    else if (changed) { publish(); void refresh(); }
  }

  function selectionAtDOM() {
    const selection = doc.getSelection();
    if (!selection || selection.isCollapsed) return null;
    const node = selection.anchorNode;
    const el = (node?.nodeType === 1 ? node : node?.parentElement)?.closest(".narration-text");
    const row = el?.closest("[data-row-id]");
    if (!row || !rows.contains(row)) return null;
    const model = getModel();
    const anchor = commentSelectionIn(el, modelRow(model, row.dataset.rowId));
    return anchor ? { anchor, model } : null;
  }
  function updateSelection() {
    const next = selectionAtDOM();
    if (!next && viewerButton?.isConnected && doc.activeElement === viewerButton && selected?.model === getModel()) return;
    const changed = !same(next?.anchor, selected?.anchor) || next?.model !== selected?.model;
    if (changed) captureEpoch++;
    if (!changed && viewerButton?.isConnected && authorized()) return;
    selected = next;
    viewerButton?.remove(); viewerButton = null;
    if (!authorized() || !next || context.canEdit && rowElement(next.anchor.blockId)?.querySelector("[data-narration-editor]")) return;
    const el = rowElement(next.anchor.blockId)?.querySelector(".narration-cell");
    if (!el) return;
    const action = button("Add comment", () => void start(next.anchor, next.model));
    action.className = "comment-selection";
    action.dataset.commentSelection = "";
    action.addEventListener("mousedown", event => event.preventDefault());
    el.append(action); viewerButton = action;
  }
  doc.addEventListener("selectionchange", updateSelection);
  doc.addEventListener("keydown", event => {
    if (event.key === "Tab" && !event.shiftKey && viewerButton && selected &&
        (doc.activeElement === doc.body || doc.activeElement?.closest(".narration-text"))) {
      event.preventDefault(); viewerButton.focus();
    }
  });
  async function takeCapture(anchor, basis) {
    const epoch = ++captureEpoch;
    const result = await Promise.resolve().then(() => capture(basis, anchor)).catch(() => null);
    if (result && result.documentRevision !== view?.documentRevision) await refresh();
    if (epoch !== captureEpoch || !authorized() || !result || result.documentRevision !== view.documentRevision) {
      if (context.canComment) open();
      feedback.textContent = "Select the target again after the script is synced.";
      return null;
    }
    return result;
  }
  async function captureCurrent(entry, apply) {
    const anchor = entry.intent.anchor;
    const selection = anchor?.kind === "block" || anchor?.kind === "card"
      ? { anchor, model: getModel() } : selectionAtDOM();
    if (!selection) { feedback.textContent = "Select new words in the script first."; return; }
    const result = await takeCapture(selection.anchor, selection.model);
    if (!result || !root.contains(entry.root)) return;
    const previous = entry.intent;
    const next = previous.kind === "create" ? { ...previous, anchor: result.anchor } : previous;
    const nextKey = keyOf(next);
    const existing = drafts.get(nextKey);
    if (existing && existing !== entry && existing.controller.snapshot().status !== "idle") {
      feedback.textContent = "A draft already exists for that target. Open it from all comments.";
      return;
    }
    currentCapture = result;
    const applied = apply();
    currentCapture = null;
    if (!applied) return;
    const previousKey = keyOf(previous);
    if (previousKey !== nextKey) {
      drafts.delete(previousKey);
      entry.intent = next;
      drafts.set(nextKey, entry);
      panel.beginCreate(next.anchor);
    }
    feedback.textContent = "";
  }
  async function start(anchor, basis) {
    if (!authorized()) return;
    // r36: an active discussion for this exact target is reopened, not duplicated.
    const existing = activeDiscussionFor(view, anchor);
    if (existing) { openThread(existing.id); return; }
    const result = await takeCapture(anchor, basis);
    if (!result) return;
    open();
    feedback.textContent = "";
    const intent = { kind: "create", anchor };
    const draft = getDraft(intent);
    if (!draft.controller.snapshot().draft) {
      currentCapture = result;
      if (!draft.controller.begin(intent)) { currentCapture = null; feedback.textContent = "Comments changed. Select the target again."; return; }
      currentCapture = null;
    } else if (draft.controller.snapshot().status !== "retry") {
      currentCapture = result; draft.controller.recapture(); currentCapture = null;
    }
    panel.beginCreate(anchor);
  }
  function words(rowId, text, selection) {
    const model = getModel();
    const row = modelRow(model, rowId);
    if (row?.type !== "narration" || row.text !== text) return;
    const tokens = row.tokens.filter(token => token.endOffset > selection.start && token.startOffset < selection.end);
    if (tokens.length && tokens[0].id && tokens.at(-1).id) void start({
      kind: "text", blockId: rowId, startTokenId: tokens[0].id, endTokenId: tokens.at(-1).id,
    }, model);
  }

  function openThread(id) { open(); panel.openThread(id); }
  function marker(parent, label, handler) {
    const el = button(label, handler); el.className = "comment-marker"; el.dataset.commentMarker = "";
    // Blurring narration hides its focus hint and can move the marker before click.
    el.addEventListener("mousedown", event => event.preventDefault());
    parent.append(el);
    return el;
  }
  function refreshTargets() { if (authorized()) panel.refreshTargets(); }
  function paint() {
    viewerButton = null;
    rows.querySelectorAll("[data-comment-marker], [data-comment-context], .comment-selection").forEach(el => el.remove());
    painted = [];
    globalThis.CSS?.highlights?.delete("vera-comments");
    if (!authorized()) return;
    refreshTargets();
    const model = getModel();
    for (const row of rows.querySelectorAll("[data-row-id]")) {
      const blockId = row.dataset.rowId;
      const block = modelRow(model, blockId);
      if (!block) continue;
      const menu = row.querySelector("[data-row-action-menu]");
      const blockButton = button("Comment on row", () => { if (menu) menu.hidden = true; void start({ kind: "block", blockId }, model); });
      blockButton.dataset.commentContext = "";
      if (menu) { blockButton.setAttribute("role", "menuitem"); menu.append(blockButton); }
      else { blockButton.className = "comment-context"; row.querySelector(".narration-cell")?.append(blockButton); }
      for (const card of row.querySelectorAll(".visual-card")) {
        const cardId = card.dataset.slotId || card.dataset.payloadId;
        const anchor = { kind: "card", blockId, cardId };
        if (!cardId || !labelForAnchor(anchor)) continue;
        const cardMenu = card.querySelector("[data-visual-action-menu]");
        const action = button("Comment on visual", () => { if (cardMenu) cardMenu.hidden = true; void start(anchor, model); });
        action.dataset.commentContext = "";
        if (cardMenu) { action.textContent = "Comment"; action.setAttribute("role", "menuitem"); cardMenu.append(action); }
        else { action.className = "comment-context"; card.append(action); }
        const count = cardCommentCount(view, blockId, cardId);
        const threads = view.threads.filter(t => !t.resolved && t.attachment.status === "attached" &&
          t.attachment.anchor.kind === "card" && t.attachment.anchor.blockId === blockId && t.attachment.anchor.cardId === cardId);
        if (count) marker(card, count + (count === 1 ? " comment" : " comments"), () => openThread(threads[0].id));
      }
    }
    for (const thread of view.threads) {
      if (thread.resolved || thread.attachment.status !== "attached") continue;
      const anchor = thread.attachment.anchor;
      if (!labelForAnchor(anchor, thread.attachment) || anchor.kind === "card") continue;
      const block = modelRow(model, anchor.kind === "between_blocks" ? anchor.beforeBlockId : anchor.blockId);
      const row = discussionBlockElement(rows, block);
      if (!row) continue;
      const range = anchor.kind === "text" && commentDOMRange(narration(row), modelRow(model, anchor.blockId), anchor);
      // A model-valid collapsed row may not have a DOM range yet.
      if (anchor.kind === "text" && !range) continue;
      if (range) painted.push({ range, id: thread.id });
      marker(row.querySelector(".narration-cell") ?? row,
        anchor.kind === "text" ? "Discussion: " + thread.attachment.quotedText :
          anchor.kind === "between_blocks" ? "Gap discussion" : "Row discussion", () => openThread(thread.id));
    }
    if (painted.length && globalThis.Highlight) CSS.highlights.set("vera-comments", new Highlight(...painted.map(item => item.range)));
    updateSelection();
  }
  rows.addEventListener("click", event => {
    const text = event.target.closest(".narration-text");
    if (text?.isContentEditable || !text || event.target.closest("button, a") ||
        !doc.getSelection()?.isCollapsed) return;
    const hit = painted.find(item => [...item.range.getClientRects()].some(rect =>
      event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom));
    if (hit) openThread(hit.id);
  });
  // Comments have an independent revision. Refresh only while the tab is
  // visible, with one in-flight request and project/access epoch isolation.
  setInterval(() => { if (!doc.hidden) void refresh(); }, 2500);
  // Typed but unposted text, and submissions whose outcome is not yet known.
  const hasUnposted = () => [...drafts.values()].some(entry => {
    const { draft, status } = entry.controller.snapshot();
    return !!draft?.body?.trim() || status === "sending" || status === "retry";
  });
  return { sync, paint, words, close, hasUnposted, canNavigate, refreshTargets };
}
