import assert from "node:assert/strict";
import { test } from "node:test";
import { createScriptWriter, textEdit, undoTitle } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { captureSavedPlacement } from "../../packages/project-service-host/browser/stash-actions.js";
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

// The durable server assigns copy IDs; the client must install only the saved GET.
const placementDigest = revision => "sha256:" + String(revision).repeat(64).slice(0, 64);
const placementBefore = { projectId, id: "script-1", schemaVersion: "script-document/v2",
  activeDraft: { blocks: [row("r1", "first"), row("r2", "second")], supportingItems: [] },
  stash: [{ id: "bundle-1", rows: [row("saved", "saved text")] }] };
const placementGap = { sectionId: null, afterRowId: "r1", beforeRowId: "r2" };
const placementFocus = { undoFocus: { selector: "#saved-more" }, redoFocus: { selector: "#undo" } };

function placementWriter({ mode = "ok", copy = false, delay, saveFails = false } = {}) {
  const before = structuredClone(placementBefore);
  const after = structuredClone(before);
  after.activeDraft.blocks.splice(1, 0, { ...before.stash[0].rows[0], id: copy ? "server-copy" : "saved" });
  if (!copy) after.stash = [];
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
        digest: mode === "wrong-digest-format" ? "bad" : placementDigest(serverRevision) });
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
