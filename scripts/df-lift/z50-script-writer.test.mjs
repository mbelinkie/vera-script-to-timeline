import assert from "node:assert/strict";
import { test } from "node:test";
import { createScriptWriter, textEdit, undoTitle } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { captureNarratedCard, captureWordlessCard, captureMoveRow, captureLibraryCard, captureWordDrop } from "../../packages/project-service-host/browser/next/z53-card-drag-model.js";

const projectId = "11111111-2222-4333-8444-555555555555";
const row = (id, text) => ({ id, type: "narration", state: "active", text });
const doc = (...rows) => ({ projectId, activeDraft: { blocks: rows } });

// A fake Authoring host: /authoring/command splices the row text exactly as
// edit_narration_text does for plain words; PUT /document stores and counts.
function host({ failSave = 0, conflict = false, refuse = false } = {}) {
  const calls = [];
  let revision = 4;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, method: init.method, body, headers: init.headers });
    if (path === "/authoring/command") {
      if (refuse) return { ok: false, json: async () => ({ ok: false, diagnostics: [{ message: "Refused." }] }) };
      const { document, command } = body;
      const blocks = document.activeDraft.blocks.map(item => item.id !== command.rowId ? item : {
        ...item, text: item.text.slice(0, command.startOffset) + command.insertedText + item.text.slice(command.endOffset),
      });
      return { ok: true, json: async () => ({ ok: true, document: { ...document, activeDraft: { blocks } } }) };
    }
    if (conflict) return { ok: false, status: 409, json: async () => ({ error: "revision_conflict" }) };
    if (failSave-- > 0) return { ok: false, status: 503, json: async () => ({}) };
    revision += 1;
    return { ok: true, status: 200, json: async () => ({ revision, digest: "sha256:" + String(revision).repeat(64).slice(0, 64) }) };
  };
  return { calls, request };
}

function writer(options = {}, document = doc(row("r1", "The harbor light"), row("r2", "is green."))) {
  const fake = host(options);
  let clock = 1000;
  const changes = [];
  const w = createScriptWriter({
    projectId, head: { document, revision: 4, digest: "sha256:" + "0".repeat(64) },
    headers: { "X-VERA-Authoring": "1", "X-VERA-Session": "a".repeat(64) },
    request: fake.request, now: () => clock, newId: (() => { let n = 0; return () => "id-" + ++n; })(),
    onChange: state => changes.push(state),
  });
  return { w, fake, changes, tick: ms => { clock += ms; } };
}

test("textEdit diffs whole UTF-16 scalars between the saved and typed text", () => {
  assert.deepEqual(textEdit("The light", "The red light"), { startOffset: 4, endOffset: 4, insertedText: "red " });
  assert.deepEqual(textEdit("abc", "ac"), { startOffset: 1, endOffset: 2, insertedText: "" });
  assert.deepEqual(textEdit("a😀", "a😃"), { startOffset: 1, endOffset: 3, insertedText: "😃" });
  assert.equal(textEdit("same", "same"), null);
});

test("an edit runs through /authoring/command, then the save queue PUTs the next revision", async () => {
  const { w, fake } = writer();
  const result = await w.edit("r1", "The harbor light", "The harbor lights");
  assert.equal(result.ok, true);
  assert.equal(result.row.text, "The harbor lights");
  await w.settled();
  const [command, save] = fake.calls;
  assert.equal(command.path, "/authoring/command");
  assert.deepEqual(command.body.command, { kind: "edit_narration_text", rowId: "r1", startOffset: 16, endOffset: 16, insertedText: "s", editId: "id-1" });
  assert.equal(command.headers["X-VERA-Session"], "a".repeat(64));
  assert.equal(save.path, `/authoring/projects/${projectId}/document`);
  assert.equal(save.method, "PUT");
  assert.equal(save.body.expectedRevision, 4);
  assert.equal(save.body.document.activeDraft.blocks[0].text, "The harbor lights");
  assert.equal(w.read().revision, 5);
  assert.equal(w.read().save, "saved");
});

test("consecutive typing in one row is one Undo step; a pause, another row or a delete starts a new one", async () => {
  const { w, tick } = writer();
  await w.edit("r1", "The harbor light", "The harbor lightx", { typing: true });
  tick(300);
  await w.edit("r1", "The harbor lightx", "The harbor lightxy", { typing: true });
  assert.equal(w.read().undo.length, 1);
  assert.equal(undoTitle(w.read()), "Undo Edit narration (Cmd/Ctrl+Z)");
  tick(1500);
  await w.edit("r1", "The harbor lightxy", "The harbor lightxyz", { typing: true });
  assert.equal(w.read().undo.length, 2);
  tick(100);
  await w.edit("r2", "is green.", "is green!", { typing: true });
  assert.equal(w.read().undo.length, 3);
  tick(100);
  await w.edit("r2", "is green!", "is green", { typing: true });
  assert.equal(w.read().undo.length, 4);
});

test("Undo restores the exact earlier document, saves it, and returns where the edit was", async () => {
  const { w, fake } = writer();
  const before = w.read().document;
  await w.edit("r1", "The harbor light", "The harbor lights", { typing: true });
  await w.settled();
  const undone = await w.undo();
  assert.equal(undone.ok, true);
  assert.deepEqual(undone.focus, { rowId: "r1", offset: 16 });
  assert.deepEqual(w.read().document, before);
  await w.settled();
  const saves = fake.calls.filter(call => call.method === "PUT");
  assert.equal(saves.length, 2);
  assert.deepEqual(saves[1].body.document, before);
  assert.equal(saves[1].body.expectedRevision, 5);
  assert.equal(undoTitle(w.read()), "Nothing to undo in this session");
  assert.equal((await w.undo()).ok, false);
});

test("Undo is a typing boundary: the next keystroke starts a new step", async () => {
  const { w } = writer();
  await w.edit("r1", "The harbor light", "The harbor lightx", { typing: true });
  await w.edit("r1", "The harbor lightx", "The harbor lightxy", { typing: true });
  await w.undo();
  await w.edit("r1", "The harbor light", "The harbor lightq", { typing: true });
  assert.equal(w.read().undo.length, 1);
});

test("a failed save keeps the text, says so, and retries on the next change", async () => {
  const { w, fake } = writer({ failSave: 1 });
  await w.edit("r1", "The harbor light", "The harbor lights");
  await w.settled();
  assert.equal(w.read().save, "failed");
  assert.match(w.read().message, /Couldn’t save the script\. Your unsaved changes are still here\./u);
  assert.equal(w.read().document.activeDraft.blocks[0].text, "The harbor lights");
  await w.retry();
  assert.equal(w.read().save, "saved");
  assert.equal(fake.calls.filter(call => call.method === "PUT").length, 2);
});

test("a conflict stops all further writes and Undo", async () => {
  const { w, fake } = writer({ conflict: true });
  await w.edit("r1", "The harbor light", "The harbor lights");
  await w.settled();
  assert.equal(w.read().save, "conflict");
  assert.equal((await w.edit("r1", "The harbor lights", "The harbor light")).ok, false);
  assert.equal((await w.undo()).ok, false);
  assert.equal(fake.calls.filter(call => call.path === "/authoring/command").length, 1);
});

test("a refused edit changes nothing and reports the refusal", async () => {
  const { w, fake } = writer({ refuse: true });
  const result = await w.edit("r1", "The harbor light", "The harbor lights");
  assert.equal(result.ok, false);
  assert.equal(result.message, "Refused.");
  assert.equal(w.read().undo.length, 0);
  assert.equal(fake.calls.some(call => call.method === "PUT"), false);
});

test("an edit whose basis no longer matches the saved row is refused before any request", async () => {
  const { w, fake } = writer();
  const result = await w.edit("r1", "Something else", "Something elses");
  assert.equal(result.ok, false);
  assert.equal(fake.calls.length, 0);
});

test("a paragraph break is its own Undo step with r36's label", async () => {
  const { w } = writer();
  await w.edit("r1", "The harbor light", "The harbor\n light", { typing: true });
  assert.equal(undoTitle(w.read()), "Undo Paragraph break (Cmd/Ctrl+Z)");
  await w.edit("r1", "The harbor\n light", "The harbor light", { typing: true });
  assert.equal(undoTitle(w.read()), "Undo Remove paragraph break (Cmd/Ctrl+Z)");
  assert.equal(w.read().undo.length, 2);
});

test("plain-direction and inactive rows are refused before any request", async () => {
  const { w, fake } = writer({}, doc({ ...row("r1", "[beat]"), plainDirection: true }, { ...row("r2", "is green."), state: "excluded" }));
  assert.equal((await w.edit("r1", "[beat]", "[beats]")).ok, false);
  assert.equal((await w.edit("r2", "is green.", "is green!")).ok, false);
  assert.equal(fake.calls.length, 0);
});

// DF-53: fake only transport/model response; real snapshots, queue, revisions,
// history and save machinery run exactly as on /next/.
const dragId = n => "aaaaaaaa-bbbb-4ccc-8ddd-" + String(n).padStart(12, "0");
const dragPicture = n => ({ kind: "visual", payloadId: dragId(n), pictureKind: "footage",
  source: { kind: "test", name: "real picture" }, selectedSourceRange: { startFrame: 12, endFrame: 45 } });
const dragRow = n => ({ id: dragId(n), type: "narration", state: "active", version: 4, text: "alpha alpha",
  tokens: [{ id: dragId(n + 10), startOffset: 0, endOffset: 5 }, { id: dragId(n + 20), startOffset: 6, endOffset: 11 }],
  primaryVisualSequence: { id: dragId(n + 30), version: 7, slots: [] } });
function dragFixture() {
  const a = dragRow(1), b = dragRow(2);
  a.primaryVisualSequence.slots.push({ id: dragId(40), kind: "content", version: 3, payload: dragPicture(41) });
  const wordless = { id: dragId(3), type: "visual_only", version: 8, payload: dragPicture(42),
    additionalVisuals: [{ payload: dragPicture(43) }] };
  const document = { ...doc(a, b, wordless), id: dragId(90), rowEditRevision: 13 };
  const item = { projectId: dragId(80), clipId: dragId(81), clipVersion: 6 };
  let catalog = { status: "available", projectId: item.projectId, cards: [item] };
  const move = { kind: "move", source: captureNarratedCard(document, a.id, dragId(40), dragId(41)), target: captureMoveRow(document, b.id) };
  const reorder = { kind: "move", source: captureWordlessCard(document, wordless.id, dragId(43)),
    target: captureMoveRow(document, wordless.id), beforePayloadId: dragId(42) };
  const copy = { kind: "library-selected", source: captureLibraryCard(document, catalog, item),
    target: captureWordDrop(document, { kind: "selected_words", rowId: b.id, expectedRowVersion: 4,
      expectedSequenceVersion: 7, startTokenId: dragId(22), endTokenId: dragId(22) }) };
  const unattached = { ...copy, kind: "library-unattached", target: captureMoveRow(document, b.id) };
  return { document, a, b, wordless, item, move, reorder, copy, unattached, catalog: () => catalog, setCatalog: next => { catalog = next; } };
}
function dragWriter(f, transform, { saveResponse, onChange } = {}) {
  const calls = [];
  let revision = 4, n = 100;
  const w = createScriptWriter({ projectId, head: { document: f.document, revision, digest: "initial" },
    headers: { "X-VERA-Session": "a".repeat(64), "X-VERA-Authoring": "1" }, libraryCatalog: f.catalog,
    newId: () => dragId(++n), onChange,
    request: async (path, init) => {
      const body = JSON.parse(init.body);
      calls.push({ path, body, method: init.method, headers: init.headers });
      if (init.method === "PUT") return saveResponse ? saveResponse(body) : {
        ok: true, json: async () => ({ revision: ++revision, digest: "saved-" + revision }) };
      const result = await transform(body, path);
      return { ok: result.ok, status: result.status ?? 200, json: async () => result };
    },
  });
  return { w, calls };
}
const success = document => ({ ok: true, document });
function movedDocument(body) {
  const next = structuredClone(body.document);
  const [a, b] = next.activeDraft.blocks;
  const slot = a.primaryVisualSequence.slots.pop();
  b.unattachedVisuals = [{ slotId: slot.id, version: 1, payload: slot.payload }];
  a.version++; b.version++; a.primaryVisualSequence.version++; b.primaryVisualSequence.version++;
  return next;
}
test("DF-53 queued narrated move uses the captured sequence, saves once, and exact Undo/Redo", async () => {
  const f = dragFixture();
  const { w, calls } = dragWriter(f, body => success(movedDocument(body)));
  assert.equal((await w.drag(f.move)).ok, true);
  await w.settled();
  assert.deepEqual(calls[0].body, { document: f.document, expectedSequenceVersion: 7,
    command: { kind: "move_visual_to_row", blockId: f.a.id, slotId: dragId(40), destinationBlockId: f.b.id } });
  const moved = w.read().document;
  assert.deepEqual(moved.activeDraft.blocks[1].unattachedVisuals[0].payload, f.a.primaryVisualSequence.slots[0].payload);
  assert.deepEqual(w.read().undo, [{ label: "Move card" }]);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].body.expectedRevision, 4);
  await w.undo(); await w.settled();
  assert.deepEqual(w.read().document, f.document);
  await w.redo(); await w.settled();
  assert.deepEqual(w.read().document, moved);
  assert.deepEqual(calls.filter(c => c.method === "PUT").map(c => c.body.expectedRevision), [4, 5, 6]);
  assert.deepEqual(calls.filter(c => c.method === "PUT").map(c => c.body.document), [moved, f.document, moved]);
});
test("DF-53 wordless reorder sends row-edit revision, never storage revision", async () => {
  const f = dragFixture();
  const { w, calls } = dragWriter(f, body => {
    const next = structuredClone(body.document), row = next.activeDraft.blocks[2];
    [row.payload, row.additionalVisuals[0].payload] = [row.additionalVisuals[0].payload, row.payload];
    row.version++; next.rowEditRevision++;
    return success(next);
  });
  assert.equal((await w.drag(f.reorder)).ok, true);
  await w.settled();
  assert.deepEqual(calls[0].body, { document: f.document, expectedRowEditRevision: 13,
    command: { kind: "reorder_visual_only", rowId: f.wordless.id, payloadIds: [dragId(43), dragId(42)] } });
  assert.equal(calls.length, 2);
  assert.deepEqual(w.read().undo, [{ label: "Reorder cards" }]);
  assert.equal((await w.drag(f.reorder)).ok, false);
  assert.equal(calls.length, 2);
});
test("DF-53 cancellation, no-op, stale source/destination and unavailable catalog make no request", async () => {
  const f = dragFixture();
  const { w, calls } = dragWriter(f, () => assert.fail("unexpected host call"));
  for (const intent of [null, { ...f.reorder, beforePayloadId: null }, { ...f.move, source: { ...f.move.source, slotVersion: 2 } },
    { ...f.move, target: { ...f.move.target, rowVersion: 3 } },
    { ...f.copy, target: { ...f.copy.target, range: { ...f.copy.target.range, endTokenId: dragId(12) } } }]) {
    assert.equal((await w.drag(intent)).ok, false);
  }
  f.setCatalog({ ...f.catalog(), status: "unavailable" });
  assert.equal((await w.drag(f.copy)).ok, false);
  assert.equal(calls.length, 0);
  assert.deepEqual(w.read().document, f.document);
  assert.deepEqual(w.read().undo, []);
  assert.equal(w.read().revision, 4);
});
test("DF-53 revalidates a drop after a queued edit advances its destination", async () => {
  const f = dragFixture();
  const { w, calls } = dragWriter(f, body => {
    const next = structuredClone(body.document), b = next.activeDraft.blocks[1];
    b.version++; b.text += "!";
    return success(next);
  });
  const edit = w.edit(f.b.id, f.b.text, f.b.text + "!");
  const drop = w.drag(f.move);
  assert.equal((await edit).ok, true);
  assert.equal((await drop).ok, false);
  await w.settled();
  assert.equal(calls.length, 2); // typing only
  assert.equal(w.read().undo.length, 1);
});
test("DF-53 selected and waiting Library copies send only exact authorized identity, one save and independent history", async () => {
  for (const kind of ["copy", "unattached"]) {
    const f = dragFixture();
    const { w, calls } = dragWriter(f, (body, path) => {
      assert.equal(path, "/authoring/research-insert");
      const next = structuredClone(body.document), b = next.activeDraft.blocks[1];
      b.unattachedVisuals = [{ slotId: dragId(120), payload: { ...dragPicture(121),
        researchClip: { researchProjectId: body.researchProjectId, clipId: body.clipId, clipVersion: body.clipVersion } } }];
      b.version++; next.rowEditRevision++;
      return success(next);
    });
    assert.equal((await w.drag(f[kind])).ok, true);
    await w.settled();
    const placement = { kind: kind === "copy" ? "selected_words" : "unattached", rowId: f.b.id,
      expectedRowVersion: 4, expectedSequenceVersion: 7,
      ...(kind === "copy" ? { startTokenId: dragId(22), endTokenId: dragId(22) } : {}) };
    assert.deepEqual(calls[0].body, { timelineProjectId: projectId, document: f.document, expectedDocumentRevision: 13,
      researchProjectId: f.item.projectId, clipId: f.item.clipId, clipVersion: 6, placement });
    assert.equal(calls[0].headers["X-VERA-Session"], "a".repeat(64));
    assert.equal(calls.length, 2);
    const inserted = w.read().document;
    assert.deepEqual(w.read().undo, [{ label: "Add footage" }]);
    assert.deepEqual(f.catalog().cards, [f.item]);
    await w.undo(); await w.settled();
    assert.deepEqual(w.read().document, f.document);
    await w.redo(); await w.settled();
    assert.deepEqual(w.read().document, inserted);
    assert.equal(calls.filter(c => c.method === "POST").length, 1);
  }
});
test("DF-53 denied, stale, unchanged and wrong-document host responses cannot save or add Undo", async () => {
  const f = dragFixture();
  for (const result of [{ ok: false, status: 403, error: "research_project_forbidden" },
    { ok: false, diagnostics: [{ message: "Stale clip" }] }, success(f.document),
    success({ ...f.document, id: dragId(999) }), success({ ...f.document, projectId: dragId(999) })]) {
    const { w, calls } = dragWriter(f, () => result);
    assert.equal((await w.drag(f.copy)).ok, false);
    assert.equal(calls.length, 1);
    assert.deepEqual(w.read().document, f.document);
    assert.equal(w.read().undo.length, 0);
    assert.ok(w.read().message);
  }
});
test("DF-53 previous pending PUT conflict stops the queued drop before POST", async () => {
  const f = dragFixture();
  let finishSave;
  const pending = new Promise(resolve => { finishSave = resolve; });
  const { w, calls } = dragWriter(f, body => success(movedDocument(body)), { saveResponse: () => pending });
  assert.equal((await w.drag(f.move)).ok, true);
  const drop = w.drag(f.reorder);
  finishSave({ ok: false, status: 409 });
  assert.equal((await drop).ok, false);
  assert.equal(w.read().save, "conflict");
  assert.equal(w.read().undo.length, 1);
  assert.equal((await w.undo()).ok, false);
  assert.equal((await w.drag(f.copy)).ok, false);
  assert.equal(calls.length, 2);
});
test("DF-53 wordless cross-row move uses fresh destination slot and exact target sequence", async () => {
  const f = dragFixture();
  const { w, calls } = dragWriter(f, body => {
    const next = structuredClone(body.document), [, target, source] = next.activeDraft.blocks;
    const moved = source.additionalVisuals.pop().payload;
    target.unattachedVisuals = [{ slotId: body.command.destinationSlotId, version: 1, payload: moved }];
    source.version++; target.version++; target.primaryVisualSequence.version++; next.rowEditRevision++;
    return success(next);
  });
  assert.equal((await w.drag({ ...f.reorder, target: captureMoveRow(f.document, f.b.id) })).ok, true);
  await w.settled();
  assert.deepEqual(calls[0].body, { document: f.document, expectedRowEditRevision: 13,
    command: { kind: "move_wordless_visual", sourceRowId: f.wordless.id, payloadId: dragId(43),
      destinationRowId: f.b.id, destinationSlotId: dragId(101), expectedDestinationSequenceVersion: 7 } });
  assert.equal(calls.length, 2);
  assert.deepEqual(w.read().document.activeDraft.blocks[1].unattachedVisuals[0].payload, dragPicture(43));
});
test("DF-53 catalog replaced while Research response is in flight refuses the result", async () => {
  const f = dragFixture();
  const { w, calls } = dragWriter(f, body => {
    f.setCatalog({ ...f.catalog(), cards: [{ ...f.item, clipVersion: 7 }] });
    return success({ ...body.document, rowEditRevision: 14 });
  });
  assert.equal((await w.drag(f.copy)).ok, false);
  assert.equal(calls.length, 1);
  assert.deepEqual(w.read().document, f.document);
  assert.deepEqual(w.read().undo, []);
});

test("DF-53 Attach revalidates the waiting occurrence and exact word selection in the queue", async () => {
  const f = dragFixture();
  f.b.unattachedVisuals = [{ slotId: dragId(60), version: 1, payload: dragPicture(61) }];
  const intent = { kind: "attach", source: captureNarratedCard(f.document, f.b.id, dragId(60), dragId(61)), target: f.copy.target };
  const { w, calls } = dragWriter(f, body => {
    const next = structuredClone(body.document);
    const b = next.activeDraft.blocks[1];
    const item = b.unattachedVisuals.pop();
    b.primaryVisualSequence.slots.push({ id: item.slotId, kind: "content", version: 2, payload: item.payload });
    b.version++; b.primaryVisualSequence.version++;
    return success(next);
  });
  assert.equal((await w.drag({ ...intent, source: f.move.source })).ok, false);
  assert.equal(calls.length, 0);
  assert.equal((await w.drag(intent)).ok, true);
  await w.settled();
  assert.deepEqual(calls[0].body.command, { kind: "attach_visual_to_words", blockId: f.b.id,
    slotId: dragId(60), startTokenId: dragId(22), endTokenId: dragId(22) });
  assert.equal(calls[0].body.expectedSequenceVersion, 7);
  assert.equal(calls.length, 2);
  assert.equal((await w.drag(intent)).ok, false);
  assert.equal(calls.length, 2);
  await w.undo(); await w.settled();
  assert.deepEqual(w.read().document, f.document);
});

const replaceLast = (rowId, text) => ({ kind: "edit_narration_text", rowId, startOffset: 0, endOffset: 100, insertedText: text });

test("queued Undo receipt never undoes a newer same-label action", async () => {
  const { w, fake } = writer();
  const a = await w.action(replaceLast("r1", "A"), "Same action", null);
  await w.settled();
  const bPending = w.action(replaceLast("r2", "B"), "Same action", null);
  const stalePending = w.undoAction(a.undoToken);
  const b = await bPending;
  assert.notEqual(a.undoToken, b.undoToken);
  assert.deepEqual(await stalePending, { ok: false });
  await w.settled();
  assert.deepEqual(w.read().document.activeDraft.blocks.map(x => x.text), ["A", "B"]);
  assert.equal(fake.calls.filter(x => x.method === "PUT").length, 2);
  assert.equal((await w.undoAction(b.undoToken)).ok, true);
  assert.deepEqual(await w.undoAction(b.undoToken), { ok: false });
  await w.settled();
  assert.deepEqual(w.read().document.activeDraft.blocks.map(x => x.text), ["A", "is green."]);
  assert.equal(fake.calls.filter(x => x.method === "PUT").length, 3);
  assert.equal(fake.calls.at(-1).body.document.activeDraft.blocks[1].text, "is green.");
});

test("history changes, conflict and writer replacement invalidate action receipts", async () => {
  const { w } = writer();
  const a = await w.action(replaceLast("r1", "A"), "Action", null);
  await w.edit("r1", "A", "Ax", { typing: true });
  const epoch = w.read().undoEpoch;
  await w.edit("r1", "Ax", "Axy", { typing: true });
  assert.notEqual(w.read().undoEpoch, epoch);
  assert.equal((await w.undoAction(a.undoToken)).ok, false);
  await w.undo();
  await w.redo();
  assert.equal((await w.undoAction(a.undoToken)).ok, false);
  const other = writer().w;
  await other.action(replaceLast("r1", "Other"), "Action", null);
  assert.equal((await other.undoAction(a.undoToken)).ok, false);
  const conflict = writer({ conflict: true });
  const c = await conflict.w.action(replaceLast("r1", "Conflict"), "Action", null);
  await conflict.w.settled();
  const calls = conflict.fake.calls.length;
  assert.equal(conflict.w.read().save, "conflict");
  assert.equal((await conflict.w.undoAction(c.undoToken)).ok, false);
  assert.equal(conflict.fake.calls.length, calls);
  assert.equal(conflict.w.read().document.activeDraft.blocks[0].text, "Conflict");
});
