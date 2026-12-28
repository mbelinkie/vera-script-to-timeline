import assert from "node:assert/strict";
import { test } from "node:test";
import { createSortingTrial } from "../../packages/project-service-host/browser/next/sorting-trial.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

const projectId = "11111111-2222-4333-8444-555555555555";
const digest = "sha256:" + "a".repeat(64), nextDigest = "sha256:" + "b".repeat(64);
const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": "a".repeat(64) };
const baseline = { id: "doc", projectId, schemaVersion: "script-document/v2", rowEditRevision: 4,
  activeDraft: { blocks: [{ id: "a", type: "narration" }, { id: "b", type: "narration" }], supportingItems: [] } };
const moved = { ...baseline, rowEditRevision: 5, activeDraft: { ...baseline.activeDraft, blocks: [...baseline.activeDraft.blocks].reverse() } };
const head = { projectId, revision: 7, digest, document: baseline };
const command = { kind: "move_rows", rowIds: ["a"], destination: { sectionId: null, afterRowId: "b", beforeRowId: null } };
const response = (data, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => globalThis.structuredClone(data) });

function setup({ context = { role: "producer", mode: "local" }, intercept, requestHeaders = headers } = {}) {
  const calls = [];
  let saved = head;
  const request = async (path, init) => {
    const body = init.body ? JSON.parse(init.body) : undefined;
    const call = { path, method: init.method, body, headers: init.headers };
    calls.push(call);
    const fallback = () => {
      if (init.method === "POST") {
        const pending = body.operations.length > 0;
        const document = pending ? moved : baseline;
        if (body.action === "preview") return response({ ok: true, document, movedRowIds: pending ? ["a"] : [], undoDepth: pending ? 1 : 0 });
        if (body.action === "discard") return response({ ok: true, document: baseline, changed: false, movedRowIds: [] });
        return response({ ok: true, document, changed: pending });
      }
      if (init.method === "PUT") {
        saved = { projectId, revision: 8, digest: nextDigest, document: body.document };
        return response({ projectId, revision: 8, digest: nextDigest, clientMutationId: body.clientMutationId });
      }
      return response(saved);
    };
    return intercept ? intercept(call, fallback) : fallback();
  };
  const writer = createScriptWriter({ projectId, head: globalThis.structuredClone(head), headers, request });
  let ids = 0;
  const trial = createSortingTrial({ projectId, head, context, headers: requestHeaders, writer, request, newId: () => "mutation-" + ++ids });
  return { trial, writer, calls };
}

test("preview, undo and discard replay only pinned POSTs; never write the saved writer", async () => {
  const { trial, writer, calls } = setup();
  assert.equal(writer.read().writable, false);
  assert.equal((await trial.move(command)).ok, true);
  assert.deepEqual(trial.read().document, moved);
  assert.deepEqual(trial.read().movedRowIds, ["a"]);
  assert.deepEqual(writer.read().document, baseline);
  assert.equal((await trial.undo()).ok, true);
  assert.deepEqual(trial.read().document, baseline);
  await trial.move(command);
  assert.equal((await trial.discard()).ok, true);
  assert.deepEqual(trial.read().document, baseline);
  assert.equal(trial.read().pending, false);
  assert.equal(writer.read().revision, 7);
  assert.deepEqual(calls.map(c => c.body.action), ["preview", "preview", "preview", "discard"]);
  for (const c of calls) {
    assert.equal(c.method, "POST");
    assert.equal(c.path, "/authoring/projects/" + projectId + "/sorting-trial");
    assert.equal(c.body.expectedRevision, 7);
    assert.equal(c.body.expectedDigest, digest);
    assert.equal(c.headers["X-VERA-Session"], headers["X-VERA-Session"]);
  }
  assert.deepEqual(calls[0].body.operations, [{ kind: "command", command }]);
  assert.deepEqual(calls[1].body.operations, []);
});

test("accept adopts only verified receipt and exact readback; normal writer remains suspended", async () => {
  const { trial, writer, calls } = setup();
  await trial.move(command);
  assert.equal((await trial.accept()).ok, true);
  assert.deepEqual(calls.map(c => c.method), ["POST", "POST", "PUT", "GET"]);
  assert.equal(calls[1].body.outcome, "all");
  assert.deepEqual(calls[2].body, { expectedRevision: 7, clientMutationId: "mutation-1", document: moved });
  assert.equal(writer.read().revision, 8);
  assert.equal(writer.read().digest, nextDigest);
  assert.deepEqual(writer.read().document, moved);
  assert.equal(trial.read().accepted, true);
  assert.equal(trial.read().pending, false);
  assert.equal(writer.read().writable, false);
  assert.equal((await trial.accept()).ok, false);
});

test("lost PUT response preserves trial and retries exactly the same body and mutation ID", async () => {
  let lost = true;
  const { trial, writer, calls } = setup({ intercept(c, fallback) {
    if (c.method === "PUT" && lost) { lost = false; fallback(); throw Error("lost"); }
    return fallback();
  } });
  await trial.move(command);
  assert.equal((await trial.accept()).ok, false);
  assert.equal(trial.read().uncertain, true);
  assert.equal(trial.read().pending, true);
  assert.equal(writer.read().revision, 7);
  assert.equal((await trial.discard()).ok, false);
  assert.equal((await trial.move(command)).ok, false);
  assert.equal((await trial.accept()).ok, true);
  const puts = calls.filter(c => c.method === "PUT");
  assert.deepEqual(puts[0].body, puts[1].body);
  assert.equal(calls.filter(c => c.body?.action === "accept").length, 1);
});

test("invalid receipt, foreign readback or wrong saved content never advances canonical head", async () => {
  for (const patch of [{ projectId: "other" }, { clientMutationId: "wrong" }, { revision: 9 }, { digest: "bad" }]) {
    const { trial, writer, calls } = setup({ intercept(c, fallback) {
      if (c.method === "PUT") {
        fallback(); // A real write happened; only the receipt was corrupted.
        return response({ projectId, clientMutationId: "mutation-1", revision: 8, digest: nextDigest, ...patch });
      }
      return fallback();
    } });
    await trial.move(command);
    assert.equal((await trial.accept()).ok, false);
    assert.equal(trial.read().uncertain, true);
    assert.equal(writer.read().revision, 7);
    assert.equal(calls.some(c => c.method === "GET"), false, "reject the receipt before readback");
  }
  for (const patch of [{ projectId: "other" }, { revision: 9 }, { digest }, { document: baseline }]) {
    const { trial, writer, calls } = setup({ intercept(c, fallback) {
      if (c.method === "GET") return response({ projectId, revision: 8, digest: nextDigest, document: moved, ...patch });
      return fallback();
    } });
    await trial.move(command);
    assert.equal((await trial.accept()).ok, false);
    assert.equal((await trial.accept()).ok, false);
    assert.equal(calls.filter(c => c.method === "PUT").length, 1);
    assert.equal(writer.read().revision, 7);
  }
});

test("refusals and stale baseline preserve the last successful preview; no PUT", async () => {
  let refuse = false;
  const { trial, calls } = setup({ intercept(c, fallback) {
    if (refuse) return response({ ok: false, diagnostics: [{ message: "refused" }] }, refuse === "stale" ? 409 : 200);
    return fallback();
  } });
  await trial.move(command);
  refuse = true;
  assert.equal((await trial.undo()).ok, false);
  assert.deepEqual(trial.read().document, moved);
  assert.equal(trial.read().undoDepth, 1);
  refuse = "stale";
  assert.equal((await trial.discard()).ok, false);
  assert.equal(trial.read().pending, true);
  assert.equal(calls.some(c => c.method === "PUT"), false);
  const count = calls.length;
  assert.equal((await trial.accept()).ok, false);
  assert.equal(calls.length, count);
  assert.equal(trial.abandon(), true);
  assert.equal(trial.read().pending, false);
  assert.equal(trial.read().abandoned, true);
});

test("wrong preview identity is refused; no-change acceptance never PUTs", async () => {
  const { trial, calls } = setup({ intercept(c, fallback) {
    if (c.body?.action === "preview") return response({ ok: true, document: { ...moved, id: "foreign" }, movedRowIds: ["a"], undoDepth: 1 });
    return fallback();
  } });
  assert.equal((await trial.move(command)).ok, false);
  assert.deepEqual(trial.read().document, baseline);
  assert.equal((await trial.accept()).ok, true);
  assert.equal(calls.some(c => c.method === "PUT"), false);
});

test("single flight rejects overlapping actions and disposed previews cannot adopt late replies", async () => {
  const releases = [];
  const { trial, writer, calls } = setup({ intercept(c, fallback) {
    if (c.body?.action === "preview") return new Promise(resolve => { releases.push(() => resolve(fallback())); });
    return fallback();
  } });
  const pending = trial.move(command);
  assert.equal(trial.read().busy, true);
  const overlapping = trial.move(command);
  const accepting = trial.accept();
  try {
    assert.equal(calls.length, 1, "no overlapping request may start");
    assert.equal((await overlapping).ok, false);
    assert.equal((await accepting).ok, false);
  } finally {
    trial.dispose();
    for (const release of releases) release();
  }
  assert.equal((await pending).ok, false);
  assert.deepEqual(trial.read().document, baseline);
  assert.equal(writer.read().revision, 7);
  assert.equal(calls.length, 1);
});

test("viewer/account/unverified cannot acquire trial; ordinary writer cannot mutate while leased", async () => {
  for (const context of [{ role: "viewer", mode: "local" }, { role: "editor", mode: "account" }, { role: null, mode: "local" }]) {
    const { trial, calls } = setup({ context });
    assert.equal(trial, null);
    assert.equal(calls.length, 0);
  }
  assert.equal(setup({ requestHeaders: { "X-VERA-Authoring": "1" } }).trial, null);
  const { writer, calls } = setup();
  for (const result of await Promise.all([writer.edit("a", "", "x"), writer.action(command, "move"), writer.structural("a", { kind: "split" }), writer.visual("a", {}, "visual"), writer.undo(), writer.redo()])) assert.equal(result.ok, false);
  assert.equal(calls.length, 0);
});

test("failed first CAS refusal preserves preview; an unknown outcome never releases the lease on retry refusal", async () => {
  for (const unknown of [false, true]) {
    let putCount = 0;
    const { trial, writer, calls } = setup({ intercept(c, fallback) {
      if (c.method === "PUT") {
        putCount++;
        if (unknown && putCount === 1) throw Error("network");
        return response({ error: "revision_conflict" }, 409);
      }
      return fallback();
    } });
    await trial.move(command);
    assert.equal((await trial.accept()).ok, false);
    if (unknown) assert.equal((await trial.accept()).ok, false);
    assert.equal(trial.read().uncertain, unknown);
    assert.equal(trial.read().stale, !unknown);
    assert.deepEqual(trial.read().document, moved);
    assert.equal(writer.read().revision, 7);
    assert.equal((await trial.discard()).ok, false);
    assert.equal(trial.abandon(), !unknown);
    if (unknown) {
      assert.deepEqual(calls.filter(c => c.method === "PUT").map(c => c.body.clientMutationId), ["mutation-1", "mutation-1"]);
      trial.dispose();
      assert.equal(writer.read().writable, false);
    }
  }
});

test("a writer with a queued normal action cannot be leased, and release cannot unlock another owner", async () => {
  const w = createScriptWriter({ projectId, head, headers, request: async () => response({ ok: false }) });
  const action = w.action(command, "move");
  assert.equal(w.acquireSorting(head), null);
  await action;
  await w.settled();
  const first = w.acquireSorting(head);
  assert.ok(first);
  assert.equal(w.acquireSorting(head), null);
  first.release();
  const second = w.acquireSorting(head);
  assert.ok(second);
  first.release();
  assert.equal(second.current(), true);
  assert.equal(w.read().writable, false);
  second.release();
  assert.equal(w.read().writable, true);
});

test("preview refuses foreign block identities and invalid moved-row marks/depth", async () => {
  for (const patch of [
    { document: { ...moved, activeDraft: { ...moved.activeDraft, blocks: [{ id: "foreign", type: "narration" }, { id: "b", type: "narration" }] } } },
    { movedRowIds: ["foreign"] }, { movedRowIds: ["a", "a"] }, { undoDepth: 2 },
  ]) {
    const { trial } = setup({ intercept(c, fallback) {
      if (c.body?.action === "preview") return response({ ok: true, document: moved, movedRowIds: ["a"], undoDepth: 1, ...patch });
      return fallback();
    } });
    assert.equal((await trial.move(command)).ok, false);
    assert.deepEqual(trial.read().document, baseline);
    assert.equal(trial.read().pending, false);
  }
});

test("the acceptance and discard response must describe the replayed document, not just an OK flag", async () => {
  for (const patch of [{ changed: false, document: baseline }, { changed: true, document: { ...moved, rowEditRevision: 99 } },
    { changed: true, document: { ...moved, activeDraft: { ...moved.activeDraft, supportingItems: [{ id: "unexpected" }] } } }]) {
    const { trial, calls, writer } = setup({ intercept(c, fallback) {
      if (c.body?.action === "accept") return response({ ok: true, ...patch });
      return fallback();
    } });
    await trial.move(command);
    assert.equal((await trial.accept()).ok, false);
    assert.deepEqual(trial.read().document, moved);
    assert.equal(writer.read().revision, 7);
    assert.equal(calls.some(c => c.method === "PUT"), false);
  }
  const { trial } = setup({ intercept(c, fallback) {
    if (c.body?.action === "discard") return response({ ok: true, changed: false, document: moved });
    return fallback();
  } });
  await trial.move(command);
  assert.equal((await trial.discard()).ok, false);
  assert.equal(trial.read().pending, true);
});

test("missing success flags, false change flags and zero-depth replies cannot advance the trial", async () => {
  for (const patch of [{ ok: undefined }, { ok: false }]) {
    const { trial } = setup({ intercept(c, fallback) {
      if (c.body?.action === "preview") return response({ document: moved, movedRowIds: ["a"], undoDepth: 1, ...patch });
      return fallback();
    } });
    assert.equal((await trial.move(command)).ok, false);
    assert.deepEqual(trial.read().document, baseline);
  }
  const { trial: undoTrial } = setup({ intercept(c, fallback) {
    if (c.body?.action === "preview" && !c.body.operations.length)
      return response({ ok: true, document: moved, movedRowIds: [], undoDepth: 0 });
    return fallback();
  } });
  await undoTrial.move(command);
  assert.equal((await undoTrial.undo()).ok, false);
  assert.equal(undoTrial.read().undoDepth, 1);
  const { trial: discardTrial } = setup({ intercept(c, fallback) {
    if (c.body?.action === "discard") return response({ ok: true, changed: true, document: baseline });
    return fallback();
  } });
  await discardTrial.move(command);
  assert.equal((await discardTrial.discard()).ok, false);
  assert.equal(discardTrial.read().pending, true);
  const { trial: acceptTrial, calls } = setup({ intercept(c, fallback) {
    if (c.body?.action === "accept") return response({ ok: true, changed: true, document: { ...baseline, rowEditRevision: 5 } });
    return fallback();
  } });
  assert.equal((await acceptTrial.accept()).ok, false, "cannot claim a content-identical save changed the draft");
  assert.equal(calls.some(c => c.method === "PUT"), false);
});

test("a writer on a different content basis cannot be leased even with identical revision and digest", () => {
  const writer = createScriptWriter({ projectId, head: { ...head, document: moved }, headers });
  assert.equal(createSortingTrial({ projectId, head, context: { role: "producer", mode: "local" }, headers, writer }), null);
  assert.equal(writer.read().writable, true);
});

test("the caller cannot mutate pinned operations or the returned provisional snapshot", async () => {
  const { trial, calls } = setup();
  const input = globalThis.structuredClone(command);
  await trial.move(input);
  input.rowIds.push("b");
  const state = trial.read();
  state.document.activeDraft.blocks.reverse();
  state.movedRowIds.push("b");
  assert.deepEqual(trial.read().document, moved);
  assert.deepEqual(trial.read().movedRowIds, ["a"]);
  await trial.accept();
  assert.deepEqual(calls[1].body.operations, [{ kind: "command", command }]);
});

test("a late PUT response cannot publish a disposed acceptance or unlock the writer", async () => {
  let release, reached;
  const started = new Promise(resolve => { reached = resolve; });
  const { trial, writer, calls } = setup({ intercept(c, fallback) {
    if (c.method === "PUT") return new Promise(resolve => { release = () => resolve(fallback()); reached(); });
    return fallback();
  } });
  await trial.move(command);
  const accepting = trial.accept();
  await started;
  trial.dispose();
  release();
  assert.equal((await accepting).ok, false);
  assert.equal(writer.read().revision, 7);
  assert.equal(writer.read().writable, false);
  assert.equal(calls.some(c => c.method === "GET"), false);
});

test("held Extra does not write; stage/cancel/discard replay, Accept alone publishes", async () => {
  const { captureExtraSource } = await import("../../packages/project-service-host/browser/next/z68-extras-model.js");
  const row = { id: "extra", type: "narration", text: "Saved words" };
  const doc = { ...baseline, stash: [{ id: "bundle", rows: [row], supportingItems: [],
    originalGap: { sectionId: null, afterRowId: "a", beforeRowId: "b" } }],
    stashOutline: [{ rowId: "extra", kind: "row", sectionId: null, parentRowId: null }] };
  const restored = { ...doc, rowEditRevision: 5, stash: [], stashOutline: [],
    activeDraft: { ...doc.activeDraft, blocks: [doc.activeDraft.blocks[0], row, doc.activeDraft.blocks[1]] } };
  const calls = [];
  const pinned = { ...head, document: doc };
  let saved = pinned;
  const request = async (path, init) => {
    const body = init.body && JSON.parse(init.body);
    calls.push({ method: init.method, body });
    if (init.method === "PUT") {
      saved = { ...head, revision: 8, digest: nextDigest, document: body.document };
      return response({ projectId, revision: 8, digest: nextDigest, clientMutationId: body.clientMutationId });
    }
    if (init.method === "GET") return response(saved);
    const placed = body.action !== "discard" && body.operations.length > 0;
    return response({ ok: true, document: placed ? restored : doc, movedRowIds: placed ? ["extra"] : [],
      undoDepth: placed ? 1 : 0, changed: placed });
  };
  const writer = createScriptWriter({ projectId, head: structuredClone(pinned), headers, request });
  const trial = createSortingTrial({ projectId, head: pinned, context: { role: "producer", mode: "local" },
    headers, writer, request, newId: () => "fresh" });
  const source = captureExtraSource(doc, row.id);
  const choice = { gap: doc.stash[0].originalGap, draftSnapshot: JSON.stringify(doc.activeDraft) };
  assert.ok(trial.holdExtra(source));
  assert.equal(trial.read().pending, true);
  assert.equal(calls.length, 0);
  assert.equal((await trial.stageExtra(row.id, { ...choice, draftSnapshot: "stale" })).ok, false);
  assert.equal(calls.length, 0);
  assert.equal((await trial.stageExtra(row.id, choice)).ok, true);
  assert.deepEqual(trial.read().placed, [row.id]);
  assert.deepEqual(writer.read().document, doc);
  assert.equal((await trial.cancelExtra(row.id)).ok, true);
  assert.deepEqual(trial.read().document, doc);
  assert.ok(trial.holdExtra(source));
  assert.equal((await trial.discard()).ok, true);
  assert.deepEqual(trial.read().held, []);
  assert.ok(trial.holdExtra(source));
  assert.equal((await trial.stageExtra(row.id, choice)).ok, true);
  assert.equal(calls.filter(call => call.method === "PUT").length, 0);
  assert.equal((await trial.accept()).ok, true);
  assert.equal(calls.filter(call => call.method === "PUT").length, 1);
  assert.deepEqual(writer.read().document, restored);
});


function outgoingPreview(command, source = baseline) {
  const selected = new Set(command.rowIds);
  source = structuredClone(source);
  const rows = source.activeDraft.blocks.filter(row => selected.has(row.id));
  return { ...source, rowEditRevision: 5,
    activeDraft: { blocks: source.activeDraft.blocks.filter(row => !selected.has(row.id)), supportingItems: [] },
    stash: [{ id: command.bundleId, rows, supportingItems: source.activeDraft.supportingItems,
      originalGap: { sectionId: null, afterRowId: null, beforeRowId: null } }],
    stashOutline: rows.map(row => ({ rowId: row.id, kind: "row", sectionId: null, parentRowId: null })) };
}

test("two outgoing rows appear only after verified private replay; Undo and Discard clear provenance", async () => {
  const { trial, writer, calls } = setup({ intercept(c, fallback) {
    const op = c.body?.operations?.[0]?.command;
    if (op?.kind === "stash_rows" && c.body.action !== "discard") {
      return response({ ok: true, document: outgoingPreview(op), movedRowIds: ["a", "b"], undoDepth: 1, changed: true });
    }
    return fallback();
  } });
  for (const ids of [[], ["b", "a"], ["a", "a"], ["a", "missing"]]) {
    assert.equal((await trial.stageStash(ids)).ok, false);
  }
  assert.equal(calls.length, 0);
  assert.equal((await trial.move({ kind: "stash_rows", rowIds: ["a", "b"] })).ok, false);
  const ids = ["a", "b"];
  assert.equal((await trial.stageStash(ids)).ok, true);
  ids.reverse();
  assert.deepEqual(calls[0].body.operations, [{ kind: "command", command: {
    kind: "stash_rows", rowIds: ["a", "b"], bundleId: "mutation-1",
    destination: { sectionId: null, parentRowId: null, afterRowId: null, beforeRowId: null },
  } }]);
  const snapshot = trial.read();
  assert.deepEqual(snapshot.pendingOut, [{ bundleId: "mutation-1", sectionId: null, rowIds: ["a", "b"], before: [], after: [] }]);
  assert.deepEqual(snapshot.movedRowIds, ["a", "b"]);
  assert.deepEqual(snapshot.document.activeDraft.blocks, []);
  assert.deepEqual(snapshot.document.stash[0].rows, baseline.activeDraft.blocks);
  snapshot.pendingOut[0].rowIds.reverse();
  assert.deepEqual(trial.read().pendingOut[0].rowIds, ["a", "b"]);
  assert.equal(trial.holdExtra({ id: "a" }), false);
  assert.equal((await trial.undo()).ok, true);
  assert.deepEqual(trial.read().pendingOut, []);
  assert.equal((await trial.stageStash(["a", "b"])).ok, true);
  assert.equal((await trial.discard()).ok, true);
  assert.deepEqual(trial.read().pendingOut, []);
  assert.deepEqual(writer.read().document, baseline);
  assert.equal(writer.read().revision, 7);
  assert.ok(calls.every(call => call.method === "POST"));
});

test("outgoing acceptance alone publishes the verified bundle in one write", async () => {
  const { trial, writer, calls } = setup({ intercept(c, fallback) {
    const op = c.body?.operations?.[0]?.command;
    return op?.kind === "stash_rows" ? response({ ok: true, document: outgoingPreview(op),
      movedRowIds: ["a", "b"], undoDepth: 1, changed: true }) : fallback();
  } });
  assert.equal((await trial.stageStash(["a", "b"])).ok, true);
  assert.equal(calls.filter(call => call.method === "PUT").length, 0);
  assert.equal((await trial.accept()).ok, true);
  assert.deepEqual(trial.read().pendingOut, []);
  assert.deepEqual(calls.map(call => call.method), ["POST", "POST", "PUT", "GET"]);
  assert.deepEqual(writer.read().document.stash[0].rows, baseline.activeDraft.blocks);
});

test("corrupt outgoing replies never expose pending items or write", async () => {
  const corruptions = [
    result => { result.document.stash[0].rows.reverse(); },
    result => { result.document.stash[0].rows[1].id = "foreign"; },
    result => { result.document.stash[0].rows[1].id = "a"; },
    result => { result.document.stash[0].rows[1].type = "section"; },
    result => { result.document.stash[0].rows[1].type = "direction"; },
    result => { result.document.stash[0].id = "wrong-bundle"; },
    result => { result.document.stash.push(structuredClone(result.document.stash[0])); },
    result => { result.document.activeDraft.blocks.push({ id: "a", type: "narration" }); },
    result => { result.document.stashOutline[0].sectionId = "wrong"; },
    result => { result.document.stashOutline.push(structuredClone(result.document.stashOutline[0])); },
    result => { result.document.stash[0].originalGap.beforeRowId = "wrong"; },
    result => { result.movedRowIds = ["a"]; },
    result => { result.movedRowIds = ["a", "b", "foreign"]; },
    result => { result.movedRowIds = ["a", "a", "b"]; },
    result => { result.undoDepth = 0; },
  ];
  for (const corrupt of corruptions) {
    const { trial, writer, calls } = setup({ intercept(c, fallback) {
      if (c.body?.action !== "preview") return fallback();
      const result = { ok: true, document: outgoingPreview(c.body.operations[0].command), movedRowIds: ["a", "b"], undoDepth: 1 };
      corrupt(result);
      return response(result);
    } });
    assert.equal((await trial.stageStash(["a", "b"])).ok, false, corrupt.toString());
    assert.deepEqual(trial.read().pendingOut, []);
    assert.deepEqual(trial.read().document, baseline);
    assert.equal(trial.read().pending, false);
    assert.equal(writer.read().revision, 7);
    assert.ok(calls.every(call => call.method === "POST"));
  }
});
