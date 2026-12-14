import assert from "node:assert/strict";
import { test } from "node:test";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { menuPlacement, rowMenuItems, stashCommand, stashReturnLabel } from "../../packages/project-service-host/browser/next/z57-stash-actions.js";

const projectId = "11111111-2222-4333-8444-555555555555";
const onCamera = { id: "seq", version: 1, slots: [{ id: "slot", kind: "content", payload: { kind: "on_camera" } }] };
const row = (id, text, extra = {}) => ({ id, type: "narration", state: "active", text, primaryVisualSequence: onCamera,
  overlayEvents: [], ...extra });
const doc = (...rows) => ({ projectId, activeDraft: { blocks: rows }, stash: [] });

test("r36 cmRMVals: an ordinary row offers Stash, audio, Delete row and Select range, in that order", () => {
  const items = rowMenuItems(row("r1", "Across the channel, the keeper checks."));
  assert.deepEqual(items.map(item => [item.key, item.label, item.sub]), [
    ["stash", "Stash", "Leaves the script and build. Returns as a row (edited)."],
    ["music", "Add audio bed starting in this row", ""],
    ["delete", "Delete row", "Asks first."],
    ["range", "Select range", "This row starts the range; the next row you choose in this section ends it."],
  ]);
  // Only Stash is wired in this ticket; the rest say "Not available yet".
  assert.deepEqual(items.map(item => item.wired), [true, false, false, false]);
});

test("a row with no words names audio from the row's start, and an empty row deletes without asking", () => {
  const items = rowMenuItems(row("r1", "  [pause] "));
  assert.equal(items[1].label, "Add audio starting at this row’s start");
  assert.equal(items[1].sub, "The visual keeps its own hold; the audio can continue into the next row.");
  assert.equal(items[2].sub, "Empty row. Undo stays available.");
  const pictured = rowMenuItems(row("r1", "", { primaryVisualSequence: { slots: [{ payload: { kind: "still" } }] } }));
  assert.equal(pictured[2].sub, "Asks first.");
});

test("r36 stReturnLabel, read from the row's saved Stash origin", () => {
  assert.equal(stashReturnLabel(row("r1", "a")), "Returns as a row (edited)");
  assert.equal(stashReturnLabel(row("r1", "a", { stashOrigin: { kind: "note", returnEligible: true } })), "Returns as a note");
  assert.equal(stashReturnLabel(row("r1", "a", { stashOrigin: { kind: "clip", returnEligible: true } })), "Returns as a clip");
  assert.equal(stashReturnLabel(row("r1", "a", { stashOrigin: { kind: "note", returnEligible: false } })), "Returns as a row (edited)");
  assert.equal(stashReturnLabel(row("r1", "a", { stashOrigin: { kind: "note", returnEligible: true, sourceNoteRowId: "n1" } })),
    "Removes this copy; the note stays in Stash");
  assert.equal(stashReturnLabel(row("r1", "a", { stashOrigin: { kind: "note", returnEligible: false, sourceNoteRowId: "n1" } })),
    "Saves this row in Stash (its link to the note ended)");
});

test("r36 cmRMOpen: 280 px wide, 4 px under the ⋯, right edges aligned, kept 8 px inside the scroller", () => {
  const scroller = { top: 136, left: 1, clientWidth: 933, scrollTop: 40 };
  assert.deepEqual(menuPlacement(scroller, { bottom: 235.3, right: 909 }), { top: 143, left: 628 });
  assert.deepEqual(menuPlacement(scroller, { bottom: 235.3, right: 120 }), { top: 143, left: 8 });
  assert.deepEqual(menuPlacement(scroller, { bottom: 235.3, right: 1300 }), { top: 143, left: 645 });
});

test("Stash is the existing stash_rows command for that one row, with a fresh bundle", () => {
  assert.deepEqual(stashCommand("r1", () => "b1"), { kind: "stash_rows", rowIds: ["r1"], bundleId: "b1" });
});

test("the writer applies a row action through /authoring/command as one named Undo step", async () => {
  const calls = [];
  let revision = 4;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    calls.push({ path, body });
    if (path === "/authoring/command") {
      const { document, command } = body;
      const stashed = document.activeDraft.blocks.filter(block => command.rowIds.includes(block.id));
      return { ok: true, json: async () => ({ ok: true, document: { ...document,
        activeDraft: { blocks: document.activeDraft.blocks.filter(block => !command.rowIds.includes(block.id)) },
        stash: [{ id: command.bundleId, rows: stashed }] } }) };
    }
    revision += 1;
    return { ok: true, status: 200, json: async () => ({ revision, digest: "sha256:" + "1".repeat(64) }) };
  };
  const original = doc(row("r1", "One."), row("r2", "Two."));
  const w = createScriptWriter({ projectId, head: { document: original, revision, digest: "sha256:" + "0".repeat(64) },
    headers: {}, request, newId: () => "id" });
  const result = await w.action(stashCommand("r1", () => "b1"), "Stash “One.”", { selector: "#rm-r1" }, { selector: "#next-z11-row2 [data-undo]" });
  assert.equal(result.ok, true);
  await w.settled();
  assert.deepEqual(calls.map(call => call.path), ["/authoring/command", `/authoring/projects/${projectId}/document`]);
  assert.deepEqual(calls[0].body.command, { kind: "stash_rows", rowIds: ["r1"], bundleId: "b1" });
  const state = w.read();
  assert.deepEqual(state.document.activeDraft.blocks.map(block => block.id), ["r2"]);
  assert.deepEqual(state.document.stash.map(bundle => bundle.id), ["b1"]);
  assert.deepEqual(state.undo, [{ label: "Stash “One.”" }]);
  assert.equal(state.revision, 5);
  // Undo puts the row back exactly and returns focus to its ⋯.
  const undone = await w.undo();
  assert.equal(undone.document, original);
  assert.deepEqual(undone.focus, { selector: "#rm-r1" });
  const redone = await w.redo();
  assert.deepEqual(redone.document, state.document);
  assert.deepEqual(redone.focus, { selector: "#next-z11-row2 [data-undo]" });
  await w.settled();
});

test("a refused row action changes nothing and says why", async () => {
  const request = async () => ({ ok: false, json: async () => ({ ok: false, diagnostics: [{ message: "Review the audio first." }] }) });
  const original = doc(row("r1", "One."));
  const w = createScriptWriter({ projectId, head: { document: original, revision: 4, digest: "d" }, headers: {}, request });
  const result = await w.action(stashCommand("r1", () => "b1"), "Stash", null);
  assert.deepEqual(result, { ok: false, message: "Review the audio first." });
  assert.equal(w.read().document, original);
  assert.deepEqual(w.read().undo, []);
  assert.equal(w.read().message, "Review the audio first.");
});
