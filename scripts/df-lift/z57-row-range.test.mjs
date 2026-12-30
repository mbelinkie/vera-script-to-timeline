import assert from "node:assert/strict";
import { test } from "node:test";
import { canAddWallOfText } from "../../packages/project-service-host/browser/view.js";
import { beginRowRange, chooseRowRange, captureRowRange, rowActionFor,
  matchesRowAction, sameRowIntent, rowDeleteNeedsConfirmation, staleRangeMessage } from "../../packages/project-service-host/browser/next/z57-row-range.js";

const row = id => ({ id, type: "narration", text: id, version: 1 });
const heading = id => ({ id, type: "section" });
const model = () => ({ projectId: "p", id: "d", activeDraft: {
  blocks: [row("a"), row("b"), row("c"), heading("empty"), heading("heading"), row("d"), row("e")],
  supportingItems: [],
}, stash: [] });

test("range is inclusive in Draft order, with preview and explicit confirmation", () => {
  const m = model(), start = beginRowRange(m, "c");
  assert.equal(start.confirmed, false);
  const preview = chooseRowRange(m, start, "a", false);
  assert.equal(preview.confirmed, false);
  assert.deepEqual(preview.intent.rowIds, ["a", "b", "c"]);
  const picked = chooseRowRange(m, preview, "a");
  assert.equal(picked.confirmed, true);
  assert.deepEqual(picked.intent.rowIds, ["a", "b", "c"]);
  assert.deepEqual(captureRowRange(m, "a", "c"), picked.intent);
  assert.equal(picked.intent.sectionId, null);
  assert.deepEqual(captureRowRange(m, "d", "e").rowIds, ["d", "e"]);
  assert.equal(captureRowRange(m, "d", "e").sectionId, "heading");
  assert.deepEqual(captureRowRange(m, "b", "b").rowIds, ["b"]);
  assert.ok(Object.isFrozen(picked.intent) && Object.isFrozen(picked.intent.rowIds));
});

test("cross-section, heading, missing, and ambiguous identities cannot become confirmed", () => {
  const m = model(), start = beginRowRange(m, "c");
  const wrong = chooseRowRange(m, start, "d");
  assert.equal(wrong.confirmed, false);
  assert.match(wrong.message, /one section/);
  assert.deepEqual(wrong.intent.rowIds, ["c"]);
  assert.equal(captureRowRange(m, "heading", "a"), null);
  assert.equal(captureRowRange(m, "missing", "a"), null);
  assert.equal(beginRowRange(m, "missing"), null);
  assert.equal(chooseRowRange(m, null, "a"), null);
  m.activeDraft.blocks.push(row("a"));
  assert.equal(captureRowRange(m, "a", "a"), null);
  assert.equal(captureRowRange(m, "b", "a"), null);
  const dupHeading = model();
  dupHeading.activeDraft.blocks.push(heading("heading"), row("f"));
  assert.equal(captureRowRange(dupHeading, "d", "f"), null);
  const dupStash = model();
  dupStash.stash.push({ rows: [row("a")] });
  assert.equal(captureRowRange(dupStash, "a", "b"), null);
});

test("exact command kind and ordered active IDs must match the captured intent", () => {
  const m = model(), intent = captureRowRange(m, "a", "b");
  const del = rowActionFor(intent, "delete");
  assert.deepEqual(del, { command: { kind: "delete_rows", rowIds: ["a", "b"] }, label: "Delete group" });
  assert.ok(matchesRowAction(m, intent, del.command));
  for (const ids of [["b", "a"], ["a", "a"], ["a", "c"], ["a"], ["a", "b", "c"]])
    assert.equal(matchesRowAction(m, intent, { ...del.command, rowIds: ids }), false);
  assert.equal(matchesRowAction(m, null, del.command), false);
  assert.equal(matchesRowAction(m, intent, { ...del.command, kind: "stash_rows" }), false);
  assert.equal(matchesRowAction(m, intent, { ...del.command, stashBranch: { attachedClipIds: [] } }), false);
  assert.equal(sameRowIntent(m, { ...intent, rowIds: ["a", "a"] }), false);
  assert.equal(rowActionFor(captureRowRange(m, "b", "b"), "delete").label, "Delete row");
});

test("any changed Draft, Stash, or identity invalidates a previously confirmed intent", () => {
  const m = model(), start = beginRowRange(m, "a"), intent = captureRowRange(m, "a", "b");
  const { command } = rowActionFor(intent, "delete");
  for (const mutate of [
    x => { x.projectId = "other"; },
    x => { x.id = "other"; },
    x => { x.activeDraft.blocks[1].text = "edited while confirming"; },
    x => { x.activeDraft.blocks.splice(1, 0, row("inserted")); },
    x => { x.activeDraft.blocks.splice(1, 0, heading("split")); },
    x => { x.activeDraft.blocks.reverse(); },
    x => { x.stash = [{ id: "bundle", rows: [x.activeDraft.blocks.splice(1, 1)[0]] }]; },
    x => { x.stash = [{ id: "bundle", rows: [row("saved")] }]; },
    x => { x.activeDraft.supportingItems.push({ id: "note" }); },
    x => { x.rowTransitions = [{ fromRowId: "a", toRowId: "b" }]; },
    x => { x.rowAudioSpans = [{ id: "audio" }]; },
    x => { x.rowReferences = [{ rowId: "a" }]; },
  ]) {
    const changed = structuredClone(m);
    mutate(changed);
    assert.equal(sameRowIntent(changed, intent), false);
    assert.equal(matchesRowAction(changed, intent, command), false);
    const refused = chooseRowRange(changed, start, "b");
    assert.equal(refused.confirmed, false);
    assert.equal(refused.intent, null);
    assert.equal(refused.message, staleRangeMessage);
  }
});

test("Stash group is one distinct, unsectioned group command", () => {
  const m = model(), intent = captureRowRange(m, "a", "b"), ids = ["bundle", "group"];
  const { command, label } = rowActionFor(intent, "stash-group", () => ids.shift());
  assert.equal(label, "Stash group");
  assert.deepEqual(command, { kind: "stash_group_rows", rowIds: ["a", "b"], bundleId: "bundle",
    groupId: "group", sectionId: null, parentRowId: null, afterRowId: null });
  assert.ok(matchesRowAction(m, intent, command));
  for (const change of [{ groupId: "bundle" }, { bundleId: "" }, { sectionId: "somewhere" },
    { afterRowId: "elsewhere" }, { parentRowId: "other" }])
    assert.equal(matchesRowAction(m, intent, { ...command, ...change }), false);
  const single = captureRowRange(m, "a", "a");
  assert.throws(() => rowActionFor(single, "stash-group"), /supported/);
  assert.equal(matchesRowAction(m, single, { ...command, rowIds: ["a"] }), false);
});

test("blank narration keeps the no-confirm convention; authored content asks first", () => {
  const blank = { type: "narration", text: " [pause] ", primaryVisualSequence: {
    slots: [{ payload: { kind: "on_camera" } }],
  } };
  assert.equal(rowDeleteNeedsConfirmation(blank), false);
  for (const extra of [{ text: "words" }, { text: "[direction]" }, { type: "direction", text: "" },
    { type: "visual_only" }, { plainDirection: true }, { state: "excluded" }, { notes: ["note"] }, { annotations: [{}] }, { performanceBeats: [{}] },
    { overlayEvents: [{}] }, { attachedFootage: {} }, { unattachedVisuals: [{}] }, { stashOrigin: {} },
    ...["presenterReadings", "presenterPickups", "presenterCuts", "presenterShortlist", "presenterRemoved"].map(field => ({ [field]: [{}] })),
    { primaryVisualSequence: { slots: [{ payload: { kind: "visual" } }] } },
    { primaryVisualSequence: { slots: [{ payload: { kind: "on_camera", presenterChoiceId: "choice" } }] } },
  ]) assert.equal(rowDeleteNeedsConfirmation({ ...blank, ...extra }), true, JSON.stringify(extra));
});

test("#1965: an empty row that still holds take choices is not offered to become a picture", () => {
  const blank = { type: "narration", state: "active", text: "", tokens: [], notes: [], overlayEvents: [], version: 1,
    primaryVisualSequence: { version: 1, slots: [{ kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval" }] } };
  assert.equal(canAddWallOfText(blank), true);
  for (const field of ["presenterReadings", "presenterPickups", "presenterCuts", "presenterShortlist", "presenterRemoved"])
    assert.equal(canAddWallOfText({ ...blank, [field]: [{}] }), false, field);
});
