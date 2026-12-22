/* global Response */
import assert from "node:assert/strict";
import { test } from "node:test";
import { changedTextRows, moveEdit, wordsMovedTo } from "../../packages/project-service-host/browser/next/live-script.js";
import { createScriptWriter, textEditAt } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

// #1979: how someone else's change and this person's typing meet. The two-page
// behavior is in next-live-edits.browser.test.ts.
const row = (id, text, more = {}) => ({ id, type: "narration", state: "active", version: 1, text, tokens: [], ...more });
const doc = (...blocks) => ({ projectId: "p", id: "d", rowEditRevision: 1, activeDraft: { blocks, supportingItems: [] } });
const apply = (text, edit) => text.slice(0, edit.startOffset) + edit.insertedText + text.slice(edit.endOffset);

test("a typed character ends where the caret is, also beside the same character", () => {
  assert.deepEqual(textEditAt("Row 19 has", "Row 19  has", 7), { startOffset: 6, endOffset: 6, insertedText: " " });
  assert.deepEqual(textEditAt("Row 19 has", "Row 19  has", 8), { startOffset: 7, endOffset: 7, insertedText: " " });
  assert.deepEqual(textEditAt("hello", "helo", 2), { startOffset: 2, endOffset: 3, insertedText: "" });
  // A caret that cannot explain the change is ignored.
  assert.deepEqual(textEditAt("abc", "abXc", 1), { startOffset: 2, endOffset: 2, insertedText: "X" });
});

test("an edit moves with the other person's change, keeps typed words, and removes nothing on a guess", () => {
  const insert = (at, insertedText) => ({ startOffset: at, endOffset: at, insertedText });
  assert.equal(apply("Oh one two", moveEdit("one two", "Oh one two", insert(7, "!"))), "Oh one two!");
  assert.equal(apply("one two!", moveEdit("one two", "one two!", insert(0, "Oh "))), "Oh one two!");
  // Their replacement took the words this caret was in: the typed word is still kept.
  assert.equal(apply("one X three", moveEdit("one two three", "one X three", insert(5, "mine"))), "one Xmine three");
  // Replacing words they already changed keeps both people's words.
  assert.equal(apply("one X three", moveEdit("one two three", "one X three", { startOffset: 4, endOffset: 7, insertedText: "mine" })), "one Xmine three");
  assert.equal(moveEdit("one two three", "one X three", { startOffset: 4, endOffset: 7, insertedText: "" }), null);
});

test("a caret follows its words into the row that took them", () => {
  const before = doc(row("a", "one two"), row("b", "three four"));
  assert.deepEqual(wordsMovedTo(before, doc(row("a", "one two\nthree four")), "b", "three four", 5), { rowId: "a", offset: 13 });
  assert.deepEqual(wordsMovedTo(before, doc(row("a", "one two"), row("b", "three"), row("c", "four")), "b", "three four", 8), { rowId: "c", offset: 2 });
  assert.equal(wordsMovedTo(before, doc(row("a", "one two"), row("b", "three"), row("c", "four")), "b", "three four", 3), null);
  assert.equal(wordsMovedTo(before, doc(row("a", "one two")), "b", "three four", 3), null);
});

test("only a change of words can be painted without a redraw", () => {
  const before = doc(row("a", "one"), row("b", "two"));
  assert.deepEqual(changedTextRows(before, { ...doc(row("a", "one"), row("b", "two!", { version: 2 })), rowEditRevision: 9 }), ["b"]);
  assert.equal(changedTextRows(before, doc(row("a", "one"))), null);
  assert.equal(changedTextRows(before, doc(row("b", "two"), row("a", "one"))), null);
  assert.equal(changedTextRows(before, doc(row("a", "one", { state: "excluded" }), row("b", "two"))), null);
});

test("a live command prepared on an older script is prepared again; single-revision actions are refused", async () => {
  let shared = doc(row("a", "one")), commands = 0;
  const peer = doc(row("a", "one"), row("b", "from someone else"));
  const committed = [];
  const live = { document: () => shared, state: () => ({ revision: 1, digest: "d", save: "saved", message: "", writable: true }),
    labels: () => [], commit(basis, next, entry) { if (basis !== shared) return false; shared = next; committed.push(entry.label); return true; } };
  const writer = createScriptWriter({ projectId: "p", head: { document: shared, revision: 1, digest: "d" }, headers: {}, live,
    request: async (path, init) => {
      assert.equal(path, "/authoring/command");
      const { document } = JSON.parse(init.body);
      if (++commands === 1) shared = peer;
      return Response.json({ ok: true, document: { ...document, activeDraft: { ...document.activeDraft, blocks: [...document.activeDraft.blocks, row("new", "")] } } });
    } });
  assert.equal((await writer.action({ kind: "create_row" }, "Add row")).ok, true);
  assert.deepEqual(shared.activeDraft.blocks.map(block => block.id), ["a", "b", "new"]);
  assert.deepEqual([commands, committed], [2, ["Add row"]]);
  for (const refused of [writer.placement({}, "Place"), writer.trim({}, {}), writer.placeQuote({}, {}), writer.bindFootage({}, {})])
    assert.deepEqual(await refused, { ok: false, message: "Not available yet" });
  assert.equal(writer.acquireSorting({}), null);
  assert.equal(writer.beginRestore({}, {}), false);
  assert.equal(commands, 2);
});
