import assert from "node:assert/strict";
import { test } from "node:test";
import { createScriptWriter, textEdit, undoTitle } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

import { createEdits } from "../../packages/project-service-host/browser/next/z50-typing.js";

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
