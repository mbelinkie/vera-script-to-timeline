const recentEditMs = 5000;

/** One browser collaboration client for one project and account access epoch. */
export async function openLiveAuthoring(access, generation, { signal, onAccessEnded, beforeLock }) {
  const module = await import("/collaboration-client.js");
  signal.throwIfAborted();
  const client = new module.CollaborationClient({ restoreDraftStore: module.browserRestoreDraftStore(access),
    ...(beforeLock && { beforeLock }) });
  const lifetime = new AbortController();
  const socketSignal = AbortSignal.any([signal, lifetime.signal]);
  // Set while the page needs no connection. The client keeps its edits and Undo.
  let paused = false;
  let pause = new AbortController();
  const subscribers = new Set();
  let reconnect;
  let connectionClosed = Promise.resolve();
  let sharedDocument = client.doc, documentsReplaced = 0;
  let retryWindow = 1000;
  let connectionRefused = false;
  let connecting = false;
  let reconnectRequested = false;
  let held = false;
  let closed = false;
  let actionOrder = 0;
  let restoreRevision;
  let replaying = false;
  const extrasUndo = [];
  const extrasRedo = [];
  const recentEdits = new Map();
  let lastAcceptedEdit;
  const actionKey = Symbol("authoring action");
  // The document projection, kept until the shared document changes.
  let projected, projectedFrom, watched;
  // #2046: the script as it was before the edits the host has not stored yet, and the
  // words of this person's that a lock refused. They are offered to copy, never sent again.
  let settledBasis = null, lockRefusals = 0, updateRefusals = 0;
  const refusedWords = [];
  const updateRefusedWords = [];
  const beforeOwnEdit = () => { if (!client.hasUnsyncedChanges) settledBasis = readDocument(); };
  const wordsIn = document => new Map([...(document?.activeDraft.blocks ?? []),
    ...(document?.extras ?? []).flatMap(bundle => bundle.rows ?? [])].map(row => [row.id, row.text ?? row.title ?? ""]));
  function keepRefusedWords() {
    const byLock = client.lockRefusals > lockRefusals;
    const byUpdate = client.updateRefusals > updateRefusals;
    if (!byLock && !byUpdate) return;
    lockRefusals = client.lockRefusals;
    if (byUpdate) updateRefusals = client.updateRefusals;
    const was = wordsIn(settledBasis);
    for (const [rowId, text] of wordsIn(client.retainedRestoreDrafts.at(-1).root.document))
      if (text && was.get(rowId) !== text) (byLock ? refusedWords : updateRefusedWords).push({ rowId, text });
  }
  function keepWords(texts) {
    refusedWords.push(...texts.map(text => ({ text })));
    notify();
  }
  const forget = () => { projected = undefined; };
  function readDocument() {
    if (watched !== client.doc) {
      watched?.off("update", forget);
      watched = client.doc;
      watched.on("update", forget);
      forget();
    }
    if (!client.isDocumentReady) return null;
    if (projected === undefined || projectedFrom !== client.doc) {
      projected = client.read().document;
      projectedFrom = client.doc;
    }
    return projected;
  }

  const clearRecentEdits = () => {
    for (const edit of recentEdits.values()) clearTimeout(edit.timer);
    recentEdits.clear();
  };
  const notify = () => {
    keepRefusedWords();
    if (client.hasCompletedHandshake) retryWindow = 1000;
    if (sharedDocument !== client.doc) {
      sharedDocument = client.doc;
      documentsReplaced++;
      // Draft retention replaced the document. Wait for the old socket to
      // release its binding, then request the new head without backoff.
      void connectionClosed.then(() => {
        retryWindow = 1000;
        reconnectNow();
      });
    }
    if (replaying) return;
    if (client.status?.restoreRevision !== restoreRevision) {
      restoreRevision = client.status?.restoreRevision;
      extrasUndo.length = extrasRedo.length = 0;
      clearRecentEdits();
    }
    if (client.state === "offline") clearRecentEdits();
    const edit = client.acceptedEdit;
    if (edit && edit !== lastAcceptedEdit && edit.actorId !== access.actorId) {
      clearTimeout(recentEdits.get(edit.actorId)?.timer);
      const timer = setTimeout(() => {
        recentEdits.delete(edit.actorId);
        notify();
      }, recentEditMs);
      recentEdits.set(edit.actorId, { rowId: edit.rowId, timer });
    }
    lastAcceptedEdit = edit;
    for (const listener of subscribers) listener();
  };
  const history = (direction) => {
    const manager = client.undoManager;
    const undo = direction === "undo";
    const live = (undo ? manager.undoStack : manager.redoStack)
      .slice(-10).map((item) => item.meta.get(actionKey));
    const extras = undo ? extrasUndo : extrasRedo;
    return [...live, ...extras.slice(-10)].sort((a, b) => undo ? a.order - b.order : b.order - a.order);
  };
  const unsubscribe = client.onChange(notify);
  // Map awareness client IDs through the verified server roster, never through
  // self-reported actor IDs, display names or claims of accepted edits.
  function presence() {
    const states = client.awareness.getStates();
    const activities = new Map();
    const rank = item => item?.cursor !== undefined ? 3 : item?.selectedCardId ? 2 : item ? 1 : 0;
    for (const member of client.roster) {
      for (const id of member.awarenessClientIds) {
        const state = states.get(id);
        if (!state || typeof state.selectedRowId !== "string") continue;
        const activity = { actorId: member.actorId, selectedRowId: state.selectedRowId };
        if (typeof state.selectedCardId === "string") activity.selectedCardId = state.selectedCardId;
        if (member.canEdit && Number.isSafeInteger(state.cursor) && state.cursor >= 0) activity.cursor = state.cursor;
        // Prefer an editing cursor over a card or row when an actor has several tabs.
        if (rank(activity) >= rank(activities.get(member.actorId))) activities.set(member.actorId, activity);
      }
    }
    for (const [actorId, edit] of recentEdits) {
      activities.set(actorId, { actorId, selectedRowId: edit.rowId, recentEdit: true });
    }
    return [...activities.values()];
  }
  // A read retry is scoped to this active account/project binding. It never
  // calls the write retry or opens a socket, including for read-only members.
  const canRetryRestoreDraftLoad = () => !socketSignal.aborted && !held && !paused &&
    !(connectionRefused && client.state === "offline") && !client.lockedOut && client.failure === undefined &&
    !(client.hasUnsyncedChanges && client.state === "offline") &&
    client.status?.materialization !== "unstorable" &&
    client.restoreDraftReadState === "failed";
  const draftReadState = () => ({
    restoreDraftReadState: client.restoreDraftReadState,
    canRetryRestoreDraftLoad: canRetryRestoreDraftLoad(),
  });
  const read = () => ({
    ...draftReadState(),
    document: client.read().document,
    documentReady: client.isDocumentReady,
    state: connectionRefused && client.state === "offline" ? "sync failed" : client.state, status: client.status,
    hasUnsyncedChanges: client.hasUnsyncedChanges, roster: client.roster,
    retainedRestoreDrafts: client.retainedRestoreDrafts,
    keptOfflineRestoreDraft: client.hasKeptOfflineRestoreDraft,
    role: access.role, held, hold: held, failure: client.failure,
    actorId: access.actorId, presence: presence(),
    connectionRefused: connectionRefused && client.state === "offline",
    recoverableFailure: client.failure === "service_unavailable" || client.failure === "restore_draft_storage_failed",
    acknowledged: client.hasAcknowledgedDocument,
    scriptLock: client.status?.scriptLock, lockedOut: client.lockedOut, lockRefusals, refusedWords,
    updateRefusals, updateRefusedWords,
    canUndo: client.undoManager.canUndo() || extrasUndo.length > 0,
    canRedo: client.undoManager.canRedo() || extrasRedo.length > 0,
  });
  const retryLater = () => {
    if (reconnect === undefined && !socketSignal.aborted && !held && !paused) {
      const delay = Math.random() * retryWindow;
      retryWindow = Math.min(retryWindow * 2, 30_000);
      reconnect = setTimeout(() => { reconnect = undefined; void connect(); }, delay);
    }
  };
  const reconnectNow = () => {
    clearTimeout(reconnect);
    reconnect = undefined;
    // An attempt already under way may be about to fail. Remember the request, so that
    // failure is followed by a new attempt at once instead of by up to 30 s of backoff.
    reconnectRequested = connecting;
    void connect();
  };
  const endAccess = (denied) => {
    if (held || socketSignal.aborted) return;
    held = true;
    onAccessEnded(denied);
    notify();
  };
  async function connect() {
    if (connecting || socketSignal.aborted || held || paused || client.state !== "offline") return;
    connecting = true;
    let again = false;
    try {
      const connection = await module.connectBrowserCollaboration(client, access,
        AbortSignal.any([socketSignal, pause.signal]));
      connectionRefused = false;
      connectionClosed = connection.closed.then(({ code }) => {
        if (code === module.CLOSE_ACCESS_REMOVED || code === module.CLOSE_ACCOUNT_SESSION_ENDED) endAccess(true);
        else if (code === module.CLOSE_MEMBERSHIP_CHANGED) endAccess(false);
        else retryLater();
      });
    } catch (error) {
      if (error.status === 401) endAccess(true);
      else if ([403, 409].includes(error.status) || error.message === "collaboration_access_changed") endAccess(false);
      else {
        // A browser WebSocket upgrade failure does not expose its HTTP status.
        // Only a typed ticket refusal identifies the limit; an opaque failed
        // upgrade still means synchronization failed, not that access ended.
        if (!socketSignal.aborted && !held && !paused) {
          const refused = error.status === 503 && error.message === "collaboration_unavailable" ||
            error.message === "collaboration_connection_failed";
          if (connectionRefused !== refused) {
            connectionRefused = refused;
            notify();
          }
        }
        again = reconnectRequested;
        if (!again) retryLater();
      }
    } finally {
      connecting = false;
      reconnectRequested = false;
      if (again) void connect();
    }
  }
  const editable = () => !socketSignal.aborted && !held && ["editor", "producer"].includes(access.role);
  const canChange = () => editable() && client.isDocumentReady && !client.lockedOut;
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(reconnect);
    clearRecentEdits();
    lifetime.abort();
    signal.removeEventListener("abort", close);
    unsubscribe();
    subscribers.clear();
    client.destroy();
  };
  // An edit the host saved itself has no Yjs step here, so its Undo is kept beside them.
  function recordSaved(label, extras) {
    const manager = client.undoManager;
    manager.stopCapturing();
    manager.clear(false, true);
    extrasRedo.length = 0;
    extrasUndo.push({ label, order: ++actionOrder, extras });
    notify();
  }
  function replayLive(direction) {
    if (!canChange()) return false;
    const action = history(direction).at(-1);
    if (!action || action.extras) return false;
    const manager = client.undoManager;
    const undo = direction === "undo";
    const stack = undo ? manager.undoStack : manager.redoStack;
    const opposite = undo ? manager.redoStack : manager.undoStack;
    // Yjs skips inapplicable stack items. Limit it to this action so it
    // cannot silently cross an intervening server-committed Extras action.
    const older = stack.splice(0, stack.length - 1);
    beforeOwnEdit();
    replaying = true;
    try {
      manager.stopCapturing();
      if (!manager[direction]()) return false;
      opposite.at(-1).meta.set(actionKey, action);
      return true;
    } finally {
      const remaining = stack.pop();
      for (const item of older) stack.push(item);
      if (remaining) stack.push(remaining);
      replaying = false;
      notify();
    }
  }
  signal.addEventListener("abort", close, { once: true });
  void connect();
  return {
    projectId: access.projectId, generation, read, readDocument,
    /** Words a lock came before that were never in the script. They are offered to copy with the refused ones. */
    keepWords,
    // The save state alone, without projecting the document.
    readState: () => ({
      ...draftReadState(),
      ready: client.isDocumentReady, held, status: client.status, failure: client.failure,
      state: connectionRefused && client.state === "offline" ? "sync failed" : client.state,
      hasUnsyncedChanges: client.hasUnsyncedChanges, acknowledged: client.hasAcknowledgedDocument,
      changeCount: client.changeCount, storedChangeCount: client.storedChangeCount,
      // A lock or a Restore refused what was unsent and began a new document: nothing unsent is not "stored" then.
      documentsReplaced,
      keptOfflineRestoreDraft: client.hasKeptOfflineRestoreDraft,
      scriptLock: client.status?.scriptLock, lockedOut: client.lockedOut, lockRefusals, refusedWords,
      updateRefusals, updateRefusedWords,
    }),
    // Presence-only consumers need neither a document projection nor undo history.
    readPresence: () => ({ actorId: access.actorId, roster: held ? [] : client.roster, presence: presence() }),
    /** What the host has not stored, to keep in this browser (#1184), and the script as it was before it. */
    unsentUpdate: () => client.unsentUpdate(),
    unsentBasis: () => client.hasUnsyncedChanges ? settledBasis : null,
    /** Take back edits this person made on an earlier visit. False: they have no place in this script. */
    adopt(kept) {
      if (!canChange()) return false;
      beforeOwnEdit();
      return client.adopt(kept);
    },
    editRow: module.applyRowEditV2,
    sameCommentRow: module.sameJson,
    watchRowText: (rowId, text, field) => module.watchDraftRowText(client, rowId, text, field),
    watchStoredChange: () => client.watchStoredChange(),
    async captureCommentAnchor(basis, anchor) {
      const status = client.status;
      const synchronized = () => !socketSignal.aborted && !held && client.hasAcknowledgedDocument &&
        client.status === status && status?.materialization === "current";
      if (!synchronized() || !basis) return null;
      const serialized = JSON.stringify(basis);
      if (JSON.stringify(client.read().document) !== serialized) return null;
      const capture = await module.captureLiveCommentAnchor(client.doc, status, anchor);
      return synchronized() && JSON.stringify(client.read().document) === serialized ? capture : null;
    },
    change(basis, next, { label, draftEdit, continueUndo, groupTyping }) {
      if (!canChange() || !basis || JSON.stringify(basis) !== JSON.stringify(client.read().document)) return false;
      const manager = client.undoManager;
      if (!continueUndo) manager.stopCapturing();
      const previous = manager.undoStack.at(-1);
      beforeOwnEdit();
      replaying = true;
      try {
        client.change((root) => {
          const changed = { ...next };
          for (const field of ["liveHeadSequence", "liveStateVector", "liveContentHash"]) {
            if (field in root.document) changed[field] = root.document[field];
          }
          root.document = changed;
        }, draftEdit);
        const item = manager.undoStack.at(-1);
        if (item && item !== previous) {
          item.meta.set(actionKey, { label, order: ++actionOrder });
          extrasRedo.length = 0;
        }
        if (!groupTyping) manager.stopCapturing();
      } finally {
        replaying = false;
        notify();
      }
      return true;
    },
    history,
    recordSaved,
    recordExtras: (label, originalMutationId, originalOperation) => recordSaved(label, { originalMutationId, originalOperation }),
    /** Forget a refused step, so the steps before it can still be undone or redone. */
    dropHistory(direction, action) {
      const [stack, extras] = direction === "undo" ? [client.undoManager.undoStack, extrasUndo]
        : [client.undoManager.redoStack, extrasRedo];
      if (extras.at(-1) === action) extras.pop();
      else if (stack.at(-1)?.meta.get(actionKey) === action) stack.pop();
      else return;
      notify();
    },
    completeExtrasHistory(direction, action) {
      const [from, to] = direction === "undo" ? [extrasUndo, extrasRedo] : [extrasRedo, extrasUndo];
      // Typing while the host answered clears Redo, but what the host did can still be undone.
      if (from.at(-1) === action) from.pop();
      to.push(action);
      notify();
    },
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    retryRestoreDraftLoad() {
      if (canRetryRestoreDraftLoad()) client.retryRestoreDraftLoad();
    },
    retry() {
      if (!editable()) return;
      client.retry();
      reconnectNow();
    },
    undo() { return replayLive("undo"); },
    redo() { return replayLive("redo"); },
    /** Close the connection but keep the client; `resume` opens it again with a new ticket. */
    pause() {
      if (paused || closed) return;
      paused = true;
      clearTimeout(reconnect);
      reconnect = undefined;
      pause.abort();
    },
    resume() {
      if (!paused || closed) return;
      paused = false;
      pause = new AbortController();
      reconnectNow();
    },
    setPresence(state) { if (!socketSignal.aborted && !held) client.setPresence(state); },
    close,
  };
}

// One-shot, capture-only join for the saved /next/ surface. No editing API,
// restore draft store, reconnection loop, or retained collaboration client.
export async function captureSavedCommentAnchor(access, head, anchor, signal) {
  const module = await import("/collaboration-client.js");
  const controller = new AbortController();
  const lifetime = AbortSignal.any([signal, controller.signal, AbortSignal.timeout(12_000)]);
  const client = new module.CollaborationClient();
  try {
    const connection = await module.connectBrowserCollaboration(client, access, lifetime);
    const ready = () => client.hasAcknowledgedDocument && client.status?.materialization === "current";
    if (!ready()) await new Promise((resolve, reject) => {
      const cleanup = () => { unsubscribe(); lifetime.removeEventListener("abort", aborted); };
      const aborted = () => { cleanup(); reject(lifetime.reason); };
      const unsubscribe = client.onChange(() => { if (ready()) { cleanup(); resolve(); } });
      lifetime.addEventListener("abort", aborted, {once:true});
      if (lifetime.aborted) aborted();
      else if (ready()) { cleanup(); resolve(); }
      void connection.closed.then(() => controller.abort());
    });
    const status = client.status;
    const exact = () => !lifetime.aborted && ready() && client.status === status &&
      status.projectId === head.projectId && status.documentRevision === head.revision && status.documentDigest === head.digest;
    if (!exact()) return null;
    const row = head.document.activeDraft.blocks.find(block => block.id === anchor.blockId);
    const liveRow = client.read().document?.activeDraft.blocks.find(block => block.id === anchor.blockId);
    if (!row || !liveRow || !module.sameJson(row, liveRow)) return null;
    if (anchor.kind === "card") {
      const ids = row.type === "narration" ? [
        ...(row.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "content").map(slot => slot.id),
        ...(row.unattachedVisuals ?? []).map(item => item.slotId),
      ] : row.type === "visual_only" ? [row.payload.payloadId,
        ...(row.additionalVisuals ?? []).map(item => item.payload.payloadId)] : [];
      if (head.document.activeDraft.blocks.filter(block => block.id === row.id).length !== 1 ||
          ids.filter(id => id === anchor.cardId).length !== 1) return null;
    }
    const result = await module.captureLiveCommentAnchor(client.doc, status, anchor);
    return exact() ? result : null;
  } finally {
    controller.abort();
    client.destroy();
  }
}
