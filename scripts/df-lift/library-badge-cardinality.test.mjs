import assert from "node:assert/strict";
import test from "node:test";
import { footageCatalogCards, savedLibraryUses, selectLibraryProject } from "../../packages/project-service-host/browser/next/z41-library-data.js";
import { projectQuoteCards, selectQuoteProject } from "../../packages/project-service-host/browser/next/z42-quote-model.js";

const id = n => n.toString(16).padStart(8, "0") + "-abcd-4000-8000-000000000001";
const project = id(1), other = id(2), clipId = id(3), quoteId = id(4), sourceId = id(5);
const clip = { id: clipId, projectId: project, version: 1 };
const quote = { itemId: quoteId, researchProjectId: project, sourceId, itemVersion: 1, text: "Synthetic quote" };
const visualRow = { type: "visual_only", id: id(6), payload: { pictureKind: "clip" },
  researchClip: { researchProjectId: project, clipId, clipVersion: 1 } };
const quoteRow = { type: "narration", id: id(7), tokens: [
  { researchQuoteProvenance: { researchProjectId: other, researchQuoteId: quoteId, useId: id(8) } },
] };
const document = blocks => ({ activeDraft: { blocks }, stash: [{ rows: [visualRow] }] });
const selectFootage = (projects, doc) => selectLibraryProject(projects,
  savedLibraryUses(doc).filter(use => use.surface === "script").map(use => use.projectId));

test("badge preserves the distinct existing catalog selectors and ignores Stash for selection", () => {
  const projects = [{ id: project }, { id: other }];
  const quoteOnly = document([quoteRow]);
  assert.equal(selectFootage(projects, quoteOnly), null);
  assert.equal(selectQuoteProject(projects, quoteOnly), other);
  const mixed = document([visualRow, quoteRow]);
  assert.equal(selectFootage(projects, mixed), project);
  assert.equal(selectQuoteProject(projects, mixed), null);
  const stashed = document([]);
  assert.equal(selectFootage(projects, stashed), null);
  assert.equal(selectQuoteProject(projects, stashed), null);
  assert.equal(selectFootage([{ id: other }], stashed), other);
  assert.equal(selectQuoteProject([{ id: other }], stashed), other);
});

test("card cardinality includes unplaced records, zero, and rejects duplicate/foreign records", () => {
  const doc = document([visualRow]);
  const uses = savedLibraryUses(doc);
  const footage = clips => footageCatalogCards(project, clips, uses);
  const quotes = items => projectQuoteCards(items, doc, project);
  assert.equal(footage([clip, { ...clip, id: id(9) }]).length, 2);
  assert.equal(quotes([quote, { ...quote, itemId: id(10) }]).length, 2);
  assert.equal(footage([]).length, 0);
  assert.equal(quotes([]).length, 0);
  assert.equal(footage([clip, { ...clip, id: clipId.toUpperCase() }]), null);
  assert.equal(quotes([quote, { ...quote, itemId: quoteId.toUpperCase() }]), null);
  assert.equal(footage([clip, { ...clip, id: id(9), projectId: other }]), null);
  assert.equal(quotes([quote, { ...quote, itemId: id(10), researchProjectId: other }]), null);
});
