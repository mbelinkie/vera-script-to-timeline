// Page-owned Sorting transaction controller (independent of view regions).
// A stateless host replay pinned to one verified, exclusively owned
// local saved head. A preview is never a writer document; only a verified
// acceptance receipt and readback can advance the saved writer.
//
// #1979: in a signed-in session the saved head belongs to everyone. The trial then
// follows it: other people's saves are merged under the pending moves by the old
// editor's rules (sorting-rebase.js), and Accept is one edit of the shared script.
import { rowSections } from "../row-model.js";
import { rootStashGap, stashRowsCommand, stashRunOrigin } from "./z56-sort-actions.js";
import { sortingConflict } from "../sorting-rebase.js";
import { sameExtraSource, extraTransferOperations } from "./z68-extras-model.js";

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
  let operations = [], held = new Map(), transfers = new Map(), outgoing = new Map(), document = copy(basis.document), movedRowIds = [], undoDepth = 0;
  let busy = false, disposed = false, accepted = false, abandoned = false, acceptance = null, message = "", stale = false;
  const listeners = new Set();
  const current = () => !disposed && !accepted && !abandoned && lease.current();
  const pending = () => held.size > 0 || undoDepth > 0 || !!acceptance || !same(content(document), content(basis.document));
  const read = () => ({ document: copy(document), held: copy([...held.values()]), placed: [...transfers.keys()], placedSources: copy([...transfers.values()].map(entry => entry.source)), pendingOut: copy([...outgoing.values()].map(({ origin, op }) => ({ ...origin, bundleId: op.command.bundleId }))), movedRowIds: [...movedRowIds], undoDepth, busy,
    pending: pending() && !accepted && !abandoned, uncertain: !!acceptance, accepted, abandoned, stale, message,
    writable: current() && !stale && !acceptance });
  const notify = () => { for (const listener of listeners) listener(read()); };
  const refusal = text => ({ ok: false, message: text });
  const requireCurrent = () => { if (!current()) throw new Error("This Sorting session is no longer current."); };
  const typesOf = script => new Map(script.activeDraft.blocks.map(block => [block.id, block.type]));
  let blockTypes = typesOf(basis.document);
  const flatten = history => history.flatMap(item => item.kind === "batch" ? item.operations : [item]);
  const savedIdentities = script => {
    const rows = new Map(), bundles = new Map();
    if (script.stash !== undefined && !Array.isArray(script.stash)) return null;
    for (const bundle of script.stash ?? []) {
      if (!bundle || typeof bundle.id !== "string" || bundles.has(bundle.id) || !Array.isArray(bundle.rows) || !bundle.rows.length) return null;
      const ids = [];
      for (const row of bundle.rows) {
        if (!row || typeof row.id !== "string" || row.type === "section" || rows.has(row.id)) return null;
        rows.set(row.id, row.type);
        ids.push(row.id);
      }
      bundles.set(bundle.id, ids);
    }
    return { rows, bundles };
  };
  // Account for identity transfers in replay order, not just the final count.
  // The host remains authoritative for the actual row/visual edit semantics.
  const expectedIdentities = history => {
    const draft = new Map(blockTypes), saved = savedIdentities(basis.document);
    if (!saved || draft.size !== basis.document.activeDraft.blocks.length ||
        [...saved.rows.keys()].some(id => draft.has(id))) return null;
    const outgoingBundles = new Map();
    for (const item of flatten(history)) {
      const command = item.command;
      if (command?.kind === "stash_rows") {
        if (saved.bundles.has(command.bundleId) || !Array.isArray(command.rowIds) || !command.rowIds.length) return null;
        for (const id of command.rowIds) {
          if (!draft.has(id) || draft.get(id) === "section" || saved.rows.has(id)) return null;
          saved.rows.set(id, draft.get(id));
          draft.delete(id);
        }
        saved.bundles.set(command.bundleId, [...command.rowIds]);
        outgoingBundles.set(command.bundleId, [...command.rowIds]);
        continue;
      }
      const ids = command?.kind === "place_stash_group"
        ? basis.document.stashGroups?.find(group => group.id === command.groupId)?.rowIds
        : command?.kind === "restore_stash" ? saved.bundles.get(command.bundleId)
        : ["restore_stash_rows", "place_stash_rows"].includes(command?.kind) ? command.rowIds
        : command?.kind === "insert_stash_visual" ? [command.stashRowId] : null;
      if (!ids) continue;
      for (const id of [...ids]) {
        if (!saved.rows.has(id) || draft.has(id)) return null;
        if (command.kind !== "insert_stash_visual") draft.set(id, saved.rows.get(id));
        saved.rows.delete(id);
        for (const [bundleId, members] of saved.bundles) {
          if (!members.includes(id)) continue;
          const remaining = members.filter(member => member !== id);
          if (remaining.length) saved.bundles.set(bundleId, remaining);
          else saved.bundles.delete(bundleId);
          if (outgoingBundles.has(bundleId)) outgoingBundles.set(bundleId, remaining);
          break;
        }
      }
    }
    return { draft, saved, outgoingBundles };
  };
  const validDocument = (next, history = operations) => {
    if (next?.id !== basis.document.id || next.projectId !== projectId ||
        next.schemaVersion !== basis.document.schemaVersion || !Array.isArray(next.activeDraft?.blocks) ||
        !Array.isArray(next.activeDraft?.supportingItems)) return false;
    const expected = expectedIdentities(history), actualSaved = savedIdentities(next);
    if (!expected || !actualSaved) return false;
    const { draft, saved, outgoingBundles } = expected;
    if (next.activeDraft.blocks.length !== draft.size ||
        new Set(next.activeDraft.blocks.map(block => block?.id)).size !== draft.size ||
        !next.activeDraft.blocks.every(block => block && draft.has(block.id) && draft.get(block.id) === block.type) ||
        actualSaved.rows.size !== saved.rows.size ||
        ![...saved.rows].every(([id, type]) => actualSaved.rows.get(id) === type) ||
        ![...saved.bundles].every(([id, members]) => same(actualSaved.bundles.get(id), members)) ||
        actualSaved.bundles.size !== saved.bundles.size) return false;
    for (const [bundleId, ids] of outgoingBundles) {
      if (!ids.length) continue;
      if (!same(actualSaved.bundles.get(bundleId), ids) || !Array.isArray(next.stashOutline)) return false;
      const entries = next.stashOutline.filter(entry => ids.includes(entry?.rowId));
      if (!same(entries.map(entry => entry.rowId), ids) ||
          entries.some(entry => entry.kind !== "row" || entry.sectionId !== null || entry.parentRowId !== null)) return false;
    }
    return true;
  };
  const supportIds = script => {
    const lists = [script.activeDraft.supportingItems, ...(script.stash ?? []).map(bundle => bundle.supportingItems)];
    if (!lists.every(Array.isArray)) return null;
    const ids = lists.flat().map(item => item?.id);
    return ids.every(id => typeof id === "string") && new Set(ids).size === ids.length ? ids.sort() : null;
  };
  const operationCount = history => history.reduce((count, item) => count + (item.kind === "batch" ? item.operations.length : 1), 0);
  const validPreview = (result, history) => {
    const expected = expectedIdentities(history);
    if (!expected || !Array.isArray(result.movedRowIds) ||
        new Set(result.movedRowIds).size !== result.movedRowIds.length ||
        result.undoDepth !== operationCount(history)) return false;
    const marks = new Set(result.movedRowIds);
    // Only deliberately selected rows can be marked, and a draft row still
    // pending in Stash has necessarily changed container.
    const selected = new Set();
    for (const item of flatten(history)) {
      const c = item.command;
      if (c?.kind === "move_section") {
        // A prior row move can change section membership: use the final and
        // original members, as well as explicitly moved rows.
        for (const script of [basis.document, result.document]) {
          const section = rowSections(script.activeDraft.blocks).find(part => part.sectionId === c.sectionId);
          for (const row of section?.rows ?? []) selected.add(row.id);
        }
      } else if (["move_rows", "stash_rows", "restore_stash_rows", "place_stash_rows"].includes(c?.kind)) {
        for (const id of c.rowIds) selected.add(id);
      } else if (c?.kind === "place_stash_group") {
        for (const id of basis.document.stashGroups?.find(group => group.id === c.groupId)?.rowIds ?? []) selected.add(id);
      } else if (c?.kind === "restore_stash") {
        for (const id of expected.outgoingBundles.get(c.bundleId) ?? []) selected.add(id);
      }
    }
    if (result.movedRowIds.some(id => !selected.has(id) ||
        !(expected.draft.has(id) && expected.draft.get(id) !== "section" || expected.saved.rows.has(id)))) return false;
    for (const ids of expected.outgoingBundles.values()) if (ids.some(id => !marks.has(id))) return false;
    return history.length !== 0 || sameScript(result.document, basis.document);
  };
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
    if (result?.ok !== true || !validDocument(result.document, action === "discard" ? [] : history) ||
        (action === "preview" && !validPreview(result, history))) throw new Error("The Sorting reply could not be verified.");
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
    if (sortingConflict(basis.document, next.document, operations) || [...transfers.values()].some(({ source }) => !sameExtraSource(next.document, source))) { stale = true; message = clashed; return; }
    const previous = [basis, blockTypes];
    [basis, blockTypes] = [next, typesOf(next.document)];
    try {
      const result = operations.length ? await replay("preview", operations) : { document: next.document, movedRowIds: [] };
      [document, movedRowIds, source, stale, message] = [copy(result.document), [...result.movedRowIds], at.document, false, ""];
      for (const [id, heldSource] of held) if (!sameExtraSource(document, heldSource)) {
        held.delete(id); message = "A waiting item is no longer in Stash or has changed.";
      }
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
      try { await follow(); if (stale) throw Error(message); return; }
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
        const before = basis.document;
        await onCurrentScript();
        if (history.some(item => item.kind === "batch" || !["move_rows", "move_section"].includes(item.command?.kind)) &&
            !sameScript(before, basis.document)) throw Error("The script changed. Choose the saved item and destination again.");
      }
    }
  }
  const preview = (history, after, validate, verify) => run(async () => {
    if (validate && !validate()) throw Error("The saved item or destination changed. Choose again.");
    const result = await replayCurrent("preview", history);
    if (verify && !verify(result.document)) throw Error("The Sorting preview could not be verified.");
    operations = history;
    document = copy(result.document);
    movedRowIds = [...result.movedRowIds];
    undoDepth = history.length;
    after?.();
    return { ok: true };
  });
  // #2229: Accept when a placed item uses the range now in Research. The host updates the
  // chosen ranges and makes the same moves in one revision; until then nothing is written.
  const acceptRanges = views => run(async () => {
    const moves = operations.flatMap(item => item.kind === "batch" ? item.operations : [item]);
    for (let attempt = 0; ; attempt++) {
      const result = await replayCurrent("accept", operations);
      if (!same(content(result.document), content(document))) throw new Error("The accepted Sorting document could not be verified.");
      const saved = await lease.acceptRanges(basis, views, copy(moves));
      requireCurrent();
      if (saved.ok) {
        const accepted = finish(null, saved.head.document);
        if (!live) onAccepted(copy(saved.head));
        return accepted;
      }
      if (!live || !saved.moved || attempt === followAttempts) throw new Error(saved.message);
      await onCurrentScript();
    }
  });
  const finish = (saved, sorted) => {
    if (saved) {
      if (!lease.adopt(copy(saved))) throw new Error("The saved writer is no longer current.");
      document = copy(saved.document);
    } else document = sorted ?? copy(basis.document);
    operations = [];
    held.clear(); transfers.clear(); outgoing.clear();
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
      if (!["move_rows", "move_section"].includes(command?.kind) || operationCount(operations) >= 1000) return Promise.resolve(refusal("Invalid Sorting move."));
      return preview([...operations, { kind: "command", command: copy(command) }]);
    },
    stageStash(rowIds) {
      if (!current() || busy || stale || acceptance || operationCount(operations) >= 1000)
        return Promise.resolve(refusal("Sorting is not available for this action."));
      const sections = rowSections(document.activeDraft.blocks).map(({ sectionId, rows }) => ({ id: sectionId, rows }));
      const origin = stashRunOrigin(sections, rowIds);
      // Incoming placements have their own cancellation path. Do not turn
      // them into a newly created outgoing bundle or lose their provenance.
      if (!origin || origin.rowIds.some(id => !blockTypes.has(id) || blockTypes.get(id) === "section"))
        return Promise.resolve(refusal("Select rows from the script, or cancel their pending placement."));
      const destination = rootStashGap(document);
      const command = stashRowsCommand(sections, origin.rowIds, newId(), destination);
      if (!command || (document.stash ?? []).some(bundle => bundle.id === command.bundleId))
        return Promise.resolve(refusal("Choose a valid Stash destination."));
      const op = { kind: "command", command };
      const originalGap = { sectionId: origin.sectionId, afterRowId: origin.before.at(-1) ?? null,
        beforeRowId: origin.after[0] ?? null };
      const snapshot = copy(document);
      return preview([...operations, op], () => outgoing.set(command.bundleId, { origin, op }),
        () => sameScript(document, snapshot),
        next => {
          const bundle = next.stash.find(bundle => bundle.id === command.bundleId);
          const selected = new Set(origin.rowIds);
          const originalSupport = supportIds(snapshot);
          return same(bundle?.originalGap, originalGap) &&
            same(next.activeDraft.blocks.map(block => block.id),
              snapshot.activeDraft.blocks.filter(block => !selected.has(block.id)).map(block => block.id)) &&
            rootStashGap(next).afterRowId === origin.rowIds.at(-1) &&
            originalSupport !== null && same(supportIds(next), originalSupport);
        });
    },
    holdExtra(source) {
      if (!current() || busy || stale || acceptance || transfers.has(source?.id) ||
          [...outgoing.values()].some(({ origin }) => origin.rowIds.includes(source?.id)) ||
          !sameExtraSource(document, source)) return false;
      held.set(source.id, copy(source));
      notify();
      return true;
    },
    stageExtra(id, choice) {
      const source = held.get(id);
      const draft = JSON.stringify(document.activeDraft);
      if (choice?.draftSnapshot && choice.draftSnapshot !== draft)
        return Promise.resolve(refusal("The script changed. Choose the place again."));
      const op = extraTransferOperations(document, source, choice, newId);
      if (!op || operationCount([...operations, op]) > 1000) return Promise.resolve(refusal("Choose a valid destination for this saved item."));
      return preview([...operations, op], () => {
        transfers.set(id, { source, op }); held.delete(id);
      }, () => sameExtraSource(document, source) && JSON.stringify(document.activeDraft) === draft);
    },
    /** The ranges the writer now wants for a placed item, reviewed again just before Accept. */
    useRanges(id, updates) {
      const transfer = transfers.get(id);
      if (transfer) transfer.source = { ...transfer.source, updates: copy(updates) };
    },
    cancelExtra(id) {
      if (!current() || busy || stale || acceptance) return Promise.resolve(refusal("Sorting is not available."));
      if (held.delete(id)) { notify(); return Promise.resolve({ ok: true }); }
      const transfer = transfers.get(id);
      if (!transfer) return Promise.resolve(refusal("This placement is no longer pending."));
      return preview(operations.filter(op => op !== transfer.op), () => transfers.delete(id));
    },
    undo() {
      if (!undoDepth) return Promise.resolve(refusal("Nothing to undo."));
      // Replay the surviving move commands, rather than recording Undo as
      // another operation (which advances the trial row revision and consumes
      // its bounded history even when every move has been undone).
      const last = operations.at(-1);
      return preview(operations.slice(0, -1), () => {
        for (const [id, transfer] of transfers) if (transfer.op === last) transfers.delete(id);
        for (const [id, entry] of outgoing) if (entry.op === last) outgoing.delete(id);
      });
    },
    discard() {
      return run(async () => {
        const result = await replayCurrent("discard", operations);
        if (result.changed !== false || !sameScript(result.document, basis.document)) throw new Error("The discarded Sorting basis could not be verified.");
        operations = [];
        held.clear(); transfers.clear(); outgoing.clear();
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
      held.clear(); transfers.clear(); outgoing.clear();
      undoDepth = 0;
      movedRowIds = [];
      notify();
      return true;
    },
    accept() {
      const views = [...transfers.values()].flatMap(({ source }) => source.updates ?? []);
      if (views.length) return acceptRanges(views);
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
