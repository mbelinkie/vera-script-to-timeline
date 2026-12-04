// Restore consumes one exact saved head; the live subscription, not an HTTP
// readback, owns the editable document and distributes the new head to peers.
export function mountHistoryRestore({ root, getIdentity, getHead, request, onBusy, onSettled,
  makeId = () => crypto.randomUUID() }) {
  const status = root.ownerDocument.createElement("p");
  status.setAttribute("role", "status");
  const retry = root.ownerDocument.createElement("button");
  retry.type = "button";
  retry.textContent = "Retry restore";
  root.append(status, retry);
  let identity = null, pending = null, busy = false, message = "";
  function sync() {
    const next = getIdentity();
    if (next !== identity) {
      identity = next;
      pending = null;
      message = "";
    }
    root.hidden = !message && !pending;
    status.textContent = message;
    status.hidden = !message;
    retry.hidden = !pending || busy;
    retry.disabled = !identity || !getHead();
  }
  async function submit(attempt) {
    if (busy || !identity || !getHead()) return;
    busy = true;
    message = "Restoring checkpoint…";
    onBusy(true);
    sync();
    try {
      const receipt = await request(attempt.projectId, attempt.checkpointId, attempt.body);
      sync();
      if (identity !== attempt.identity) return;
      if (receipt.projectId !== attempt.projectId || receipt.clientMutationId !== attempt.body.clientMutationId ||
          receipt.revision !== attempt.body.expectedRevision + 1 || receipt.digest !== attempt.sourceDigest) {
        throw new Error("Unexpected restore receipt");
      }
      pending = null;
      message = "Checkpoint restored as revision " + receipt.revision + ".";
    } catch (error) {
      sync();
      if (identity !== attempt.identity) return;
      // A guarded CAS rejection follows the immutable receipt lookup. Other
      // refusals after an uncertain delivery do not prove it never committed.
      const conflict = error?.status === 409 && error.body?.error === "version_conflict";
      const definitive = conflict || !attempt.uncertain && [400, 401, 403, 404, 409].includes(error?.status);
      if (definitive) {
        pending = null;
        message = conflict ? "The saved script changed. Review the current revision before restoring again." :
          "Restore refused. The saved script was not changed by this request.";
      } else {
        attempt.uncertain = true;
        message = error?.status === 503 ?
          "Restore is unavailable; delivery is unconfirmed. Retry the same request when the script is saved." :
          "Restore delivery is unconfirmed. Retry the same request when the script is saved.";
      }
    } finally {
      busy = false;
      onBusy(false);
      sync();
      if (identity === attempt.identity && !pending) onSettled();
    }
  }
  async function restore(selection) {
    sync();
    if (busy || !identity) return;
    if (pending) { retry.focus(); return; }
    const head = getHead();
    if (!head || head.projectId !== selection.projectId || head.revision !== selection.expectedRevision) {
      message = "Save or reconcile your edits before restoring a checkpoint.";
      sync();
      return;
    }
    pending = {
      identity, projectId: selection.projectId, checkpointId: selection.checkpointId,
      sourceDigest: selection.sourceDigest, uncertain: false,
      body: Object.freeze({ expectedRevision: head.revision, clientMutationId: makeId(),
        liveHead: Object.freeze({ digest: head.digest, liveSequence: head.liveSequence }) }),
    };
    await submit(pending);
  }
  retry.onclick = () => { sync(); if (pending) void submit(pending); };
  sync();
  return { restore, sync, get busy() { return busy; } };
}
