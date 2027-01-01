// Saved-only History operations. The server remains the authorization and
// immutable source of truth; these checks prevent misleading client actions.
import { acknowledgedHistoryBasis, currentProjectId, historyTransport, matchesCheckpointDetail } from "./z62-history-data.js";
import { loadHistoryComparison } from "../history-comparison-model.js";
import { verifyStructuredComparison, projectVisualPassages, sameSavedContent, sameSavedScript } from "./z62-history-visual-data.js";

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const digestPattern = /^sha256:[0-9a-f]{64}$/u;
const validRevision = n => Number.isSafeInteger(n) && n >= 0;

export function comparisonBasis(saved, state) {
  const projectId = currentProjectId(saved);
  if (!projectId) return null;
  const { revision, digest, document } = saved.head;
  if (state && (state.save !== "saved" || state.revision !== revision ||
      state.digest !== digest || state.document?.projectId !== projectId ||
      state.document?.id !== document.id)) return null;
  return Object.freeze({ projectId, documentId: document.id, revision, digest });
}

export function savedBasis(saved, state) {
  if (saved?.headerContext?.mode !== "local" ||
      !["producer", "editor"].includes(saved.headerContext.role) || state?.writable !== true) return null;
  return comparisonBasis(saved, state);
}

/** Who may type a checkpoint name, including while a newer save is still being read. */
export function mayNameCheckpoint(saved, state, live) {
  return ["producer", "editor"].includes(saved?.headerContext?.role) && state?.writable === true &&
    (saved.headerContext.mode === "account" ? !!live : saved.headerContext.mode === "local");
}

/** Naming a checkpoint and Restore also work in a signed-in session's shared script (#1979); `live` is its edit controller. */
export function restoreBasis(saved, state, live) {
  if (saved?.headerContext?.mode !== "account") return savedBasis(saved, state);
  return live && ["producer", "editor"].includes(saved.headerContext.role) && state?.writable === true
    ? comparisonBasis(saved, state) : null;
}

function checkpointName(rawName) {
  const name = typeof rawName === "string" ? rawName.trim() : "";
  return !name || name.length > 120 || /\p{Cc}/u.test(name) ? null : name;
}

export function checkpointIntent(basis, rawName, makeId = () => crypto.randomUUID()) {
  const name = checkpointName(rawName);
  if (!basis || !name) return null;
  const checkpointId = makeId(), clientMutationId = makeId();
  if (!uuid.test(checkpointId) || !uuid.test(clientMutationId)) return null;
  return Object.freeze({ checkpointId, clientMutationId, name, sourceRevision: basis.revision });
}

function selectedCheckpoint(basis, row) {
  return !!basis && row?.projectId === basis.projectId && row.documentId === basis.documentId &&
    uuid.test(row.checkpointId ?? "") && validRevision(row.sourceRevision) &&
    row.sourceRevision <= basis.revision && digestPattern.test(row.sourceDigest ?? "") &&
    (row.sourceRevision !== basis.revision || row.sourceDigest === basis.digest);
}

export function matchesCheckpointReceipt(saved, attempt, receipt) {
  if (!attempt || !receipt || receipt.projectId !== attempt.basis.projectId ||
      receipt.checkpointId !== attempt.body.checkpointId ||
      receipt.clientMutationId !== attempt.body.clientMutationId ||
      receipt.name !== attempt.body.name || receipt.sourceRevision !== attempt.body.sourceRevision ||
      receipt.sourceDigest !== attempt.basis.digest || receipt.documentId !== attempt.basis.documentId ||
      receipt.approval !== null || typeof receipt.duplicateDelivery !== "boolean") return false;
  return matchesCheckpointDetail(saved, receipt, receipt);
}

// Retain the immutable mutation across resize, close and remount. An uncertain
// completion cannot acknowledge a write; retry replays the same body. `current`
// is whether this panel is still the owner: the checkpoint keeps its own
// revision, so a newer save while its answer travels does not make it uncertain.
//
// A shared script reads as saved a moment before the host writes a revision of it.
// `settle` has the host do that and answers with the exact saved head, so that a
// checkpoint named right after typing holds the words on screen (#2060).
export function createCheckpointSession() {
  let pending = null, busy = false, error = "", named = null;
  const listeners = new Set();
  const notify = () => { for (const fn of listeners) fn(); };
  return {
    snapshot: () => ({ pending, busy, error }),
    /** What the last checkpoint made here was asked for as. */
    named: () => named,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async submit({ saved, state, live = false, settle, name, request, signal, current, makeId, refresh }) {
      let basis = restoreBasis(saved, state(), live);
      if (busy || !basis || !current() || signal.aborted) return false;
      if (pending && (pending.basis.projectId !== basis.projectId || pending.basis.documentId !== basis.documentId ||
          pending.basis.revision > basis.revision ||
          (pending.basis.revision === basis.revision && pending.basis.digest !== basis.digest))) return false;
      const get = historyTransport(saved, request, saved.requestHeaders, signal, current);
      if (!get) return false;
      if (!pending) {
        if (!checkpointName(name)) { error = "Use a checkpoint name of 1–120 non-control characters."; notify(); return false; }
        if (settle) {
          busy = true; error = ""; notify();
          const at = await Promise.resolve().then(settle).catch(() => null);
          busy = false;
          const open = current() && !signal.aborted;
          const settled = open && at ? acknowledgedHistoryBasis(saved, { ...at, save: "saved" }) : null;
          // Access can also have ended meanwhile.
          if (!settled || !mayNameCheckpoint(settled, state(), live)) {
            if (open) error = "The latest words are not saved yet, so no checkpoint was made. Try again.";
            notify();
            return false;
          }
          saved = settled;
          basis = comparisonBasis(saved);
        }
        const body = checkpointIntent(basis, name, makeId);
        if (!body) { notify(); return false; }
        pending = Object.freeze({ basis, body });
      }
      const attempt = pending;
      busy = true; error = ""; notify();
      try {
        const receipt = await get("/checkpoints", attempt.body);
        if (!current() || !matchesCheckpointReceipt(saved, attempt, receipt))
          throw Error("Unexpected or stale checkpoint receipt");
        pending = null;
        named = attempt.body;
        // The creation receipt is real, but only the authoritative list can
        // reflect concurrent approvals and paging.
        const refreshed = await refresh();
        if (!refreshed) error = "Checkpoint saved; History could not be refreshed. Reopen History to see it.";
        return true;
      } catch (failure) {
        if (current() && [400, 401, 403, 404, 409, 422].includes(failure?.status)) {
          pending = null;
          error = "Checkpoint rejected (HTTP " + failure.status + "). Review the saved revision and try again.";
        } else {
          error = pending ? "Checkpoint delivery is uncertain. Retry the same checkpoint." :
            "Checkpoint saved; History could not be refreshed. Reopen History to see it.";
        }
        return false;
      } finally { busy = false; notify(); }
    },
  };
}

/** Only a Producer approves, and only a checkpoint that nobody has approved. */
export function canApproveCheckpoint(saved, state, checkpoint) {
  return saved?.headerContext?.role === "producer" && checkpoint?.approval === null &&
    selectedCheckpoint(comparisonBasis(saved, state), checkpoint);
}

export function matchesApprovalReceipt(checkpoint, clientMutationId, receipt) {
  return receipt?.projectId === checkpoint.projectId && receipt.checkpointId === checkpoint.checkpointId &&
    receipt.clientMutationId === clientMutationId && typeof receipt.approvedBy === "string" && !!receipt.approvedBy.trim() &&
    typeof receipt.approvedAt === "string" && Number.isFinite(Date.parse(receipt.approvedAt)) &&
    typeof receipt.duplicateDelivery === "boolean";
}

// Approval changes no script, so it holds nothing else. An uncertain answer
// keeps its ID: approving that checkpoint again repeats the same request.
export function createApprovalSession() {
  let busy = false, error = "";
  const uncertain = new Map(), listeners = new Set();
  const notify = () => { for (const fn of listeners) fn(); };
  return {
    snapshot: () => ({ busy, error }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async submit({ saved, state, checkpoint, request, signal, current, makeId = () => crypto.randomUUID(), refresh }) {
      if (busy || !current() || signal.aborted || !canApproveCheckpoint(saved, state(), checkpoint)) return false;
      const get = historyTransport(saved, request, saved.requestHeaders, signal, current);
      const { checkpointId } = checkpoint, clientMutationId = uncertain.get(checkpointId) ?? makeId();
      if (!get || !uuid.test(clientMutationId)) return false;
      uncertain.set(checkpointId, clientMutationId);
      busy = true; error = ""; notify();
      try {
        const receipt = await get("/checkpoints/" + checkpointId + "/approve", { clientMutationId });
        if (!matchesApprovalReceipt(checkpoint, clientMutationId, receipt)) throw Error("Unexpected approval receipt");
        uncertain.delete(checkpointId);
        // Only the authoritative list shows who approved what.
        if (!await refresh()) error = "Checkpoint approved; History could not be refreshed. Reopen History to see it.";
        return true;
      } catch (failure) {
        if ([400, 401, 403, 404, 409, 422].includes(failure?.status)) {
          uncertain.delete(checkpointId);
          error = "Approval rejected (HTTP " + failure.status + "). Review the checkpoint and try again.";
          // Someone else approved it first: show their approval.
          if (failure.status === 409 && current()) await refresh();
        } else error = "Approval delivery is uncertain. Approve the same checkpoint again.";
        return false;
      } finally { busy = false; notify(); }
    },
  };
}

// The existing semantic projection is shared, without mounting its legacy DOM.
// Pin the selected checkpoint and exact acknowledged head for every read.
export async function compareSaved({ saved, state, checkpoint, request, signal, current }) {
  const basis = comparisonBasis(saved, state());
  if (!selectedCheckpoint(basis, checkpoint)) throw Error("Saved comparison unavailable");
  const active = () => current() && !!comparisonBasis(saved, state());
  const get = historyTransport(saved, request, saved.requestHeaders, signal, active);
  if (!get) throw Error("Saved comparison unavailable");
  const detail = await get("/checkpoints/" + checkpoint.checkpointId);
  if (!matchesCheckpointDetail(saved, checkpoint, detail)) throw Error("Saved comparison unavailable");
  const result = await loadHistoryComparison({
    projectId: basis.projectId, checkpoint: detail, savedHead: basis.revision,
    getRevision: async (_, revision) => {
      const value = await get("/history/" + revision);
      const expected = revision === basis.revision ? basis.digest : checkpoint.sourceDigest;
      if (value?.digest !== expected) throw Error("Saved comparison unavailable");
      return value;
    },
    compareRevisions: async (_, from, to) => {
      const value = await get("/history/compare?fromRevision=" + from + "&toRevision=" + to);
      if (!Array.isArray(value?.changes) || value.changes.length > 200 ||
          value.changes.length !== Math.min(value.totalChanges, 200) ||
          (from === to && value.totalChanges !== 0) ||
          value.changes.some(change => !Array.isArray(change?.fields) ||
            change.fields.some(field => typeof field !== "string")))
        throw Error("Saved comparison unavailable");
      return value;
    },
  });
  if (!active() || signal.aborted) throw Error("Saved comparison unavailable");
  return { ...result, fromRevision: checkpoint.sourceRevision, toRevision: basis.revision };
}

// Exact saved visual comparison: sequential GETs avoid competing membership
// row locks. Keep the legacy text projection and its contract untouched.
export async function compareVisualSaved({ saved, state, checkpoint, request, signal, current }) {
  const writer = state();
  const basis = comparisonBasis(saved, writer);
  if (!selectedCheckpoint(basis, checkpoint)) throw Error("Saved comparison unavailable");
  const selected = { ...checkpoint };
  const role = saved.headerContext?.role, mode = saved.headerContext?.mode;
  const headers = { ...saved.requestHeaders };
  const active = () => {
    const next = state();
    return !signal.aborted && current() && (!writer || !!next) &&
      saved.headerContext?.role === role && saved.headerContext?.mode === mode &&
      sameSavedContent(headers, saved.requestHeaders) &&
      sameSavedContent(basis, comparisonBasis(saved, next));
  };
  const get = historyTransport(saved, request, headers, signal, active);
  if (!get || !active()) throw Error("Saved comparison unavailable");
  const detail = await get("/checkpoints/" + selected.checkpointId);
  if (!matchesCheckpointDetail(saved, selected, detail)) throw Error("Saved comparison unavailable");
  const from = selected.sourceRevision, to = basis.revision;
  const before = await get("/history/" + from);
  if (!sameSavedContent(detail.document, before?.document)) throw Error("Saved comparison unavailable");
  const after = from === to ? before : await get("/history/" + to);
  if (!sameSavedScript(saved.head.document, after?.document)) throw Error("Saved comparison unavailable");
  const diff = await get("/history/compare?fromRevision=" + from + "&toRevision=" + to + "&detail=structured");
  const structured = verifyStructuredComparison(diff, basis, selected, before, after);
  const passages = projectVisualPassages(before.document, after.document, structured.changes);
  if (!active()) throw Error("Saved comparison unavailable");
  return { checkpointId: selected.checkpointId, fromRevision: from, toRevision: to,
    before: before.document, after: after.document, ...structured, passages };
}

export function restoreIntent(basis, checkpoint, makeId = () => crypto.randomUUID()) {
  if (!selectedCheckpoint(basis, checkpoint)) return null;
  const clientMutationId = makeId();
  if (!uuid.test(clientMutationId)) return null;
  return Object.freeze({ basis, checkpoint: Object.freeze({ ...checkpoint }),
    body: Object.freeze({ expectedRevision: basis.revision, clientMutationId }) });
}

export function matchesRestoreReceipt(attempt, receipt) {
  return !!attempt && receipt?.projectId === attempt.basis.projectId &&
    receipt.clientMutationId === attempt.body.clientMutationId &&
    receipt.revision === attempt.body.expectedRevision + 1 &&
    receipt.digest === attempt.checkpoint.sourceDigest &&
    typeof receipt.duplicateDelivery === "boolean";
}

export function matchesRestoredHead(attempt, receipt, head, revision, detail) {
  const matches = value => value?.projectId === attempt.basis.projectId &&
    value.document?.id === attempt.basis.documentId &&
    value.document?.projectId === attempt.basis.projectId &&
    value.revision === receipt.revision && value.digest === receipt.digest;
  const attribution = revision?.attribution;
  const origin = attribution?.restoreOrigin;
  return matchesRestoreReceipt(attempt, receipt) && matches(head) && matches(revision) &&
    JSON.stringify(head.document) === JSON.stringify(detail?.document) &&
    JSON.stringify(revision.document) === JSON.stringify(detail?.document) &&
    attribution?.revision === receipt.revision && attribution.digest === receipt.digest &&
    attribution.expectedRevision === attempt.basis.revision &&
    attribution.clientMutationId === attempt.body.clientMutationId &&
    origin?.checkpointId === attempt.checkpoint.checkpointId &&
    origin.sourceRevision === attempt.checkpoint.sourceRevision && origin.sourceDigest === receipt.digest;
}

// Own the intent outside the transient view. Never unlock an ambiguous write;
// exact replay and verified readback are the only successful exit.
export function createRestoreSession() {
  let pending = null, busy = false, error = "", uncertain = false, sharedHead = null;
  const listeners = new Set();
  const notify = () => { for (const fn of listeners) fn(); };
  return {
    snapshot: () => ({ pending, busy, error }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async submit({ saved, state, checkpoint, request, signal, current, edits, reload, makeId }) {
      if (busy || !current() || signal.aborted) return false;
      const live = saved?.headerContext?.mode === "account" && edits?.live === true;
      const basis = pending ? comparisonBasis(saved, state()) : restoreBasis(saved, state(), live);
      if (!basis || !edits?.beginRestore || !edits?.releaseRestore || !edits?.completeRestore ||
          !live && saved.headerContext.mode !== "local" || !["producer", "editor"].includes(saved.headerContext.role)) return false;
      const attempt = pending ?? restoreIntent(basis, checkpoint, makeId);
      if (!attempt || attempt.basis.projectId !== basis.projectId || attempt.basis.documentId !== basis.documentId ||
          attempt.basis.revision !== basis.revision || attempt.basis.digest !== basis.digest) return false;
      const active = () => current() && !!comparisonBasis(saved, state()) && state()?.restoreLocked === true;
      const get = historyTransport(saved, request, saved.requestHeaders, signal, active);
      // A shared script is restored under this person's own write session.
      const write = live ? historyTransport(saved, edits.request, saved.requestHeaders, signal, active) : get;
      if (!get || !write) return false;
      // Set session state before beginRestore notifies the edit listeners.
      pending = attempt; busy = true; error = "";
      if (!edits.beginRestore(basis, attempt)) {
        if (!uncertain) pending = null;
        busy = false; notify(); return false;
      }
      notify();
      let sent = false, acknowledged = false;
      try {
        const path = "/checkpoints/" + attempt.checkpoint.checkpointId;
        const detail = await get(path);
        if (!matchesCheckpointDetail(saved, attempt.checkpoint, detail)) throw Error("Checkpoint changed");
        if (live && !sharedHead) {
          // Recovery pins the failed merge itself. Waiting for it to become a
          // saved revision would leave the Producer unable to restore.
          const locked = state();
          const at = locked.recoveryHead ?? await edits.settledHead();
          if (at?.revision !== attempt.basis.revision || at.digest !== attempt.basis.digest) throw Error("The script changed");
          if (locked.recoveryHead) {
            const savedHead = await get("/history/" + at.revision);
            if (savedHead.revision !== at.revision || savedHead.digest !== at.digest ||
                savedHead.document?.id !== attempt.basis.documentId) throw Error("The script changed");
            // Commit the draft before dispatch, including when the response is lost.
            await at.keepRecoveryWords(locked.document, savedHead.document, attempt.body.clientMutationId);
          }
          sharedHead = { digest: at.digest, liveSequence: at.liveSequence };
        }
        sent = true;
        const receipt = await write(path + "/restore", live ? { ...attempt.body, liveHead: sharedHead } : attempt.body);
        if (!matchesRestoreReceipt(attempt, receipt)) throw Error("Unexpected restore receipt");
        acknowledged = true;
        // Someone else may already be writing on the restored script. Its own revision cannot change.
        const [saveHead, revision] = await Promise.all([live ? null : get("/document"), get("/history/" + receipt.revision)]);
        const head = saveHead ?? revision;
        if (!active() || !matchesRestoredHead(attempt, receipt, head, revision, detail) || !edits.completeRestore(attempt)) throw Error("Restore readback differs");
        // Do not release even on success: the old writer and Undo must never
        // write after restore. Reload the same URL with the authoritative head.
        reload();
        return true;
      } catch (failure) {
        // A shared script's host looks for this restore's own receipt before it compares
        // revisions, so this answer proves that it was never saved.
        const never = live && !acknowledged && failure?.code === "version_conflict";
        if (never || !uncertain && (!sent || (!acknowledged && [400, 401, 403, 404, 409, 422].includes(failure?.status)))) {
          pending = sharedHead = null;
          uncertain = false;
          edits.releaseRestore(attempt);
          error = "Restore rejected. Review the saved revision before trying again.";
        } else {
          uncertain = true;
          error = "Restore delivery or readback is uncertain. Retry the same restore; editing remains paused.";
        }
        return false;
      } finally { busy = false; notify(); }
    },
  };
}
