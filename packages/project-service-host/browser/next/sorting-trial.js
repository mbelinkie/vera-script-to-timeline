// Page-owned Sorting transaction controller (independent of view regions).
// A stateless host replay pinned to one verified, exclusively owned
// local saved head. A preview is never a writer document; only a verified
// acceptance receipt and readback can advance the saved writer.
//
// #1979: in a signed-in session the saved head belongs to everyone. The trial then
// follows it: other people's saves are merged under the pending moves by the old
// editor's rules (sorting-rebase.js), and Accept is one edit of the shared script.
import { sortingConflict } from "../sorting-rebase.js";

const digestPattern = /^sha256:[0-9a-f]{64}$/u;
const projectPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const copy = value => structuredClone(value);
const same = (a, b) => {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object" || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && same(a[key], b[key]));
};
// The host normalizes the accepted row-edit revision and treats an absent
// and empty Stash alike. Neither is the durable document CAS revision.
const content = document => {
  const { rowEditRevision, ...rest } = document;
  if (rest.stash?.length === 0) delete rest.stash;
  return shared(rest);
};
// The live service's own bookkeeping is not script content.
const shared = ({ liveHeadSequence: _sequence, liveStateVector: _vector, liveContentHash: _hash, ...rest }) => rest;
const sameScript = (a, b) => same(shared(a), shared(b));
const followAttempts = 6;
const clashed = "Someone else changed a row you are also moving. Your order is kept here and not applied. " +
  "Go back to the script to drop it, or wait in case they undo their change.";
const unsettled = "The script is still being saved. Try again in a moment.";

export function createSortingTrial({ projectId, head, context, headers, writer, request = fetch,
  newId = () => crypto.randomUUID(), onAccepted = () => {} }) {
  const live = context?.mode === "account" && writer?.live === true;
  if (!live && context?.mode !== "local" || !["producer", "editor"].includes(context.role) ||
      typeof projectId !== "string" || !projectPattern.test(projectId) || headers?.["X-VERA-Authoring"] !== "1" ||
      (live ? typeof headers["X-VERA-CSRF"] !== "string" : typeof headers["X-VERA-Session"] !== "string" ||
        !/^[0-9a-f]{64}$/u.test(headers["X-VERA-Session"]) || headers["X-VERA-CSRF"] !== undefined) ||
      head?.projectId !== projectId || !Number.isSafeInteger(head.revision) || head.revision < 0 ||
      typeof head.digest !== "string" || !digestPattern.test(head.digest) || head.document?.projectId !== projectId ||
      head.document?.schemaVersion !== "script-document/v2" || typeof head.document.id !== "string" ||
      !Array.isArray(head.document.activeDraft?.blocks) || !Array.isArray(head.document.activeDraft?.supportingItems)) return null;
  let basis = copy(head);
  // The shared document this basis was copied from; null until the first exact saved head is taken.
  let source = null, following = null, applied = false;
  if (!live && !same(writer?.read().document, basis.document)) return null;
  const lease = writer.acquireSorting(basis);
  if (!lease) return null;
  const proof = { ...headers };
  const path = `/authoring/projects/${projectId}`;
  let operations = [], document = copy(basis.document), movedRowIds = [], undoDepth = 0;
  let busy = false, disposed = false, accepted = false, abandoned = false, acceptance = null, message = "", stale = false;
  const listeners = new Set();
  const current = () => !disposed && !accepted && !abandoned && lease.current();
  const pending = () => undoDepth > 0 || !!acceptance || !same(content(document), content(basis.document));
  const read = () => ({ document: copy(document), movedRowIds: [...movedRowIds], undoDepth, busy,
    pending: pending() && !accepted && !abandoned, uncertain: !!acceptance, accepted, abandoned, stale, message,
    writable: current() && !stale && !acceptance });
  const notify = () => { for (const listener of listeners) listener(read()); };
  const refusal = text => ({ ok: false, message: text });
  const requireCurrent = () => { if (!current()) throw new Error("This Sorting session is no longer current."); };
  const typesOf = script => new Map(script.activeDraft.blocks.map(block => [block.id, block.type]));
  let blockTypes = typesOf(basis.document);
  const validDocument = next => next?.id === basis.document.id && next.projectId === projectId &&
    next.schemaVersion === basis.document.schemaVersion && Array.isArray(next.activeDraft?.blocks) &&
    Array.isArray(next.activeDraft?.supportingItems) && next.activeDraft.blocks.length === blockTypes.size &&
    new Set(next.activeDraft.blocks.map(block => block?.id)).size === blockTypes.size &&
    next.activeDraft.blocks.every(block => blockTypes.has(block?.id) && blockTypes.get(block.id) === block.type);
  const send = async (suffix, method, body) => {
    requireCurrent();
    const response = await request(path + suffix, { method, credentials: "same-origin", cache: "no-store",
      redirect: "error", headers: { ...proof, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(12_000) });
    requireCurrent();
    const result = await response.json();
    requireCurrent();
    if (!response.ok || result?.ok === false) {
      const error = new Error(result?.diagnostics?.[0]?.message || "Sorting request was refused.");
      error.status = response.status;
      throw error;
    }
    return result;
  };
  const replay = async (action, history) => {
    const result = await send("/sorting-trial", "POST", {
      expectedRevision: basis.revision, expectedDigest: basis.digest, operations: history, action,
      ...(action === "accept" ? { outcome: "all" } : {}),
    });
    if (result?.ok !== true || !validDocument(result.document)) throw new Error("The Sorting reply could not be verified.");
    return result;
  };
  // Single flight: callers must compute intents against the latest successful
  // preview, not queue stale pre-removal gaps while another move is in flight.
  const run = async (task, { retry = false } = {}) => {
    if (!current() || busy || (acceptance && !retry) || (stale && !acceptance)) return refusal("Sorting is not available for this action.");
    busy = true;
    message = "";
    try {
      notify();
      if (live && !acceptance) await onCurrentScript();
      return await task();
    } catch (error) {
      if (current()) {
        if (error.status === 409 && !acceptance && !live) stale = true;
        message = acceptance ? "The save could not be confirmed. Retry acceptance to check the same save." :
          error.message || "Sorting could not be completed.";
      }
      return refusal(message || "This Sorting session is no longer current.");
    } finally {
      busy = false;
      if (current() || accepted) notify();
      if (live) sync();
    }
  };
  /** Take the newest saved script as the basis, keeping the pending moves if nobody else touched those rows. */
  async function follow() {
    const at = await lease.head();
    requireCurrent();
    if (!at) throw new Error(unsettled);
    if (at.document === source) return;
    const next = copy({ projectId, revision: at.revision, digest: at.digest, document: at.document });
    if (sortingConflict(basis.document, next.document, operations)) { stale = true; message = clashed; return; }
    const previous = [basis, blockTypes];
    [basis, blockTypes] = [next, typesOf(next.document)];
    try {
      const result = operations.length ? await replay("preview", operations) : { document: next.document, movedRowIds: [] };
      [document, movedRowIds, source, stale, message] = [copy(result.document), [...result.movedRowIds], at.document, false, ""];
    } catch (error) {
      [basis, blockTypes] = previous;
      requireCurrent();
      // An answered refusal means these moves no longer fit the newer script.
      if (error.status === 200) { stale = true; message = clashed; return; }
      throw error;
    }
  }
  async function onCurrentScript() {
    await following;
    for (let attempt = 0; !stale; attempt++) {
      try { await follow(); return; }
      catch (error) { if (error.status !== 409 || attempt === followAttempts) throw error; }
    }
    throw new Error(message);
  }
  /** The shared script may have been saved again. Quiet: the list only changes when the result is known. */
  function sync() {
    if (!live || following || busy || acceptance || !current()) return;
    const state = writer.read();
    if (!state.settled || state.document === source) return;
    const before = JSON.stringify([document, stale]);
    // A failed read is tried again at the next change, or by the next move.
    following = follow().catch(() => {}).finally(() => {
      following = null;
      if (current() && !busy && JSON.stringify([document, stale]) !== before) notify();
    });
  }
  /** Ask again on the newest saved script when someone else's save came between. */
  async function replayCurrent(action, history) {
    for (let attempt = 0; ; attempt++) {
      try { return await replay(action, history); }
      catch (error) {
        if (!live || error.status !== 409 || attempt === followAttempts) throw error;
        await onCurrentScript();
      }
    }
  }
  const preview = history => run(async () => {
    const result = await replayCurrent("preview", history);
    const depth = history.length;
    const rowIds = new Set(result.document.activeDraft.blocks.filter(block => block.type !== "section").map(block => block.id));
    if (!Array.isArray(result.movedRowIds) || new Set(result.movedRowIds).size !== result.movedRowIds.length ||
        result.movedRowIds.some(id => !rowIds.has(id)) || result.undoDepth !== depth ||
        (depth === 0 && !sameScript(result.document, basis.document))) throw new Error("The Sorting preview could not be verified.");
    operations = history;
    document = copy(result.document);
    movedRowIds = [...result.movedRowIds];
    undoDepth = result.undoDepth;
    return { ok: true };
  });
  const finish = (saved, sorted) => {
    if (saved) {
      if (!lease.adopt(copy(saved))) throw new Error("The saved writer is no longer current.");
      document = copy(saved.document);
    } else document = sorted ?? copy(basis.document);
    operations = [];
    movedRowIds = [];
    undoDepth = 0;
    acceptance = null;
    accepted = true;
    if (saved) onAccepted(copy(saved));
    return { ok: true };
  };
  // Accept in a shared script: one ordinary edit, so everyone's newer words are merged and kept.
  const acceptShared = () => run(async () => {
    for (let attempt = 0; !applied; attempt++) {
      const result = await replayCurrent("accept", operations);
      if (!same(content(result.document), content(document))) throw new Error("The accepted Sorting document could not be verified.");
      if (!result.changed) return finish(null);
      applied = lease.commit(source, shared(result.document));
      if (!applied && attempt === followAttempts) throw new Error(unsettled);
      if (!applied) await onCurrentScript();
    }
    acceptance = {};
    // Leaving the page now would lose an order that has not reached the host.
    if (!await lease.acknowledged()) throw new Error("Not saved yet.");
    return finish(null, document);
  }, { retry: true });
  return {
    read, sync,
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    move(command) {
      if (!["move_rows", "move_section"].includes(command?.kind) || operations.length >= 1000) return Promise.resolve(refusal("Invalid Sorting move."));
      return preview([...operations, { kind: "command", command: copy(command) }]);
    },
    undo() {
      if (!undoDepth) return Promise.resolve(refusal("Nothing to undo."));
      // Replay the surviving move commands, rather than recording Undo as
      // another operation (which advances the trial row revision and consumes
      // its bounded history even when every move has been undone).
      return preview(operations.slice(0, -1));
    },
    discard() {
      return run(async () => {
        const result = await replayCurrent("discard", operations);
        if (result.changed !== false || !sameScript(result.document, basis.document)) throw new Error("The discarded Sorting basis could not be verified.");
        operations = [];
        document = copy(basis.document);
        movedRowIds = [];
        undoDepth = 0;
        return { ok: true };
      });
    },
    // A 409 means the original basis cannot be replayed. Only an explicit
    // user decision to abandon and reload may close it locally; never present
    // the stale baseline as a successful server Discard.
    abandon() {
      if (!current() || busy || acceptance || !stale) return false;
      abandoned = true;
      operations = [];
      undoDepth = 0;
      movedRowIds = [];
      notify();
      return true;
    },
    accept() {
      if (live) return acceptShared();
      return run(async () => {
        if (!acceptance) {
          const result = await replay("accept", operations);
          // The strict comparison with a boolean also rejects missing or
          // non-boolean changed flags.
          if (!same(content(result.document), content(document)) ||
              result.changed !== !same(content(result.document), content(basis.document)) ||
              (result.changed && result.document.rowEditRevision !== (basis.document.rowEditRevision ?? 0) + 1) ||
              (!result.changed && !same(result.document, basis.document))) throw new Error("The accepted Sorting document could not be verified.");
          if (!result.changed) return finish(null);
          acceptance = { body: { expectedRevision: basis.revision, clientMutationId: newId(), document: copy(result.document) }, receipt: null, attempted: false };
        }
        const attempt = acceptance;
        if (!attempt.receipt) {
          const retry = attempt.attempted;
          attempt.attempted = true;
          let receipt;
          try {
            receipt = await send("/document", "PUT", attempt.body);
          } catch (error) {
            // A definitive first refusal did not write. After an unknown
            // outcome, even a refusal must not release the pinned mutation.
            if (!retry && error.status >= 400 && error.status < 500) acceptance = null;
            throw error;
          }
          if (receipt?.projectId !== projectId || receipt.clientMutationId !== attempt.body.clientMutationId ||
              receipt.revision !== basis.revision + 1 || typeof receipt.digest !== "string" || !digestPattern.test(receipt.digest)) throw new Error("The save receipt could not be verified.");
          attempt.receipt = receipt;
        }
        const saved = await send("/document", "GET");
        if (saved?.projectId !== projectId || saved.revision !== attempt.receipt.revision ||
            saved.digest !== attempt.receipt.digest || !validDocument(saved.document) ||
            !same(saved.document, attempt.body.document)) throw new Error("The saved script could not be verified.");
        return finish(saved);
      }, { retry: true });
    },
    // An unresolved write is never released to another writer. A stale preview
    // may be safely ignored; the lease prevents a late response from adopting.
    dispose() {
      disposed = true;
      listeners.clear();
      if (!acceptance) lease.release();
    },
  };
}
