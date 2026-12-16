// Page-owned Sorting transaction controller (independent of view regions).
// A stateless host replay pinned to one verified, exclusively owned
// local saved head. A preview is never a writer document; only a verified
// acceptance receipt and readback can advance the saved writer.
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
  return rest;
};

export function createSortingTrial({ projectId, head, context, headers, writer, request = fetch,
  newId = () => crypto.randomUUID(), onAccepted = () => {} }) {
  if (context?.mode !== "local" || !["producer", "editor"].includes(context.role) ||
      typeof projectId !== "string" || !projectPattern.test(projectId) || headers?.["X-VERA-Authoring"] !== "1" ||
      typeof headers["X-VERA-Session"] !== "string" || !/^[0-9a-f]{64}$/u.test(headers["X-VERA-Session"]) || headers["X-VERA-CSRF"] !== undefined ||
      head?.projectId !== projectId || !Number.isSafeInteger(head.revision) || head.revision < 0 ||
      typeof head.digest !== "string" || !digestPattern.test(head.digest) || head.document?.projectId !== projectId ||
      head.document?.schemaVersion !== "script-document/v2" || typeof head.document.id !== "string" ||
      !Array.isArray(head.document.activeDraft?.blocks) || !Array.isArray(head.document.activeDraft?.supportingItems)) return null;
  const basis = copy(head);
  if (!same(writer?.read().document, basis.document)) return null;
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
  const blockTypes = new Map(basis.document.activeDraft.blocks.map(block => [block.id, block.type]));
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
      return await task();
    } catch (error) {
      if (current()) {
        if (error.status === 409 && !acceptance) stale = true;
        message = acceptance ? "The save could not be confirmed. Retry acceptance to check the same save." :
          error.message || "Sorting could not be completed.";
      }
      return refusal(message || "This Sorting session is no longer current.");
    } finally {
      busy = false;
      if (current() || accepted) notify();
    }
  };
  const preview = history => run(async () => {
    const result = await replay("preview", history);
    const depth = history.length;
    const rowIds = new Set(result.document.activeDraft.blocks.filter(block => block.type !== "section").map(block => block.id));
    if (!Array.isArray(result.movedRowIds) || new Set(result.movedRowIds).size !== result.movedRowIds.length ||
        result.movedRowIds.some(id => !rowIds.has(id)) || result.undoDepth !== depth ||
        (depth === 0 && !same(result.document, basis.document))) throw new Error("The Sorting preview could not be verified.");
    operations = history;
    document = copy(result.document);
    movedRowIds = [...result.movedRowIds];
    undoDepth = result.undoDepth;
    return { ok: true };
  });
  const finish = saved => {
    if (saved) {
      if (!lease.adopt(copy(saved))) throw new Error("The saved writer is no longer current.");
      document = copy(saved.document);
    } else document = copy(basis.document);
    operations = [];
    movedRowIds = [];
    undoDepth = 0;
    acceptance = null;
    accepted = true;
    if (saved) onAccepted(copy(saved));
    return { ok: true };
  };
  return {
    read,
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
        const result = await replay("discard", operations);
        if (result.changed !== false || !same(result.document, basis.document)) throw new Error("The discarded Sorting basis could not be verified.");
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
