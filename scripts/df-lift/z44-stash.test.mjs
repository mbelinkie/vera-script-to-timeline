import assert from "node:assert/strict";
import { test } from "node:test";
import { projectZ44, stashBreakdown, clipPresentation } from "../../packages/project-service-host/browser/next/z44-stash-model.js";
import { projectStash } from "../../packages/project-service-host/browser/stash-actions.js";

const row = (id, fields = {}) => ({ id, text: "Saved " + id, ...fields });
const clip = (id, title) => row(id, { researchClip: { video: { title },
  loggedSelection: { exportStartMs: 1000, exportEndMs: 3500 } } });
const entry = (rowId, kind, sectionId = null, parentRowId = null) => ({ rowId, kind, sectionId, parentRowId });
const doc = () => ({
  schemaVersion: "script-document/v2",
  activeDraft: { blocks: [row("active")], supportingItems: [] },
  stash: [{ id: "bundle", rows: [row("child", { stashChecklist: { completed: true } }),
    row("parent", { attachedFootage: { clip: clip("attachment", "Attached saved title") } }),
    clip("clip", "Standalone saved title"), row("row1"), row("row2"), row("top")], supportingItems: [] }],
  stashSections: [{ id: "a", title: "Real section", rowIds: [] }, { id: "b", title: "Empty heading", rowIds: [] }],
  stashOutline: [entry("top", "note"), entry("parent", "note", "a"), entry("child", "note", "a", "parent"),
    entry("clip", "clip", "a", "child"), entry("row1", "row", "a"), entry("row2", "row", "a")],
  stashGroups: [{ id: "g", rowIds: ["row1", "row2"] }],
  stashResearchItems: [
    { id: "quote", kind: "quote", sectionId: "a", noteRowId: "child",
      quote: { displayText: "Saved quotation", speakerName: "Speaker", citationText: "Citation" } },
    { id: "still", kind: "still", sectionId: "a", noteRowId: null, still: { title: "Saved still", credit: "Credit" } },
    { id: "audio", kind: "audio", role: "music", sectionId: null, noteRowId: null,
      source: { researchSelection: { title: "Saved music" } } },
  ],
});
test("canonical order, depth, sections, completion, attachments and research ownership use the saved document", () => {
  const saved = doc(), before = structuredClone(saved);
  const model = projectZ44(saved);
  assert.deepEqual(model.sections.map(section => [section.id, section.entries.map(entry => entry.rowId)]),
    [[null, ["top"]], ["a", ["parent", "child", "clip", "row1", "row2"]], ["b", []]]);
  assert.deepEqual(model.sections.map(section => section.entries.map(entry => entry.rowId)),
    projectStash(saved).map(section => section.entries.map(entry => entry.rowId)));
  const [parent, child, footage, first, second] = model.sections[1].entries;
  assert.deepEqual([parent.depth, child.depth, footage.depth], [0, 1, 2]);
  assert.deepEqual([parent.hasChildren, child.hasChildren, footage.hasChildren], [true, true, false]);
  assert.equal(parent.attachment.title, "Attached saved title");
  assert.equal(parent.attachment.duration, "0:03 · logged 0:01–0:04");
  assert.equal(child.completed, true);
  assert.equal(child.research[0].label, "Saved quotation");
  assert.equal(model.sections[1].research[0].label, "Saved still");
  assert.equal(model.sections[0].research[0].label, "Saved music");
  assert.equal(footage.label, "Standalone saved title");
  assert.deepEqual([first.groupId, second.groupId, first.groupSize], ["g", "g", 2]);
  assert.deepEqual(model.counts, { note: 3, clip: 2, row: 2, grp: 1, inGrp: 2, research: 3 });
  assert.equal(model.count, 10);
  assert.equal(stashBreakdown(model), "3 notes · 2 clips · 2 rows (2 in 1 group) · 3 Research items");
  assert.deepEqual(saved, before);
});
test("legacy order, actual empty headings, missing range and no invented availability", () => {
  const saved = doc();
  delete saved.stashOutline; delete saved.stashGroups; delete saved.stashResearchItems;
  delete saved.stash[0].rows[1].attachedFootage;
  saved.stashSections[0].rowIds = ["row2", "child"];
  const model = projectZ44(saved);
  assert.deepEqual(model.sections[1].entries.map(entry => entry.rowId), ["child", "row2"]);
  assert.equal(model.count, 6);
  const empty = projectZ44({ schemaVersion: "script-document/v2", stashSections: saved.stashSections.map(s => ({ ...s, rowIds: [] })) });
  assert.equal(empty.count, 0);
  assert.equal(empty.sections.length, 3);
  assert.equal(stashBreakdown(empty), "Nothing in Stash");
  assert.equal(clipPresentation({ payload: { displayName: "Actual label" } }).duration, "Logged range unavailable");
});
test("inconsistent identity, missing parents, cycles, groups and research ownership fail closed", () => {
  const invalid = [
    d => d.stash[0].rows.push(d.stash[0].rows[0]),
    d => d.stashOutline.pop(),
    d => { [d.stashOutline[1], d.stashOutline[2]] = [d.stashOutline[2], d.stashOutline[1]]; },
    d => { d.stash = {}; },
    d => { d.stashSections[0].rowIds = ["child"]; },
    d => d.stashOutline[1].sectionId = "missing",
    d => d.stashOutline[1].parentRowId = "child",
    d => d.stashOutline[2].parentRowId = "missing",
    d => d.stash[0].rows[1].attachedFootage.clip.id = "clip",
    d => d.stashGroups[0].rowIds.reverse(),
    d => d.stashResearchItems[0].noteRowId = "clip",
    d => d.stashResearchItems.push(d.stashResearchItems[0]),
  ];
  for (const change of invalid) {
    const saved = doc();
    change(saved);
    assert.equal(projectZ44(saved), null, String(change));
  }
  assert.equal(projectZ44(null), null);
});
