import assert from "node:assert/strict";
import { test } from "node:test";
import { createScriptWriter, pasteBlocks, undoTitle } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

// DF-50 slice 2: split, join, paste into rows, Redo and Undo through (S03 r29 in r36).
const projectId = "11111111-2222-4333-8444-555555555555";
const tokens = (id, text) => [...text.matchAll(/\S+/gu)].map((match, index) => ({
  id: id + ":" + index, startOffset: match.index, endOffset: match.index + match[0].length }));
const row = (id, text) => ({ id, type: "narration", state: "active", text, tokens: tokens(id, text) });
const doc = (...blocks) => ({ projectId, activeDraft: { blocks } });
const texts = document => document.activeDraft.blocks.map(block => block.type === "section" ? "§" : block.text);

// A fake Authoring host for the structural commands the writer sends.
function host({ refuseJoin = false, beforeReceipt } = {}) {
  const calls = [];
  let revision = 4;
  const ok = document => ({ ok: true, status: 200, json: async () => ({ ok: true, document }) });
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, method: init.method, body });
    if (path !== "/authoring/command") {
      const savedRevision = ++revision;
      return { ok: true, status: 200, json: async () => {
        if (beforeReceipt) await beforeReceipt(savedRevision);
        return { revision: savedRevision, digest: "sha256:" + String(savedRevision).repeat(64).slice(0, 64) };
      } };
    }
    const { document, command } = body;
    const blocks = document.activeDraft.blocks.slice();
    const at = id => blocks.findIndex(block => block.id === id);
    const set = (index, text) => { blocks[index] = row(blocks[index].id, text); };
    if (command.kind === "edit_narration_text") {
      const index = at(command.rowId), text = blocks[index].text;
      set(index, text.slice(0, command.startOffset) + command.insertedText + text.slice(command.endOffset));
    } else if (command.kind === "split_row") {
      const index = at(command.rowId), source = blocks[index];
      const cut = source.tokens.find(token => token.id === command.at.beforeTokenId).startOffset;
      set(index, source.text.slice(0, cut).replace(/\s+$/u, ""));
      blocks.splice(index + 1, 0, row(command.newRowId, source.text.slice(cut)));
    } else if (command.kind === "join_rows") {
      const index = at(command.rowId);
      if (refuseJoin || index === 0 || blocks[index - 1].type === "section") {
        return { ok: false, status: 422, json: async () => ({ ok: false, diagnostics: [{ message: "This is the first row." }] }) };
      }
      set(index - 1, blocks[index - 1].text + "\n" + blocks[index].text);
      blocks.splice(index, 1);
    } else if (command.kind === "create_row") {
      const { afterRowId, beforeRowId } = command.destination;
      blocks.splice(afterRowId ? at(afterRowId) + 1 : at(beforeRowId), 0, command.row);
    }
    return ok({ ...document, activeDraft: { blocks } });
  };
  return { calls, request };
}

function writer(document, options) {
  const fake = host(options);
  const w = createScriptWriter({
    projectId, head: { document, revision: 4, digest: "sha256:" + "0".repeat(64) }, headers: {},
    request: fake.request, now: () => 1000, newId: (() => { let n = 0; return () => "id-" + ++n; })(),
    onChange: options?.onChange,
  });
  return { w, fake };
}
const commands = fake => fake.calls.filter(call => call.path === "/authoring/command").map(call => call.body.command);

test("Tab splits at the caret's word into a new row below and focuses its start", async () => {
  const { w, fake } = writer(doc(row("r1", "The harbor light is green."), row("r2", "Next.")));
  const result = await w.structural("r1", { kind: "split", offset: 11 });
  assert.equal(result.ok, true);
  assert.deepEqual(commands(fake)[0], { kind: "split_row", rowId: "r1", newRowId: "id-1", at: { beforeTokenId: "r1:2" } });
  assert.deepEqual(texts(w.read().document), ["The harbor", "light is green.", "Next."]);
  assert.deepEqual(result.focus, { rowId: "id-1", offset: 0 });
  assert.equal(undoTitle(w.read()), "Undo Split into new row (Cmd/Ctrl+Z)");
  await w.settled();
  assert.equal(w.read().save, "saved");
});

test("split and queued typing remain unsaved until both successful PUT bodies acknowledge", { timeout: 2000 }, async () => {
  const first = Promise.withResolvers(), second = Promise.withResolvers();
  const firstBody = Promise.withResolvers(), secondBody = Promise.withResolvers();
  const changes = [];
  const original = doc(row("r1", "The harbor light"), row("r2", "Next."));
  const { w, fake } = writer(original, {
    onChange: state => changes.push(state.save),
    beforeReceipt: async revision => {
      if (revision === 5) { firstBody.resolve(); await first.promise; }
      if (revision === 6) { secondBody.resolve(); await second.promise; }
    },
  });
  const puts = () => fake.calls.filter(call => call.method === "PUT").map(call => call.body);
  let settled;
  try {
    const split = await w.structural("r1", { kind: "split", offset: 11 });
    assert.equal(split.ok, true);
    await firstBody.promise;
    const splitDocument = w.read().document;
    const { rowId } = split.focus;
    assert.deepEqual(texts(splitDocument), ["The harbor", "light", "Next."]);
    const typed = await w.edit(rowId, "light", "qlight", { typing: true });
    assert.equal(typed.ok, true);
    const typedDocument = w.read().document;
    assert.deepEqual(texts(typedDocument), ["The harbor", "qlight", "Next."]);
    assert.equal(puts().length, 1, "the second PUT cannot overlap the first receipt");
    assert.deepEqual(puts()[0].document, splitDocument, "the first mutation stays immutable");
    assert.equal(w.read().revision, 4);
    assert.equal(w.read().save, "saving");
    let acknowledged = false;
    settled = w.settled().then(() => { acknowledged = true; });
    first.resolve();
    await secondBody.promise;
    assert.equal(w.read().revision, 5);
    assert.equal(w.read().save, "saving", "HTTP 200 headers do not acknowledge the typed document");
    assert.equal(acknowledged, false);
    assert.deepEqual(puts().map(body => body.expectedRevision), [4, 5]);
    assert.notEqual(puts()[0].clientMutationId, puts()[1].clientMutationId);
    assert.deepEqual(puts()[1].document, typedDocument);
    assert.ok(!changes.includes("saved"), "no saved notification before the final receipt");
    second.resolve();
    await settled;
    assert.equal(w.read().revision, 6);
    assert.equal(w.read().digest, "sha256:" + "6".repeat(64));
    assert.equal(w.read().save, "saved");
    assert.equal(changes.at(-1), "saved");
    await w.undo();
    await w.settled();
    assert.deepEqual(puts().at(-1).document, splitDocument);
    await w.undo();
    await w.settled();
    assert.deepEqual(puts().at(-1).document, original);
    assert.deepEqual(w.read().document, original);
  } finally {
    first.resolve(); second.resolve();
    await settled;
  }
});

test("Tab inside a word moves the whole word; Tab after the last word adds an empty row below", async () => {
  const { w, fake } = writer(doc({ type: "section", id: "s1" }, row("r1", "The harbor light"), row("r2", "Next.")));
  await w.structural("r1", { kind: "split", offset: 6 });
  assert.equal(commands(fake)[0].at.beforeTokenId, "r1:1");
  const end = await w.structural("r2", { kind: "split", offset: 5 });
  const create = commands(fake)[1];
  assert.equal(create.kind, "create_row");
  assert.deepEqual(create.destination, { sectionId: "s1", afterRowId: "r2", beforeRowId: null });
  assert.equal(create.row.type, "narration");
  assert.equal(create.row.text, "");
  assert.deepEqual(end.focus, { rowId: create.row.id, offset: 0 });
  assert.equal(undoTitle(w.read()), "Undo Add row (Cmd/Ctrl+Z)");
});

test("Tab before the first word adds an empty row above and keeps the caret", async () => {
  const { w, fake } = writer(doc(row("r1", "The harbor"), row("r2", "light.")));
  const result = await w.structural("r2", { kind: "split", offset: 0 });
  assert.deepEqual(commands(fake)[0].destination, { sectionId: null, afterRowId: "r1", beforeRowId: "r2" });
  assert.deepEqual(texts(w.read().document), ["The harbor", "", "light."]);
  assert.deepEqual(result.focus, { rowId: "r2", offset: 0 });
});

test("Backspace at a row's start joins it to the row above as a new paragraph", async () => {
  const { w, fake } = writer(doc(row("r1", "The harbor"), row("r2", "light.")));
  const result = await w.structural("r2", { kind: "join" });
  assert.deepEqual(commands(fake)[0], { kind: "join_rows", rowId: "r2", direction: "previous", words: null });
  assert.deepEqual(texts(w.read().document), ["The harbor\nlight."]);
  assert.deepEqual(result.focus, { rowId: "r1", offset: 11 });
  assert.equal(undoTitle(w.read()), "Undo Join to previous row (Cmd/Ctrl+Z)");
});

test("a refused join changes nothing and reports why", async () => {
  const { w, fake } = writer(doc(row("r1", "The harbor")));
  const result = await w.structural("r1", { kind: "join" });
  assert.equal(result.ok, false);
  assert.equal(result.message, "This is the first row.");
  assert.equal(w.read().undo.length, 0);
  assert.equal(fake.calls.some(call => call.method === "PUT"), false);
});

test("Backspace straight after a Tab split puts the row back exactly (r36 decision 124)", async () => {
  const original = doc(row("r1", "The harbor light"), row("r2", "Next."));
  const { w, fake } = writer(original);
  const split = await w.structural("r1", { kind: "split", offset: 11 });
  const back = await w.structural(split.focus.rowId, { kind: "join" });
  assert.deepEqual(back.focus, { rowId: "r1", offset: 11 });
  assert.deepEqual(w.read().document, original);
  assert.equal(w.read().undo.length, 0);
  assert.equal(commands(fake).length, 1);
  await w.settled();
  assert.deepEqual(fake.calls.at(-1).body.document, original);
});

test("#2503 an inline paste keeps a single requested separator at either end", () => {
  assert.deepEqual(pasteBlocks(" The buoy rang."), [" The buoy rang."]);
  assert.deepEqual(pasteBlocks("ring   again.  "), ["ring again. "]);
  assert.deepEqual(pasteBlocks("  one  \n\n  two  "), ["one", "two"]);
});

test("paste splits text on blank lines; one line break stays a paragraph break", () => {
  assert.deepEqual(pasteBlocks("  One\r\ntwo  \n\n \n Three\n\n"), ["One\ntwo", "Three"]);
  assert.deepEqual(pasteBlocks("Just one"), ["Just one"]);
  assert.deepEqual(pasteBlocks(" \n\n "), []);
});

test("a pasted blank line starts a new row: one edit, then a split per boundary, one Undo step", async () => {
  const original = doc(row("r1", "Start end"), row("r2", "Next."));
  const { w, fake } = writer(original);
  const result = await w.structural("r1", { kind: "paste", startOffset: 6, endOffset: 6, blocks: ["one", "two", "three "] });
  assert.equal(result.ok, true);
  assert.deepEqual(commands(fake).map(command => command.kind), ["edit_narration_text", "split_row", "split_row"]);
  assert.deepEqual(texts(w.read().document), ["Start one", "two", "three end", "Next."]);
  assert.deepEqual(result.focus, { rowId: "id-3", offset: 6 });
  assert.equal(undoTitle(w.read()), "Undo Paste as 3 rows (Cmd/Ctrl+Z)");
  await w.undo();
  assert.deepEqual(w.read().document, original);
});

test("Redo puts back what Undo took, and a new edit clears it", async () => {
  const original = doc(row("r1", "The harbor light"), row("r2", "Next."));
  const { w } = writer(original);
  await w.structural("r1", { kind: "split", offset: 11 });
  const split = w.read().document;
  await w.undo();
  assert.deepEqual(w.read().redo, [{ label: "Split into new row" }]);
  const redone = await w.redo();
  assert.equal(redone.ok, true);
  assert.deepEqual(w.read().document, split);
  assert.equal(undoTitle(w.read()), "Undo Split into new row (Cmd/Ctrl+Z)");
  assert.equal((await w.redo()).ok, false);
  await w.undo();
  await w.edit("r1", "The harbor light", "The harbor lights", { typing: true });
  assert.deepEqual(w.read().redo, []);
});

test("Undo through an older action restores before it; Redo returns in one step", async () => {
  const original = doc(row("r1", "The harbor light"), row("r2", "Next."));
  const { w } = writer(original);
  await w.edit("r1", "The harbor light", "The harbor lights");
  await w.structural("r1", { kind: "split", offset: 11 });
  const latest = w.read().document;
  assert.deepEqual(w.read().undo.map(entry => entry.label), ["Edit narration", "Split into new row"]);
  await w.undo(2);
  assert.deepEqual(w.read().document, original);
  assert.equal(w.read().undo.length, 0);
  assert.deepEqual(w.read().redo, [{ label: "Edit narration" }]);
  await w.redo();
  assert.deepEqual(w.read().document, latest);
  await w.settled();
  assert.equal(w.read().save, "saved");
});
