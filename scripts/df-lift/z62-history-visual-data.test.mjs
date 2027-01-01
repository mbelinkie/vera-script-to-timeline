/* global structuredClone */
import assert from "node:assert/strict";
import { test } from "node:test";
import { projectVisualPassages, verifyStructuredComparison, sameSavedScript } from "../../packages/project-service-host/browser/next/z62-history-visual-data.js";

const row = (id, text = id, more = {}) => ({ id, type: "narration", text, overlayEvents: [], ...more });
const section = (id, title = id) => ({ id, type: "section", title });
const doc = (blocks, more = {}) => ({ projectId: "p", id: "doc", activeDraft: { blocks, supportingItems: [] }, ...more });
const side = (content, index, parentId = null, area = "draft") => ({ content, index, parentId, area });
const ownRow = ({ overlayEvents, primaryVisualSequence, unattachedVisuals, ...other }) => {
  if (primaryVisualSequence) {
    const { slots, ...sequence } = primaryVisualSequence;
    other.primaryVisualSequence = sequence;
  }
  return other;
};
const blockSide = (item, index, parent = null, area = "draft") =>
  side(item.type === "section" ? item : ownRow(item), index, parent, area);
const change = (surface, entityId, kinds, before, after, fields = []) => ({ surface, entityId, kinds, before, after, fields });
const basis = { projectId: "p", documentId: "doc", revision: 2, digest: "head" };
const checkpoint = { projectId: "p", documentId: "doc", sourceRevision: 1, sourceDigest: "old" };
const view = (document, revision, digest) => ({ projectId: "p", revision, digest, document, attribution: { revision, digest } });
function receipt(a, b, changes, totalChanges = changes.length) {
  const before = view(a, 1, "old"), after = view(b, 2, "head");
  const diff = { projectId: "p", from: before.attribution, to: after.attribution, totalChanges: 0, changes: [],
    structured: { changes, totalChanges, truncated: totalChanges > changes.length } };
  return { before, after, diff, verify: () => verifyStructuredComparison(diff, basis, checkpoint, before, after) };
}

test("mixed changes are grouped by stable row, ordered by current sections, and retain exact old anchors", () => {
  const slotBefore = { id: "card", kind: "content", boundary: { tokenId: "word1" }, payload: { title: "Picture" } };
  const slotAfter = { ...slotBefore, boundary: { tokenId: "word2" } };
  const s1 = section("s1", "Intro"), s2 = section("s2", "Ending");
  const original = row("a", "Same", { primaryVisualSequence: { slots: [slotBefore] } });
  const edited = row("a", "New words", { primaryVisualSequence: { slots: [slotAfter] } });
  const first = row("first"), last = row("last"), sameText = row("b", "Same"), inserted = row("new");
  const a = doc([first, s1, original, sameText, s2, last]);
  const b = doc([s1, sameText, inserted, s2, edited]);
  const changes = [
    change("row", "last", ["removed"], blockSide(last, 5, "s2"), null),
    change("visual", "card", ["edited"], side(slotBefore, 0, "a"), side(slotAfter, 0, "a"), ["boundary"]),
    change("row", "a", ["moved", "edited"], blockSide(original, 2, "s1"), blockSide(edited, 4, "s2"), ["text"]),
    change("row", "new", ["added"], null, blockSide(inserted, 2, "s1")),
    change("row", "first", ["removed"], blockSide(first, 0), null),
  ];
  const snapshot = structuredClone({ a, b, changes });
  const f = receipt(a, b, changes);
  assert.equal(f.verify(), f.diff.structured);
  const passages = projectVisualPassages(a, b, changes);
  // Last was immediately after the retained Ending heading; keep that old
  // gap before the row that has newly moved into Ending.
  assert.deepEqual(passages.map(p => p.entityId), ["first", "new", "last", "a"]);
  assert.equal(passages[2].before.sectionTitle, "Ending");
  assert.equal(passages[2].after, null);
  const moved = passages[3];
  assert.equal(moved.before.sectionTitle, "Intro");
  assert.equal(moved.after.sectionTitle, "Ending");
  assert.equal(moved.before.item, original);
  assert.equal(moved.after.item, edited);
  assert.deepEqual(moved.changes.map(c => c.entityId), ["card", "a"]);
  assert.equal(moved.changes[0].beforeLocation.item, slotBefore);
  assert.equal(moved.changes[0].afterLocation.item, slotAfter);
  assert.equal(passages[0].after, null);
  assert.equal(passages[1].before, null);
  assert.deepEqual({ a, b, changes }, snapshot);
});

test("cross-row card moves and stash parent positions retain both actual placements", () => {
  const card = { id: "card", kind: "content", payload: { title: "P" } };
  const overlay = { id: "overlay", anchor: "old" }, newOverlay = { ...overlay, anchor: "new" };
  const a = row("a", "A", { primaryVisualSequence: { slots: [card] }, overlayEvents: [overlay] });
  const b = row("b", "B");
  const a2 = row("a", "A", { primaryVisualSequence: { slots: [] }, overlayEvents: [newOverlay] });
  const b2 = row("b", "B", { primaryVisualSequence: { slots: [card] } });
  const stashSection = { id: "ss", title: "Later", rowIds: [] };
  const stashNote = row("note"), stashChild = row("child", "Old"), stashEdited = row("child", "New");
  const stash = (child, rows) => ({
    stash: [{ id: "bundle", rows: [child, stashNote], supportingItems: [] }],
    stashSections: [stashSection], stashOutline: rows.map(rowId => ({
      rowId, sectionId: "ss", parentRowId: rowId === "child" ? "note" : null,
    })),
  });
  const old = doc([a, b], stash(stashChild, ["note", "child"]));
  const next = doc([a2, b2], stash(stashEdited, ["note", "child"]));
  const changes = [
    change("visual", "card", ["moved"], side(card, 0, "a"), side(card, 0, "b")),
    change("overlay", "overlay", ["edited"], side(overlay, 0, "a"), side(newOverlay, 0, "a"), ["anchor"]),
    change("row", "child", ["edited"], blockSide(stashChild, 0, "note", "stash"),
      blockSide(stashEdited, 0, "note", "stash"), ["text"]),
  ];
  receipt(old, next, changes).verify();
  const passages = projectVisualPassages(old, next, changes);
  assert.deepEqual(passages.map(p => p.entityId), ["a", "b", "child"]);
  const member = passages[1].changes[0];
  assert.equal(member.beforeLocation.rowId, "a");
  assert.equal(member.afterLocation.rowId, "b");
  assert.equal(passages[2].before.parentId, "note");
  assert.equal(passages[2].after.sectionTitle, "Later");
});

test("section insertions, independent moves, and all-removed rows use stable keys and old positions", () => {
  const a = row("a"), b = row("b"), c = row("c"), d = row("d");
  const heading = section("heading");
  const old = doc([a, b, c, d]), next = doc([d, heading, b, a, c]);
  const changes = [
    change("row", "d", ["moved"], blockSide(d, 3), blockSide(d, 0)),
    change("row", "a", ["moved"], blockSide(a, 0), blockSide(a, 3, "heading")),
    change("section", "heading", ["added"], null, blockSide(heading, 1)),
  ];
  assert.deepEqual(projectVisualPassages(old, next, changes).map(p => p.entityId), ["d", "heading", "a"]);
  receipt(old, next, changes).verify();
  const removed = [b, a].map(item => change("row", item.id, ["removed"], blockSide(item, item === a ? 0 : 1), null));
  const only = doc([a, b]), empty = doc([]);
  receipt(only, empty, removed).verify();
  assert.deepEqual(projectVisualPassages(only, empty, removed).map(p => p.entityId), ["a", "b"]);
});

test("unattached visual, document metadata and non-row surfaces remain visible as exact entities", () => {
  const visual = { slotId: "slot", card: { title: "Old" } };
  const newer = { ...visual, card: { title: "New" } };
  const a = row("a", "A", { unattachedVisuals: [visual] });
  const b = row("a", "A", { unattachedVisuals: [newer] });
  const transition = { id: "transition", duration: 1 }, updated = { ...transition, duration: 2 };
  const old = doc([a], { title: "Old", rowTransitions: [transition] });
  const next = doc([b], { title: "New", rowTransitions: [updated] });
  const changes = [
    change("document", "doc", ["edited"], side({ id: "doc", projectId: "p", title: "Old" }, 0, null, "document"),
      side({ id: "doc", projectId: "p", title: "New" }, 0, null, "document"), ["title"]),
    change("visual", "slot", ["edited"], side(visual, 0, "a"), side(newer, 0, "a"), ["card"]),
    change("transition", "transition", ["edited"], side(transition, 0), side(updated, 0), ["duration"]),
  ];
  receipt(old, next, changes).verify();
  const passages = projectVisualPassages(old, next, changes);
  assert.deepEqual(passages.map(p => p.entityId), ["a", "transition", "doc"]);
  assert.equal(passages[0].changes[0].afterLocation.item, newer);
});

test("structured cap is independent from legacy totals, and each returned identity is unique", () => {
  const blocks = Array.from({ length: 300 }, (_, i) => row("r" + i, "Old"));
  const next = blocks.map(item => ({ ...item, text: "New" }));
  const changes = blocks.slice(0, 200).map((item, i) =>
    change("row", item.id, ["edited"], blockSide(item, i), blockSide(next[i], i), ["text"]));
  const f = receipt(doc(blocks), doc(next), changes, 300);
  assert.equal(f.verify().totalChanges, 300);
  assert.equal(f.verify().truncated, true);
  assert.equal(projectVisualPassages(f.before.document, f.after.document, changes).length, 200);
  f.diff.structured.changes[199] = changes[0];
  assert.throws(f.verify, /unavailable/);
});

test("rejects foreign/missing/mislocated or false sides and invalid fields/counts", () => {
  const a = row("a", "A"), b = row("a", "B");
  const original = change("row", "a", ["edited"], blockSide(a, 0), blockSide(b, 0), ["text"]);
  for (const alter of [
    c => { c.entityId = "unknown"; }, c => { c.surface = "unrecognized"; },
    c => { c.before.parentId = "foreign"; }, c => { c.after.index = 1; }, c => { c.after.area = "stash"; },
    c => { c.after.content.text = "forged"; }, c => { c.before = null; }, c => { c.kinds = ["added"]; },
    c => { c.kinds = ["edited", "edited"]; }, c => { c.kinds = ["moved"]; },
    c => { c.fields = ["other"]; }, c => { c.fields = ["text", "text"]; },
  ]) {
    const changed = structuredClone(original); alter(changed);
    assert.throws(receipt(doc([a]), doc([b]), [changed]).verify, /unavailable/);
  }
  for (const alter of [
    f => { delete f.diff.structured; }, f => { f.diff.structured.totalChanges = 2; },
    f => { f.diff.structured.truncated = true; }, f => { f.before.attribution = { revision: 1, digest: "wrong" }; },
    f => { f.after.document = { ...f.after.document, id: "other" }; },
    f => { f.diff.to = { revision: 2, digest: "wrong" }; },
    // A mutually consistent receipt must still match the independently pinned digest.
    f => { f.before.attribution = { revision: 1, digest: "wrong" }; f.diff.from = f.before.attribution; },
    f => { f.after.attribution = { revision: 2, digest: "wrong" }; f.diff.to = f.after.attribution; },
  ]) {
    const f = receipt(doc([a]), doc([b]), [original]); alter(f);
    assert.throws(f.verify, /unavailable/);
  }
});

test("the script on screen matches its saved revision without the live stamps, and nothing else may differ", () => {
  const shown = { id: "a", title: "Harbor", liveHeadSequence: 1, liveStateVector: "", liveContentHash: "old" };
  const saved = { ...shown, liveHeadSequence: 9, liveStateVector: "AA==", liveContentHash: "new" };
  assert.equal(sameSavedScript(shown, saved), true);
  assert.equal(sameSavedScript(shown, { ...saved, title: "Other" }), false);
  assert.equal(sameSavedScript(shown, undefined), false);
});
