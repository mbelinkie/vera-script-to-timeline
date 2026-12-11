import assert from "node:assert/strict";
import { test } from "node:test";
import { bracketTarget, moveBracket, rangeCommand, rangeLabel } from "../../packages/project-service-host/browser/next/z52-bracket-model.js";
import { createScriptWriter, undoTitle } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

// DF-52 (#1159): dragging a range bracket (S03 r29 in r36) with the app's own
// range rules (classic range-proposal.js) and the DF-50 Undo path.
const projectId = "11111111-2222-4333-8444-555555555555";
// Three visuals over ten spoken words: [0,3) [3,7) [7,10).
const brackets = [
  { slotId: "a", startTokenIndex: 0, endTokenIndexExclusive: 3 },
  { slotId: "b", startTokenIndex: 3, endTokenIndexExclusive: 7 },
  { slotId: "c", startTokenIndex: 7, endTokenIndexExclusive: 10 },
];
const range = slot => brackets.find(item => item.slotId === slot);

test("drag start: the pointer's word sets the start (⟦) or the last word (⟧)", () => {
  assert.equal(bracketTarget("start", 5), 5);
  assert.equal(bracketTarget("end", 5), 6);
});

test("drag move: the start stops at the previous visual's end and keeps one word", () => {
  assert.deepEqual(moveBracket(range("b"), "start", 1, 10, brackets), { startIndex: 3, endIndexExclusive: 7 });
  assert.deepEqual(moveBracket(range("b"), "start", 5, 10, brackets), { startIndex: 5, endIndexExclusive: 7 });
  assert.deepEqual(moveBracket(range("b"), "start", 9, 10, brackets), { startIndex: 6, endIndexExclusive: 7 });
});

test("drag move: the end may shorten the next visual but leaves its last word", () => {
  assert.deepEqual(moveBracket(range("b"), "end", 9, 10, brackets), { startIndex: 3, endIndexExclusive: 9 });
  assert.deepEqual(moveBracket(range("b"), "end", 10, 10, brackets), { startIndex: 3, endIndexExclusive: 9 });
  assert.deepEqual(moveBracket(range("b"), "end", 2, 10, brackets), { startIndex: 3, endIndexExclusive: 4 });
  // The first visual's start can reach the row's first word; the last one's end its last word.
  assert.deepEqual(moveBracket(range("c"), "end", 12, 10, brackets), { startIndex: 7, endIndexExclusive: 10 });
  assert.deepEqual(moveBracket(range("a"), "start", -4, 10, brackets), { startIndex: 0, endIndexExclusive: 3 });
});

test("drop: a changed range is one set_visual_range on the saved token ids; an unchanged one is nothing", () => {
  const row = { id: "row-1", tokens: Array.from({ length: 11 }, (_, i) => ({ id: "t" + i, spoken: i !== 4 })) };
  // Token t4 is unspoken, so spoken index 4 is token t5.
  assert.deepEqual(rangeCommand(row, range("b"), { startIndex: 4, endIndexExclusive: 7 }),
    { kind: "set_visual_range", blockId: "row-1", slotId: "b", startTokenId: "t5", endTokenId: "t7" });
  assert.equal(rangeCommand(row, range("b"), { startIndex: 3, endIndexExclusive: 7 }), null);
  assert.equal(rangeLabel, "Adjust visual range");
});

const tokens = (id, text) => [...text.matchAll(/\S+/gu)].map((match, index) => ({
  id: id + ":" + index, value: match[0], startOffset: match.index, endOffset: match.index + match[0].length }));
const row = (id, text, slots) => ({ id, type: "narration", state: "active", text, tokens: tokens(id, text), slots,
  primaryVisualSequence: { version: 3 } });
const doc = (...blocks) => ({ projectId, activeDraft: { blocks } });

function writer(document, { refuse = false } = {}) {
  const calls = [];
  let revision = 4;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, body });
    if (path !== "/authoring/command") {
      revision += 1;
      return { ok: true, status: 200, json: async () => ({ revision, digest: "sha256:" + String(revision).repeat(64).slice(0, 64) }) };
    }
    if (refuse) return { ok: false, status: 422, json: async () => ({ ok: false, diagnostics: [{ message: "A visual keeps at least one word." }] }) };
    const { document, command } = body;
    const blocks = document.activeDraft.blocks.map(block => block.id === command.blockId
      ? { ...block, slots: { ...block.slots, [command.slotId]: [command.startTokenId, command.endTokenId] } } : block);
    return { ok: true, status: 200, json: async () => ({ ok: true, document: { ...document, activeDraft: { blocks } } }) };
  };
  const w = createScriptWriter({ projectId, head: { document, revision: 4, digest: "sha256:" + "0".repeat(64) }, headers: {},
    request, now: () => 1000, newId: (() => { let n = 0; return () => "id-" + ++n; })() });
  return { w, calls };
}

test("drop and Undo: one saved range edit is one Undo step that restores the exact document", async () => {
  const original = doc(row("r1", "The harbor light is green.", { v: ["r1:0", "r1:1"] }));
  const { w, calls } = writer(original);
  const command = { kind: "set_visual_range", blockId: "r1", slotId: "v", startTokenId: "r1:0", endTokenId: "r1:3" };
  const result = await w.visual("r1", command, rangeLabel, { selector: "#cap" });
  assert.equal(result.ok, true);
  await w.settled();
  assert.deepEqual(w.read().document.activeDraft.blocks[0].slots.v, ["r1:0", "r1:3"]);
  const sent = calls.filter(call => call.path === "/authoring/command");
  assert.deepEqual(sent.map(call => call.body.command), [command]);
  assert.equal(sent[0].body.expectedSequenceVersion, 3);
  assert.equal(w.read().save, "saved");
  assert.equal(undoTitle(w.read()), "Undo Adjust visual range (Cmd/Ctrl+Z)");
  const undone = await w.undo();
  await w.settled();
  assert.deepEqual(undone.focus, { selector: "#cap" });
  assert.deepEqual(w.read().document, original);
  assert.equal(undoTitle(w.read()), "Nothing to undo in this session");
  assert.equal(w.read().redo[0].label, "Adjust visual range");
});

test("a refused range edit changes nothing and adds no Undo step", async () => {
  const original = doc(row("r1", "The harbor light.", { v: ["r1:0", "r1:1"] }));
  const { w } = writer(original, { refuse: true });
  const result = await w.visual("r1", { kind: "set_visual_range", blockId: "r1", slotId: "v", startTokenId: "r1:2", endTokenId: "r1:2" }, rangeLabel);
  assert.deepEqual(result, { ok: false, message: "A visual keeps at least one word." });
  assert.equal(w.read().document, original);
  assert.equal(w.read().undo.length, 0);
  assert.equal(w.read().message, "A visual keeps at least one word.");
});
