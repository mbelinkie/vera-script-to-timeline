// Standalone action controller. The selection and directory ports are supplied
// by the host; neither quoted text nor a displayed name is an identity.
export function commentSelectionActions({ canComment, canEdit }, editorActions = []) {
  return [...(canComment ? ["Add comment"] : []), ...(canEdit ? editorActions : [])];
}

export function sameCommentAnchor(a, b) {
  return !!a && !!b && Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every(key => a[key] === b[key]);
}

// This page posts ordinary comments only. A citation or production note on the same words is a
// separate discussion (#1278), and a citation takes no reply.
export function activeDiscussionFor(view, anchor) {
  return view?.threads.find(thread => (thread.type ?? "ordinary") === "ordinary" && !thread.resolved && thread.attachment.status === "attached" &&
    sameCommentAnchor(thread.attachment.anchor, anchor)) ?? null;
}

export function createCommentComposer({ client, selection, directory, makeId = () => crypto.randomUUID(), onChange = () => {}, onAccepted = () => {} }) {
  let context = { projectId: null, canComment: false, canEdit: false, view: null };
  let draft = null, pending = null, status = "idle", epoch = 0, controller = null;
  const copy = value => structuredClone(value);
  const olderView = (incoming, held) => held &&
    (incoming.commentRevision < held.commentRevision || incoming.documentRevision < held.documentRevision);
  const allowed = kind => context.projectId && context.view &&
    (kind === "create" || kind === "reply" ? context.canComment : context.canEdit);
  const choices = () => (directory(context.projectId) ?? []).filter(item =>
    item.active !== false && typeof item.actorId === "string" && item.actorId &&
    typeof item.label === "string" && item.label.trim()).map(({ actorId, label }) => ({ actorId, label }));
  const editable = () => ["editing", "confirm", "rejected"].includes(status);
  const duplicate = () => draft?.kind === "create" && !pending && allowed("create") && editable()
    ? activeDiscussionFor(context.view, draft.selected?.anchor) : null;
  const snapshot = () => copy({ draft, status, view: context.view, choices: context.canComment ? choices() : [],
    duplicateThreadId: duplicate()?.id ?? null,
    canSubmit: !!draft && !!allowed(draft.kind) && !["sending", "retry", "refreshing", "refresh-required", "unauthorized"].includes(status) });
  const notify = () => onChange(snapshot());
  // quiet: a bare liveSequence advance must not re-render and drop focus.
  function setContext(next, { quiet = false } = {}) {
    const switched = next.projectId !== context.projectId;
    const lost = (context.canComment && !next.canComment) || (context.canEdit && !next.canEdit);
    if (switched || lost) {
      epoch++; controller?.abort(); controller = null;
      if (switched) { draft = null; pending = null; status = "idle"; }
      else if (draft && !(["create", "reply"].includes(draft.kind) ? next.canComment : next.canEdit)) {
        status = "unauthorized";
      } else if (pending) status = "retry";
      else if (status === "refreshing") status = "refresh-required";
    }
    const incoming = next.view?.projectId === next.projectId ? next.view : null;
    const view = !switched && incoming && olderView(incoming, context.view) ? context.view : incoming;
    context = { ...next, view: copy(view) };
    if (status === "unauthorized" && draft && allowed(draft.kind)) {
      // A new authorized snapshot is required before resuming a rejected draft.
      status = pending ? "retry" : "confirm";
    }
    if (!quiet || switched || lost) notify();
  }
  function capture() {
    const value = selection();
    if (!value || value.projectId !== context.projectId ||
        value.documentRevision !== context.view?.documentRevision ||
        (context.liveSequence !== undefined && value.liveSequence !== context.liveSequence) ||
        !value.anchor || value.anchor.kind === "between_blocks") return null;
    return copy(value);
  }
  function begin(intent) {
    if (draft || !allowed(intent.kind) || !["create", "reply", "resolve", "reopen", "reattach"].includes(intent.kind)) return false;
    if (intent.kind !== "create" && !context.view.threads.some(t => t.id === intent.threadId)) return false;
    const selected = ["create", "reattach"].includes(intent.kind) ? capture() : null;
    if (intent.kind === "create" && (!selected || (intent.anchor && !sameCommentAnchor(intent.anchor, selected.anchor)))) return false;
    draft = { kind: intent.kind, threadId: intent.kind === "create" ? makeId() : intent.threadId,
      ...(["create", "reply"].includes(intent.kind) ? { messageId: makeId(), body: intent.body ?? "", mentionActorIds: [] } : {}),
      ...(intent.kind === "create" ? { selected } : {}) };
    status = "editing"; notify(); return true;
  }
  // The host coordinates the two retained controllers in one synchronous turn.
  // Keep a destination's own message ID, and never silently drop a mention
  // that has since become unavailable (the reply's normal validation handles it).
  function receiveReplyDraft(threadId, source) {
    if (!allowed("reply") || pending || !(status === "idle" || editable()) ||
        source?.kind !== "create" || source.selected?.projectId !== context.projectId ||
        source.selected.documentRevision !== context.view.documentRevision ||
        (context.liveSequence !== undefined && source.selected.liveSequence !== context.liveSequence) ||
        activeDiscussionFor(context.view, source.selected.anchor)?.id !== threadId ||
        typeof source.body !== "string" || !source.body.trim() ||
        !Array.isArray(source.mentionActorIds) || source.mentionActorIds.length > 25 ||
        (draft && (draft.kind !== "reply" || draft.threadId !== threadId ||
          draft.body.trim() || draft.mentionActorIds.length))) return false;
    draft = { kind: "reply", threadId, messageId: draft?.messageId ?? makeId(),
      body: source.body, mentionActorIds: [...source.mentionActorIds] };
    status = "editing"; notify(); return true;
  }
  function edit(body) {
    if (!draft || !("body" in draft) || pending || !["editing", "confirm", "rejected"].includes(status)) return false;
    draft.body = body; notify(); return true;
  }
  function mention(actorId, included = true) {
    if (!draft || !("mentionActorIds" in draft) || pending || !["editing", "confirm", "rejected"].includes(status)) return false;
    if (included && !choices().some(item => item.actorId === actorId)) return false;
    const ids = new Set(draft.mentionActorIds);
    if (included) ids.add(actorId); else ids.delete(actorId);
    if (ids.size > 25) return false;
    draft.mentionActorIds = [...ids]; notify(); return true;
  }
  function chooseReattachment() {
    if (draft?.kind !== "reattach" || pending || !allowed("reattach") || !["editing", "confirm", "rejected"].includes(status)) return false;
    const selected = capture();
    if (selected?.anchor.kind !== "text") return false;
    draft.selected = selected; notify(); return true;
  }
  function cancel() {
    if (pending || ["sending", "refreshing"].includes(status)) return false;
    draft = null; status = "idle"; notify(); return true;
  }
  function operation() {
    const { kind, threadId, messageId, body, mentionActorIds, selected } = draft;
    const thread = context.view.threads.find(item => item.id === threadId);
    if (kind !== "create" && !thread) return null;
    if ((kind === "resolve" && thread.resolved) || (kind === "reopen" && !thread.resolved) ||
        (kind === "reattach" && thread.attachment.status !== "stale")) return null;
    if (selected && (selected.documentRevision !== context.view.documentRevision ||
        (context.liveSequence !== undefined && selected.liveSequence !== context.liveSequence))) return null;
    if (["create", "reattach"].includes(kind) && !selected) return null;
    if (["create", "reply"].includes(kind) && (typeof body !== "string" || !body.trim() ||
        new TextEncoder().encode(body).length > 20000 || mentionActorIds.some(id => !choices().some(item => item.actorId === id)))) return null;
    return { kind, threadId, ...(["create", "reply"].includes(kind) ? { messageId, body, mentionActorIds: [...mentionActorIds] } : {}),
      ...(selected ? { anchor: copy(selected.anchor), anchorCapture: copy(selected) } : {}) };
  }
  async function refresh(started = epoch) {
    if (started !== epoch || !context.projectId || status === "sending" || status === "refreshing") return;
    const projectId = context.projectId;
    controller = new AbortController();
    status = "refreshing"; notify();
    try {
      const view = await client.read(projectId, controller.signal);
      if (started !== epoch) return;
      if (view.projectId !== projectId || !Number.isSafeInteger(view.commentRevision) ||
          !Number.isSafeInteger(view.documentRevision) || view.commentRevision < 0) throw new Error("Unexpected comment view");
      if (olderView(view, context.view)) {
        // Keep the newer document and comment basis together. If the stale
        // document carried unseen comments, Retry must obtain a current view.
        if (view.commentRevision > context.view.commentRevision) {
          status = "refresh-required";
          return;
        }
      } else context.view = copy(view);
      status = draft ? "confirm" : "idle";
    } catch (error) {
      if (started !== epoch) return;
      status = [401, 403].includes(error?.status) ? "unauthorized" : "refresh-required";
      if (status === "unauthorized") { context.canComment = false; context.canEdit = false; }
    } finally { if (started === epoch) { controller = null; notify(); } }
  }
  async function deliver(attempt) {
    const started = epoch, projectId = context.projectId;
    const wasUncertain = pending !== null;
    pending = attempt; controller = new AbortController(); status = "sending"; notify();
    try {
      const receipt = await client.submit(projectId, copy(attempt), controller.signal);
      if (started !== epoch) return;
      if (receipt.projectId !== projectId || receipt.clientMutationId !== attempt.clientMutationId ||
          receipt.commentRevision !== attempt.expectedCommentRevision + 1) throw new Error("Unexpected comment receipt");
      const accepted = copy(draft);
      pending = null; draft = null; status = "idle"; controller = null;
      onAccepted(accepted, receipt);
      await refresh(started);
    } catch (error) {
      if (started !== epoch) return;
      const code = error?.status;
      if (code === 401 || code === 403) {
        // Confirmed refusal, not an uncertain delivery. Keep the text.
        if (!wasUncertain) pending = null;
        status = "unauthorized"; context.canComment = false; context.canEdit = false;
      } else if (code === 409 && error.body?.error === "access_changed") {
        // The account wrapper can reject the response after the server committed.
        status = "retry";
      } else if (code === 409) {
        if (error.body?.commentAnchor === "selection_changed" && draft.selected) draft.selected = null;
        pending = null; status = "refresh-required"; await refresh(started);
      } else if (Number.isInteger(code) && code >= 400 && code < 500) {
        pending = null; status = "rejected";
      } else status = "retry";
    } finally { if (started === epoch) { controller = null; notify(); } }
  }
  async function submit() {
    if (!draft || pending || !allowed(draft.kind) || !["editing", "confirm", "rejected"].includes(status)) return;
    // A peer may have opened this exact discussion after this draft began.
    // Check the same current view used for the CAS, without altering exact retry.
    if (duplicate()) { status = "confirm"; notify(); return; }
    const op = operation();
    if (!op) { status = "rejected"; notify(); return; }
    await deliver({ expectedCommentRevision: context.view.commentRevision, clientMutationId: makeId(), operation: op });
  }
  async function retry() {
    if (status === "retry" && pending && allowed(draft.kind)) await deliver(pending);
    else if (status === "refresh-required") await refresh();
  }
  function recapture() {
    if (draft?.kind !== "create" || pending || !allowed("create") || !["editing", "confirm", "rejected"].includes(status)) return false;
    const selected = capture();
    if (!selected) return false;
    if (!draft.selected || !sameCommentAnchor(draft.selected.anchor, selected.anchor) || status !== "editing") status = "confirm";
    draft.selected = selected; notify(); return true;
  }
  return { snapshot, setContext, begin, edit, mention, chooseReattachment, recapture, cancel, submit, retry, receiveReplyDraft };
}

// Dedicated, optional mount for the C74-A port / existing discussion action slot.
export function mountCommentComposer({ root, ...options }) {
  const doc = root.ownerDocument;
  const node = (tag, text) => { const el = doc.createElement(tag); if (text !== undefined) el.textContent = text; return el; };
  const button = (text, action) => { const el = node("button", text); el.type = "button"; el.onclick = action; return el; };
  let bodyLabel, input, messageId;
  const focusRole = el => {
    if (el.getAttribute("role")) return el.getAttribute("role");
    if (el.tagName === "BUTTON") return "button";
    if (el.tagName === "TEXTAREA") return "textbox";
    if (el.tagName === "INPUT") return el.type === "checkbox" ? "checkbox" : "textbox";
    return null;
  };
  const focusName = el => {
    const labelledBy = el.getAttribute("aria-labelledby")?.split(/\s+/)
      .map(id => doc.getElementById(id)?.textContent ?? "").join(" ");
    const labels = [...(el.labels ?? [])].map(label => label.textContent ?? "").join(" ");
    return (el.getAttribute("aria-label") || labelledBy || labels ||
      el.closest("label")?.textContent || el.textContent || "").replace(/\s+/g, " ").trim();
  };
  function focusSnapshot(active) {
    if (!active || !root.contains(active)) return null;
    if (active.dataset.commentMentionActor) return { kind: "mention", actorId: active.dataset.commentMentionActor };
    const role = focusRole(active), name = focusName(active);
    return role && name ? { kind: "semantic", role, name, tag: active.tagName,
      type: active.getAttribute("type") } : null;
  }
  function restoreFocus(snapshot, previous) {
    if (!snapshot || (previous?.isConnected && root.contains(previous))) return;
    let target = null;
    if (snapshot.kind === "mention") {
      target = [...root.querySelectorAll('input[type="checkbox"][data-comment-mention-actor]')]
        .find(el => el.dataset.commentMentionActor === snapshot.actorId) ?? null;
    } else {
      const candidates = [...root.querySelectorAll("button,input,textarea,select,summary,a[href],[tabindex]")];
      const matches = candidates.filter(el => focusRole(el) === snapshot.role && focusName(el) === snapshot.name &&
        el.tagName === snapshot.tag && el.getAttribute("type") === snapshot.type);
      if (matches.length === 1) target = matches[0];
    }
    if (target && !target.disabled && target.isConnected) target.focus({ preventScroll: true });
  }
  function render(state) {
    const { draft, status, choices, canSubmit, duplicateThreadId } = state;
    const active = doc.activeElement;
    const focus = focusSnapshot(active);
    if (messageId !== draft?.messageId) {
      bodyLabel?.remove();
      bodyLabel = input = undefined;
      messageId = draft?.messageId;
    }
    // Moving the active textarea would reset native Undo and interrupt composition.
    for (const child of [...root.children]) {
      if (child !== bodyLabel) child.remove();
    }
    if (!draft && status === "idle") {
      options.onChange?.(state);
      return;
    }
    const offerTransfer = canSubmit && duplicateThreadId && status !== "editing";
    const feedback = node("p", offerTransfer ? "A discussion is already open for this target. Move your draft to a reply." : ({
      retry: "Delivery uncertain. Retry the same submission.", confirm: "Comments refreshed. Review and confirm again.",
      unauthorized: "Comment action no longer permitted. Draft retained.", rejected: "Check the comment or select its target again.",
      "refresh-required": "Comments unavailable. Retry refresh.", sending: "Posting…", refreshing: "Refreshing comments…",
    })[status] ?? "");
    feedback.setAttribute("role", "status"); root.prepend(feedback);
    if (draft && "body" in draft) {
      if (!input) {
        bodyLabel = node("label", draft.kind === "reply" ? "Reply" : "New comment");
        input = node("textarea");
        input.oninput = () => composer.edit(input.value);
        bodyLabel.append(input);
        root.append(bodyLabel);
      }
      if (input.value !== draft.body) input.value = draft.body;
      input.disabled = !canSubmit;
      // Keep a removal control for selected IDs that have left the current
      // directory. They are not directory choices and disappear on deselection.
      const unavailable = draft.mentionActorIds.filter(id => !choices.some(item => item.actorId === id));
      for (const item of [...choices, ...unavailable.map(actorId => ({ actorId, label: "Unavailable mention" }))]) {
        const choice = node("label", item.label);
        const check = node("input"); check.type = "checkbox"; check.checked = draft.mentionActorIds.includes(item.actorId);
        check.dataset.commentMentionActor = item.actorId;
        check.disabled = !canSubmit; check.onchange = () => { if (!composer.mention(item.actorId, check.checked)) check.checked = !check.checked; };
        choice.prepend(check); root.append(choice);
      }
    }
    function selectionButton(label, apply) {
      const el = button(label, () => options.captureSelection ? options.captureSelection(apply) : apply());
      el.addEventListener("mousedown", event => event.preventDefault());
      return el;
    }
    if (draft?.kind === "reattach" && canSubmit) {
      root.append(selectionButton("Choose selected target", composer.chooseReattachment));
      if (draft.selected) root.append(node("p", "Selected target: " + (draft.selected.liveText?.quote ?? draft.selected.anchor.kind)));
    }
    if (draft?.kind === "create" && canSubmit && status !== "editing") {
      root.append(selectionButton(options.recaptureLabel ?? "Use current selection", composer.recapture));
    }
    if (offerTransfer && options.onMoveDraft) {
      root.append(button("Move draft to reply", () => options.onMoveDraft(duplicateThreadId)));
    }
    if (canSubmit && !offerTransfer) {
      const submit = button(status === "confirm" ? "Confirm submission" : draft.kind === "reattach" ? "Attach discussion here" :
        ({ create: "Post", reply: "Post reply", resolve: "Resolve", reopen: "Reopen" })[draft.kind], () => composer.submit());
      if (["create", "reattach"].includes(draft.kind)) submit.disabled = !draft.selected;
      root.append(submit);
    }
    if (status === "retry" || status === "refresh-required") root.append(button("Retry", () => composer.retry()));
    if (draft && !["sending", "retry", "refreshing"].includes(status)) root.append(button("Cancel", () => {
      if (composer.cancel()) options.onCancel?.();
    }));
    restoreFocus(focus, active);
    options.onChange?.(state);
  }
  const composer = createCommentComposer({ ...options, onChange: render });
  return composer;
}
