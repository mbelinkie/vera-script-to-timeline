import assert from "node:assert/strict";
import { test } from "node:test";
import { createScriptWriter, textEdit, undoTitle } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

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

// The dedicated save has already advanced the host head. The fake enforces
// the same immutable presentation guard as ordinary document ingress.
function presentationFixture({ refusedStatus, corruptReceipt, initialState } = {}) {
  const digestAt = rev => "sha256:" + rev.toString(16).padStart(64, "0");
  const pin = { researchProjectId: "research", clipId: "clip", clipVersion: 2 };
  const occurrence = id => ({ type: "visual_only", id, version: 1, state: "active", researchClip: pin,
    payload: { kind: "visual", pictureKind: "clip", payloadId: id + "-payload",
      ...(initialState && id === "v1" ? { youtubePresentation: structuredClone(initialState) } : {}) } });
  let saved = { ...doc(row("r1", "before"), occurrence("v1"), occurrence("v2")), id: "document", rowEditRevision: 0 };
  let revision = 4, deny = refusedStatus, bad = corruptReceipt;
  const card = id => ({ kind: "visual_only", rowId: id, placementId: id, payloadId: id + "-payload" });
  const calls = [];
  const owner = (document, id) => document.activeDraft.blocks.find(b => b.id === id);
  const state = (document, id = "v1") => owner(document, id)?.payload.youtubePresentation;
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
      if (!r || r.payload.payloadId !== body.payloadId) return response({}, 404);
      const current = state(saved, r.id);
      return response({ identity: { projectId, documentId: saved.id, revision, digest: digestAt(revision),
        rowEditRevision: saved.rowEditRevision, rowId: r.id, placementId: r.id, payloadId: r.payload.payloadId,
        rowVersion: r.version, slotVersion: null, sequenceVersion: null, ...pin },
        saved: current ?? null, resolution: { status: "ready" }, canEnable: !current?.enabled, canDisable: !!current?.enabled });
    }
    if (path === "/authoring/research-trim") {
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
    assert.equal(command.payloadId, r.payload.payloadId);
    assert.equal(command.expectedSlotVersion, null);
    assert.equal(command.expectedSequenceVersion, null);
    const previous = state(saved, r.id) ?? { capture: { id: "pin" }, template: { id: "template" }, frames: [], groups: [] };
    r.payload.youtubePresentation = command.edit.kind === "set_authored"
      ? { ...previous, frames: structuredClone(command.edit.frames), groups: structuredClone(command.edit.groups) }
      : { ...previous, enabled: command.edit.enabled };
    r.version++; saved.rowEditRevision++; revision++;
    return response({ projectId, clientMutationId: bad === true ? "wrong" : body.clientMutationId, revision,
      digest: digestAt(revision), document: bad === "arrays" ? (() => {
        const corrupt = structuredClone(saved);
        state(corrupt, r.id).frames = [];
        return corrupt;
      })() : saved });
  };
  let serial = 0;
  const w = createScriptWriter({ projectId, head: { document: structuredClone(saved), revision, digest: digestAt(revision) },
    headers: { "X-VERA-Session": "verified" }, request, newId: () => "id-" + ++serial });
  return { w, calls, card, state: id => state(w.read().document, id),
    hostState: id => state(saved, id), setDeny: status => { deny = status; }, setBad: value => { bad = value; } };
}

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

test("real occurrence trim route uses exact basis and ordinary one-save history", async () => {
  const { w, calls } = presentationFixture();
  const basis = w.read();
  const command = { kind: "trim_research_clip", clipRowId: "v1", edge: "range", startFrame: 5, endFrame: 10 };
  assert.equal((await w.trim(basis, command)).ok, true);
  assert.deepEqual(calls[0].body.command, command);
  assert.equal(calls[0].path, "/authoring/research-trim");
  assert.equal(calls.filter(c => c.method === "PUT").length, 1);
  assert.equal((await w.trim(basis, command)).ok, false);
  assert.equal(calls.length, 2);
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

test("authored gestures use exact trusted history with typing, trim, no-op and independent placements", async () => {
  const initialState = { enabled: true, capture: { id: "pin" }, template: { id: "template" },
    frames: [], groups: [{ id: "highlight", boxes: [{ id: "box" }] }] };
  const { w, calls, card, state } = presentationFixture({ initialState });
  const c = card("v1");
  const first = { frames: [{ id: "camera", crop: { x: 0, y: 0, width: 640 } }], groups: initialState.groups };
  const second = { ...first, frames: [{ ...first.frames[0], crop: { x: 25, y: 40, width: 640 } }] };
  await w.edit("r1", "before", "after");
  const p = await w.presentation(c);
  assert.equal((await w.setAuthoredPresentation(c, p, first, "Add camera")).changed, true);
  assert.deepEqual(state("v1"), { ...initialState, ...first });
  assert.equal(state("v2"), undefined);
  assert.equal((await w.setAuthoredPresentation(c, p, second, "Stale")).ok, false);
  assert.equal((await w.setAuthoredPresentation(card("v2"), await w.presentation(c), second, "Wrong placement")).ok, false);
  const trim = { kind: "trim_research_clip", clipRowId: "v1", edge: "range", startFrame: 5, endFrame: 10 };
  assert.equal((await w.trim(w.read(), trim)).ok, true);
  const trimOf = () => w.read().document.activeDraft.blocks.find(b => b.id === "v1").trim;
  assert.equal(trimOf(), 5);
  const fresh = await w.presentation(c), count = calls.length, before = w.read();
  assert.equal((await w.setAuthoredPresentation(c, fresh, first, "No-op")).changed, false);
  assert.equal(calls.length, count);
  assert.deepEqual(w.read().undo, before.undo);
  assert.equal(w.read().revision, before.revision);
  assert.equal((await w.setAuthoredPresentation(c, fresh, second, "Move camera")).ok, true);
  assert.equal((await w.undoAction(w.read().undoEpoch)).ok, true);
  assert.deepEqual(state("v1"), { ...initialState, ...first });
  const redo = w.read().redo;
  assert.equal((await w.setAuthoredPresentation(c, await w.presentation(c), first, "No-op")).changed, false);
  assert.deepEqual(w.read().redo, redo);
  assert.equal((await w.redo()).ok, true);
  assert.deepEqual(state("v1"), { ...initialState, ...second });
  await w.edit("r1", "after", "final");
  assert.equal((await w.undo(5)).ok, true);
  await w.settled();
  assert.deepEqual(state("v1"), initialState);
  assert.equal(trimOf(), undefined);
  assert.equal(w.read().document.activeDraft.blocks[0].text, "before");
  assert.equal((await w.redo()).ok, true);
  await w.settled();
  assert.deepEqual(state("v1"), { ...initialState, ...second });
  assert.equal(w.read().document.activeDraft.blocks[0].text, "final");
  assert.equal(trimOf(), 5);
  assert.equal(state("v2"), undefined);
  assert.ok(calls.filter(c => c.path === "/authoring/youtube-presentation").every(c => c.body.command.edit.kind === "set_authored"));
});

test("authored denial and exact-array receipt mismatch do not adopt or advance history", async () => {
  const initialState = { enabled: true, capture: { id: "pin" }, template: { id: "template" }, frames: [], groups: [] };
  const { w, card, state, setDeny, setBad, hostState } = presentationFixture({ initialState });
  const c = card("v1"), authored = { frames: [{ id: "camera" }], groups: [] };
  setDeny(403);
  assert.equal((await w.setAuthoredPresentation(c, await w.presentation(c), authored, "Add")).ok, false);
  assert.deepEqual(state("v1"), initialState);
  assert.equal(w.read().undo.length, 0);
  setDeny(undefined);
  assert.equal((await w.setAuthoredPresentation(c, await w.presentation(c), authored, "Add")).ok, true);
  setDeny(403);
  assert.equal((await w.undo()).ok, false);
  assert.equal(w.read().undo.length, 1);
  assert.equal(w.read().redo.length, 0);
  setDeny(undefined);
  setBad("arrays");
  const changed = { frames: [{ id: "another-camera" }], groups: [] };
  assert.equal((await w.setAuthoredPresentation(c, await w.presentation(c), changed, "Change")).ok, false);
  assert.deepEqual(state("v1").frames, authored.frames);
  assert.deepEqual(hostState("v1").frames, changed.frames);
  assert.equal(w.read().writable, false);
  assert.equal(w.read().undo.length, 1);
});

test("mounted history ownership accepts only the exact authored occurrence and rechecks inside the queue", async () => {
  const initialState = { enabled: true, capture: { id: "pin" }, template: { id: "template" }, frames: [], groups: [] };
  const { w, card, calls } = presentationFixture({ initialState });
  const c = card("v1"), other = card("v2");
  const first = { frames: [{ id: "camera", crop: { x: 0, y: 0, width: 640 } }], groups: [] };
  const second = { frames: [{ id: "camera", crop: { x: 50, y: 60, width: 640 } }], groups: [] };
  await w.setAuthoredPresentation(c, await w.presentation(c), first, "Add camera");
  await w.setAuthoredPresentation(c, await w.presentation(c), second, "Crop");
  assert.equal(w.presentationHistoryFor(c, "undo", 2), true);
  assert.equal(w.presentationHistoryFor(other, "undo"), false);
  assert.equal(w.presentationHistoryFor({ ...c, payloadId: "different" }, "undo"), false);
  assert.equal((await w.undo(2, c)).ok, true);
  assert.equal(w.presentationHistoryFor(c, "redo"), true);
  assert.equal((await w.redo(c)).ok, true);
  const queued = w.edit("r1", "before", "after");
  const stale = w.undo(1, c);
  assert.equal((await queued).ok, true);
  assert.equal((await stale).ok, false);
  await w.settled();
  assert.equal(w.presentationHistoryFor(c, "undo"), false);
  assert.equal(w.presentationHistoryFor(c, "undo", 2), false);
  assert.equal(w.read().undo.length, 3);
  assert.equal(calls.filter(call => call.path === "/authoring/youtube-presentation").length, 6);
});
