/* global structuredClone, AbortController */
import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate, setTimeout, clearTimeout } from "node:timers";
import { createScriptWriter, textEdit, undoTitle } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { captureStillCredit, stillCreditFor } from "../../packages/project-service-host/browser/next/z32-still-credit.js";
import { captureNarratedCard, captureWordlessCard, captureMoveRow, captureLibraryCard, captureWordDrop, captureLibraryGap } from "../../packages/project-service-host/browser/next/z53-card-drag-model.js";
import { captureRowRange, rowActionFor, staleRangeMessage } from "../../packages/project-service-host/browser/next/z57-row-range.js";
import { captureSavedPlacement, captureStashGroupPlacement } from "../../packages/project-service-host/browser/stash-actions.js";
import { createEdits } from "../../packages/project-service-host/browser/next/z50-typing.js";
import { captureSelection, captureRowTransform, captureStashSelection } from "../../packages/project-service-host/browser/next/z51-selection-model.js";
import { captureGap } from "../../packages/project-service-host/browser/next/z20-gap-model.js";
import { subscribePresentation, paintPresentationControls } from "../../packages/project-service-host/browser/next/youtube-footage-entry.js";

const projectId = "11111111-2222-4333-8444-555555555555";
const row = (id, text) => ({ id, type: "narration", state: "active", text });
const doc = (...rows) => ({ projectId, activeDraft: { blocks: rows } });

test("#2519 credit rebases only across this writer's exact typing with unchanged occurrence", async () => {
  for (const scenario of ["typing", "non-typing", "changed payload", "changed placement", "wrong draft"]) {
    const slot = { id: "slot", kind: "content", version: 1, relation: { kind: "sequential" },
      payload: { kind: "visual", pictureKind: "image", payloadId: "still", researchStill: { credit: "Archive" } } };
    const mounted = { projectId, id: "document", activeDraft: { id: "draft", blocks: [
      { ...row("r1", "Before"), version: 1, primaryVisualSequence: { id: "sequence", version: 1, slots: [slot] } },
    ] } };
    const basis = captureStillCredit(mounted, "r1", "slot", "still");
    const fake = host();
    const w = createScriptWriter({ projectId, head: { document: mounted, revision: 4, digest: "initial" },
      headers: {}, newId: () => "mutation", request: async (path, init) => {
        if (path !== "/authoring/command") return fake.request(path, init);
        const body = JSON.parse(init.body);
        const next = structuredClone(body.document), nextRow = next.activeDraft.blocks[0];
        assert.equal(body.command.kind, "edit_narration_text");
        nextRow.text = "Before!";
        nextRow.version++;
        nextRow.primaryVisualSequence.version++;
        nextRow.primaryVisualSequence.slots[0].version++;
        if (scenario === "changed payload") nextRow.primaryVisualSequence.slots[0].payload.researchStill.title = "Different";
        if (scenario === "changed placement") {
          nextRow.unattachedVisuals = [{ slotId: "slot", version: 2, payload: slot.payload }];
          nextRow.primaryVisualSequence.slots = [];
        }
        if (scenario === "wrong draft") next.activeDraft.id = "other";
        return { ok: true, json: async () => ({ ok: true, document: next }) };
      } });
    assert.equal((await w.edit("r1", "Before", "Before!", { typing: scenario !== "non-typing" })).ok, true);
    await w.settled();
    const current = w.read().document;
    assert.equal(stillCreditFor(current, basis, true), null, scenario);
    const refreshed = await w.stillCreditBasis(mounted, basis, true);
    if (scenario === "typing") {
      assert.deepEqual(refreshed, captureStillCredit(current, "r1", "slot", "still"));
      assert.equal(refreshed.sequenceVersion, 2);
      assert.deepEqual(stillCreditFor(current, refreshed, true),
        { kind: "set_research_still_credit", blockId: "r1", slotId: "slot", payloadId: "still", show: true });
      assert.equal(await w.stillCreditBasis(mounted, { ...basis, slotVersion: 99 }, true), null);
    } else assert.equal(refreshed, null, scenario);
    assert.equal(fake.calls.length, 1, "basis capture must not write anything");
  }
});

// A fake Authoring host: /authoring/command splices the row text exactly as
// edit_narration_text does for plain words; PUT /document stores and counts.
function host({ failSave = 0, conflict = false, refuse = false, failureStatus = 503, convertCleared = false } = {}) {
  const calls = [];
  let revision = 4;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, method: init.method, body, headers: init.headers });
    if (path === "/authoring/command") {
      if (refuse) return { ok: false, json: async () => ({ ok: false, diagnostics: [{ message: "Refused." }] }) };
      const { document, command } = body;
      if (["delete_rows", "stash_group_rows"].includes(command.kind)) {
        const rows = document.activeDraft.blocks.filter(item => command.rowIds.includes(item.id));
        const blocks = document.activeDraft.blocks.filter(item => !command.rowIds.includes(item.id));
        return { ok: true, json: async () => ({ ok: true, document: { ...document,
          activeDraft: { ...document.activeDraft, blocks },
          ...(command.kind === "stash_group_rows" ? { stash: [...(document.stash ?? []), { id: command.bundleId, rows }],
            stashGroups: [{ id: command.groupId, rowIds: command.rowIds }] } : {}),
        } }) };
      }
      const blocks = document.activeDraft.blocks.map(item => {
        if (item.id !== command.rowId) return item;
        const before = item.text ?? "";
        const text = before.slice(0, command.startOffset) + command.insertedText + before.slice(command.endOffset);
        if (convertCleared && !text) return { id: item.id, type: "visual_only", clearedNarration: { id: "sequence" } };
        if (convertCleared && item.clearedNarration) return row(item.id, text);
        return { ...item, text };
      });
      return { ok: true, json: async () => ({ ok: true, document: { ...document, activeDraft: { blocks } } }) };
    }
    if (conflict) return { ok: false, status: 409, json: async () => ({ error: "revision_conflict" }) };
    if (failSave-- > 0) return { ok: false, status: failureStatus, json: async () => ({}) };
    revision += 1;
    return { ok: true, status: 200, json: async () => ({ revision, digest: "sha256:" + String(revision).repeat(64).slice(0, 64) }) };
  };
  return { calls, request };
}

function writer(options = {}, document = doc(row("r1", "The harbor light"), row("r2", "is green."))) {
  const fake = host(options);
  let clock = 1000;
  const changes = [];
  const timers = new Map();
  let timerId = 0;
  const scheduleRetry = fn => { timers.set(++timerId, fn); return timerId; };
  const cancelRetry = id => timers.delete(id);
  const fireRetry = () => { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(fn => fn()); };
  const w = createScriptWriter({
    projectId, head: { document, revision: 4, digest: "sha256:" + "0".repeat(64) },
    headers: { "X-VERA-Authoring": "1", "X-VERA-Session": "a".repeat(64) },
    request: fake.request, now: () => clock, newId: (() => { let n = 0; return () => "id-" + ++n; })(),
    onChange: state => changes.push(state), scheduleRetry, cancelRetry,
  });
  return { w, fake, changes, timers, fireRetry, tick: ms => { clock += ms; } };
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

test("saved status never appears between a completed PUT and a queued command", async () => {
  const fake = host();
  let release, started;
  const hold = new Promise(resolve => { release = resolve; });
  const secondStarted = new Promise(resolve => { started = resolve; });
  const changes = [];
  const w = createScriptWriter({ projectId,
    head: { document: doc(row("r1", "first")), revision: 4, digest: placementDigest(4) },
    headers: {}, newId: (() => { let n = 0; return () => "queued-" + ++n; })(),
    onChange: state => changes.push(state.save),
    request: async (path, init) => {
      if (path === "/authoring/command" && JSON.parse(init.body).command.insertedText === "y") {
        started();
        await hold;
      }
      return fake.request(path, init);
    },
  });
  const first = w.edit("r1", "first", "firstx");
  const second = w.edit("r1", "firstx", "firstxy");
  try {
    assert.equal(w.read().save, "saving", "queued input is already unsaved");
    await first;
    await secondStarted;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(w.read().revision, 5, "the first PUT has completed");
    assert.equal(w.read().save, "saving", "the second command is still outstanding");
    assert.ok(!changes.includes("saved"), "no false saved notification between commands");
  } finally {
    release();
    await Promise.allSettled([first, second]);
    await w.settled();
  }
  assert.equal(w.read().revision, 6);
  assert.equal(w.read().document.activeDraft.blocks[0].text, "firstxy");
  assert.equal(w.read().save, "saved");
  assert.equal(changes.at(-1), "saved");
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
  const { w, fake, timers, fireRetry } = writer({ conflict: true });
  await w.edit("r1", "The harbor light", "The harbor lights");
  await w.settled();
  assert.equal(w.read().save, "conflict");
  assert.equal((await w.edit("r1", "The harbor lights", "The harbor light")).ok, false);
  assert.equal((await w.undo()).ok, false);
  assert.equal((await w.redo()).ok, false);
  await w.retry();
  fireRetry();
  await w.settled();
  assert.equal(timers.size, 0);
  assert.equal(fake.calls.filter(call => call.method === "PUT").length, 1);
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
  tokens: [{ id: dragId(n + 10), value: "alpha", startOffset: 0, endOffset: 5 }, { id: dragId(n + 20), value: "alpha", startOffset: 6, endOffset: 11 }],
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
test("Library gap picker prepares once, saves once, and refuses an obsolete confirmation", async () => {
  const f = dragFixture(), destination = { sectionId: null, afterRowId: f.a.id, beforeRowId: f.b.id };
  const intent = { kind: "library-gap", source: f.copy.source, target: captureLibraryGap(f.document, destination) };
  let current = true;
  const { w, calls } = dragWriter(f, (body, path) => {
    assert.equal(path, "/authoring/research-insert");
    assert.deepEqual(body.placement, { kind: "gap", destination });
    const next = structuredClone(body.document);
    next.activeDraft.blocks.splice(1, 0, { id: dragId(130), type: "visual_only", payload: dragPicture(131),
      researchClip: { researchProjectId: f.item.projectId, clipId: f.item.clipId, clipVersion: f.item.clipVersion } });
    next.rowEditRevision++;
    return success(next);
  });
  current = false;
  assert.equal((await w.drag(intent, null, { current: () => current })).ok, false);
  assert.equal(calls.length, 0);
  current = true;
  const result = await w.drag(intent, null, { current: () => current });
  assert.equal(result.ok, true);
  assert.equal(result.use.placementId, dragId(130));
  assert.equal(calls.length, 2);
  assert.deepEqual(w.read().undo, [{ label: "Add footage" }]);
  assert.equal((await w.drag(intent)).ok, false); // the first insertion split the gap
  assert.equal(calls.length, 2);
  await w.undo(); await w.settled();
  assert.deepEqual(w.read().document, f.document);
});

test("DF-53 selected and waiting Library copies send only exact authorized identity, one save and independent history", async () => {
  for (const kind of ["copy", "unattached"]) {
    const f = dragFixture();
    const { w, calls } = dragWriter(f, (body, path) => {
      assert.equal(path, "/authoring/research-insert");
      const next = structuredClone(body.document), b = next.activeDraft.blocks[1];
      const payload = { ...dragPicture(121), researchClip: { researchProjectId: body.researchProjectId, clipId: body.clipId, clipVersion: body.clipVersion } };
      if (kind === "unattached") b.unattachedVisuals = [{ slotId: dragId(120), payload }];
      else b.primaryVisualSequence.slots = [
        { id: dragId(122), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval", payload: { kind: "on_camera" } },
        { id: dragId(120), kind: "content", relation: { kind: "sequential" }, boundaryBefore: { kind: "spoken_word", anchor: { blockId: b.id, tokenId: dragId(22), affinity: "before", quotedWord: "alpha" } }, playoutPolicy: "match_structural_interval", payload },
      ];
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
    if (kind === "unattached") {
      const waiting = inserted.activeDraft.blocks[1].unattachedVisuals;
      assert.deepEqual(waiting, [{ slotId: dragId(120), payload: { ...dragPicture(121),
        researchClip: { researchProjectId: f.item.projectId, clipId: f.item.clipId, clipVersion: 6 } } }]);
      assert.deepEqual(inserted.activeDraft.blocks[1].primaryVisualSequence, f.b.primaryVisualSequence);
      assert.equal(calls[1].method, "PUT");
      assert.equal(calls[1].body.expectedRevision, 4);
      assert.deepEqual(calls[1].body.document, inserted);
    }
    assert.deepEqual(w.read().undo, [{ label: "Add footage" }]);
    assert.deepEqual(f.catalog().cards, [f.item]);
    await w.undo(); await w.settled();
    assert.deepEqual(w.read().document, f.document);
    await w.redo(); await w.settled();
    assert.deepEqual(w.read().document, inserted);
    assert.equal(calls.filter(c => c.method === "POST").length, 1);
  }
});
test("DF-53 a single word without a committed selection cannot insert or save footage", async () => {
  const f = dragFixture();
  const { w, calls } = dragWriter(f, () => assert.fail("unexpected Research insert"));
  const target = { rowId: f.b.id, text: f.b.text, rowVersion: f.b.version,
    sequenceVersion: f.b.primaryVisualSequence.version, selected: false, selection: { start: 6, end: 11 } };
  assert.equal(captureWordDrop(f.document, target), null);
  assert.equal((await w.drag({ ...f.copy, target: captureWordDrop(f.document, target) })).ok, false);
  await w.settled();
  assert.deepEqual(calls, []);
  assert.deepEqual(w.read().document, f.document);
  assert.deepEqual(w.read().undo, []);
  assert.equal(w.read().revision, 4);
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

test("restore barrier refuses queued and dirty writers, freezes every mutation until verified reload", async () => {
  const document = { ...doc(row("r1", "The harbor light")), id: "doc" };
  const { w, fake } = writer({}, document);
  const basis = () => ({ projectId, documentId: document.id, revision: w.read().revision, digest: w.read().digest });
  const token = {};
  const queued = w.edit("r1", "The harbor light", "The harbor lights");
  assert.equal(w.beginRestore(basis(), token), false);
  await queued;
  await w.settled();
  assert.equal(w.beginRestore({ ...basis(), digest: "wrong" }, token), false);
  assert.equal(w.beginRestore(basis(), token), true);
  assert.equal(w.read().writable, false);
  assert.equal(w.read().restoreLocked, true);
  assert.equal(w.beginRestore(basis(), {}), false);
  const calls = fake.calls.length;
  for (const result of await Promise.all([
    w.edit("r1", "The harbor lights", "different"),
    w.structural("r1", {kind:"split",offset:2}),
    w.action({kind:"anything"}, "Action"), w.visual("r1", {}, "Visual"), w.undo(), w.redo(),
  ])) assert.equal(result.ok, false);
  await w.retry();
  assert.equal(fake.calls.length, calls);
  assert.equal(w.releaseRestore({}), false);
  assert.equal(w.beginRestore(basis(), token), true);
  assert.equal(w.completeRestore(token), true);
  assert.equal(w.read().restoreVerified, true);
  assert.equal(w.read().writable, false);
  assert.equal((await w.undo()).ok, false);
  assert.equal(fake.calls.length, calls);
});

test("restore refuses an unacknowledged failed save", async () => {
  const document = { ...doc(row("r1", "The harbor light")), id: "doc" };
  const { w } = writer({ failSave: 1 }, document);
  await w.edit("r1", "The harbor light", "The harbor lights");
  await w.settled();
  const state = w.read();
  assert.equal(state.save, "failed");
  assert.equal(w.beginRestore({ projectId, documentId: document.id, revision: state.revision, digest: state.digest }, {}), false);
});

test("restore admission refuses IME composition and unfinished redraw", async () => {
  const state = { document: {}, writable: true, undo: [], redo: [] };
  let admitted = 0, finishRedraw, startRedraw;
  const entered = new Promise(resolve => { startRedraw = resolve; });
  const edits = createEdits({ document: {}, status: {}, remount: () => {
    startRedraw();
    return new Promise(resolve => { finishRedraw = resolve; });
  } });
  edits.attach({ read: () => state, beginRestore: () => { admitted++; return true; },
    action: async () => ({ ok: true }), settled: async () => {} });
  edits.composition(true);
  assert.equal(edits.beginRestore({}, {}), false);
  assert.equal(admitted, 0);
  edits.composition(false);
  const action = edits.action({}, "redraw");
  await entered;
  assert.equal(edits.beginRestore({}, {}), false);
  assert.equal(admitted, 0);
  finishRedraw();
  await action;
  assert.equal(edits.beginRestore({}, {}), true);
  assert.equal(admitted, 1);
});

test("one scheduled retry retains the exact pending mutation and drains a newer edit in order", async () => {
  const { w, fake, changes, timers, fireRetry } = writer({ failSave: 2 });
  await w.edit("r1", "The harbor light", "The harbor lights");
  await w.settled();
  assert.equal(timers.size, 1);
  const first = fake.calls.filter(call => call.method === "PUT")[0].body;
  const from = changes.length;
  fireRetry();
  assert.equal(w.read().save, "failed", "scheduled replay keeps failure visible while in flight");
  await w.settled();
  assert.equal(w.read().save, "failed");
  assert.ok(changes.slice(from).every(state => state.save === "failed"));
  assert.equal(timers.size, 0, "no retry loop");
  const puts = () => fake.calls.filter(call => call.method === "PUT").map(call => call.body);
  assert.deepEqual(puts(), [first, first]);
  await w.edit("r2", "is green.", "is green!");
  await w.settled();
  assert.equal(w.read().save, "saved");
  assert.deepEqual(puts()[2], first);
  assert.equal(puts()[3].expectedRevision, 5);
  assert.notEqual(puts()[3].clientMutationId, first.clientMutationId);
  assert.equal(puts()[3].document.activeDraft.blocks[1].text, "is green!");
});

test("explicit retry cancels the timer and keeps mutation identity", async () => {
  const { w, fake, timers, fireRetry } = writer({ failSave: 1 });
  await w.edit("r1", "The harbor light", "The harbor lights");
  await w.settled();
  assert.equal(timers.size, 1);
  await w.retry();
  await w.settled();
  assert.equal(timers.size, 0);
  fireRetry();
  const puts = fake.calls.filter(call => call.method === "PUT");
  assert.equal(puts.length, 2);
  assert.deepEqual(puts[1].body, puts[0].body);
});

test("teardown cancels a scheduled retry", async () => {
  const { w, fake, timers, fireRetry } = writer({ failSave: 1 });
  await w.edit("r1", "The harbor light", "The harbor lights");
  await w.settled();
  assert.equal(timers.size, 1);
  w.dispose();
  assert.equal(timers.size, 0);
  fireRetry();
  await w.retry();
  assert.equal(fake.calls.filter(call => call.method === "PUT").length, 1);
});

test("permanent save rejection does not schedule a retry", async () => {
  const { w, fake, timers } = writer({ failSave: 1, failureStatus: 403 });
  await w.edit("r1", "The harbor light", "The harbor lights");
  await w.settled();
  assert.equal(w.read().save, "failed");
  assert.equal(timers.size, 0);
  assert.equal(fake.calls.filter(call => call.method === "PUT").length, 1);
});

// #2033: a host that will not take this script says so for good; a later edit may still be savable.
test("a refused script says so plainly, keeps every word, and gives way to the next edit", async () => {
  const { w, fake, timers } = writer({ failSave: 2, failureStatus: 400 });
  const puts = () => fake.calls.filter(call => call.method === "PUT").map(call => call.body);
  await w.edit("r1", "The harbor light", "The harbor lights");
  await w.settled();
  assert.equal(w.read().save, "failed");
  assert.match(w.read().message, /can’t save this script.*only on this page.*Copy anything/u);
  assert.equal(timers.size, 0);
  await w.retry();
  assert.equal(puts()[1].clientMutationId, puts()[0].clientMutationId, "the same script is the same save");
  assert.equal(w.read().document.activeDraft.blocks[0].text, "The harbor lights");
  await w.edit("r1", "The harbor lights", "The harbor lights up");
  await w.settled();
  assert.equal(w.read().save, "saved");
  assert.equal(w.read().message, "");
  assert.equal(puts().length, 3);
  assert.notEqual(puts()[2].clientMutationId, puts()[0].clientMutationId);
  assert.equal(puts()[2].document.activeDraft.blocks[0].text, "The harbor lights up");
});

test("cleared narration is restored only with its empty basis; exact undo retains the cleared identity", async () => {
  const { w, fake } = writer({ convertCleared: true });
  const original = w.read().document;
  const cleared = await w.edit("r1", "The harbor light", "");
  assert.equal(cleared.row.type, "visual_only");
  assert.equal(cleared.caret, 0);
  await w.settled();
  const clearedDocument = w.read().document;
  const count = fake.calls.length;
  assert.equal((await w.edit("r1", "stale", "x")).ok, false);
  assert.equal(fake.calls.length, count);
  const restored = await w.edit("r1", "", "新", { typing: true });
  assert.equal(restored.row.type, "narration");
  assert.equal(restored.row.text, "新");
  await w.settled();
  await w.undo();
  await w.settled();
  assert.deepEqual(w.read().document, clearedDocument);
  await w.undo();
  await w.settled();
  assert.deepEqual(w.read().document, original);
});

test("genuine visual-only rows cannot accept a narration edit", async () => {
  const { w, fake } = writer({}, doc({ id: "r1", type: "visual_only" }));
  assert.equal((await w.edit("r1", "", "x")).ok, false);
  assert.equal(fake.calls.length, 0);
});

// The durable server assigns copy IDs; the client must install only the saved GET.
const placementDigest = revision => "sha256:" + String(revision).repeat(64).slice(0, 64);
const placementBefore = { projectId, id: "script-1", schemaVersion: "script-document/v2",
  activeDraft: { blocks: [row("r1", "first"), row("r2", "second")], supportingItems: [] },
  stash: [{ id: "bundle-1", rows: [row("saved", "saved text")] }] };
const placementGap = { sectionId: null, afterRowId: "r1", beforeRowId: "r2" };
const placementFocus = { undoFocus: { selector: "#saved-more" }, redoFocus: { selector: "#undo" } };

function placementWriter({ mode = "ok", copy = false, delay, saveFails = false, warnings, group = false } = {}) {
  const before = structuredClone(placementBefore);
  if (group) {
    before.stash[0].rows.push(row("saved2", "second saved row"));
    before.stashGroups = [{ id: "group-1", rowIds: ["saved", "saved2"] }];
  }
  const after = structuredClone(before);
  after.activeDraft.blocks.splice(1, 0, ...before.stash[0].rows.map(item => ({ ...item, id: copy ? "server-copy" : item.id })));
  if (!copy) after.stash = [];
  if (group) delete after.stashGroups;
  const calls = [];
  let serverRevision = 4, serverDocument = before;
  const reply = (status, value) => ({ ok: status >= 200 && status < 300, status, json: async () => value });
  const request = async (path, init) => {
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ path, method: init.method, body, headers: init.headers });
    if (path === "/authoring/command") {
      return reply(200, { ok: true, document: { ...body.document, activeDraft: { ...body.document.activeDraft,
        blocks: body.document.activeDraft.blocks.map(block => block.id === body.command.rowId ?
          { ...block, text: block.text.slice(0, body.command.startOffset) + body.command.insertedText + block.text.slice(body.command.endOffset) } : block),
      } } });
    }
    if (init.method === "PUT") {
      if (saveFails) return reply(503, {});
      assert.equal(body.expectedRevision, serverRevision);
      serverDocument = body.document;
      return reply(200, { revision: ++serverRevision, digest: placementDigest(serverRevision) });
    }
    if (init.method === "POST") {
      if (delay) await delay;
      if (mode === "refused") return reply(400, { operationCode: "EXTRAS_OPERATION_INVALID" });
      if (mode === "conflict") return reply(409, {});
      assert.equal(body.expectedRevision, serverRevision);
      serverDocument = after;
      serverRevision += 1;
      if (mode === "lost") throw new Error("lost response after commit");
      if (mode === "server-error") return reply(503, {});
      return reply(200, { projectId: mode === "wrong-project" ? "other" : projectId,
        clientMutationId: mode === "wrong-mutation" ? "other" : body.clientMutationId,
        revision: mode === "wrong-revision" ? 9 : serverRevision,
        digest: mode === "wrong-digest-format" ? "bad" : placementDigest(serverRevision), ...(warnings && { warnings }) });
    }
    assert.equal(init.method, "GET");
    if (mode === "read-failed") return reply(503, {});
    return reply(200, { projectId: mode === "wrong-read-project" ? "other" : projectId,
      document: mode === "wrong-document" ? { ...serverDocument, id: "other" } :
        mode === "malformed-document" ? { ...serverDocument, activeDraft: null } : serverDocument,
      revision: mode === "head-advanced" ? serverRevision + 1 : serverRevision,
      digest: mode === "head-digest" ? placementDigest(9) : placementDigest(serverRevision) });
  };
  const w = createScriptWriter({ projectId, head: { document: before, revision: 4, digest: placementDigest(4) },
    headers: { "X-VERA-Session": "proof" }, request, newId: (() => { let id = 0; return () => "mutation-" + ++id; })() });
  return { w, before, after, calls };
}

for (const kind of ["restore_stash_rows", "place_stash_rows", "duplicate_stash_rows"]) {
  test(kind + " uses durable POST and verified GET, then exact directional history", async () => {
    const { w, before, after, calls } = placementWriter({ copy: kind === "duplicate_stash_rows" });
    const intent = captureSavedPlacement(before, kind, ["saved"], placementGap, kind === "place_stash_rows" ? false : undefined);
    const result = await w.placement(intent, "Place saved", placementFocus);
    assert.equal(result.ok, true);
    assert.deepEqual(result.focus, placementFocus.redoFocus);
    assert.deepEqual(w.read().document, after);
    assert.equal(w.read().revision, 5);
    assert.equal(w.read().digest, placementDigest(5));
    assert.equal(w.read().save, "saved");
    assert.deepEqual(calls.map(({ path, method }) => [path, method]), [
      [`/authoring/projects/${projectId}/document/extras-operations`, "POST"],
      [`/authoring/projects/${projectId}/document`, "GET"],
    ]);
    assert.deepEqual(calls[0].body, { expectedRevision: 4, clientMutationId: "mutation-1",
      operation: { kind, rowIds: ["saved"], destination: placementGap, ...(kind === "place_stash_rows" ? { includeDescendants: false } : {}) } });
    assert.equal(calls[1].body, undefined);
    assert.equal(calls[1].headers["X-VERA-Session"], "proof");
    assert.deepEqual(w.read().undo, [{ label: "Place saved" }]);
    assert.deepEqual((await w.undo()).focus, placementFocus.undoFocus);
    await w.settled();
    assert.deepEqual(calls[2].body.document, before);
    assert.deepEqual((await w.redo()).focus, placementFocus.redoFocus);
    await w.settled();
    assert.deepEqual(calls[3].body.document, after);
    assert.deepEqual((await w.undo()).focus, placementFocus.undoFocus);
    await w.settled();
    assert.deepEqual(w.read().document, before);
  });
}

test("a copy saved without its take choices says so until the next action", async () => {
  const message = "The copy has no take choices. The saved original keeps them.";
  const { w, before } = placementWriter({ copy: true, warnings: [{ code: "PRESENTER_CHOICES_NOT_COPIED", rowId: "saved", message },
    { code: "PRESENTER_CHOICES_NOT_COPIED", rowId: "saved-2", message }] });
  const intent = captureSavedPlacement(before, "duplicate_stash_rows", ["saved"], placementGap);
  assert.equal((await w.placement(intent, "Copy saved", placementFocus)).ok, true);
  assert.equal(w.read().save, "saved");
  assert.equal(w.read().message, message);
  await w.undo();
  assert.equal(w.read().message, "");
});

test("placement intent queued behind typing is revalidated after the save drain", async () => {
  const { w, before, calls } = placementWriter();
  const intent = captureSavedPlacement(before, "restore_stash_rows", ["saved"], placementGap);
  const typing = w.edit("r1", "first", "first!");
  const placement = w.placement(intent, "Return", placementFocus);
  assert.equal((await typing).ok, true);
  assert.match((await placement).message, /changed/);
  await w.settled();
  assert.deepEqual(calls.map(call => call.method), ["POST", "PUT"]);
  assert.equal(w.read().revision, 5);
  assert.equal(w.read().undo.length, 1);
});

test("failed typing save refuses placement without discarding the pending PUT", async () => {
  const { w, calls } = placementWriter({ saveFails: true });
  await w.edit("r1", "first", "first!");
  const intent = captureSavedPlacement(w.read().document, "restore_stash_rows", ["saved"], placementGap);
  const result = await w.placement(intent, "Return", placementFocus);
  assert.equal(result.ok, false);
  assert.match(result.message, /Finish saving/);
  assert.equal(w.read().save, "failed");
  assert.deepEqual(calls.map(call => call.method), ["POST", "PUT"]);
});

test("duplicate pending submit is refused before a second request", async () => {
  let release;
  const delay = new Promise(resolve => { release = resolve; });
  const { w, before, calls } = placementWriter({ delay, copy: true });
  const intent = captureSavedPlacement(before, "duplicate_stash_rows", ["saved"], placementGap);
  const pending = w.placement(intent, "Copy", placementFocus);
  assert.equal(w.read().save, "saving");
  const duplicate = w.placement(intent, "Copy", placementFocus);
  // A broken pending guard must fail this test, not deadlock on the first POST.
  let refused;
  try {
    refused = await Promise.race([duplicate, new Promise(resolve => setImmediate(() => resolve(null)))]);
    assert.equal(refused?.ok, false, "second submission must refuse before the first POST is released");
  } finally {
    release();
    await Promise.allSettled([pending, duplicate]);
  }
  assert.equal((await pending).ok, true);
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
});

test("definitive refusal keeps document, revision and history unchanged and remains writable", async () => {
  const { w, before, calls } = placementWriter({ mode: "refused" });
  const intent = captureSavedPlacement(before, "restore_stash_rows", ["saved"], placementGap);
  assert.match((await w.placement(intent, "Return")).message, /EXTRAS_OPERATION_INVALID/);
  assert.equal(w.read().writable, true);
  assert.equal(w.read().save, "saved");
  assert.deepEqual(w.read().document, before);
  assert.equal(w.read().revision, 4);
  assert.equal(w.read().undo.length, 0);
  assert.equal(calls.length, 1);
});

for (const mode of ["conflict", "lost", "server-error", "wrong-project", "wrong-mutation", "wrong-revision",
  "wrong-digest-format", "read-failed", "wrong-read-project", "wrong-document", "malformed-document", "head-advanced", "head-digest"]) {
  test(mode + " freezes queued and future writes without a retry or stale PUT", async () => {
    const { w, before, calls } = placementWriter({ mode });
    const intent = captureSavedPlacement(before, "duplicate_stash_rows", ["saved"], placementGap);
    const pending = w.placement(intent, "Copy", placementFocus);
    const queued = w.edit("r1", "first", "first!");
    assert.equal((await pending).ok, false);
    assert.equal((await queued).ok, false);
    assert.equal(w.read().writable, false);
    assert.equal(w.read().save, mode === "conflict" ? "conflict" : "uncertain");
    assert.deepEqual(w.read().document, before);
    assert.equal(w.read().revision, 4);
    assert.equal(w.read().undo.length, 0);
    assert.equal((await w.placement(intent, "Copy")).ok, false);
    assert.equal((await w.action({ kind: "stash_rows" }, "Stash")).ok, false);
    assert.equal((await w.structural("r1", { kind: "split", offset: 1 })).ok, false);
    assert.equal((await w.visual("r1", {}, "Visual")).ok, false);
    assert.equal((await w.undo()).ok, false);
    assert.equal((await w.redo()).ok, false);
    await w.retry();
    await w.settled();
    assert.equal(calls.filter(call => call.method === "POST").length, 1);
    assert.equal(calls.filter(call => call.method === "PUT").length, 0);
  });
}

test("uncertain placement blocks Undo even when a previous typing snapshot exists", async () => {
  const { w, calls } = placementWriter({ mode: "lost" });
  await w.edit("r1", "first", "first!");
  await w.settled();
  const typed = w.read().document;
  const intent = captureSavedPlacement(typed, "restore_stash_rows", ["saved"], placementGap);
  assert.equal((await w.placement(intent, "Return")).ok, false);
  assert.equal(w.read().undo.length, 1);
  assert.equal((await w.undo()).ok, false);
  assert.deepEqual(w.read().document, typed);
  assert.deepEqual(calls.map(call => call.method), ["POST", "PUT", "POST"]);
});

test("unattached controller refuses placement; attached controller redraws only verified saved state", async () => {
  const { w, before, after, calls } = placementWriter();
  const focus = [], mounts = [];
  const edits = createEdits({
    document: { querySelector: selector => ({ focus: () => focus.push(selector) }) },
    status: {}, remount: (model, restore) => { mounts.push(model); restore(); },
  });
  const intent = captureSavedPlacement(before, "restore_stash_rows", ["saved"], placementGap);
  assert.equal((await edits.placement(intent, "Return")).ok, false);
  assert.equal(calls.length, 0);
  edits.attach(w);
  assert.equal((await edits.placement(intent, "Return", {
    undoFocus: placementFocus.undoFocus, after: placementFocus.redoFocus,
  })).ok, true);
  assert.deepEqual(mounts, [after]);
  await edits.undo("keyboard");
  await edits.redo();
  await w.settled();
  assert.deepEqual(mounts, [after, before, after]);
  assert.deepEqual(focus, ["#undo", "#saved-more", "#undo"]);
});

// The dedicated save has already advanced the host head. The fake enforces
// the same immutable presentation guard as ordinary document ingress.
function presentationFixture({ refusedStatus, corruptReceipt, initialState, measuredComment, primary = false, onChange, onPresentation, onAcquisition, trimDenied, putDenied, scheduleRetry, cancelRetry } = {}) {
  const digestAt = rev => "sha256:" + rev.toString(16).padStart(64, "0");
  const pin = { researchProjectId: "research", clipId: "clip", clipVersion: 2 };
  const occurrence = id => ({ type: "visual_only", id, version: 1, state: "active", researchClip: pin,
    payload: { kind: "visual", pictureKind: "clip", payloadId: id + "-payload",
      ...(initialState && id === "v1" ? { youtubePresentation: structuredClone(initialState) } : {}) } });
  const first = occurrence("v1");
  const primaryRow = { ...row("v1", "narrated"), version: 1, primaryVisualSequence: { version: 1,
    slots: [{ id: "slot", kind: "content", version: 1, payload: { ...first.payload, researchClip: pin } }] } };
  let saved = { ...doc(row("r1", "before"), primary ? primaryRow : first, occurrence("v2")), id: "document", rowEditRevision: 0 };
  let revision = 4, deny = refusedStatus, bad = corruptReceipt;
  const card = id => ({ kind: primary && id === "v1" ? "primary" : "visual_only",
    rowId: id, placementId: primary && id === "v1" ? "slot" : id, payloadId: id + "-payload" });
  const calls = [];
  const owner = (document, id) => document.activeDraft.blocks.find(b => b.id === id);
  const payload = r => r?.payload ?? r?.primaryVisualSequence?.slots[0].payload;
  const state = (document, id = "v1") => payload(owner(document, id))?.youtubePresentation;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, method: init.method, body });
    const response = (value, status = 200) => ({ ok: status === 200, status, json: async () => structuredClone(value) });
    if (path === "/authoring/command") {
      const next = structuredClone(body.document);
      const command = body.command;
      if (command.kind === "delete_test") next.activeDraft.blocks = next.activeDraft.blocks.filter(b => b.id !== command.rowId);
      else {
        const r = owner(next, command.rowId);
        r.text = r.text.slice(0, command.startOffset) + command.insertedText + r.text.slice(command.endOffset);
      }
      return response({ ok: true, document: next });
    }
    if (init.method === "PUT") {
      const denied = typeof putDenied === "function" ? putDenied() : putDenied;
      if (denied) return response({}, denied);
      assert.equal(body.expectedRevision, revision);
      for (const id of ["v1", "v2"]) {
        if (owner(saved, id) && owner(body.document, id)) assert.deepEqual(state(body.document, id), state(saved, id));
      }
      saved = structuredClone(body.document);
      revision++;
      return response({ revision, digest: digestAt(revision) });
    }
    assert.equal(body.expectedRevision, revision);
    assert.equal(body.expectedDigest, digestAt(revision));
    assert.equal(body.expectedRowEditRevision, saved.rowEditRevision);
    if (path === "/authoring/research-media") {
      const r = owner(saved, body.rowId);
      if (!r || payload(r).payloadId !== body.payloadId) return response({}, 404);
      const current = state(saved, r.id);
      const value = { identity: { projectId, documentId: saved.id, revision, digest: digestAt(revision),
        rowEditRevision: saved.rowEditRevision, rowId: r.id, placementId: card(r.id).placementId, payloadId: payload(r).payloadId,
        rowVersion: r.version, slotVersion: r.primaryVisualSequence?.slots[0].version ?? null,
        sequenceVersion: r.primaryVisualSequence?.version ?? null, ...pin },
        saved: current ?? null, resolution: { status: "ready", frames: [], groups: [] }, canEnable: !current?.enabled, canDisable: !!current?.enabled };
      return response(onPresentation ? await onPresentation(value, init.signal, saved) : value);
    }
    if (path === "/authoring/research-trim") {
      if (trimDenied) return response({}, trimDenied);
      const next = structuredClone(saved);
      owner(next, body.command.clipRowId).trim = body.command.startFrame;
      next.rowEditRevision++;
      return response({ ok: true, document: next });
    }
    assert.equal(path, "/authoring/youtube-presentation");
    if (deny) return response({}, deny);
    const { command } = body;
    const r = owner(saved, command.rowId);
    assert.equal(command.expectedRowVersion, r.version);
    assert.equal(command.payloadId, payload(r).payloadId);
    assert.equal(command.expectedSlotVersion, r.primaryVisualSequence?.slots[0].version ?? null);
    assert.equal(command.expectedSequenceVersion, r.primaryVisualSequence?.version ?? null);
    if (body.acquisition && onAcquisition) {
      const observation = await onAcquisition(body, init.signal);
      if (observation) return response(observation);
    }
    const previous = state(saved, r.id) ?? { capture: { id: "pin" }, template: { id: "template" }, frames: [], groups: [] };
    payload(r).youtubePresentation = command.edit.kind === "set_authored"
      ? { ...previous, frames: command.edit.frames, groups: command.edit.groups }
      : { ...previous, enabled: command.edit.enabled, ...(command.edit.enabled && measuredComment && { topComment: measuredComment }) };
    if (r.primaryVisualSequence) { r.primaryVisualSequence.version++; r.primaryVisualSequence.slots[0].version++; }
    else r.version++;
    saved.rowEditRevision++; revision++;
    const returned = structuredClone(saved);
    if (bad === "state") payload(owner(returned, r.id)).youtubePresentation.groups = [];
    if (bad === "sibling") owner(returned, "v2").version++;
    if (bad === "pin") payload(owner(returned, r.id)).youtubePresentation.capture = { id: "wrong" };
    if (bad === "owner") owner(returned, r.id).version++;
    return response({ projectId, clientMutationId: bad === true ? "wrong" : body.clientMutationId, revision,
      digest: bad === "digest" ? "wrong" : digestAt(revision), document: returned });
  };
  let serial = 0;
  const w = createScriptWriter({ projectId, head: { document: structuredClone(saved), revision, digest: digestAt(revision) },
    headers: { "X-VERA-Session": "verified" }, request, onChange, now: () => 1000, newId: () => "id-" + ++serial,
    ...(scheduleRetry ? { scheduleRetry, cancelRetry } : {}) });
  return { w, calls, card, state: id => state(w.read().document, id),
    hostState: id => state(saved, id), setDeny: status => { deny = status; }, setBad: value => { bad = value; } };
}

const flushPresentation = () => new Promise(resolve => setImmediate(resolve));

async function livePresentation({ simulateReadNotifications = false, ...options } = {}) {
  const mounts = [], paints = [], notifications = [];
  const edits = createEdits({ document: {}, status: {}, remount: model => { mounts.push(model); } });
  const fixture = presentationFixture({ ...options, onChange: state => {
    notifications.push(state.save);
    edits.changed();
  } });
  edits.attach(fixture.w);
  await edits.openFootage(fixture.card("v1"));
  if (simulateReadNotifications) {
    // Exercise the subscriber even if a read synchronously announces its
    // own transient saving/saved state, without changing the real writer.
    const read = edits.presentation;
    edits.presentation = (...args) => {
      const result = read(...args);
      const state = edits.state;
      edits.state = () => ({ ...state(), save: "saving" });
      edits.changed();
      edits.state = state;
      edits.changed();
      return result;
    };
  }
  const controller = new AbortController();
  const controls = { entry: { hidden: true }, toggle: {}, edit: {}, summary: {} };
  const dispose = subscribePresentation({ edits, selection: edits.footage, signal: controller.signal,
    paint(view) {
      paints.push(view);
      paintPresentationControls(controls, view.projection, view.settled);
    } });
  return { ...fixture, edits, controller, controls, mounts, paints, notifications, dispose };
}

test("open panel refreshes the actual controls at each saved head without remount or read-induced saves", async () => {
  const s = await livePresentation({ onPresentation(value, _signal, doc) {
    return { ...value, canEnable: doc.activeDraft.blocks[0].text !== "before" };
  } });
  const { w, edits, controls, mounts, calls, notifications } = s;
  try {
    await flushPresentation();
    assert.equal(controls.entry.hidden, false);
    assert.equal(controls.toggle.disabled, true);
    assert.equal(controls.edit.disabled, true);
    assert.deepEqual(notifications, []);
    const first = w.edit("r1", "before", "before!", { typing: true });
    assert.equal(controls.toggle.disabled, true);
    await first; await w.settled(); await flushPresentation();
    assert.equal(controls.toggle.disabled, false);
    assert.equal(controls.edit.disabled, true);
    edits.changed(); edits.changed();
    await flushPresentation();
    assert.equal(calls.filter(c => c.body.action === "presentation").length, 2);
    await w.edit("r1", "before!", "before!!", { typing: true });
    await w.settled(); await flushPresentation();
    assert.equal(w.read().undo.length, 1);
    assert.equal(mounts.length, 1);
    assert.deepEqual(calls.filter(c => c.body.action === "presentation").map(c => c.body.expectedRevision), [4, 5, 6]);
    assert.equal(calls.filter(c => c.method === "PUT").length, 2);
    assert.equal(calls.filter(c => c.path === "/authoring/youtube-presentation").length, 0);
  } finally { s.dispose(); }
});

test("open enabled panel rejects deferred stale responses, deduplicates own notifications and aborts on close", async () => {
  const reads = [];
  const s = await livePresentation({ simulateReadNotifications: true,
    initialState: { enabled: true, frames: [], groups: [] },
    onPresentation(value, signal) { return new Promise(resolve => reads.push({ value, signal, resolve })); } });
  const { w, edits, controls, controller, paints } = s;
  try {
    await flushPresentation();
    assert.equal(reads.length, 1);
    assert.equal(controls.edit.disabled, true);
    edits.changed(); edits.changed();
    await flushPresentation();
    assert.equal(reads.length, 1);
    await w.edit("r1", "before", "before!", { typing: true });
    await w.settled(); await flushPresentation();
    assert.equal(reads.length, 2);
    assert.equal(reads[0].signal.aborted, true);
    reads[1].resolve(reads[1].value);
    await flushPresentation();
    assert.equal(controls.toggle.checked, true);
    assert.equal(controls.toggle.disabled, false);
    assert.equal(controls.edit.disabled, false);
    const painted = paints.length;
    reads[0].resolve({ ...reads[0].value, saved: null });
    await flushPresentation();
    assert.equal(paints.length, painted);
    assert.equal(controls.edit.disabled, false);
    await w.edit("r1", "before!", "before!!", { typing: true });
    assert.equal(controls.edit.disabled, true);
    await w.settled(); await flushPresentation();
    assert.equal(reads.length, 3);
    edits.closeFootage(); controller.abort();
    assert.equal(reads[2].signal.aborted, true);
    const closed = paints.length;
    reads[2].resolve(reads[2].value);
    edits.changed(); await flushPresentation();
    assert.equal(paints.length, closed);
  } finally { s.dispose(); }
});

test("unavailable projection is not retried on the same head and a removed owner does not select its sibling", async () => {
  const s = await livePresentation({ onPresentation() { return null; } });
  try {
    await flushPresentation();
    assert.equal(s.controls.toggle.disabled, true);
    assert.equal(s.controls.edit.disabled, true);
    s.edits.changed(); s.edits.changed(); await flushPresentation();
    assert.equal(s.calls.filter(c => c.body.action === "presentation").length, 1);
    await s.w.action({ kind: "delete_test", rowId: "v1" }, "Remove");
    await s.w.settled(); await flushPresentation();
    assert.equal(s.paints.at(-1).card, undefined);
    assert.equal(s.paints.at(-1).settled, true);
    assert.equal(s.calls.filter(c => c.body.action === "presentation").length, 1);
  } finally { s.dispose(); }
});

const acquisitionProjection = value => value.saved ? value : { ...value, canEnable: false, canAcquireCapture: true,
  captureStatus: "selection_unavailable" };
const captureJob = "capture-job";
const captureCalls = calls => calls.filter(call => call.path === "/authoring/youtube-presentation");

test("explicit watch capture is pending outside the writer queue, saves once when ready and has ordinary Undo/Redo", async () => {
  const stages = [];
  const { w, calls, card, state } = presentationFixture({ onPresentation: acquisitionProjection,
    onAcquisition(body) {
      if (body.acquisition.kind === "begin") return { status: "pending", jobId: captureJob };
      if (body.acquisition.kind === "status") return { status: "ready", jobId: captureJob, warningCodes: [] };
      assert.deepEqual(body.acquisition, { kind: "finalize", jobId: captureJob, acknowledgeWarnings: false });
    } });
  const c = card("v1"), projection = await w.presentation(c);
  assert.equal(captureCalls(calls).length, 0);
  const initial = structuredClone(w.read().document);
  const result = w.togglePresentation(c, projection, true, null, { onProgress: stage => stages.push(stage) });
  await flushPresentation();
  // A pending capture must not even enter the writer queue.
  await w.settled();
  assert.equal(w.read().save, "saved");
  assert.deepEqual(w.read().document, initial);
  assert.deepEqual(w.read().undo, []);
  assert.deepEqual(stages, ["pending"]);
  assert.equal((await result).ok, true);
  assert.deepEqual(stages, ["pending", "saving"]);
  const writes = captureCalls(calls);
  assert.deepEqual(writes.map(call => call.body.acquisition.kind), ["begin", "status", "finalize"]);
  for (const { body } of writes) {
    const { acquisition: _step, ...basis } = body;
    const { acquisition: _first, ...original } = writes[0].body;
    assert.deepEqual(basis, original);
  }
  assert.equal(state("v1").enabled, true);
  assert.equal(state("v2"), undefined);
  assert.equal(w.read().undo.length, 1);
  assert.deepEqual(w.read().document.activeDraft.blocks[2], initial.activeDraft.blocks[2]);
  assert.equal((await w.undo()).ok, true);
  assert.equal(state("v1").enabled, false);
  assert.equal((await w.redo()).ok, true);
  assert.equal(state("v1").enabled, true);
  assert.equal(captureCalls(calls).filter(c => c.body.acquisition).length, 3);
  assert.equal(calls.filter(c => c.method === "PUT").length, 0);
});

test("named refusal leaves plain footage and a new explicit retry gets a fresh gesture", async () => {
  let failed = true;
  const { w, calls, card, state } = presentationFixture({ onPresentation: acquisitionProjection,
    onAcquisition(body) {
      if (body.acquisition.kind === "begin") return failed
        ? { status: "failed", jobId: captureJob, reason: "youtube_consent_required" }
        : { status: "ready", jobId: "retry-job", warningCodes: [] };
    } });
  const c = card("v1"), projection = await w.presentation(c), initial = structuredClone(w.read().document);
  const refused = await w.togglePresentation(c, projection, true);
  assert.equal(refused.ok, false);
  assert.match(refused.message, /consent.*Footage is unchanged.*try again/);
  assert.deepEqual(w.read().document, initial);
  assert.deepEqual(w.read().undo, []);
  assert.equal(captureCalls(calls).length, 1);
  failed = false;
  assert.equal((await w.togglePresentation(c, projection, true)).ok, true);
  const writes = captureCalls(calls);
  assert.notEqual(writes[0].body.clientMutationId, writes[1].body.clientMutationId);
  assert.equal(writes[1].body.clientMutationId, writes[2].body.clientMutationId);
  assert.equal(state("v1").enabled, true);
});

test("a disposed, edited or superseded capture cannot finalize a late ready response", async () => {
  for (const cause of ["disposed", "edited", "superseded"]) {
    let finish, current = true;
    const controller = new AbortController();
    const { w, calls, card, state } = presentationFixture({ onPresentation: acquisitionProjection,
      onAcquisition: body => {
        assert.equal(body.acquisition.kind, "begin", "a cancelled capture must not issue a follow-up request");
        assert.equal(finish, undefined, "only one pending acquisition is allowed");
        return new Promise(resolve => { finish = resolve; });
      } });
    const c = card("v1"), projection = await w.presentation(c);
    const result = w.togglePresentation(c, projection, true, null, { signal: controller.signal, current: () => current });
    await flushPresentation();
    assert.equal(typeof finish, "function");
    if (cause === "disposed") controller.abort();
    else if (cause === "superseded") current = false;
    else {
      await w.edit("r1", "before", "after");
      await w.settled();
      assert.equal(w.read().document.activeDraft.blocks[0].text, "after");
    }
    finish({ status: "ready", jobId: captureJob, warningCodes: [] });
    assert.equal((await result).ok, false);
    assert.equal(captureCalls(calls).length, 1);
    assert.equal(state("v1"), undefined);
    assert.equal(state("v2"), undefined);
    assert.equal(w.read().undo.length, cause === "edited" ? 1 : 0);
  }
});

test("closing the footage through edits invalidates a pending acquisition", async () => {
  let finish;
  const s = await livePresentation({ onPresentation: acquisitionProjection,
    onAcquisition: body => {
        assert.equal(body.acquisition.kind, "begin", "a cancelled capture must not issue a follow-up request");
        assert.equal(finish, undefined, "only one pending acquisition is allowed");
        return new Promise(resolve => { finish = resolve; });
      } });
  try {
    await flushPresentation();
    const c = s.card("v1");
    const result = s.edits.togglePresentation(c, await s.w.presentation(c), true);
    await flushPresentation();
    assert.equal(typeof finish, "function");
    s.edits.closeFootage();
    finish({ status: "ready", jobId: captureJob, warningCodes: [] });
    assert.equal((await result).ok, false);
    assert.equal(captureCalls(s.calls).length, 1);
    assert.equal(s.state("v1"), undefined);
    assert.deepEqual(s.w.read().undo, []);
  } finally { s.dispose(); }
});

test("capture save refuses a corrupt sibling receipt and creates no undo step", async () => {
  const { w, card, state } = presentationFixture({ onPresentation: acquisitionProjection, corruptReceipt: "sibling",
    onAcquisition(body) {
      if (body.acquisition.kind === "begin") return { status: "ready", jobId: captureJob };
    } });
  const c = card("v1"), projection = await w.presentation(c);
  assert.equal((await w.togglePresentation(c, projection, true)).ok, false);
  assert.equal(state("v1"), undefined);
  assert.deepEqual(w.read().undo, []);
  assert.equal(w.read().writable, false);
});

test("review-required capture requires explicit acknowledgement; reusable capture uses ordinary save", async () => {
  let mode = "review_required";
  const { w, calls, card, state } = presentationFixture({ onPresentation: acquisitionProjection,
    onAcquisition(body) {
      if (body.acquisition.kind === "begin") return mode === "reusable" ? { status: mode } :
        { status: mode, jobId: captureJob, warningCodes: ["blocked_requests"], preview: { mimeType: "image/png", base64: "AA==" } };
      assert.equal(body.acquisition.acknowledgeWarnings, true);
    } });
  const c = card("v1"), projection = await w.presentation(c);
  assert.equal((await w.togglePresentation(c, projection, true)).ok, false);
  assert.equal(state("v1"), undefined);
  assert.equal(captureCalls(calls).length, 1);
  assert.equal((await w.togglePresentation(c, projection, true, null, { review: async value => {
    assert.deepEqual(value.warningCodes, ["blocked_requests"]);
    return true;
  } })).ok, true);
  assert.equal(state("v1").enabled, true);
  assert.equal((await w.undo()).ok, true);
  mode = "reusable";
  const second = card("v2");
  assert.equal((await w.togglePresentation(second, await w.presentation(second), true)).ok, true);
  assert.equal(state("v2").enabled, true);
  assert.equal(captureCalls(calls).at(-1).body.acquisition, undefined);
});

test("projection enables the explicit checkbox without initiating acquisition", async () => {
  const s = await livePresentation({ onPresentation: acquisitionProjection });
  try {
    await flushPresentation();
    assert.equal(s.controls.toggle.disabled, false);
    assert.equal(s.controls.toggle.checked, false);
    assert.equal(s.controls.edit.disabled, true);
    assert.match(s.controls.summary.textContent, /Check to capture page/);
    assert.equal(captureCalls(s.calls).length, 0);
  } finally { s.dispose(); }
});

test("trusted toggle is one dedicated save and mixed typing Undo/Redo retains initialized pins", async () => {
  const { w, calls, card, state } = presentationFixture();
  await w.edit("r1", "before", "before!");
  const projection = await w.presentation(card("v1"));
  assert.equal((await w.togglePresentation(card("v1"), projection, true)).ok, true);
  assert.equal(state("v1").enabled, true);
  assert.equal(state("v2"), undefined);
  assert.equal(calls.filter(c => c.method === "PUT").length, 1);
  assert.equal(calls.filter(c => c.path === "/authoring/youtube-presentation").length, 1);
  await w.edit("r1", "before!", "before!!");
  assert.equal((await w.undo()).ok, true);
  assert.equal((await w.undo()).ok, true);
  assert.equal(state("v1").enabled, false);
  assert.equal((await w.undo()).ok, true);
  await w.settled();
  assert.equal(w.read().document.activeDraft.blocks[0].text, "before");
  assert.equal(state("v1").enabled, false);
  assert.deepEqual(state("v1").capture, { id: "pin" });
  assert.equal((await w.redo()).ok, true);
  assert.equal((await w.redo()).ok, true);
  assert.equal((await w.redo()).ok, true);
  await w.settled();
  assert.equal(state("v1").enabled, true);
  assert.equal(w.read().document.activeDraft.blocks[0].text, "before!!");
  assert.equal(state("v2"), undefined);
  assert.equal(calls.filter(c => c.path === "/authoring/youtube-presentation").length, 3);
});

test("toggle rejects stale projection and sibling owner; denied or ambiguous saves do not move history", async () => {
  const { w, calls, card, state, setDeny, setBad } = presentationFixture();
  const projection = await w.presentation(card("v1"));
  assert.equal((await w.togglePresentation(card("v2"), projection, true)).ok, false);
  assert.equal(calls.length, 1);
  await w.edit("r1", "before", "after");
  await w.settled();
  assert.equal((await w.togglePresentation(card("v1"), projection, true)).ok, false);
  assert.equal(calls.filter(c => c.path === "/authoring/youtube-presentation").length, 0);
  const current = await w.presentation(card("v1"));
  setDeny(403);
  assert.equal((await w.togglePresentation(card("v1"), current, true)).ok, false);
  assert.equal(w.read().undo.length, 1);
  assert.equal(w.read().writable, true);
  assert.equal(state("v1"), undefined);
  setDeny(undefined); setBad(true);
  assert.equal((await w.togglePresentation(card("v1"), current, true)).ok, false);
  assert.equal(w.read().writable, false);
  assert.equal(w.read().undo.length, 1);
  assert.equal(state("v1"), undefined);
  assert.equal(calls.filter(c => c.method === "PUT").length, 1);
});

test("failed inverse preserves history and a repeated use is independent", async () => {
  const { w, card, state, setDeny } = presentationFixture();
  assert.equal((await w.togglePresentation(card("v1"), await w.presentation(card("v1")), true)).ok, true);
  assert.equal((await w.togglePresentation(card("v2"), await w.presentation(card("v2")), true)).ok, true);
  setDeny(403);
  assert.equal((await w.undo()).ok, false);
  assert.equal(w.read().undo.length, 2);
  assert.equal(w.read().redo.length, 0);
  assert.equal(state("v2").enabled, true);
  setDeny(undefined);
  assert.equal((await w.undo()).ok, true);
  assert.equal(state("v1").enabled, true);
  assert.equal(state("v2").enabled, false);
});

test("mixed Undo-through replays trusted operations; one Redo returns to now", async () => {
  const { w, card, state } = presentationFixture();
  await w.edit("r1", "before", "after");
  await w.togglePresentation(card("v1"), await w.presentation(card("v1")), true);
  await w.edit("r1", "after", "final");
  assert.equal((await w.undo(3)).ok, true);
  await w.settled();
  assert.equal(w.read().redo.length, 1);
  assert.equal(state("v1").enabled, false);
  assert.equal(w.read().document.activeDraft.blocks[0].text, "before");
  assert.equal((await w.redo()).ok, true);
  await w.settled();
  assert.equal(w.read().document.activeDraft.blocks[0].text, "final");
  assert.equal(state("v1").enabled, true);
});

test("saved authored data survives disable, deletion Undo and re-enable", async () => {
  const initialState = { enabled: true, capture: { id: "pin" }, template: { id: "template" },
    frames: [{ id: "camera" }], groups: [{ id: "highlight" }] };
  const { w, card, state } = presentationFixture({ initialState });
  await w.togglePresentation(card("v1"), await w.presentation(card("v1")), false);
  assert.deepEqual(state("v1"), { ...initialState, enabled: false });
  await w.action({ kind: "delete_test", rowId: "v1" }, "Delete footage");
  await w.settled();
  assert.equal(state("v1"), undefined);
  assert.equal((await w.undo()).ok, true);
  await w.settled();
  assert.deepEqual(state("v1"), { ...initialState, enabled: false });
  assert.equal((await w.undo()).ok, true);
  assert.deepEqual(state("v1"), initialState);
});

test("Redo can turn off an older page that picked up a comment measurement during Undo", async () => {
  const initialState = { enabled: true, capture: { revisionId: "capture-revision" }, template: { id: "template" },
    frames: [{ id: "camera" }], groups: [{ id: "highlight" }] };
  const topComment = { revisionId: "capture-revision", x: 32, y: 1750, width: 1200, height: 324, textRight: 968 };
  const { w, card, state, calls } = presentationFixture({ initialState, measuredComment: topComment });
  const target = card("v1");
  const projection = await w.presentation(target);
  assert.deepEqual(projection.saved, initialState);
  assert.equal(calls.length, 1);
  assert.equal((await w.togglePresentation(target, projection, false)).ok, true);
  assert.deepEqual(state(), { ...initialState, enabled: false });
  for (let cycle = 0; cycle < 2; cycle++) {
    assert.equal((await w.undo()).ok, true);
    assert.deepEqual(state(), { ...initialState, topComment });
    const redo = await w.redo();
    assert.equal(redo.ok, true, redo.message);
    assert.deepEqual(state(), { ...initialState, topComment, enabled: false });
  }
  assert.equal(calls.filter(c => c.path === "/authoring/youtube-presentation").length, 5);
  assert.equal(calls.filter(c => c.method === "PUT").length, 0);
});

test("real occurrence trim route uses exact basis and ordinary one-save history", async () => {
  const { w, calls } = presentationFixture();
  const basis = w.read();
  const command = { kind: "trim_research_clip", clipRowId: "v1", edge: "range", startFrame: 5, endFrame: 10 };
  const receipt = await w.trim(basis, command);
  assert.equal(receipt.ok, true);
  assert.equal(receipt.undoToken, w.read().undoEpoch);
  assert.equal(receipt.head.document, w.read().document);
  assert.equal(receipt.head.revision, w.read().revision);
  assert.equal(receipt.head.digest, w.read().digest);
  assert.equal(w.read().save, "saved");
  assert.deepEqual(calls[0].body.command, command);
  assert.equal(calls[0].path, "/authoring/research-trim");
  assert.equal(calls.filter(c => c.method === "PUT").length, 1);
  assert.equal((await w.trim(basis, command)).ok, false);
  assert.equal(calls.length, 2);
  const next = await w.trim(w.read(), { ...command, startFrame: 6 });
  assert.equal(next.ok, true);
  assert.notEqual(next.undoToken, receipt.undoToken);
  assert.deepEqual(await w.undoAction(receipt.undoToken), { ok: false });
  assert.equal((await w.undoAction(next.undoToken)).ok, true);
  await w.settled();
  assert.equal(w.read().document.activeDraft.blocks.find(b => b.id === "v1").trim, 5);
  assert.equal(calls.filter(c => c.method === "PUT").length, 3);
});

test("trim route refusal and unacknowledged PUT never issue a trim receipt", async () => {
  const command = { kind: "trim_research_clip", clipRowId: "v1", edge: "range", startFrame: 5, endFrame: 10 };
  for (const options of [{ trimDenied: 409 }, { putDenied: 503 }]) {
    const { w, calls } = presentationFixture(options);
    const receipt = await w.trim(w.read(), command);
    assert.equal(receipt.ok, false);
    assert.equal(receipt.undoToken, undefined);
    assert.equal(receipt.head, undefined);
    assert.equal(calls.filter(c => c.method === "PUT").length, options.putDenied ? 1 : 0);
    if (options.trimDenied) assert.equal(w.read().undo.length, 0);
    else assert.equal(w.read().save, "failed");
  }
});

test("a retried trim acknowledgement identifies the original mutation and undo epoch", async () => {
  let attempt = 0;
  const { w, calls } = presentationFixture({ putDenied: () => ++attempt === 1 ? 503 : 0 });
  const command = { kind: "trim_research_clip", clipRowId: "v1", edge: "range", startFrame: 5, endFrame: 10 };
  const receipts = [];
  const result = await w.trim(w.read(), command, undefined, receipt => receipts.push(receipt));
  assert.equal(result.ok, false);
  assert.deepEqual(receipts, []);
  const epoch = w.read().undoEpoch;
  await w.retry();
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].undoToken, epoch);
  assert.equal(receipts[0].head.document, w.read().document);
  assert.equal(receipts[0].head.revision, w.read().revision);
  assert.equal(w.read().undo.length, 1);
  const puts = calls.filter(c => c.method === "PUT");
  assert.equal(puts.length, 2);
  assert.equal(puts[0].body.clientMutationId, puts[1].body.clientMutationId);
  w.dispose();
});

test("a delayed trim receipt is suppressed after a superseding edit, conflict, or disposal", async () => {
  const command = { kind: "trim_research_clip", clipRowId: "v1", edge: "range", startFrame: 5, endFrame: 10 };
  for (const invalidation of ["edit", "conflict", "dispose"]) {
    let attempt = 0;
    const { w, calls } = presentationFixture({ putDenied: () => ++attempt === 1 ? 503 : invalidation === "conflict" ? 409 : 0 });
    const receipts = [];
    assert.equal((await w.trim(w.read(), command, undefined, receipt => receipts.push(receipt))).ok, false);
    if (invalidation === "edit") {
      assert.equal((await w.edit("r1", "before", "after")).ok, true);
      await w.settled();
    } else if (invalidation === "dispose") {
      w.dispose();
      await w.retry();
    } else await w.retry();
    assert.deepEqual(receipts, [], invalidation);
    if (invalidation === "conflict") assert.equal(w.read().save, "conflict");
    if (invalidation === "dispose") assert.equal(calls.filter(c => c.method === "PUT").length, 1);
    w.dispose();
  }
});

test("automatic replay publishes a single trim acknowledgement without affecting save on observer failure", async () => {
  let attempt = 0, scheduled, observed = 0;
  const { w } = presentationFixture({ putDenied: () => ++attempt === 1 ? 503 : 0,
    scheduleRetry: fn => { scheduled = fn; return 1; }, cancelRetry: () => { scheduled = null; } });
  const command = { kind: "trim_research_clip", clipRowId: "v1", edge: "range", startFrame: 5, endFrame: 10 };
  assert.equal((await w.trim(w.read(), command, undefined, () => { observed++; throw new Error("observer failure"); })).ok, false);
  assert.equal(typeof scheduled, "function");
  scheduled();
  await w.settled();
  assert.equal(observed, 1);
  assert.equal(w.read().save, "saved");
  assert.equal(w.read().undo.length, 1);
  w.dispose();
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

test("adopting a durable Sorting result invalidates the previous action's undo receipt", async () => {
  const { w, fake } = writer();
  const action = await w.action(replaceLast("r1", "Edited"), "Action", null);
  await w.settled();
  const basis = w.read();
  const lease = w.acquireSorting(basis);
  assert.ok(lease);
  const document = { ...basis.document, activeDraft: { blocks: [...basis.document.activeDraft.blocks].reverse() } };
  assert.equal(lease.adopt({ document, revision: basis.revision + 1, digest: "sha256:" + "c".repeat(64) }), true);
  lease.release();
  const count = fake.calls.length;
  assert.deepEqual(await w.undoAction(action.undoToken), { ok: false });
  assert.equal(fake.calls.length, count);
  assert.notEqual(w.read().undoEpoch, action.undoToken);
  assert.equal(w.read().undo.at(-1).label, "Sort rows");
  assert.deepEqual(w.read().document, document);
});

// Hold each PUT independently, leaving the existing command application fake
// intact. No timers: a test controls exactly when the host acknowledges.
function controlledSaveWriter() {
  const fake = host(), puts = [], changes = [], waiters = [], timers = new Map();
  let timerId = 0;
  const status = {}, edits = createEdits({
    document: {}, status, remount: () => assert.fail("Retry must not remount"),
  });
  const w = createScriptWriter({
    projectId, head: { document: doc(row("r1", "first")), revision: 4, digest: placementDigest(4) },
    headers: {}, newId: (() => { let n = 0; return () => "retry-" + ++n; })(),
    onChange: state => { changes.push(state); edits.changed(); },
    scheduleRetry: fn => { timers.set(++timerId, fn); return timerId; },
    cancelRetry: id => timers.delete(id),
    request: (path, init) => {
      if (init.method !== "PUT") return fake.request(path, init);
      return new Promise(resolve => {
        puts.push({ body: JSON.parse(init.body), resolve });
        waiters.shift()?.();
      });
    },
  });
  edits.attach(w);
  const put = async index => {
    while (!puts[index]) {
      let timer;
      try {
        await Promise.race([
          new Promise(resolve => waiters.push(resolve)),
          new Promise((_, reject) => {
            timer = setTimeout(() => reject(new assert.AssertionError({
              message: "Expected pending PUT " + index + " to enter",
            })), 3000);
          }),
        ]);
      } finally { clearTimeout(timer); }
    }
    return puts[index];
  };
  const reply = (attempt, code, revision) => attempt.resolve({
    status: code, ok: code === 200,
    json: async () => code === 200 ? { revision, digest: placementDigest(revision) } : {},
  });
  return { w, edits, puts, changes, status, put, reply };
}

test("retry holds the original mutation, drains newer dirty text and never reports saved early", async () => {
  const { w, edits, puts, changes, status, put, reply } = controlledSaveWriter();
  await w.edit("r1", "first", "firstx");
  const first = await put(0);
  reply(first, 503);
  await w.settled();
  assert.equal(w.read().save, "failed");
  assert.equal(w.read().revision, 4);
  assert.match(status.textContent, /unsaved changes/);
  const retry = edits.retrySave();
  const second = await put(1);
  assert.deepEqual(second.body, first.body);
  assert.equal(second.body.expectedRevision, 4);
  assert.equal(w.read().save, "saving");
  await edits.retrySave(); // repeated activation while held must not enqueue
  assert.equal(puts.length, 2);
  await w.edit("r1", "firstx", "firstxy");
  assert.equal(w.read().document.activeDraft.blocks[0].text, "firstxy");
  assert.equal(puts.length, 2);
  reply(second, 200, 5);
  const third = await put(2);
  assert.equal(third.body.expectedRevision, 5);
  assert.notEqual(third.body.clientMutationId, first.body.clientMutationId);
  assert.equal(third.body.document.activeDraft.blocks[0].text, "firstxy");
  assert.equal(w.read().save, "saving");
  assert.ok(!changes.some(state => state.save === "saved"));
  reply(third, 200, 6);
  await retry;
  await w.settled();
  assert.equal(w.read().save, "saved");
  assert.equal(w.read().revision, 6);
  assert.equal(w.read().digest, placementDigest(6));
  assert.equal(status.textContent, "");
  assert.equal(w.read().document.activeDraft.blocks[0].text, "firstxy");
});

test("background retries keep failure visible across typing until acknowledged", async t => {
  const { w, puts, changes, status, put, reply } = controlledSaveWriter();
  t.after(() => { for (const attempt of puts) reply(attempt, 503); });
  await w.edit("r1", "first", "firstx");
  const first = await put(0);
  reply(first, 503);
  await w.settled();
  assert.equal(w.read().save, "failed");
  const from = changes.length;
  let previous = "firstx";
  for (const [index, suffix] of ["y", "z"].entries()) {
    const next = previous + suffix;
    await w.edit("r1", previous, next, { typing: true });
    const attempt = await put(index + 1);
    assert.deepEqual(attempt.body, first.body);
    assert.equal(w.read().save, "failed");
    assert.equal(w.read().document.activeDraft.blocks[0].text, next);
    assert.match(status.textContent, /unsaved changes/);
    reply(attempt, 503);
    await w.settled();
    previous = next;
  }
  assert.equal(puts.length, 3);
  assert.ok(changes.slice(from).every(state => state.save === "failed"));
  assert.equal(w.read().revision, 4);
  await w.edit("r1", previous, previous + "!");
  const recovery = await put(3);
  assert.deepEqual(recovery.body, first.body);
  assert.equal(w.read().save, "failed");
  assert.ok(changes.slice(from).every(state => state.save === "failed"));
  reply(recovery, 200, 5);
  const latest = await put(4);
  assert.equal(latest.body.expectedRevision, 5);
  assert.notEqual(latest.body.clientMutationId, first.body.clientMutationId);
  assert.equal(latest.body.document.activeDraft.blocks[0].text, previous + "!");
  assert.equal(w.read().save, "saving");
  assert.ok(!changes.slice(from).some(state => state.save === "saved"));
  reply(latest, 200, 6);
  await w.settled();
  assert.equal(w.read().save, "saved");
  assert.equal(w.read().revision, 6);
  assert.equal(w.read().digest, placementDigest(6));
  assert.equal(status.textContent, "");
});

test("explicit retry joins a held background replay and drains dirty text after recovery", async t => {
  const { w, edits, puts, changes, status, put, reply } = controlledSaveWriter();
  t.after(() => { for (const attempt of puts) reply(attempt, 503); });
  await w.edit("r1", "first", "firstx");
  const first = await put(0);
  reply(first, 503);
  await w.settled();
  await w.edit("r1", "firstx", "firstxy", { typing: true });
  const held = await put(1);
  assert.deepEqual(held.body, first.body);
  assert.equal(w.read().save, "failed");
  let finished = false;
  const retry = edits.retrySave().then(() => { finished = true; });
  assert.equal(w.read().save, "saving");
  await edits.retrySave();
  assert.equal(finished, false);
  assert.equal(puts.length, 2);
  reply(held, 503);
  await retry;
  assert.equal(w.read().save, "failed");
  assert.match(status.textContent, /unsaved changes/);
  assert.equal(w.read().revision, 4);
  const retryAgain = edits.retrySave();
  const recovery = await put(2);
  assert.deepEqual(recovery.body, first.body);
  assert.equal(w.read().save, "saving");
  reply(recovery, 200, 5);
  const latest = await put(3);
  assert.equal(latest.body.expectedRevision, 5);
  assert.notEqual(latest.body.clientMutationId, first.body.clientMutationId);
  assert.equal(latest.body.document.activeDraft.blocks[0].text, "firstxy");
  assert.ok(!changes.some(state => state.save === "saved"));
  reply(latest, 200, 6);
  await retryAgain;
  await w.settled();
  assert.equal(w.read().save, "saved");
  assert.equal(w.read().revision, 6);
  assert.equal(status.textContent, "");
});

test("a conflict during background replay blocks retry and further changes", async t => {
  const { w, edits, puts, put, reply } = controlledSaveWriter();
  t.after(() => { for (const attempt of puts) reply(attempt, 503); });
  await w.edit("r1", "first", "firstx");
  const first = await put(0);
  reply(first, 503);
  await w.settled();
  await w.edit("r1", "firstx", "firstxy");
  const held = await put(1);
  assert.deepEqual(held.body, first.body);
  assert.equal(w.read().save, "failed");
  reply(held, 409);
  await w.settled();
  assert.equal(w.read().save, "conflict");
  assert.equal(w.read().writable, false);
  assert.equal(w.read().revision, 4);
  await edits.retrySave();
  assert.equal((await w.edit("r1", "firstxy", "firstxyz")).ok, false);
  assert.equal((await w.undo()).ok, false);
  await w.settled();
  assert.equal(puts.length, 2);
  assert.equal(w.read().document.activeDraft.blocks[0].text, "firstxy");
});

test("failed-again retry retains the same identity and text; a conflict ends retry", async () => {
  const { w, edits, puts, put, reply } = controlledSaveWriter();
  await w.edit("r1", "first", "firstx");
  const first = await put(0);
  reply(first, 503);
  await w.settled();
  const retry = edits.retrySave();
  const second = await put(1);
  assert.deepEqual(second.body, first.body);
  reply(second, 503);
  await retry;
  assert.equal(w.read().save, "failed");
  assert.match(w.read().message, /unsaved changes/);
  assert.equal(w.read().revision, 4);
  assert.equal(w.read().document.activeDraft.blocks[0].text, "firstx");
  const retryAgain = edits.retrySave();
  const third = await put(2);
  assert.deepEqual(third.body, first.body);
  reply(third, 409);
  await retryAgain;
  assert.equal(w.read().save, "conflict");
  assert.equal(w.read().writable, false);
  assert.match(w.read().message, /newer script/);
  await edits.retrySave();
  assert.equal(puts.length, 3);
  assert.equal(w.read().document.activeDraft.blocks[0].text, "firstx");
});

for (const failure of ["lost response", "invalid receipt"]) {
  test(failure + " replays a committed mutation without advancing the host twice", async () => {
    const fake = host(), puts = [], ledger = new Map();
    let revision = 4;
    const w = createScriptWriter({
      projectId, head: { document: doc(row("r1", "first")), revision, digest: placementDigest(revision) },
      headers: {}, newId: (() => { let n = 0; return () => "ledger-" + ++n; })(),
      request: async (path, init) => {
        if (init.method !== "PUT") return fake.request(path, init);
        const body = JSON.parse(init.body);
        puts.push(body);
        const previous = ledger.get(body.clientMutationId);
        if (previous) return { ok: true, status: 200, json: async () => previous };
        if (body.expectedRevision !== revision) return { ok: false, status: 409 };
        revision++;
        ledger.set(body.clientMutationId, { revision, digest: placementDigest(revision) });
        if (failure === "lost response") throw new Error("Connection lost after commit");
        return { ok: true, status: 200, json: async () => ({ revision }) };
      },
    });
    await w.edit("r1", "first", "firstx");
    await w.settled();
    assert.equal(w.read().save, "failed");
    assert.equal(w.read().revision, 4);
    assert.equal(revision, 5);
    await w.retry();
    await w.settled();
    assert.equal(puts.length, 2);
    assert.deepEqual(puts[1], puts[0]);
    assert.equal(revision, 5);
    assert.equal(ledger.size, 1);
    assert.equal(w.read().revision, 5);
    assert.equal(w.read().save, "saved");
    assert.equal(w.read().document.activeDraft.blocks[0].text, "firstx");
  });
}

const quoteUuid = n => "00000000-0000-4000-8000-" + String(n).padStart(12,"0");
function quoteWriter({ refusal, unavailableTemplate, failSave = false, corrupt, hold, started } = {}) {
  const r = { id: quoteUuid(1), type:"narration",state:"active",text:"First. Next.",
    version: 2, primaryVisualSequence:{id:quoteUuid(2),version:3},
    tokens:[{id:quoteUuid(3),value:"First.",startOffset:0,endOffset:6},
      {id:quoteUuid(4),value:"Next.",startOffset:7,endOffset:12}], overlayEvents:[] };
  const document={projectId,id:quoteUuid(5),schemaVersion:"script-document/v2",rowEditRevision:7,
    activeDraft:{blocks:[r],supportingItems:[]}};
  const card={projectId:quoteUuid(6),itemId:quoteUuid(7),sourceId:quoteUuid(8),itemVersion:3,text:"Untrusted preview"};
  const next=structuredClone(document);
  next.rowEditRevision++;
  next.activeDraft.blocks[0].version++;
  next.activeDraft.blocks[0].overlayEvents.push({quoteBox:{researchProjectId:card.projectId,researchQuoteId:card.itemId,
    researchSourceId:card.sourceId,researchQuoteVersion:card.itemVersion,researchQuoteUseId:quoteUuid(9),
    displayText:"Canonical quote",speakerName:"Canonical speaker",citationText:"Canonical citation"},
    timing:{start:{anchor:{tokenId:r.tokens[0].id}},end:{anchor:{tokenId:r.tokens[0].id}}}});
  corrupt?.(next);
  const calls=[];
  let revision=4, count=0;
  const w=createScriptWriter({projectId,head:{document,revision,digest:"sha256:"+"0".repeat(64)},headers:{"X-VERA-Session":"proof"},
    newId:()=>quoteUuid(100+ ++count), scheduleRetry:()=>1,cancelRetry:()=>{},
    request:async(path,init)=>{
      const body=JSON.parse(init.body); calls.push({path,body,method:init.method,headers:init.headers});
      if(init.method==="POST"){
        started?.(); if(hold) await hold;
        if (unavailableTemplate) return {ok:false,status:409,json:async()=>({error:"quote_template_unavailable"})};
        return {ok:true,json:async()=>refusal?{ok:false,diagnostics:[{message:"Quote refused"}]}:{ok:true,document:next}};
      }
      if(failSave){failSave=false;return {ok:false,status:503};}
      return {ok:true,json:async()=>({revision:++revision,digest:"sha256:"+"1".repeat(64)})};
    }});
  return {w,document,card,next,calls,target:()=>w.captureQuoteTarget({rowId:r.id,text:r.text,selection:{start:0,end:6}})};
}

test("quote POST prepares canonical document, revisioned PUT saves it once, Undo and Redo preserve exact data", async()=>{
  const {w,document,card,next,calls,target}=quoteWriter();
  const snapshot=await target();
  const result=await w.placeQuote(card,snapshot);
  assert.equal(result.ok,true);
  assert.equal(calls.length,2);
  assert.deepEqual(calls[0].body,{timelineProjectId:projectId,document,researchProjectId:card.projectId,
    quoteId:card.itemId,quoteVersion:card.itemVersion,expectedDocumentRevision:7,
    placement:{kind:"selected_words",rowId:quoteUuid(1),expectedRowVersion:2,expectedSequenceVersion:3,
      startTokenId:quoteUuid(3),endTokenId:quoteUuid(3)}});
  assert.equal(calls[0].path,"/authoring/research-quote-insert");
  assert.equal(calls[0].headers["X-VERA-Session"],"proof");
  assert.equal(calls[1].body.expectedRevision,4);
  assert.deepEqual(calls[1].body.document,next);
  assert.equal(w.read().undo.length,1);
  assert.equal(w.read().save,"saved");
  assert.equal((await w.placeQuote(card,snapshot)).ok,false);
  assert.equal(calls.length,2);
  await w.undo(); await w.settled();
  assert.deepEqual(calls.at(-1).body.document,document);
  await w.redo(); await w.settled();
  assert.deepEqual(calls.at(-1).body.document,next);
});

test("stale or foreign quote targets and expired ownership do not send a request", async()=>{
  const {w,card,calls,target}=quoteWriter();
  const snapshot=await target();
  for (const bad of [{...snapshot,projectId:quoteUuid(99)},{...snapshot,rowVersion:99},
    {...snapshot,startTokenId:quoteUuid(99)}]) assert.equal((await w.placeQuote(card,bad)).ok,false);
  assert.equal((await w.placeQuote(card,snapshot,{current:()=>false})).ok,false);
  assert.equal(calls.length,0);
  assert.equal(w.read().undo.length,0);
});

test("refused and mismatched prepared quote responses cannot mutate the writer", async()=>{
  for(const options of [{refusal:true},{corrupt:n=>n.activeDraft.blocks[0].overlayEvents[0].quoteBox.researchQuoteVersion++},
    {corrupt:n=>n.projectId=quoteUuid(99)},{corrupt:n=>n.activeDraft.blocks[0].overlayEvents[0].quoteBox.researchSourceId=quoteUuid(99)}]){
    const {w,card,calls,target,document}=quoteWriter(options);
    assert.equal((await w.placeQuote(card,await target())).ok,false);
    assert.equal(calls.length,1);
    assert.deepEqual(w.read().document,document);
    assert.equal(w.read().undo.length,0);
  }
});

test("duplicate confirmation is refused while POST is pending; role loss discards preparation",async()=>{
  let release,start;
  const hold=new Promise(resolve=>{release=resolve;});
  const started=new Promise(resolve=>{start=resolve;});
  const {w,card,calls,target}=quoteWriter({hold,started:start});
  const snapshot=await target();
  let current=true;
  const first=w.placeQuote(card,snapshot,{current:()=>current});
  await started;
  try {
    assert.equal((await w.placeQuote(card,snapshot)).ok,false);
    current=false;
  } finally {release();}
  assert.equal((await first).ok,false);
  assert.equal(calls.length,1);
  assert.equal(w.read().undo.length,0);
});

test("ambiguous quote PUT is retried with the same mutation, never another POST", async()=>{
  const {w,card,next,calls,target}=quoteWriter({failSave:true});
  const snapshot=await target();
  const result=await w.placeQuote(card,snapshot);
  assert.equal(result.ok,false);
  assert.equal(result.committed,true);
  assert.equal(w.read().save,"failed");
  assert.equal(w.read().undo.length,1);
  assert.equal((await w.placeQuote(card,snapshot)).ok,false);
  await w.retry(); await w.settled();
  assert.equal(calls.length,3);
  assert.deepEqual(calls[1].body,calls[2].body);
  assert.deepEqual(w.read().document,next);
  assert.equal(w.read().save,"saved");
});

const authoredInitial = { enabled: true, capture: { id: "pin" }, template: { id: "template" },
  frames: [{ id: "camera" }], groups: [{ id: "legacy", boxes: [{ id: "first-box" }] }] };
const authoredGroups = [...authoredInitial.groups, { id: "new", boxes: [{ id: "new-box" }] }];
const saveAuthored = (w, card, projection, groups = authoredGroups) =>
  w.setAuthoredPresentation(card, projection, projection.saved.frames, groups, "Draw highlight", null);

for (const primary of [false, true]) {
  test("authored receipt, stale queued basis and mixed inverse history: " + (primary ? "primary" : "wordless"), async () => {
    const { w, calls, card, state } = presentationFixture({ initialState: authoredInitial, primary });
    await w.edit("r1", "before", "after");
    const c = card("v1"), projection = await w.presentation(c);
    const first = saveAuthored(w, c, projection);
    const duplicate = saveAuthored(w, c, projection);
    assert.equal((await first).ok, true);
    assert.equal((await duplicate).ok, false);
    assert.deepEqual(state("v1").groups, authoredGroups);
    assert.equal(state("v2"), undefined);
    assert.equal(calls.filter(x => x.path === "/authoring/youtube-presentation").length, 1);
    assert.equal(calls.filter(x => x.method === "PUT").length, 1);
    await w.edit("r1", "after", "final");
    assert.equal((await w.undo(3)).ok, true);
    await w.settled();
    assert.deepEqual(state("v1"), authoredInitial);
    assert.equal(w.read().document.activeDraft.blocks[0].text, "before");
    assert.equal(w.read().redo.length, 1);
    assert.equal((await w.redo()).ok, true);
    await w.settled();
    assert.deepEqual(state("v1"), { ...authoredInitial, groups: authoredGroups });
    assert.equal(w.read().document.activeDraft.blocks[0].text, "final");
    assert.equal(calls.filter(x => x.path === "/authoring/youtube-presentation").length, 3);
  });
}

test("authored no-op, cross-owner, denied inverse and action receipt", async () => {
  const { w, calls, card, state, setDeny } = presentationFixture({ initialState: authoredInitial });
  const c = card("v1"), projection = await w.presentation(c);
  assert.equal((await saveAuthored(w, c, projection, authoredInitial.groups)).ok, false);
  assert.equal((await saveAuthored(w, card("v2"), projection)).ok, false);
  assert.equal(calls.filter(x => x.path === "/authoring/youtube-presentation").length, 0);
  setDeny(403);
  assert.equal((await saveAuthored(w, c, projection)).ok, false);
  assert.equal(w.read().undo.length, 0);
  setDeny(undefined);
  const receipt = await saveAuthored(w, c, projection);
  assert.equal(receipt.ok, true);
  setDeny(403);
  assert.equal((await w.undo()).ok, false);
  assert.equal(w.read().undo.length, 1);
  assert.equal(w.read().redo.length, 0);
  assert.deepEqual(state("v1").groups, authoredGroups);
  setDeny(undefined);
  assert.equal((await w.undoAction(receipt.undoToken)).ok, true);
  assert.deepEqual(state("v1"), authoredInitial);
  assert.equal((await w.undoAction(receipt.undoToken)).ok, false);
  assert.equal((await w.redo()).ok, true);
  assert.deepEqual(state("v1").groups, authoredGroups);
  assert.equal(calls.filter(x => x.method === "PUT").length, 0);
});

for (const corruptReceipt of [true, "state", "sibling", "pin", "owner", "digest"]) {
  test("authored receipt fails closed: " + corruptReceipt, async () => {
    const { w, calls, card, state } = presentationFixture({ initialState: authoredInitial, corruptReceipt });
    const c = card("v1"), projection = await w.presentation(c);
    assert.equal((await saveAuthored(w, c, projection)).ok, false);
    assert.deepEqual(state("v1"), authoredInitial);
    assert.equal(w.read().save, "conflict");
    assert.equal(w.read().writable, false);
    assert.equal(w.read().undo.length, 0);
    assert.equal(calls.filter(x => x.method === "PUT").length, 0);
  });
}


test("panel history shares the writer stack but only operates on this placement's newest authored action", async () => {
  const { w, calls, card, state } = presentationFixture({ initialState: authoredInitial });
  const c = card("v1"), projection = await w.presentation(c);
  assert.equal(!!w.presentationHistoryAvailable(c, "undo"), false);
  assert.equal((await saveAuthored(w, c, projection)).ok, true);
  assert.equal(w.presentationHistoryAvailable(c, "undo"), true);
  assert.equal(!!w.presentationHistoryAvailable(card("v2"), "undo"), false);
  const latest = await w.presentation(c);
  const epoch = w.read().undoEpoch;
  assert.equal((await w.presentationHistory(c, latest, "undo", epoch - 1)).ok, false);
  assert.equal((await w.presentationHistory(card("v2"), latest, "undo", epoch)).ok, false);
  assert.equal((await w.presentationHistory(c, latest, "undo", epoch)).ok, true);
  assert.deepEqual(state("v1"), authoredInitial);
  assert.equal(w.presentationHistoryAvailable(c, "redo"), true);
  assert.equal((await w.presentationHistory(c, await w.presentation(c), "redo", w.read().undoEpoch)).ok, true);
  assert.deepEqual(state("v1").groups, authoredGroups);
  await w.edit("r1", "before", "after");
  await w.settled();
  assert.equal(!!w.presentationHistoryAvailable(c, "undo"), false);
  assert.equal(calls.filter(x => x.path === "/authoring/youtube-presentation").length, 3);
});

test("camera authored history preserves highlights, pins and sibling occurrence", async () => {
  const { w, calls, card, state } = presentationFixture({ initialState: authoredInitial });
  const c = card("v1"), projection = await w.presentation(c);
  const frames = [{ id: "camera", crop: { x: 80, y: 20, width: 640 } }];
  assert.equal((await w.setAuthoredPresentation(c, projection, frames, projection.saved.groups, "Resize camera", null)).ok, true);
  assert.deepEqual(state("v1"), { ...authoredInitial, frames });
  assert.equal(state("v2"), undefined);
  const latest = await w.presentation(c);
  assert.equal((await w.setAuthoredPresentation(c, latest, frames, latest.saved.groups, "No-op", null)).ok, false);
  assert.equal(calls.filter(x => x.path === "/authoring/youtube-presentation").length, 1);
  assert.equal((await w.presentationHistory(c, latest, "undo", w.read().undoEpoch)).ok, true);
  assert.deepEqual(state("v1"), authoredInitial);
  assert.equal((await w.presentationHistory(c, await w.presentation(c), "redo", w.read().undoEpoch)).ok, true);
  assert.deepEqual(state("v1"), { ...authoredInitial, frames });
  assert.equal(calls.filter(x => x.method === "PUT").length, 0);
});

test("guarded Draft delete and group Stash require intent and exact ordered IDs", async () => {
  const { w, fake } = writer();
  const intent = captureRowRange(w.read().document, "r1", "r2");
  const { command, label } = rowActionFor(intent, "delete");
  const group = rowActionFor(intent, "stash-group", (() => { let i = 0; return () => "group-" + ++i; })());
  for (const [cmd, captured] of [[command, undefined], [command, null],
    [{ ...command, rowIds: ["r2", "r1"] }, intent], [{ ...command, stashBranch: {} }, intent],
    [group.command, undefined], [{ ...group.command, rowIds: ["r2", "r1"] }, intent]]) {
    assert.deepEqual(await w.action(cmd, label, null, null, captured), { ok: false, message: staleRangeMessage });
  }
  await w.settled();
  assert.deepEqual(fake.calls, []);
  assert.deepEqual(w.read().undo, []);
  assert.equal(w.read().revision, 4);
});

for (const action of ["delete", "stash-group"]) {
  test(`queued ${action} refuses a captured basis changed by an earlier edit`, async () => {
    const { w, fake } = writer();
    const intent = captureRowRange(w.read().document, "r1", "r2");
    const { command, label } = rowActionFor(intent, action, (() => { let i = 0; return () => "group-" + ++i; })());
    const typing = w.edit("r2", "is green.", "is greener.");
    const pending = w.action(command, label, null, null, intent);
    assert.equal((await typing).ok, true);
    assert.deepEqual(await pending, { ok: false, message: staleRangeMessage });
    await w.settled();
    assert.deepEqual(fake.calls.map(call => call.path), ["/authoring/command", `/authoring/projects/${projectId}/document`]);
    assert.equal(fake.calls[0].body.command.kind, "edit_narration_text");
    assert.deepEqual(w.read().document.activeDraft.blocks.map(block => block.id), ["r1", "r2"]);
    assert.equal(w.read().document.activeDraft.blocks[1].text, "is greener.");
    assert.equal(w.read().undo.length, 1);
    assert.equal(w.read().revision, 5);
  });

  test(`guarded ${action} commits one exact command and Undo/Redo with directional focus`, async () => {
    const original = doc(row("r1", "One"), row("r2", "Two"), row("r3", "Keep"));
    const { w, fake } = writer({}, original);
    const intent = captureRowRange(original, "r1", "r2");
    const { command, label } = rowActionFor(intent, action, (() => { let i = 0; return () => "group-" + ++i; })());
    const beforeFocus = { selector: "#rm-r1" }, afterFocus = { selector: "[data-undo]" };
    const expected = structuredClone(command);
    const pending = w.action(command, label, beforeFocus, afterFocus, intent);
    command.rowIds.splice(0, 2, "r3");
    assert.equal((await pending).ok, true);
    await w.settled();
    assert.deepEqual(fake.calls.map(call => call.method), ["POST", "PUT"]);
    assert.deepEqual(fake.calls[0].body.command, expected);
    const saved = w.read().document;
    assert.deepEqual(saved.activeDraft.blocks.map(block => block.id), ["r3"]);
    if (action === "stash-group") assert.deepEqual(saved.stash[0].rows.map(block => block.id), ["r1", "r2"]);
    else assert.equal(saved.stash, undefined);
    assert.deepEqual(w.read().undo, [{ label }]);
    assert.equal(w.read().revision, 5);
    assert.deepEqual(fake.calls[1].body.document, saved);
    const undone = await w.undo();
    assert.deepEqual(undone.document, original);
    assert.deepEqual(undone.focus, beforeFocus);
    await w.settled();
    const redone = await w.redo();
    assert.deepEqual(redone.document, saved);
    assert.deepEqual(redone.focus, afterFocus);
    await w.settled();
    assert.deepEqual(fake.calls.map(call => call.method), ["POST", "PUT", "PUT", "PUT"]);
    assert.deepEqual(w.read().undo, [{ label }]);
  });
}

test("a guarded command rejected by the contract does not save or add history", async () => {
  const { w, fake } = writer({ refuse: true });
  const original = w.read().document;
  const intent = captureRowRange(original, "r1", "r1");
  const { command, label } = rowActionFor(intent, "delete");
  assert.deepEqual(await w.action(command, label, null, null, intent), { ok: false, message: "Refused." });
  await w.settled();
  assert.deepEqual(fake.calls.map(call => call.method), ["POST"]);
  assert.equal(w.read().document, original);
  assert.deepEqual(w.read().undo, []);
  assert.equal(w.read().revision, 4);
  assert.equal(w.read().message, "Refused.");
});

test("edits.action forwards guarded intent and publishes only a saved receipt", async () => {
  const { w, fake } = writer();
  const mounted = [], receipts = [];
  const edits = createEdits({ document: {}, status: {}, remount: model => { mounted.push(model); } });
  edits.attach(w);
  edits.subscribeReceipt(receipt => receipts.push(receipt));
  const intent = captureRowRange(w.read().document, "r1", "r1");
  const { command, label } = rowActionFor(intent, "delete");
  assert.deepEqual(await edits.action(command, label), { ok: false, message: staleRangeMessage });
  assert.deepEqual(receipts, [{ kind: "refusal", message: staleRangeMessage }]);
  assert.deepEqual(mounted, []);
  assert.deepEqual(fake.calls, []);
  const result = await edits.action(command, label, { rowIntent: intent });
  assert.equal(result.ok, true);
  assert.deepEqual(receipts.at(-1), { kind: "action", message: "Delete row completed.", undoToken: result.undoToken });
  assert.equal(w.read().save, "saved");
  assert.deepEqual(mounted, [w.read().document]);
  assert.deepEqual(fake.calls.map(call => call.method), ["POST", "PUT"]);
});

const gapClip = (id, version = 1) => ({ id, version, type: "visual_only",
  payload: { kind: "visual", pictureKind: "clip", audioPolicy: "mute" } });
const gapDestination = { sectionId: null, afterRowId: "a", beforeRowId: "b" };
function gapWriter({ mutate, refuse, beforePost, beforePut, initial, onChange, saveReceipt, projection } = {}) {
  const document = initial ?? { projectId, id: "doc-gap", schemaVersion: "script-document/v2",
    rowEditRevision: 17, activeDraft: { blocks: [gapClip("a", 2), gapClip("b", 3)], supportingItems: [] } };
  let saved = structuredClone(document), revision = 4, count = 0;
  const calls = [];
  const w = createScriptWriter({ projectId, head: { document, revision, digest: placementDigest(revision) },
    headers: { "X-VERA-Session": "gap-proof" }, newId: () => quoteUuid(200 + ++count),
    scheduleRetry: () => 1, cancelRetry: () => {}, onChange,
    request: async (path, init) => {
      const body = JSON.parse(init.body);
      calls.push({ path, method: init.method, body });
      if (init.method === "PUT") {
        const failed = await beforePut?.(body);
        if (failed) return { ok: false, status: 503 };
        assert.equal(body.expectedRevision, revision);
        saved = structuredClone(body.document);
        revision++;
        const receipt = { revision, digest: placementDigest(revision) };
        return { ok: true, json: async () => saveReceipt?.(receipt) ?? receipt };
      }
      if (path === "/authoring/projection") {
        assert.deepEqual(body.document, saved);
        assert.equal(body.includeTransitionMenu, true);
        return { ok: true, json: async () => structuredClone(projection) };
      }
      assert.equal(path, "/authoring/command");
      const { command, document: prior } = body;
      await beforePost?.(command);
      if (refuse?.(command)) return { ok: true, json: async () => ({ ok: false,
        diagnostics: [{ message: "Trusted evidence unavailable." }] }) };
      const next = structuredClone(prior);
      next.rowEditRevision = (prior.rowEditRevision ?? 0) + 1;
      const blocks = next.activeDraft.blocks;
      if (command.kind === "create_row") {
        assert.equal(Object.hasOwn(body, "expectedRowEditRevision"), false);
        const index = blocks.findIndex(row => row.id === command.destination.beforeRowId);
        blocks.splice(index, 0, command.row);
        for (const intent of next.rowTransitions ?? []) {
          if (intent.fromRowId === command.destination.afterRowId && intent.toRowId === command.destination.beforeRowId)
            intent.state = "needs_review";
        }
      } else if (command.kind === "fixture_change") {
        command.change === "version" ? blocks[0].version++ : blocks.splice(1, 0, gapClip("x"));
      } else if (command.kind === "set_transition_menu") {
        assert.deepEqual(prior, saved);
        assert.equal(body.expectedRowEditRevision, prior.rowEditRevision ?? 0);
        next.scriptSettings = { ...prior.scriptSettings, transitionMenu: command.menu };
        const cuts = new Set(command.removals.flatMap(removal => removal.actions.map(action => action.transitionId)));
        if (cuts.size) {
          next.rowTransitions = next.rowTransitions.filter(intent => !cuts.has(intent.id));
          if (!next.rowTransitions.length) delete next.rowTransitions;
        }
      } else {
        assert.deepEqual(prior, saved, "transition must use acknowledged head");
        assert.equal(body.expectedRowEditRevision, prior.rowEditRevision ?? 0);
        assert.equal(command.expectedFromVersion, blocks.find(row => row.id === command.fromRowId).version);
        assert.equal(command.expectedToVersion, blocks.find(row => row.id === command.toRowId).version);
        if (command.kind === "add_row_transition") {
          (next.rowTransitions ??= []).push({ id: command.transitionId, fromRowId: command.fromRowId,
            toRowId: command.toRowId, state: "active", effect: command.choice?.menuId === "resolve/native/simple/13" ? "Edge Wipe" : "Cross Dissolve",
            settings: command.choice?.settings ?? { durationFrames: 8, alignment: "center" } });
        } else if (command.kind === "edit_row_transition") {
          next.rowTransitions.find(intent => intent.id === command.transitionId).settings = command.settings;
        } else {
          assert.equal(command.kind, "remove_row_transition");
          next.rowTransitions = next.rowTransitions.filter(intent => intent.id !== command.transitionId);
          if (!next.rowTransitions.length) delete next.rowTransitions;
        }
      }
      mutate?.(next, command);
      return { ok: true, json: async () => ({ ok: true, document: next }) };
    },
  });
  return { w, calls, document, target: () => captureGap(w.read().document, gapDestination) };
}

test("exact Add row inserts one blank narration, saves once, and restores directional Undo/Redo focus", async () => {
  const { w, calls, document, target } = gapWriter();
  const result = await w.gapAction(target(), "create_row");
  assert.equal(result.ok, true);
  const [post, put] = calls;
  const { command } = post.body;
  assert.equal(command.kind, "create_row");
  assert.deepEqual(command.destination, gapDestination);
  assert.equal(command.row.text, "");
  assert.equal(command.row.type, "narration");
  assert.deepEqual(command.row.tokens, []);
  assert.deepEqual(result.focus, { rowId: command.row.id, offset: 0 });
  assert.equal(put.method, "PUT");
  assert.equal(put.body.expectedRevision, 4);
  assert.deepEqual(put.body.document.activeDraft.blocks.map(row => row.id), ["a", command.row.id, "b"]);
  assert.deepEqual(w.read().undo, [{ label: "Add row" }]);
  assert.equal(w.read().save, "saved");
  const undone = await w.undoAction(result.undoToken);
  await w.settled();
  assert.match(undone.focus.selector, /data-z20-gap-from="a".*data-z20-gap-to="b".*add-row/);
  assert.deepEqual(w.read().document, document);
  const redone = await w.redo();
  await w.settled();
  assert.deepEqual(redone.focus, result.focus);
  assert.deepEqual(w.read().document, put.body.document);
  assert.equal(calls.filter(call => call.method === "POST").length, 1);
  assert.equal(calls.filter(call => call.method === "PUT").length, 3);
});

test("Add/Remove transition use exact current versions and row revision, save host settings, Undo and Redo", async () => {
  const { w, calls, document, target } = gapWriter();
  const result = await w.gapAction(target(), "add_row_transition");
  assert.equal(result.ok, true);
  const command = calls[0].body.command;
  assert.deepEqual(calls[0].body, { document, expectedRowEditRevision: 17, command: {
    kind: "add_row_transition", transitionId: quoteUuid(201), fromRowId: "a",
    expectedFromVersion: 2, toRowId: "b", expectedToVersion: 3 } });
  assert.match(result.focus.selector, /remove-transition/);
  const added = w.read().document;
  assert.equal(added.rowTransitions[0].settings.durationFrames, 8);
  assert.equal(calls.length, 2);
  assert.equal(w.read().undo.length, 1);
  const removed = await w.gapAction(target(), "remove_row_transition");
  assert.equal(removed.ok, true);
  assert.deepEqual(calls[2].body, { document: added, expectedRowEditRevision: 18,
    command: { ...command, kind: "remove_row_transition" } });
  assert.equal(w.read().document.rowTransitions, undefined);
  assert.match(removed.focus.selector, /add-transition/);
  assert.deepEqual(w.read().undo, [{ label: "Add transition" }, { label: "Remove transition" }]);
  const undo = await w.undoAction(removed.undoToken);
  await w.settled();
  assert.deepEqual(w.read().document, added);
  assert.deepEqual(undo.focus, result.focus);
  const redo = await w.redo();
  await w.settled();
  assert.deepEqual(redo.focus, removed.focus);
  assert.equal(w.read().document.rowTransitions, undefined);
  assert.equal(calls.filter(call => call.method === "POST").length, 2);
});

test("queued transition waits for the previous PUT and uses fresh versions without retargeting", async () => {
  let release, entered;
  const hold = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const { w, calls, target } = gapWriter({ beforePut: async body => {
    if (body.expectedRevision === 4) { entered(); await hold; }
  } });
  const capture = target();
  const change = w.action({ kind: "fixture_change", change: "version" }, "Fixture edit");
  const transition = w.gapAction(capture, "add_row_transition");
  await started;
  try {
    assert.equal(calls.length, 2);
    assert.equal(w.read().save, "saving");
  } finally { release(); }
  assert.equal((await change).ok, true);
  assert.equal((await transition).ok, true);
  assert.equal(calls[2].body.expectedRowEditRevision, 18);
  assert.equal(calls[2].body.command.expectedFromVersion, 3);
  assert.equal(calls[2].body.command.expectedToVersion, 3);
  assert.equal(calls[3].body.expectedRevision, 5);
});

test("stale pair, expired ownership, restore and sorting refuse without sending divider commands", async () => {
  for (const kind of ["create_row", "add_row_transition"]) {
    const { w, calls, target } = gapWriter();
    const capture = target();
    const change = w.action({ kind: "fixture_change", change: "insert" }, "Fixture edit");
    const result = w.gapAction(capture, kind);
    await change;
    assert.equal((await result).ok, false);
    assert.equal(calls.length, 2);
    assert.equal(w.read().undo.length, 1);
  }
  const { w, calls, target } = gapWriter();
  assert.equal((await w.gapAction(target(), "create_row", { current: () => false })).ok, false);
  const basis = { projectId, documentId: w.read().document.id, revision: w.read().revision, digest: w.read().digest };
  const token = {};
  assert.equal(w.beginRestore(basis, token), true);
  assert.equal((await w.gapAction(target(), "create_row")).ok, false);
  assert.equal(w.releaseRestore(token), true);
  const lease = w.acquireSorting(w.read());
  assert.ok(lease);
  assert.equal((await w.gapAction(target(), "add_row_transition")).ok, false);
  lease.release();
  assert.equal(calls.length, 0);
});

test("duplicate click and ownership lost during preparation cannot save or create history", async () => {
  let release, entered, current = true;
  const hold = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const { w, calls, target } = gapWriter({ beforePost: async () => { entered(); await hold; } });
  const first = w.gapAction(target(), "add_row_transition", { current: () => current });
  await started;
  try {
    assert.equal((await w.gapAction(target(), "add_row_transition")).ok, false);
    assert.equal(w.beginRestore({ projectId, documentId: w.read().document.id, revision: w.read().revision,
      digest: w.read().digest }, {}), false);
    assert.equal(w.acquireSorting(w.read()), null);
    current = false;
  } finally { release(); }
  assert.equal((await first).ok, false);
  assert.equal(calls.length, 1);
  assert.equal(w.read().undo.length, 0);
});

test("host refusal and corrupt divider receipts never PUT or create history", async () => {
  for (const [kind, options] of [
    ["add_row_transition", { refuse: () => true }],
    ["add_row_transition", { mutate: next => next.rowEditRevision++ }],
    ["add_row_transition", { mutate: next => next.id = "foreign" }],
    ["add_row_transition", { mutate: next => next.rowTransitions[0].toRowId = "x" }],
    ["add_row_transition", { mutate: next => next.rowTransitions[0].settings.durationFrames = 24 }],
    ["add_row_transition", { mutate: next => next.activeDraft.blocks.reverse() }],
    ["create_row", { mutate: next => next.activeDraft.blocks.reverse() }],
    ["create_row", { mutate: next => next.activeDraft.blocks[1].text = "not blank" }],
    ["create_row", { mutate: next => next.activeDraft.supportingItems.push({ id: "unexpected" }) }],
  ]) {
    const { w, calls, document, target } = gapWriter(options);
    const result = await w.gapAction(target(), kind);
    assert.equal(result.ok, false);
    assert.equal(calls.length, 1);
    assert.deepEqual(w.read().document, document);
    assert.equal(w.read().undo.length, 0);
    assert.ok(w.read().message);
  }
});

test("Add row preserves host-reviewed transition and exact section-local insertion", async () => {
  const { w, target, document } = gapWriter();
  assert.equal((await w.gapAction(target(), "add_row_transition")).ok, true);
  const saved = w.read().document;
  assert.equal((await w.gapAction(target(), "create_row")).ok, true);
  assert.deepEqual(w.read().document.rowTransitions, [{ ...saved.rowTransitions[0], state: "needs_review" }]);
  await w.undo();
  await w.settled();
  assert.deepEqual(w.read().document, saved);
  const initial = { ...document, activeDraft: { ...document.activeDraft,
    blocks: [gapClip("a"), { id: "section", type: "section" }, gapClip("b")] } };
  const section = gapWriter({ initial });
  const destination = { sectionId: "section", afterRowId: null, beforeRowId: "b" };
  const result = await section.w.gapAction(captureGap(initial, destination), "create_row");
  assert.equal(result.ok, true);
  assert.deepEqual(section.calls[0].body.command.destination, destination);
  assert.deepEqual(section.w.read().document.activeDraft.blocks.map(row => row.id),
    ["a", "section", result.focus.rowId, "b"]);
});

test("a wrong saved revision or digest cannot produce a success receipt", async () => {
  for (const saveReceipt of [receipt => ({ ...receipt, revision: receipt.revision + 1 }),
    receipt => ({ ...receipt, digest: "not-a-saved-digest" })]) {
    const { w, target, calls } = gapWriter({ saveReceipt });
    const result = await w.gapAction(target(), "add_row_transition");
    assert.equal(result.ok, false);
    assert.equal(result.committed, true);
    assert.equal(w.read().save, "conflict");
    assert.equal(w.read().writable, false);
    assert.equal((await w.gapAction(target(), "remove_row_transition")).ok, false);
    assert.equal(calls.length, 2);
  }
});

test("failed prior save refuses transition; failed divider PUT retains one immutable mutation for retry", async () => {
  const blocked = gapWriter({ beforePut: () => true });
  await blocked.w.action({ kind: "fixture_change", change: "version" }, "Fixture edit");
  assert.equal((await blocked.w.gapAction(blocked.target(), "add_row_transition")).ok, false);
  assert.equal(blocked.calls.length, 2);
  let fail = true;
  const { w, calls, target } = gapWriter({ beforePut: () => { const result = fail; fail = false; return result; } });
  const result = await w.gapAction(target(), "add_row_transition");
  assert.equal(result.ok, false);
  assert.equal(result.committed, true);
  assert.equal(w.read().save, "failed");
  assert.equal(w.read().undo.length, 1);
  await w.retry();
  await w.settled();
  assert.equal(w.read().save, "saved");
  assert.equal(calls.length, 3);
  assert.deepEqual(calls[1].body, calls[2].body);
});

test("controller publishes saved receipt and focus, refuses IME, discards obsolete writer", async () => {
  const focused = [], receipts = [], mounts = [];
  const edits = createEdits({ document: { querySelector: selector => ({ focus: () => focused.push(selector) }) },
    status: {}, remount: async (model, restore) => { mounts.push(model); await restore(); } });
  const { w, calls, target } = gapWriter();
  edits.attach(w);
  edits.subscribeReceipt(receipt => receipts.push(receipt));
  edits.composition(true);
  assert.equal((await edits.gapAction(target(), "add_row_transition")).ok, false);
  assert.equal(calls.length, 0);
  assert.equal(receipts.at(-1).kind, "refusal");
  edits.composition(false);
  const result = await edits.gapAction(target(), "add_row_transition");
  assert.equal(result.ok, true);
  assert.deepEqual(focused, [result.focus.selector]);
  assert.deepEqual(receipts.at(-1), { kind: "action", message: "Transition added.", undoToken: result.undoToken });
  assert.equal(mounts.length, 1);
  let release, entered;
  const hold = new Promise(resolve => { release = resolve; });
  const started = new Promise(resolve => { entered = resolve; });
  const old = gapWriter({ beforePost: async () => { entered(); await hold; } });
  edits.attach(old.w);
  const pending = edits.gapAction(old.target(), "add_row_transition");
  await started;
  edits.attach(w);
  release();
  assert.equal((await pending).ok, false);
  assert.equal(old.calls.length, 1);
  assert.equal(mounts.length, 1);
  assert.equal(receipts.length, 2);
});

test("S15 placement, exact receipt adoption, Undo and Redo use Page transactions rather than document PUT", async () => {
  const payload = { kind: "visual", payloadId: "p", pictureKind: "unresolved_visual",
    source: { kind: "unresolved_visual", wantedPictureKind: "capture" } };
  const initial = { ...doc({ id: "r", type: "visual_only", payload }), id: "document" };
  const chosen = structuredClone(initial);
  chosen.activeDraft.blocks[0].payload = { ...payload, pictureKind: "capture",
    source: { kind: "capture_revision", captureId: "capture", revisionId: "capture-revision" } };
  const command = { kind: "insert_local", jobId: "job", revisionId: "capture-revision", rasterDigest: "sha256:raster",
    acknowledgeWarnings: false, expectedPreviousSelectionId: null, framing: { startPercent: 0, endPercent: 100, target: { kind: "auto" } } };
  const digestFor = r => "sha256:" + String(r).repeat(64);
  let head = { revision: 4, digest: digestFor(4), document: initial };
  const writes = [];
  const request = async (path, init) => {
    if (init.method === "GET") return { ok: true, json: async () => head };
    assert.equal(init.method, "POST");
    const body = JSON.parse(init.body);
    assert.equal(body.expectedRevision, head.revision);
    assert.equal(body.expectedDigest, head.digest);
    assert.equal(body.occurrenceId, "p");
    if (path.endsWith("/preview")) return { ok: true, json: async () => ({
      identity: { revisionId: command.revisionId, rasterDigest: command.rasterDigest }, expectedPreviousSelectionId: "selection",
    }) };
    assert.ok(path.endsWith("/page-authoring/operations"));
    writes.push(body);
    const revision = head.revision + 1;
    head = { revision, digest: digestFor(revision), document: body.command.kind === "undo" ? initial : chosen };
    return { ok: true, json: async () => ({ revision, digest: head.digest }) };
  };
  let mutation = 0;
  const writer = createScriptWriter({ projectId, head, request, headers: {}, newId: () => "mutation-" + ++mutation });
  assert.equal((await writer.pagePlace("p", command, null, { ...payload, pictureKind: "image" })).ok, false);
  assert.equal(writes.length, 0);
  assert.equal((await writer.pagePlace("p", command, null, payload)).ok, true);
  assert.deepEqual(writer.read().document, chosen);
  assert.equal((await writer.undo()).ok, true);
  assert.deepEqual(writes[1].command, { kind: "undo", originalRevision: 4, originalMutationId: writes[0].clientMutationId, originalCommand: command });
  assert.deepEqual(writer.read().document, initial);
  assert.equal((await writer.redo()).ok, true);
  assert.equal(writes[2].command.expectedPreviousSelectionId, "selection");
  assert.deepEqual(writer.read().document, chosen);
});

test("S15 placement is tried again on a newer script, and stops when the placement itself changed", async () => {
  const payload = { kind: "visual", payloadId: "p", pictureKind: "unresolved_visual",
    source: { kind: "unresolved_visual", wantedPictureKind: "capture" } };
  const digestFor = r => "sha256:" + String(r).repeat(64);
  const command = { kind: "insert_local", jobId: "job", revisionId: "rev", rasterDigest: "raster", expectedPreviousSelectionId: null };
  for (const moved of [false, true]) {
    const at = (revision, picture) => ({ revision, digest: digestFor(revision),
      document: { ...doc({ id: "r", type: "visual_only", payload: picture }), id: "document" } });
    let shared = at(4, payload);
    const writes = [];
    const live = { state: () => ({ writable: true, save: "saved", settled: true, revision: shared.revision, digest: shared.digest }),
      document: () => shared.document, labels: () => [], settledHead: async () => shared, acknowledged: async () => true,
      arrived: async () => {}, recordSaved() {} };
    const request = async (path, init) => {
      const body = JSON.parse(init.body);
      if (path.endsWith("/preview")) return { ok: true, json: async () => ({ identity: { revisionId: "rev", rasterDigest: "raster" },
        expectedPreviousSelectionId: "selection-" + body.expectedRevision }) };
      writes.push(body);
      if (writes.length === 1) {
        shared = at(5, moved ? { ...payload, pictureKind: "image" } : payload);
        return { ok: false, status: 409, json: async () => ({}) };
      }
      return { ok: true, json: async () => ({ revision: 6, digest: digestFor(6) }) };
    };
    const writer = createScriptWriter({ projectId, head: shared, request, headers: {}, live });
    assert.equal((await writer.pagePlace("p", command, null, payload)).ok, !moved);
    assert.deepEqual(writes.map(body => [body.expectedRevision, body.command.expectedPreviousSelectionId]),
      moved ? [[4, null]] : [[4, null], [5, "selection-5"]]);
    if (!moved) assert.notEqual(writes[0].clientMutationId, writes[1].clientMutationId);
  }
});

test("spelling correction uses the normal queued edit and exactly one isolated undo entry", async () => {
  const { w, fake } = writer({}, doc(row("r1", "hel")));
  globalThis.CSS ??= { escape: String };
  const document = { querySelector: () => null, activeElement: null };
  const edits = createEdits({ document, status: {}, remount: async () => {} });
  edits.attach(w);
  // The corrected word differs by a single inserted letter, so ordinary typing
  // could coalesce with an adjacent insertion. The spelling adapter must not.
  assert.equal((await edits.type("r1", "hel", "hell", 4)).ok, true);
  assert.equal((await edits.type("r1", "hell", "hello", 5, { typing: false })).ok, true);
  await w.settled();
  assert.equal(w.read().document.activeDraft.blocks[0].text, "hello");
  assert.equal(w.read().undo.length, 2);
  assert.equal(fake.calls.filter(call => call.path === "/authoring/command").length, 2);
  assert.equal((await w.undo()).ok, true);
  await w.settled();
  assert.equal(w.read().document.activeDraft.blocks[0].text, "hell");
  assert.equal(w.read().undo.length, 1);
  assert.equal((await w.redo()).ok, true);
  await w.settled();
  assert.equal(w.read().document.activeDraft.blocks[0].text, "hello");
});

const s18Cross = "resolve/native/simple/cross-dissolve";
const s18Wipe = "resolve/native/simple/13";
const s18Settings = { durationFrames: 24, alignment: "center", angle: 180 };
const s18Projection = { transitionMenuEditable: false, projectTransitions: { entries: [{ id: s18Wipe, startingDurationFrames: 24 }], defaults: {} }, transitionMenu: {
  inMenu: [{ id: s18Wipe, descriptor: { effect: "Edge Wipe" }, choices: [
    { placement: "adjacent", availability: { available: true }, settings: s18Settings },
  ] }], outsideMenu: [{ id: s18Cross, descriptor: { effect: "Cross Dissolve" } }],
} };

test("S18 explicit chooser uses the projected ID, exact qualified Edge Wipe values, and one Undo", async () => {
  const { w, calls, target, document } = gapWriter({ projection: s18Projection });
  const capture = target(), review = await w.transitionContext(capture);
  assert.ok(review);
  assert.equal(calls.length, 1);
  const id = calls[0].body.transitionDivider.transitionId;
  const result = await w.gapAction(capture, "add_row_transition", { review, menuId: s18Wipe });
  assert.equal(result.ok, true);
  assert.equal(calls[1].body.command.transitionId, id);
  assert.deepEqual(calls[1].body.command.choice, { menuId: s18Wipe, settings: s18Settings });
  assert.deepEqual(w.read().document.rowTransitions[0].settings, s18Settings);
  assert.equal(w.read().undo.length, 1);
  await w.undoAction(result.undoToken); await w.settled();
  assert.deepEqual(w.read().document, document);
});

test("S18 stale or unoffered choice never sends a command", async () => {
  const { w, calls, target } = gapWriter({ projection: s18Projection });
  const capture = target(), review = await w.transitionContext(capture);
  assert.equal((await w.gapAction(capture, "add_row_transition", { review, menuId: s18Cross })).ok, false);
  assert.equal(calls.length, 1);
  await w.action({ kind: "fixture_change", change: "version" }, "Fixture edit");
  await w.settled();
  assert.equal((await w.gapAction(capture, "add_row_transition", { review, menuId: s18Wipe })).ok, false);
  assert.equal(calls.length, 3);
});

test("S18 modern occurrence writer cannot initiate legacy project menu mutations", async () => {
  const { w, calls } = gapWriter({ projection: s18Projection });
  assert.equal(w.transitionMenuAction, undefined);
  assert.equal(calls.length, 0);
});

test("S18 occurrence edit rejects an unrelated receipt mutation, then saves exact reviewed values", async () => {
  const initial = { projectId, id: "doc-gap", schemaVersion: "script-document/v2", rowEditRevision: 17,
    activeDraft: { blocks: [gapClip("a", 2), gapClip("b", 3)], supportingItems: [] },
    rowTransitions: [{ id: "one", fromRowId: "a", toRowId: "b", effect: "Cross Dissolve", state: "active",
      settings: { durationFrames: 12, alignment: "center" } }] };
  const settings = { durationFrames: 10, alignment: "center" };
  const projection = { transitionMenuEditable: false, transitionEditSettings: initial.rowTransitions[0].settings,
    transitionMenu: { inMenu: [{ id: s18Cross, recoveries: [settings] }], outsideMenu: [] } };
  for (const corrupt of [true, false]) {
    const { w, calls, target } = gapWriter({ initial, projection, mutate: next => {
      if (corrupt) next.activeDraft.blocks[0].version++;
    } });
    const capture = target(), review = await w.transitionContext(capture);
    const result = await w.gapAction(capture, "edit_row_transition", { review, settings });
    assert.equal(result.ok, !corrupt);
    if (corrupt) {
      assert.equal(calls.length, 2);
      assert.deepEqual(w.read().document, initial);
      assert.equal(w.read().undo.length, 0);
    } else {
      assert.deepEqual(w.read().document.rowTransitions[0].settings, settings);
      await w.undoAction(result.undoToken); await w.settled();
      assert.deepEqual(w.read().document, initial);
    }
  }
});

test("#2251 selected row transform uses the queued canonical command, one saved Undo/Redo, and refuses stale or read-only work", async () => {
  const f = dragFixture();
  const source = f.a, target = f.b;
  const snapshot = captureSelection(f.document, { rowId: source.id, text: source.text, selection: { start: 6, end: 11 } });
  const intent = captureRowTransform(f.document, snapshot, "joinnext");
  const candidate = structuredClone(f.document);
  const [a, b] = candidate.activeDraft.blocks;
  const moved = a.tokens.pop();
  a.text = "alpha";
  b.text = "alpha alpha alpha";
  b.tokens = [{ ...moved, startOffset: 0, endOffset: 5 },
    ...b.tokens.map(token => ({ ...token, startOffset: token.startOffset + 6, endOffset: token.endOffset + 6 }))];
  a.version++; b.version++;
  const { w, calls } = dragWriter(f, body => {
    assert.deepEqual(body.command, { kind: "join_rows", rowId: source.id, direction: "next",
      destinationRowId: target.id, words: { startTokenId: moved.id, endTokenId: moved.id } });
    return success(candidate);
  });
  const result = await w.selectedRowTransform(intent);
  assert.equal(result.ok, true);
  assert.deepEqual(result.focus, { rowId: target.id, offset: 0 });
  assert.equal(calls[0].path, "/authoring/command");
  assert.equal(calls[1].method, "PUT");
  assert.deepEqual(w.read().document, candidate);
  assert.deepEqual(w.read().undo, [{ label: "Join to next row" }]);
  assert.equal((await w.undo()).ok, true);
  await w.settled();
  assert.deepEqual(w.read().document, f.document);
  assert.equal((await w.redo()).ok, true);
  await w.settled();
  assert.deepEqual(w.read().document, candidate);
  const count = calls.length;
  assert.equal((await w.selectedRowTransform(intent)).ok, false);
  assert.equal(calls.length, count, "a stale range sends no command");
  w.dispose();
  assert.equal((await w.selectedRowTransform(intent)).ok, false);
  assert.equal(calls.length, count, "a closed writer sends no command");

  const stale = dragFixture();
  stale.b.version++;
  const blocked = dragWriter(stale, () => { throw new Error("must not prepare a command"); });
  assert.equal((await blocked.w.selectedRowTransform(intent)).ok, false);
  assert.equal(blocked.calls.length, 0, "changed destination is refused before preparation");

  const refusal = dragWriter(f, () => ({ ok: false, diagnostics: [{ message: "A transition is between these rows." }] }));
  assert.equal((await refusal.w.selectedRowTransform(intent)).message, "A transition is between these rows.");
  assert.equal(refusal.calls.length, 1);
  assert.deepEqual(refusal.w.read().document, f.document);
  assert.deepEqual(refusal.w.read().undo, []);
});

test("#2251 live role refusal prevents preparation or commit even if access changes during preparation", async () => {
  const f = dragFixture();
  const snapshot = captureSelection(f.document, { rowId: f.a.id, text: f.a.text, selection: { start: 6, end: 11 } });
  const intent = captureRowTransform(f.document, snapshot, "joinnext");
  const head = { document: f.document, revision: 4, digest: "initial" };
  let writable = false, calls = 0, commits = 0;
  const live = {
    state: () => ({ writable, save: "saved", settled: true, revision: head.revision, digest: head.digest }),
    document: () => head.document, labels: () => [], acknowledged: async () => true,
    commit: () => { commits++; return true; },
  };
  const w = createScriptWriter({ projectId, head, live, headers: {}, request: async () => {
    calls++;
    writable = false;
    const next = structuredClone(head.document);
    next.activeDraft.blocks[0].version++;
    return { ok: true, json: async () => success(next) };
  } });
  assert.equal((await w.selectedRowTransform(intent)).ok, false);
  assert.equal(calls, 0);
  writable = true;
  assert.equal((await w.selectedRowTransform(intent)).ok, false);
  assert.equal(calls, 1);
  assert.equal(commits, 0);
  assert.deepEqual(w.read().document, f.document);
  assert.deepEqual(w.read().undo, []);
});

test("direct group Restore uses one atomic group command and one verified Undo/Redo step", async () => {
  const { w, before, after, calls } = placementWriter({ group: true });
  const intent = { ...captureStashGroupPlacement(before, "group-1", placementGap), kind: "place_stash_group" };
  assert.deepEqual(intent.rowIds, ["saved", "saved2"]);
  const partial = { ...intent, rowIds: ["saved"] };
  assert.equal((await w.placement(partial, "Restore group", placementFocus)).ok, false);
  assert.equal(calls.length, 0);
  assert.equal((await w.placement(intent, "Restore group", placementFocus)).ok, true);
  assert.deepEqual(calls[0].body.operation, { kind: "place_stash_group", groupId: "group-1", destination: placementGap });
  assert.deepEqual(w.read().document, after);
  assert.deepEqual(w.read().undo, [{ label: "Restore group" }]);
  assert.deepEqual((await w.undo()).focus, placementFocus.undoFocus);
  await w.settled();
  assert.deepEqual(w.read().document, before);
  assert.deepEqual((await w.redo()).focus, placementFocus.redoFocus);
  await w.settled();
  assert.deepEqual(w.read().document, after);
});

test("direct Restore cannot write during the history restore lock", async () => {
  const { w, before, calls } = placementWriter();
  const intent = captureSavedPlacement(before, "restore_stash_rows", ["saved"], placementGap);
  assert.equal(w.beginRestore({ projectId, documentId: before.id, revision: 4, digest: placementDigest(4) }, {}), true);
  assert.equal((await w.placement(intent, "Restore saved")).ok, false);
  assert.equal(calls.length, 0);
  assert.equal(w.read().undo.length, 0);
});

test("#2249 an unavailable configured quote template has a specific refusal and cannot save", async () => {
  const { w, card, calls, target, document } = quoteWriter({ unavailableTemplate: true });
  const result = await w.placeQuote(card, await target());
  assert.equal(result.ok, false);
  assert.equal(result.message, "The saved quote template is unavailable. New quotes cannot use it.");
  assert.equal(calls.length, 1);
  assert.deepEqual(w.read().document, document);
  assert.equal(w.read().undo.length, 0);
});

test("#2252 the writer sends one exact word cut and one save, Undo restores both, stale/refused cuts never save", async () => {
  const f = dragFixture();
  const snapshot = captureSelection(f.document, { rowId: f.a.id, text: f.a.text, selection: { start: 6, end: 11 } });
  const intent = captureStashSelection(f.document, snapshot);
  const candidate = structuredClone(f.document);
  const a = candidate.activeDraft.blocks[0], moved = a.tokens.pop();
  a.text = "alpha"; a.version++;
  candidate.stash = [{ id: dragId(101), rows: [{ ...a, id: dragId(102), text: "alpha",
    tokens: [{ ...moved, startOffset: 0, endOffset: 5 }] }], supportingItems: [] }];
  const { w, calls } = dragWriter(f, body => {
    assert.deepEqual(body.command, { kind: "stash_selected_words", rowId: f.a.id,
      words: { startTokenId: moved.id, endTokenId: moved.id }, bundleId: dragId(101), stashRowId: dragId(102) });
    return success(candidate);
  });
  assert.equal((await w.selectedRowTransform(intent)).ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].method, "PUT");
  assert.deepEqual(calls[1].body.document, candidate);
  assert.deepEqual(w.read().undo, [{ label: "Stash words" }]);
  assert.equal((await w.selectedRowTransform(intent)).ok, false);
  assert.equal(calls.length, 2, "stale selected words never prepare or save again");
  assert.equal((await w.undo()).ok, true);
  await w.settled();
  assert.deepEqual(w.read().document, f.document);
  assert.equal(calls.length, 3);
  const refused = dragWriter(f, () => ({ ok: false, diagnostics: [{ message: "An anchor crosses the cut." }] }));
  assert.equal((await refused.w.selectedRowTransform(intent)).message, "An anchor crosses the cut.");
  assert.equal(refused.calls.length, 1);
  assert.deepEqual(refused.w.read().undo, []);
  assert.deepEqual(refused.w.read().document, f.document);
  w.dispose(); refused.w.dispose();
});

test("article presentation uses exact saved word witnesses and one queued Page write with Undo and Redo", async () => {
  const card = { rowId: "r", occurrenceId: "slot", payloadId: "p" };
  const pin = { captureId: "capture", revisionId: "capture-revision", rasterDigest: "sha256:raster" };
  const payload = { kind: "visual", payloadId: "p", pictureKind: "capture",
    source: { kind: "capture_revision", captureId: pin.captureId, revisionId: pin.revisionId,
      identity: { rasterDigest: pin.rasterDigest } } };
  const document = { ...doc({ ...row("r", "The light"), version: 1,
    primaryVisualSequence: { slots: [{ id: "slot", kind: "content", payload }] } }), id: "document", rowEditRevision: 0 };
  const digestFor = r => "sha256:" + String(r).repeat(64);
  let head = { revision: 4, digest: digestFor(4), document };
  const anchor = { blockId: "r", tokenId: "word", quotedWord: "The", affinity: "before", anchorVersion: 1 };
  const ref = { tokenId: "word", transcriptVersionId: "document", trackId: "r", trackVersion: 1 };
  const word = { ordinal: 0, text: "The", ref };
  const frame = { id: "frame", first: word, last: word, crop: { x: 0, y: 0, width: 1920 }, outgoing: "ease" };
  const project = () => ({ kind: "article", anchors: [anchor],
    identity: { projectId, documentId: "document", rowId: "r", rowVersion: 1, payloadId: "p", placementId: "p",
      revision: head.revision, digest: head.digest, rowEditRevision: head.document.rowEditRevision },
    saved: { capture: pin, frames: [frame], groups: [] }, capture: { pin },
    timing: { status: "word", sourceBasis: { holds: [{ text: "The", ref }] } }, resolution: { status: "ready" } });
  const writes = [];
  const request = async (path, init) => {
    if (init.method === "GET") return { ok: true, json: async () => head };
    const body = JSON.parse(init.body);
    assert.equal(body.expectedRevision, head.revision);
    assert.equal(body.expectedDigest, head.digest);
    assert.equal(body.occurrenceId, "p");
    if (path.endsWith("/article-presentation")) return { ok: true, json: async () => project() };
    assert.ok(path.endsWith("/operations"));
    writes.push(body);
    const next = structuredClone(head.document);
    next.rowEditRevision++;
    const p = next.activeDraft.blocks[0].primaryVisualSequence.slots[0].payload;
    if (body.command.kind === "undo") delete p.articlePresentation;
    else p.articlePresentation = body.command.presentation;
    head = { revision: head.revision + 1, digest: digestFor(head.revision + 1), document: next };
    return { ok: true, json: async () => ({ revision: head.revision, digest: head.digest }) };
  };
  const writer = createScriptWriter({ projectId, head, request, headers: {} });
  const basis = await writer.articlePresentation(card);
  assert.ok(basis);
  const bad = { ...frame, first: { ...word, text: "different" } };
  assert.equal((await writer.setArticlePresentation(card, basis, [bad], [], "Framing")).ok, false);
  assert.equal(writes.length, 0);
  assert.equal((await writer.setArticlePresentation(card, basis, [frame], [], "Framing")).ok, true);
  assert.deepEqual(writes[0].command.presentation.frames[0].first, anchor);
  assert.equal(writes[0].command.presentation.captureVersion, pin.revisionId);
  assert.equal((await writer.setArticlePresentation(card, basis, [frame], [], "Framing")).ok, false);
  assert.equal(writes.length, 1);
  assert.equal(writer.articleHistoryAvailable(card, "undo"), true);
  assert.equal((await writer.undo()).ok, true);
  assert.equal(writes[1].command.kind, "undo");
  assert.equal(writer.articleHistoryAvailable(card, "redo"), true);
  assert.equal((await writer.redo()).ok, true);
  assert.deepEqual(writes[2].command, writes[0].command);
});

test("article projection refuses an independently stale head, owner or raster witness", async () => {
  const { articleProjectionMatches } = await import("../../packages/project-service-host/browser/next/article-presentation-model.js");
  const pin = { captureId: "capture", revisionId: "saved-revision", rasterDigest: "sha256:raster" };
  const card = { rowId: "r", occurrenceId: "slot", payloadId: "p" };
  const payload = { kind: "visual", payloadId: "p", pictureKind: "capture",
    source: { kind: "capture_revision", captureId: pin.captureId, revisionId: pin.revisionId,
      identity: { rasterDigest: pin.rasterDigest } } };
  const document = { ...doc({ ...row("r", "The light"), version: 2,
    primaryVisualSequence: { slots: [{ id: "slot", kind: "content", payload }] } }), id: "document", rowEditRevision: 3 };
  const head = { revision: 4, digest: "sha256:" + "4".repeat(64), document };
  const projection = { kind: "article", identity: { projectId, documentId: document.id, rowId: "r", rowVersion: 2,
    payloadId: "p", placementId: "p", revision: head.revision, digest: head.digest, rowEditRevision: 3 },
    saved: { capture: pin }, capture: { pin } };
  const matches = (candidate, target = card) => articleProjectionMatches(head, projectId, target, candidate);
  assert.equal(matches(projection), true);
  for (const [key, value] of Object.entries({ revision: 3, digest: "sha256:" + "3".repeat(64),
    projectId: "other-project", documentId: "other-document", rowId: "other-row",
    rowVersion: 1, rowEditRevision: 2, payloadId: "other-payload", placementId: "other-placement" })) {
    assert.equal(matches({ ...projection, identity: { ...projection.identity, [key]: value } }), false, key);
  }
  for (const [key, value] of Object.entries({ captureId: "other-capture", revisionId: "other-revision", rasterDigest: "sha256:other" })) {
    const wrong = { ...pin, [key]: value };
    assert.equal(matches({ ...projection, saved: { capture: wrong } }), false, "saved " + key);
    assert.equal(matches({ ...projection, capture: { pin: wrong } }), false, "picture " + key);
  }
  assert.equal(matches(projection, { ...card, occurrenceId: "other-slot" }), false);
});

test("article shot preview samples eased motion, cuts and early highlight fade-out", async () => {
  const { sampleArticle } = await import("../../packages/project-service-host/browser/next/article-presentation-player.js");
  const input = { page: { width: 1280 }, use: { startSeconds: 0, endSeconds: 5 },
    frames: [
      { crop: { x: -160, y: 0, width: 1600 }, hold: { startSeconds: 0, endSeconds: 1 }, outgoing: "ease" },
      { crop: { x: 100, y: 50, width: 1000 }, hold: { startSeconds: 3, endSeconds: 5 } },
    ], groups: [{ onSeconds: 1, offSeconds: 1.2, fadeInSeconds: .4, fadeOutSeconds: .4, boxes: [] }] };
  assert.deepEqual(sampleArticle(input, 0).crop, input.frames[0].crop);
  assert.deepEqual(sampleArticle(input, 2).crop, { x: -30, y: 25, width: 1300 });
  assert.equal(sampleArticle(input, 1.5).crop.width, 1506.25);
  assert.ok(Math.abs(sampleArticle(input, 1.4).groups[0].opacity - .25) < 1e-9);
  assert.equal(sampleArticle(input, 2).dimOpacity, 0);
  input.frames[0].outgoing = "cut";
  assert.deepEqual(sampleArticle(input, 2).crop, input.frames[0].crop);
  assert.deepEqual(sampleArticle(input, 3).crop, input.frames[1].crop);
});

test("article shared controller sends one matched framing and imports a Research highlight", async () => {
  const { createPresentationEditorController } = await import("../../packages/project-service-host/browser/next/youtube-presentation-editor.js");
  const track = { transcriptVersionId: "doc", trackId: "row", trackVersion: 1 };
  const words = [0,1,2,3].map(i => ({ id: "word"+i, text: "word"+i, startSeconds: i, endSeconds: i+1 }));
  const holds = words.map((word,i) => ({ ref: { ...track, tokenId: word.id }, text: word.text,
    playerOnset: { numerator: i, denominator: 1 } }));
  const anchor = i => ({ ref: holds[i].ref, text: holds[i].text, ordinal: i });
  const pin = { captureId: "capture", revisionId: "version", rasterDigest: "hash" };
  const frame = { id: "frame", first: anchor(0), last: anchor(0), crop: { x: 0, y: 0, width: 1280 }, outgoing: "ease", preset: "wide", automatic: true };
  const group = { id: "group", on: anchor(1), boxes: [{ id: "box", x: 10, y: 20, width: 50, height: 40 }], fadeInSeconds: .3, fadeOutSeconds: .3 };
  const fit = { x: 0, y: 10, width: 640 }, use = { startSeconds: 0, endSeconds: 4 };
  const projection = { kind: "article", identity: { revision: 1, rowEditRevision: 0 },
    saved: { enabled: true, capture: pin, template: null, frames: [frame], groups: [group] },
    capture: { pin, width: 1280, height: 1600 }, captureStatus: "ready", pageWidth: 1280, pageHeight: 1600,
    timing: { status: "word", sourceBasis: { track, holds } },
    resolution: { status: "ready", frames: [{ id: frame.id, label: "1", status: "active" }], groups: [{ id: group.id, label: "1", status: "active" }] },
    timeline: { use, footage: use, words, holds: [{ id: frame.id, startSeconds: 0, endSeconds: 1 }],
      highlights: [{ id: group.id, startSeconds: 1, endSeconds: 4, status: "active" }] },
    matchFramings: [{ id: group.id, label: "Highlight 1", crop: fit, groupIds: [group.id] }],
    savedHighlights: [{ id: "research", name: "Saved", boxes: group.boxes }], framings: [] };
  const writes = [];
  let nextId = 0;
  const controller = createPresentationEditorController({ projection, current: () => true, publish: () => {}, intent: () => {}, close: () => {},
    newId: () => "new-" + ++nextId,
    commit: async (before, frames, groups, label) => {
      writes.push({ frames, groups, label });
      const next = { ...before, identity: { revision: before.identity.revision + 1, rowEditRevision: before.identity.rowEditRevision + 1 },
        saved: { ...before.saved, frames, groups }, resolution: { ...before.resolution,
          groups: groups.map(g => ({ id: g.id, label: "1", status: "active" })) },
        timeline: { ...before.timeline, highlights: groups.map(g => ({ id: g.id, startSeconds: g.on.ordinal, endSeconds: 4, status: "active" })) } };
      return { ok: true, projection: next };
    } });
  controller.capture("blob:synthetic");
  controller.viewportCallbacks.onSelect({ kind: "frame", id: "frame" });
  controller.matchFraming("group");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 1);
  assert.deepEqual(writes[0].frames[0].crop, fit);
  assert.deepEqual(writes[0].frames[0].matchedGroupIds, ["group"]);
  assert.equal(writes[0].frames[0].preset, undefined);
  controller.timelineCallbacks.onAdd({ kind: "highlight", wordId: "word2" });
  controller.importHighlight("research");
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(writes.length, 2);
  const imported = writes[1].groups[1];
  assert.deepEqual(imported.on, anchor(2));
  assert.notEqual(imported.boxes[0].id, group.boxes[0].id);
  assert.equal(imported.boxes[0].width, group.boxes[0].width);
});

test("article estimated preview clock seeks, pauses, resumes and clamps to the requested end", async () => {
  const { createArticlePreviewClock } = await import("../../packages/project-service-host/browser/next/article-presentation-player.js");
  assert.equal(createArticlePreviewClock({ startSeconds: 2, endSeconds: 2 }), null);
  const clock = createArticlePreviewClock({ startSeconds: 2, endSeconds: 7 });
  assert.equal(clock.time, 2);
  clock.seek(4);
  clock.play(clock.time, 6);
  clock.advance(100);
  clock.advance(600);
  assert.equal(clock.time, 4.5);
  clock.pause();
  clock.advance(1600);
  assert.equal(clock.time, 4.5);
  clock.play(clock.time, 6);
  clock.advance(2000);
  clock.advance(4000);
  assert.equal(clock.time, 6);
  assert.equal(clock.playing, false);
  clock.seek(100);
  assert.equal(clock.time, 7);
  clock.seek(-1);
  assert.equal(clock.time, 2);
  clock.play(7, 7);
  assert.equal(clock.playing, false);
  clock.seek(NaN);
  assert.equal(clock.time, 2);
});

test("article preview painter reuses sampled crop and repaints strongest overlapping highlights last", async () => {
  const { paintArticleFrame } = await import("../../packages/project-service-host/browser/next/article-presentation-player.js");
  const calls = [], image = {};
  const ctx = {
    fillRect(...args) { calls.push(["fill", this.fillStyle, ...args]); },
    drawImage(...args) { calls.push(["image", ...args]); },
    save() { calls.push(["save"]); }, beginPath() {},
    rect(...args) { calls.push(["rect", ...args]); }, clip() {},
    restore() { calls.push(["restore"]); },
  };
  const input = { page: { width: 1000, height: 1200 },
    frames: [{ crop: { x: -100, y: 20, width: 1000 }, hold: { startSeconds: 0, endSeconds: 5 } }],
    groups: [
      { boxes: [{ x: 50, y: 40, width: 100, height: 20 }], onSeconds: 0, fadeInSeconds: 1 },
      { boxes: [{ x: 100, y: 40, width: 100, height: 20 }], onSeconds: 0, fadeInSeconds: 2 },
    ] };
  paintArticleFrame(ctx, image, input, 1, 1000, 562.5);
  assert.deepEqual(calls.filter(c => c[0] === "image"), Array(3).fill(["image", image, 100, -20, 1000, 1200]));
  assert.deepEqual(calls.filter(c => c[0] === "rect"), [["rect", 200, 20, 100, 20], ["rect", 150, 20, 100, 20]]);
  assert.deepEqual(calls.filter(c => c[0] === "fill" && c[1].startsWith("rgba")).map(c => c[1]), ["rgba(0,0,0,0.55)", "rgba(0,0,0,0.275)", "rgba(0,0,0,0)"]);
});

function automaticGapFixture({ fail = false, sharedMode = false, staleAttempts = 0,
  placementRace = null, undoRace = false } = {}) {
  const f = dragFixture();
  const rowId = dragId(130), payloadId = dragId(131), mediaReferenceId = dragId(132);
  const pending = { id: rowId, type: "visual_only", version: 1, researchGapAudioDefaultPending: true,
    researchClip: { researchProjectId: f.item.projectId, clipId: f.item.clipId, clipVersion: f.item.clipVersion },
    payload: { kind: "visual", payloadId, pictureKind: "unresolved_visual",
      source: { kind: "unresolved_visual", description: "Research clip" }, audioPolicy: "mute" },
    visualOnlyTiming: { kind: "visual_only" } };
  const destination = { sectionId: null, afterRowId: f.a.id, beforeRowId: f.b.id };
  const intent = { kind: "library-gap", source: f.copy.source, target: captureLibraryGap(f.document, destination) };
  const digestFor = rev => "sha256:" + rev.toString(16).padStart(64, "0");
  let head = { document: f.document, revision: 4, digest: digestFor(4) };
  const advance = document => { const revision = head.revision + 1; head = { document: structuredClone(document), revision, digest: digestFor(revision) }; };
  const calls = [], states = [], history = [], inserts = [], puts = [];
  let mutation = 150, attemptedReceipt;
  const peerEdit = () => {
    const typed = structuredClone(head.document);
    typed.activeDraft.blocks[0].text = "Peer words during placement";
    typed.rowEditRevision++;
    advance(typed);
  };
  let release, started;
  const gate = new Promise(resolve => { release = resolve; });
  const began = new Promise(resolve => { started = resolve; });
  const response = (value, status = 200) => ({ ok: status === 200, status, json: async () => value });
  const live = sharedMode ? {
    state: () => ({ ...head, settled: true, save: "saved", writable: true }),
    document: () => head.document, labels: () => [], acknowledged: async () => true,
    commit: (_entry, next) => { advance(next); return true; },
    settledHead: async () => head, shownHead: async () => head, arrived: async revision => head.revision >= revision, close() {},
    recordSaved: (label, entry) => history.push({ label, ...entry }),
  } : undefined;
  const w = createScriptWriter({ projectId, head, live, headers: {}, libraryCatalog: f.catalog,
    newId: () => dragId(mutation++), onChange: state => states.push(state),
    request: async (path, init) => {
      const body = init.body ? JSON.parse(init.body) : null;
      if (path === "/authoring/research-insert") {
        inserts.push(body);
        if (placementRace === "prepare") { placementRace = null; peerEdit(); }
        const next = structuredClone(body.document);
        next.activeDraft.blocks.splice(1, 0, structuredClone(pending));
        next.rowEditRevision++;
        return response(success(next));
      }
      if (path === "/authoring/command") {
        const { command } = body;
        assert.equal(command.kind, "set_visual_only_clip_audio_policy");
        assert.equal(body.expectedRowEditRevision, head.document.rowEditRevision);
        const next = structuredClone(body.document);
        const row = next.activeDraft.blocks.find(block => block.id === command.rowId);
        assert.equal(row.payload.payloadId, command.payloadId);
        assert.equal(row.payload.audioPolicy, command.expectedPolicy);
        assert.equal(row.version, command.expectedRowVersion);
        row.payload.audioPolicy = command.policy;
        row.version++;
        next.rowEditRevision++;
        return response(success(next));
      }
      if (init.method === "PUT") {
        puts.push(body);
        if (placementRace === "put") { placementRace = null; peerEdit(); return response({ error: "version_conflict" }, 409); }
        if (undoRace && !body.document.activeDraft.blocks.some(row => row.id === rowId)) {
          undoRace = false;
          peerEdit();
          return response({ error: "version_conflict" }, 409);
        }

        if (placementRace === "unknown" || placementRace === "lost") {
          if (placementRace === "lost") {
            advance(body.document);
            attemptedReceipt = { ...head, projectId, attribution: { clientMutationId: body.clientMutationId } };
          }
          placementRace = "redelivery";
          throw Error("Lost reply");
        }
        if (placementRace === "redelivery") { placementRace = null; return response({ error: "version_conflict" }, 409); }
        assert.equal(body.expectedRevision, head.revision);
        advance(body.document);
        return response({ projectId, clientMutationId: body.clientMutationId, revision: head.revision, digest: head.digest });
      }
      if (init.method === "GET") return path.includes("/history/") ?
        (attemptedReceipt ? response(attemptedReceipt) : response({}, 404)) : response(head);
      assert.equal(path, "/authoring/research-media");
      calls.push(body);
      started(init.signal);
      await gate;
      if (fail) return response({ error: "unavailable" }, fail === true ? 422 : fail);
      if (staleAttempts > 0) {
        staleAttempts--;
        const typed = structuredClone(head.document);
        typed.activeDraft.blocks[0].text = "Edit " + staleAttempts;
        typed.rowEditRevision++;
        advance(typed);
        return response({ error: "research_media_stale" }, 409);
      }
      if (init.signal.aborted || body.expectedRevision !== head.revision) return response({ error: "research_media_stale" }, 409);
      const next = structuredClone(head.document), row = next.activeDraft.blocks.find(block => block.id === rowId);
      assert.deepEqual(row, pending);
      row.frameBinding = { clipId: f.item.clipId, clipVersion: f.item.clipVersion, mediaReferenceId };
      row.payload = { ...row.payload, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId }, audioPolicy: "full" };
      row.visualOnlyTiming.selectedSourceRange = { startFrame: 0, durationFrames: 111 };
      delete row.researchGapAudioDefaultPending;
      row.version++; next.rowEditRevision++;
      advance(next);
      return response({ projectId, revision: head.revision, digest: head.digest });
    } });
  return { w, intent, rowId, payloadId, calls, states, history, inserts, puts, began, release, advance, getHead: () => head };
}

test("#2569 acknowledged new gap binds exact saved owner once, refreshes, and is one undo", async () => {
  const f = automaticGapFixture();
  const placed = await f.w.drag(f.intent);
  assert.equal(placed.ok, true);
  await f.began;
  assert.deepEqual(f.w.read().gapPreparation, [{ rowId: f.rowId, payloadId: f.payloadId, status: "pending" }]);
  const joined = f.w.bindFootage(f.w.read(), { clipRowId: f.rowId });
  f.release();
  assert.equal((await placed.preparation).ok, true);
  assert.equal((await joined).ok, true);
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].expectedRevision, 5);
  assert.equal(f.calls[0].expectedRowEditRevision, 14);
  assert.equal(f.calls[0].clipRowId, f.rowId);
  assert.equal(f.w.read().revision, 6);
  assert.deepEqual(f.w.read().gapPreparation, []);
  const bound = f.w.read().document;
  assert.equal(bound.activeDraft.blocks[1].payload.audioPolicy, "full");
  assert.ok(f.states.some(state => state.revision === 6 && state.document.activeDraft.blocks[1].payload.audioPolicy === "full"));
  assert.deepEqual(f.w.read().undo, [{ label: "Add footage" }]);
  await f.w.undo(); await f.w.settled();
  assert.ok(!f.w.read().document.activeDraft.blocks.some(row => row.id === f.rowId));
  await f.w.redo(); await f.w.settled();
  assert.deepEqual(f.w.read().document, bound);
  assert.equal(f.calls.length, 1);
});

test("#2569 failure keeps the saved row muted and reports actionable preparation failure", async () => {
  const f = automaticGapFixture({ fail: true });
  const placed = await f.w.drag(f.intent);
  await f.began;
  f.release();
  assert.equal((await placed.preparation).ok, false);
  assert.deepEqual(f.w.read().gapPreparation, [{ rowId: f.rowId, payloadId: f.payloadId, status: "failed" }]);
  assert.equal(f.w.read().document.activeDraft.blocks[1].payload.audioPolicy, "mute");
  assert.equal(f.w.read().revision, 5);
  assert.equal(f.calls.length, 1);
});

test("#2569 a shared owner removed while preparation runs cancels and never retries", async () => {
  const f = automaticGapFixture({ sharedMode: true });
  const placed = await f.w.drag(f.intent);
  assert.equal(placed.ok, true);
  const signal = await f.began;
  const next = structuredClone(f.getHead().document);
  next.activeDraft.blocks = next.activeDraft.blocks.filter(row => row.id !== f.rowId);
  next.rowEditRevision++;
  f.advance(next);
  f.w.refresh();
  assert.equal(signal.aborted, true);
  f.release();
  assert.equal((await placed.preparation).ok, false);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(f.w.read().gapPreparation, []);
  assert.deepEqual(f.w.read().document, next);
});

test("#2569 shared stale-head refusal retries only the same unchanged owner once", async () => {
  const f = automaticGapFixture({ sharedMode: true });
  const placed = await f.w.drag(f.intent);
  assert.equal(placed.ok, true);
  await f.began;
  const next = structuredClone(f.getHead().document);
  next.activeDraft.blocks[0].text = "A concurrent edit";
  next.rowEditRevision++;
  f.advance(next);
  f.w.refresh();
  f.release();
  assert.equal((await placed.preparation).ok, true);
  assert.equal(f.calls.length, 2);
  assert.deepEqual(f.calls.map(call => [call.clipRowId, call.expectedRevision]), [[f.rowId, 5], [f.rowId, 6]]);
  assert.equal(f.w.read().document.activeDraft.blocks[0].text, "A concurrent edit");
  assert.equal(f.w.read().document.activeDraft.blocks[1].payload.audioPolicy, "full");
  assert.deepEqual(f.w.read().gapPreparation, []);
});

test("#2569 continued typing through several saved revisions still binds and Undo preserves the words", async () => {
  const f = automaticGapFixture({ sharedMode: true, staleAttempts: 3 });
  const placed = await f.w.drag(f.intent);
  assert.equal(placed.ok, true);
  await f.began;
  f.release();
  assert.equal((await placed.preparation).ok, true);
  assert.equal(f.calls.length, 4);
  const bound = structuredClone(f.getHead().document.activeDraft.blocks[1]);
  assert.equal(bound.payload.audioPolicy, "full");
  assert.equal(f.getHead().document.activeDraft.blocks[0].text, "Edit 0");
  assert.equal(f.history.length, 1);
  assert.equal((await f.history[0].replay("undo")).ok, true);
  assert.ok(!f.getHead().document.activeDraft.blocks.some(row => row.id === f.rowId));
  assert.equal(f.getHead().document.activeDraft.blocks[0].text, "Edit 0");
  assert.equal((await f.history[0].replay("redo")).ok, true);
  assert.deepEqual(f.getHead().document.activeDraft.blocks[1], bound);
  assert.equal(f.calls.length, 4);
});

test("#2569 retries placement Undo on a newer saved head without losing concurrent narration", async () => {
  const f = automaticGapFixture({ sharedMode: true, undoRace: true });
  const placed = await f.w.drag(f.intent);
  assert.equal(placed.ok, true);
  await f.began;
  f.release();
  assert.equal((await placed.preparation).ok, true);
  assert.equal((await f.history[0].replay("undo")).ok, true);
  assert.ok(!f.getHead().document.activeDraft.blocks.some(row => row.id === f.rowId));
  assert.equal(f.getHead().document.activeDraft.blocks[0].text, "Peer words during placement");
  assert.deepEqual(f.puts.map(write => write.expectedRevision), [4, 6, 7]);
});

test("#2569 Undo sound, then Undo and Redo placement, keep another writer's words", async () => {
  const f = automaticGapFixture({ sharedMode: true });
  const placed = await f.w.drag(f.intent);
  assert.equal(placed.ok, true);
  await f.began;
  f.release();
  assert.equal((await placed.preparation).ok, true);
  const rowNow = () => f.getHead().document.activeDraft.blocks.find(row => row.id === f.rowId);
  const bound = rowNow();
  assert.equal(bound.payload.audioPolicy, "full");
  assert.equal((await f.w.visual(bound.id, { kind: "set_visual_only_clip_audio_policy",
    rowId: bound.id, payloadId: bound.payload.payloadId, expectedRowVersion: bound.version,
    expectedPolicy: "full", policy: "mute" }, "Change clip sound")).ok, true);
  assert.equal(rowNow().payload.audioPolicy, "mute");

  const peerDocument = structuredClone(f.getHead().document);
  peerDocument.activeDraft.blocks[0].text = "Peer narration remains";
  peerDocument.rowEditRevision++;
  f.advance(peerDocument);
  assert.deepEqual(f.history.map(({ label }) => label), ["Add footage", "Change clip sound"]);
  assert.equal((await f.history[1].replay("undo")).ok, true);
  assert.equal(rowNow().payload.audioPolicy, "full");
  assert.equal(rowNow().version, bound.version + 2);
  const restoredSound = rowNow();

  assert.equal((await f.history[0].replay("undo")).ok, true);
  assert.equal(rowNow(), undefined);
  assert.equal(f.getHead().document.activeDraft.blocks[0].text, "Peer narration remains");
  assert.equal((await f.history[0].replay("redo")).ok, true);
  assert.deepEqual(rowNow(), restoredSound);
  assert.equal((await f.history[1].replay("redo")).ok, true);
  assert.equal(rowNow().payload.audioPolicy, "mute");
  assert.equal(f.getHead().document.activeDraft.blocks[0].text, "Peer narration remains");
});

test("#2569 local stale or failed automatic attachment leaves an unchanged saved editor writable", async () => {
  for (const fail of [409, 500]) {
    const f = automaticGapFixture({ fail });
    const placed = await f.w.drag(f.intent);
    await f.began;
    f.release();
    assert.equal((await placed.preparation).ok, false);
    assert.equal(f.w.read().writable, true);
    assert.equal(f.w.read().save, "saved");
    assert.deepEqual(f.w.read().gapPreparation, [{ rowId: f.rowId, payloadId: f.payloadId, status: "failed" }]);
  }
});

for (const placementRace of ["prepare", "put"]) {
  test(`#2569 shared gap re-prepares on peer typing during ${placementRace}`, async () => {
    const f = automaticGapFixture({ sharedMode: true, placementRace });
    const placed = await f.w.drag(f.intent);
    assert.equal(placed.ok, true);
    await f.began;
    f.release();
    assert.equal((await placed.preparation).ok, true);
    assert.equal(f.inserts.length, 2);
    assert.equal(f.puts.length, placementRace === "put" ? 2 : 1);
    assert.equal(f.inserts[1].document.activeDraft.blocks[0].text, "Peer words during placement");
    assert.equal(f.getHead().document.activeDraft.blocks[0].text, "Peer words during placement");
    assert.equal(f.getHead().document.activeDraft.blocks.filter(row => row.id === f.rowId).length, 1);
    assert.equal(f.history.length, 1);
    assert.equal((await f.history[0].replay("undo")).ok, true);
    assert.ok(!f.getHead().document.activeDraft.blocks.some(row => row.id === f.rowId));
    assert.equal(f.getHead().document.activeDraft.blocks[0].text, "Peer words during placement");
  });
}

test("#2569 gap retry never submits another mutation when the earlier save is unconfirmed", async () => {
  const f = automaticGapFixture({ sharedMode: true, placementRace: "unknown" });
  const placed = await f.w.drag(f.intent);
  assert.equal(placed.ok, false);
  assert.match(placed.message, /could not be confirmed/);
  assert.equal(f.inserts.length, 1);
  assert.equal(f.puts.length, 2);
  assert.deepEqual(f.puts[0], f.puts[1]);
  assert.equal(f.history.length, 0);
  assert.equal(f.calls.length, 0);
});

test("#2569 gap retry recognizes its own saved receipt after a lost reply, without duplicate placement", async () => {
  const f = automaticGapFixture({ sharedMode: true, placementRace: "lost" });
  const placed = await f.w.drag(f.intent);
  assert.equal(placed.ok, true);
  await f.began;
  f.release();
  assert.equal((await placed.preparation).ok, true);
  assert.equal(f.inserts.length, 1);
  assert.equal(f.puts.length, 2);
  assert.deepEqual(f.puts[0], f.puts[1]);
  assert.equal(f.history.length, 1);
  assert.equal(f.getHead().document.activeDraft.blocks.filter(row => row.id === f.rowId).length, 1);
});

for (const refused of [false, true])
test(refused ? "#2594 a preparation that cannot finish says nothing; opening or pressing tries again"
  : "#2594 a clip placed on words saves its frame range and stays one Undo", async () => {
  const f = dragFixture();
  const payloadId = dragId(131), slotId = dragId(133), mediaReferenceId = dragId(132);
  let head = { document: f.document, revision: 4, digest: "sha256:" + "4".repeat(64) };
  const advance = document => { head = { document: structuredClone(document), revision: head.revision + 1,
    digest: "sha256:" + String(head.revision + 1).repeat(64) }; };
  const binds = [];
  const response = (value, status = 200) => ({ ok: status === 200, status, json: async () => value });
  const w = createScriptWriter({ projectId, head: { ...head }, headers: {}, libraryCatalog: f.catalog,
    newId: () => dragId(150),
    request: async (path, init) => {
      const body = init.body ? JSON.parse(init.body) : null;
      if (path === "/authoring/research-insert") {
        const next = structuredClone(body.document), row = next.activeDraft.blocks[1];
        row.version++;
        row.primaryVisualSequence.version++;
        row.primaryVisualSequence.slots.push({ id: slotId, kind: "content", version: 1,
          boundaryBefore: { kind: "row_start" },
          relation: { kind: "base" }, playoutPolicy: "match_structural_interval", payload: { kind: "visual", payloadId, pictureKind: "unresolved_visual",
            source: { kind: "unresolved_visual", description: "Research clip" }, audioPolicy: "mute",
            researchClip: { researchProjectId: f.item.projectId, clipId: f.item.clipId, clipVersion: f.item.clipVersion } } });
        next.rowEditRevision++;
        return response(success(next));
      }
      if (init.method === "PUT") {
        advance(body.document);
        return response({ projectId, revision: head.revision, digest: head.digest });
      }
      if (init.method === "GET") return response(head);
      assert.equal(path, "/authoring/research-media");
      binds.push(body);
      if (refused) return response({ error: "research_media_unavailable" }, 422);
      const next = structuredClone(head.document), slot = next.activeDraft.blocks[1].primaryVisualSequence.slots[0];
      slot.payload = { ...slot.payload, pictureKind: "clip", source: { kind: "media_reference", mediaReferenceId },
        frameBinding: { clipId: f.item.clipId, clipVersion: f.item.clipVersion, mediaReferenceId },
        selectedSourceRange: { startFrame: 0, durationFrames: 48 } };
      next.rowEditRevision++;
      advance(next);
      return response({ projectId, revision: head.revision, digest: head.digest });
    } });
  const target = captureWordDrop(f.document, { kind: "selected_words", rowId: f.b.id, expectedRowVersion: 4,
    expectedSequenceVersion: 7, startTokenId: dragId(12), endTokenId: dragId(22) });
  const placed = await w.drag({ ...f.copy, target });
  assert.equal(placed.ok, true, w.read().message);
  assert.equal((await placed.preparation).ok, !refused);
  if (refused) {
    assert.equal(w.read().message, "");
    assert.equal(w.read().save, "saved");
    assert.equal(w.read().document.activeDraft.blocks[1].primaryVisualSequence.slots[0].payload.pictureKind, "unresolved_visual");
    assert.equal((await w.prepareFootage({ payloadId })).ok, false);
    assert.equal(binds.length, 2);
    assert.equal(w.read().message, "");
    assert.equal((await w.bindFootage(w.read(), { payloadId })).ok, false);
    assert.ok(w.read().message);
    return;
  }
  assert.deepEqual(binds.map(({ payloadId, action }) => ({ payloadId, action })), [{ payloadId, action: "bind" }]);
  const slot = () => w.read().document.activeDraft.blocks[1].primaryVisualSequence.slots[0];
  assert.equal(slot()?.payload.selectedSourceRange.durationFrames, 48);
  assert.deepEqual(w.read().undo, [{ label: "Add footage" }]);
  await w.undo(); await w.settled();
  assert.equal(slot(), undefined);
  await w.redo(); await w.settled();
  assert.ok(slot().payload.frameBinding);
  assert.equal(binds.length, 1);
});
