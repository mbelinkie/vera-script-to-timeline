import assert from "node:assert/strict";
import { test } from "node:test";
import { newStashNote, stashClipRequest } from "../../packages/project-service-host/browser/next/z44-stash-add.js";

const doc = () => ({
  schemaVersion: "script-document/v2",
  stash: [{ id: "bundle", rows: [{ id: "note", text: "Existing" }], supportingItems: [] }],
  stashOutline: [{ rowId: "note", kind: "note", sectionId: "later", parentRowId: null }],
  stashSections: [{ id: "later", title: "Later", rowIds: [] }],
  activeDraft: { blocks: [], supportingItems: [] },
});
test("new notes use a fresh identity, top prepends, named sections append and continuation follows its sibling", () => {
  const saved = doc(), before = structuredClone(saved);
  let i = 0;
  const makeId = () => "id-" + ++i;
  const top = newStashNote(saved, "First thought", null, null, makeId);
  const section = newStashNote(saved, "Second thought", "later", null, makeId);
  const next = newStashNote(saved, "Third thought", "later", "note", makeId);
  assert.equal(top.atStart, true);
  assert.equal(top.sectionId, null);
  assert.equal(section.atStart, undefined);
  assert.equal(section.sectionId, "later");
  assert.equal(next.afterRowId, "note");
  assert.equal(next.parentRowId, null);
  assert.equal(new Set([top, section, next].flatMap(c => [c.row.id, c.bundleId, ...c.row.tokens.map(t => t.id)])).size, 12);
  assert.equal(top.row.text, "First thought");
  assert.deepEqual(saved, before);
  assert.throws(() => newStashNote(saved, " ", null, null, makeId), /Enter a note/);
  assert.throws(() => newStashNote(saved, "Text", "gone", null, makeId), /no longer available/);
  assert.throws(() => newStashNote(saved, "Text", null, "note", makeId), /position changed/);
});

test("clip selection sends only the authorized catalog identity and exact Stash destination", () => {
  const saved = doc(), before = structuredClone(saved);
  const card = { projectId: "12345678-1234-1234-1234-123456789012", clipId: "87654321-1234-1234-1234-123456789012", clipVersion: 3, title: "Logged title", transcript: "Words" };
  assert.deepEqual(stashClipRequest(saved, "later", card), {
    researchProjectId: card.projectId, clipId: card.clipId, clipVersion: 3,
    placement: { kind: "stash", sectionId: "later", noteRowId: null, replace: false },
  });
  assert.equal(stashClipRequest(saved, null, card).placement.sectionId, null);
  assert.throws(() => stashClipRequest(saved, "gone", card), /current logged clip/);
  assert.throws(() => stashClipRequest(saved, null, { ...card, clipVersion: 0 }), /current logged clip/);
  assert.throws(() => stashClipRequest(saved, null, { ...card, clipId: "not an identity" }), /current logged clip/);
  assert.deepEqual(saved, before);
});
