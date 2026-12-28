// A read-only view of the collaboration binding. No document, awareness or
// transport writes belong here; retry is the sole injected action.
const syncLabels = {
  "local changes": "Local changes",
  syncing: "Saving…",
  synced: "Synced",
  "sync failed": "Sync failed",
};
const draftReadMessage = "Saved Restore drafts could not be loaded.";
// Producer-approved wording (#1412).
const restoreDraftMessage = "A checkpoint was restored while you were offline. Your edits were kept as a draft.";

// Write recovery always takes precedence. A read-only recovery is not a
// grant to write, and its scope/lifetime has been checked by the binding.
export function collaborationRetryKind(snapshot) {
  const { state, role, hold, hasUnsyncedChanges } = snapshot;
  if (state === "sync failed" && !snapshot.connectionRefused && snapshot.recoverableFailure === true &&
      hasUnsyncedChanges && !hold && (role === "editor" || role === "producer")) return "write";
  if (snapshot.restoreDraftReadState === "failed" && snapshot.canRetryRestoreDraftLoad === true &&
      !hold && !snapshot.connectionRefused && !snapshot.lockedOut && state !== "sync failed" &&
      !(state === "offline" && hasUnsyncedChanges)) return "draft-read";
  return null;
}

/**
 * binding.read() returns { state: SyncState, hasUnsyncedChanges, role, hold,
 * recoverableFailure, connectionRefused, keptOfflineRestoreDraft, restoreDraftReadState,
 * canRetryRestoreDraftLoad, actorId, roster: RosterEntry[], presence: Activity[] }.
 * The binding projects ephemeral awareness into Activity records keyed by
 * verified roster actorId: { actorId, selectedRowId?, selectedCardId?, cursor?,
 * recentEdit? }. recentEdit is supplied only for an observed accepted edit.
 * Labels are looked up through authorized metadata, never awareness names.
 * binding.subscribe(listener) returns an unsubscribe function.
 */
export function mountCollaborationPanel({ root, binding, labelForActor, labelForRow, labelForCard }) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const node = (tag, className, text = "") => {
    const el = doc.createElement(tag);
    el.className = className;
    el.textContent = text;
    return el;
  };
  const panel = node("div", "collaboration-panel");
  const sync = node("span", "collaboration-panel__sync");
  const retry = node("button", "collaboration-panel__retry", "Try again");
  retry.type = "button";
  const presence = node("span", "collaboration-panel__presence");
  presence.setAttribute("role", "group");
  const presenceText = node("span", "collaboration-panel__presence-text");
  presenceText.setAttribute("aria-hidden", "true");
  const reveal = node("span", "collaboration-panel__reveal");
  reveal.setAttribute("role", "tooltip");
  reveal.setAttribute("aria-hidden", "true"); // Full accessible name is on the trigger.
  reveal.hidden = true;
  presence.append(presenceText, reveal);
  const live = node("span", "collaboration-panel__live");
  live.setAttribute("role", "status");
  live.setAttribute("aria-live", "polite");
  // Status and presence are re-read together. The Restore notice is added
  // beside them once, so a later status change neither replaces nor repeats it.
  live.setAttribute("aria-atomic", "false");
  const liveStatus = node("span", "");
  liveStatus.setAttribute("aria-atomic", "true");
  const draftReadAnnouncement = node("span", "");
  live.append(liveStatus, draftReadAnnouncement);
  panel.append(sync, retry, presence, live);
  const restoreNotice = node("div", "collaboration-panel__restore-notice", restoreDraftMessage);
  restoreNotice.hidden = true;
  // #2046: who locked the script, and any words the lock came before.
  const lockNotice = node("div", "collaboration-panel__lock-notice");
  lockNotice.setAttribute("role", "status");
  lockNotice.hidden = true;
  const draftReadNotice = node("div", "collaboration-panel__draft-read-notice");
  draftReadNotice.hidden = true;
  root.append(panel, restoreNotice, lockNotice, draftReadNotice);

  let disposed = false, retryPending = false, retryKind = null;
  let lastAnnouncement = "", lastPresence = "";
  let hovered = false, focused = false, dismissed = false;
  const label = actor => labelForActor?.(actor)?.trim() || actor;

  function measure() {
    if (disposed) return;
    const clipped = !presence.hidden && presenceText.scrollWidth > presenceText.clientWidth;
    if (clipped) presence.tabIndex = 0;
    else presence.removeAttribute("tabindex");
    reveal.hidden = !(clipped && !dismissed && (hovered || focused));
    if (!reveal.hidden) {
      const left = presence.getBoundingClientRect().left;
      const available = win.innerWidth - reveal.offsetWidth - 8;
      reveal.style.left = `${Math.max(8, Math.min(left, available)) - left}px`;
    }
  }
  function enter() { hovered = true; dismissed = false; measure(); }
  function leave() { hovered = false; measure(); }
  function focus() { focused = true; dismissed = false; measure(); }
  function blur() { focused = false; measure(); }
  function key(event) {
    if (event.key === "Escape" && !reveal.hidden) {
      dismissed = true;
      measure();
      event.stopPropagation();
    }
  }
  presence.addEventListener("mouseenter", enter);
  presence.addEventListener("mouseleave", leave);
  presence.addEventListener("focus", focus);
  presence.addEventListener("blur", blur);
  doc.addEventListener("keydown", key);
  const resize = new win.ResizeObserver(measure);
  resize.observe(presenceText);
  win.addEventListener("resize", measure);

  function activityLabel(member, activity) {
    const name = label(member.actorId);
    const row = activity?.selectedRowId && labelForRow?.(activity.selectedRowId);
    const card = activity?.selectedCardId && labelForCard?.(activity.selectedCardId);
    if (row && member.canEdit && activity.recentEdit === true) return name + " edited " + row + " · just now";
    if (row && member.canEdit && Number.isInteger(activity.cursor) && activity.cursor >= 0) {
      return name + " is editing " + row;
    }
    if (card) return name + " selected " + card;
    if (row) return name + " selected " + row;
    return name + " is present";
  }

  function render() {
    if (disposed) return;
    const snapshot = binding.read();
    const { state, hasUnsyncedChanges } = snapshot;
    const status = state === "offline"
      ? (hasUnsyncedChanges ? "Offline · changes kept here" : "Offline")
      : syncLabels[state];
    sync.textContent = status;
    sync.dataset.state = state;
    // Failed storage is not necessarily retryable (e.g. a revoked edit lease).
    const readFailed = snapshot.restoreDraftReadState === "failed";
    const nextRetry = collaborationRetryKind(snapshot);
    if (retryKind !== nextRetry || !nextRetry) retryPending = false;
    retryKind = nextRetry;
    retry.hidden = !retryKind;
    const readText = readFailed ? draftReadMessage : "";
    if (draftReadNotice.textContent !== readText) draftReadNotice.textContent = readText;
    draftReadNotice.hidden = !readFailed;
    const readAnnouncement = readText ? " " + readText : "";
    if (draftReadAnnouncement.textContent !== readAnnouncement) draftReadAnnouncement.textContent = readAnnouncement;
    retry.disabled = retryPending;

    const activities = new Map((snapshot.presence ?? []).map(item => [item.actorId, item]));
    const peers = [...new Map(snapshot.roster.map(member => [member.actorId, member])).values()]
      .filter(member => member.actorId !== snapshot.actorId);
    const message = peers.map(member => activityLabel(member, activities.get(member.actorId))).join(" · ");
    if (message !== lastPresence) {
      presenceText.textContent = message;
      reveal.textContent = message;
      presence.setAttribute("aria-label", message);
      lastPresence = message;
      // Presence updates change the content, not the current reveal interaction.
    }
    presence.hidden = !message;
    const announcement = [status, message].filter(Boolean).join(". ");
    if (announcement !== lastAnnouncement) {
      liveStatus.textContent = announcement;
      lastAnnouncement = announcement;
    }
    const lockText = [
      snapshot.scriptLock && snapshot.lockedOut &&
        "Locked by " + (snapshot.scriptLock.lockedByName ?? "a Producer") + ". You can read and comment.",
      snapshot.refusedWords?.length > 0 && "The script was locked before this was saved. Copy it here: " +
        snapshot.refusedWords.map(({ text }) => text).join(" / "),
      snapshot.updateRefusals > 0 && (snapshot.updateRefusedWords?.length > 0
        ? "A change wasn’t saved. Copy it here: " + snapshot.updateRefusedWords.map(({ text }) => text).join(" / ")
        : "A change wasn’t saved. The script will continue from the saved version."),
    ].filter(Boolean).join(" ");
    if (lockNotice.textContent !== lockText) lockNotice.textContent = lockText;
    lockNotice.hidden = !lockText;
    if (snapshot.keptOfflineRestoreDraft && restoreNotice.hidden) {
      restoreNotice.hidden = false;
      live.append(node("span", "", " " + restoreDraftMessage));
    }
    measure();
  }

  function onRetry() {
    if (!retryKind || retryPending || disposed) return;
    retryPending = true;
    retry.disabled = true;
    try {
      if (retryKind === "draft-read") binding.retryRestoreDraftLoad();
      else binding.retry();
    } catch {
      // A synchronous adapter failure has not started an attempt.
      retryPending = false;
      if (!disposed) render();
    }
  }
  retry.addEventListener("click", onRetry);
  const unsubscribe = binding.subscribe(render);
  render();

  return {
    destroy() {
      if (disposed) return;
      disposed = true;
      unsubscribe();
      resize.disconnect();
      win.removeEventListener("resize", measure);
      doc.removeEventListener("keydown", key);
      presence.removeEventListener("mouseenter", enter);
      presence.removeEventListener("mouseleave", leave);
      presence.removeEventListener("focus", focus);
      presence.removeEventListener("blur", blur);
      retry.removeEventListener("click", onRetry);
      panel.remove();
      restoreNotice.remove();
      lockNotice.remove();
      draftReadNotice.remove();
    },
  };
}
