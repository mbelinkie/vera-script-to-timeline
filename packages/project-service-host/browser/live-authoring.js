/** One browser collaboration client for one project and account access epoch. */
export async function openLiveAuthoring(access, generation, { signal, onAccessEnded }) {
  const module = await import("/collaboration-client.js");
  signal.throwIfAborted();
  const client = new module.CollaborationClient();
  const lifetime = new AbortController();
  const socketSignal = AbortSignal.any([signal, lifetime.signal]);
  const subscribers = new Set();
  let reconnect;
  let connecting = false;
  let held = false;
  let closed = false;

  const notify = () => { for (const listener of subscribers) listener(); };
  const unsubscribe = client.onChange(notify);
  const read = () => ({
    document: client.read().document, state: client.state, status: client.status,
    hasUnsyncedChanges: client.hasUnsyncedChanges, roster: client.roster,
    role: access.role, held, failure: client.failure,
    canUndo: client.undoManager.canUndo(), canRedo: client.undoManager.canRedo(),
  });
  const retryLater = () => {
    if (!reconnect && !socketSignal.aborted && !held) {
      reconnect = setTimeout(() => { reconnect = undefined; void connect(); }, 1000);
    }
  };
  const endAccess = (denied) => {
    if (held || socketSignal.aborted) return;
    held = true;
    onAccessEnded(denied);
    notify();
  };
  async function connect() {
    if (connecting || socketSignal.aborted || held || client.state !== "offline") return;
    connecting = true;
    try {
      const connection = await module.connectBrowserCollaboration(client, access, socketSignal);
      void connection.closed.then(({ code }) => {
        if (code === module.CLOSE_ACCESS_REMOVED || code === module.CLOSE_ACCOUNT_SESSION_ENDED) endAccess(true);
        else if (code === module.CLOSE_MEMBERSHIP_CHANGED) endAccess(false);
        else retryLater();
      });
    } catch (error) {
      if (error.status === 401) endAccess(true);
      else if ([403, 409].includes(error.status) || error.message === "collaboration_access_changed") endAccess(false);
      else retryLater();
    } finally {
      connecting = false;
    }
  }
  const editable = () => !socketSignal.aborted && !held && ["editor", "producer"].includes(access.role);
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(reconnect);
    lifetime.abort();
    signal.removeEventListener("abort", close);
    unsubscribe();
    subscribers.clear();
    client.destroy();
  };
  signal.addEventListener("abort", close, { once: true });
  void connect();
  return {
    projectId: access.projectId, generation, read,
    editRow: module.applyRowEditV2,
    watchRowText: (rowId, text) => module.watchDraftRowText(client, rowId, text),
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
    change(basis, next, separateUndo = false, draftEdit) {
      if (!editable() || !basis || JSON.stringify(basis) !== JSON.stringify(client.read().document)) return false;
      if (separateUndo) client.undoManager.stopCapturing();
      client.change((root) => {
        const changed = { ...next };
        for (const field of ["liveHeadSequence", "liveStateVector", "liveContentHash"]) {
          if (field in root.document) changed[field] = root.document[field];
        }
        root.document = changed;
      }, draftEdit);
      if (separateUndo) client.undoManager.stopCapturing();
      return true;
    },
    subscribe(listener) {
      subscribers.add(listener);
      return () => subscribers.delete(listener);
    },
    retry() { if (editable()) { client.retry(); void connect(); } },
    undo() { if (editable()) client.undo(); },
    redo() { if (editable()) client.redo(); },
    setPresence(state) { if (!socketSignal.aborted && !held) client.setPresence(state); },
    close,
  };
}
