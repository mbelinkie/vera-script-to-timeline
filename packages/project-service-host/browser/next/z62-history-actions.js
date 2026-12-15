// Saved-only History operations. The server remains the authorization and
// immutable source of truth; these checks prevent misleading client actions.
import { currentProjectId, historyTransport, matchesCheckpointDetail } from "./z62-history-data.js";
import { loadHistoryComparison } from "../history-compare.js";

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

export function checkpointIntent(basis, rawName, makeId = () => crypto.randomUUID()) {
  if (!basis || typeof rawName !== "string") return null;
  const name = rawName.trim();
  if (!name || name.length > 120 || /\p{Cc}/u.test(name)) return null;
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

// Retain the immutable mutation across resize, close and remount. A stale or
// uncertain completion cannot acknowledge a write; retry replays the same body.
export function createCheckpointSession() {
  let pending = null, busy = false, error = "";
  const listeners = new Set();
  const notify = () => { for (const fn of listeners) fn(); };
  return {
    snapshot: () => ({ pending, busy, error }),
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    async submit({ saved, state, name, request, signal, current, makeId, refresh }) {
      const basis = savedBasis(saved, state());
      if (busy || !basis || !current() || signal.aborted) return false;
      if (pending && (pending.basis.projectId !== basis.projectId || pending.basis.documentId !== basis.documentId ||
          pending.basis.revision > basis.revision ||
          (pending.basis.revision === basis.revision && pending.basis.digest !== basis.digest))) return false;
      const get = historyTransport(saved, request, saved.requestHeaders, signal,
        () => current() && !!savedBasis(saved, state()));
      if (!get) return false;
      if (!pending) {
        const body = checkpointIntent(basis, name, makeId);
        if (!body) { error = "Use a checkpoint name of 1–120 non-control characters."; notify(); return false; }
        pending = Object.freeze({ basis, body });
      }
      const attempt = pending;
      busy = true; error = ""; notify();
      try {
        const receipt = await get("/checkpoints", attempt.body);
        if (!current() || !savedBasis(saved, state()) || !matchesCheckpointReceipt(saved, attempt, receipt))
          throw Error("Unexpected or stale checkpoint receipt");
        pending = null;
        // The creation receipt is real, but only the authoritative list can
        // reflect concurrent approvals and paging.
        const refreshed = await refresh();
        if (!refreshed) error = "Checkpoint saved; History could not be refreshed. Reopen History to see it.";
        return true;
      } catch (failure) {
        if (current() && savedBasis(saved, state()) && [400, 401, 403, 404, 409, 422].includes(failure?.status)) {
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
