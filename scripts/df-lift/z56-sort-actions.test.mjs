import assert from "node:assert/strict";
import { test } from "node:test";
import {
  selectionRun, toggleSelection, extendSelection, rowIdsForHandle,
  moveRowGaps, moveRowsCommand, moveSectionGaps, moveSectionCommand,
  stashRunOrigin, stashRowsCommand, rootStashGap,
} from "../../packages/project-service-host/browser/next/z56-sort-actions.js";
import { sortingView } from "../../packages/project-service-host/browser/next/z56-sort-model.js";

const rows = (...ids) => ids.map(id => ({ id }));
const sections = [
  { id: null, rows: rows("a", "b", "c", "d") },
  { id: "S", rows: rows("e", "f") },
  { id: "empty", rows: [] },
  { id: "T", rows: rows("g", "h") },
];
const gap = (sectionId, afterRowId, beforeRowId) => ({ sectionId, afterRowId, beforeRowId });
const secGap = (afterSectionId, beforeSectionId) => ({ afterSectionId, beforeSectionId });
const sel = (ids, anchorId, boundaryReached = false) => ({ ids, anchorId, boundaryReached });

test("selection must be an ordered, unique contiguous run in one logical section", () => {
  assert.deepEqual(selectionRun(sections, ["b", "c"]), {
    section: sections[0], start: 1, ids: ["b", "c"],
  });
  for (const ids of [[], ["b", "d"], ["c", "b"], ["d", "e"], ["b", "b"], ["missing"], ["S"], [null], [""]]) {
    assert.equal(selectionRun(sections, ids), null, JSON.stringify(ids));
  }
  assert.equal(selectionRun(sections, "a"), null);
  assert.equal(selectionRun([{ id: "X", rows: rows("a") }, ...sections], ["a"]), null);
});

test("gutter/Space toggles, extends adjacent runs, shrinks ends and resets interior or disjoint", () => {
  assert.deepEqual(toggleSelection(sections, sel([], null), "b"), sel(["b"], "b"));
  assert.deepEqual(toggleSelection(sections, sel(["b"], "b"), "b"), sel([], null));
  assert.deepEqual(toggleSelection(sections, sel(["b"], "b"), "a"), sel(["a", "b"], "b"));
  assert.deepEqual(toggleSelection(sections, sel(["b"], "b"), "c"), sel(["b", "c"], "b"));
  assert.deepEqual(toggleSelection(sections, sel(["a", "b", "c"], "c"), "c"), sel(["a", "b"], "a"));
  assert.deepEqual(toggleSelection(sections, sel(["a", "b", "c"], "b"), "a"), sel(["b", "c"], "b"));
  assert.deepEqual(toggleSelection(sections, sel(["a", "b", "c"], "a"), "b"), sel(["b"], "b"));
  assert.deepEqual(toggleSelection(sections, sel(["a"], "a"), "d"), sel(["d"], "d"));
  assert.deepEqual(toggleSelection(sections, sel(["d"], "d"), "e"), sel(["e"], "e"));
  assert.deepEqual(toggleSelection(sections, sel(["missing"], "missing"), "f"), sel(["f"], "f"));
  assert.equal(toggleSelection(sections, sel(["b"], "b"), "S"), null);
});

test("shift range preserves anchor, orders backwards extension and clamps across section headings", () => {
  assert.deepEqual(extendSelection(sections, "c", "a"), sel(["a", "b", "c"], "c"));
  assert.deepEqual(extendSelection(sections, "b", "g"), sel(["b", "c", "d"], "b", true));
  assert.deepEqual(extendSelection(sections, "f", "a"), sel(["e", "f"], "f", true));
  assert.deepEqual(extendSelection(sections, "b", "b"), sel(["b"], "b"));
  assert.equal(extendSelection(sections, "b", "empty"), null);
  assert.equal(extendSelection(sections, "missing", "b"), null);
});

test("a handle uses its selected run only if the current run is valid and contains it", () => {
  assert.deepEqual(rowIdsForHandle(sections, ["b", "c"], "c"), ["b", "c"]);
  assert.deepEqual(rowIdsForHandle(sections, ["b", "c"], "e"), ["e"]);
  assert.deepEqual(rowIdsForHandle(sections, ["b", "d"], "b"), ["b"]);
  assert.deepEqual(rowIdsForHandle(sections, ["b", "c"], "missing"), []);
});

test("row destinations are exact pre-removal gaps, including empty named and real unsectioned", () => {
  assert.deepEqual(moveRowGaps(sections, ["b", "c"]), [
    gap(null, null, "a"), gap(null, "d", null),
    gap("S", null, "e"), gap("S", "e", "f"), gap("S", "f", null),
    gap("empty", null, null),
    gap("T", null, "g"), gap("T", "g", "h"), gap("T", "h", null),
  ]);
  assert.deepEqual(moveRowGaps(sections, ["a", "b", "c", "d"]),
    [
      gap("S", null, "e"), gap("S", "e", "f"), gap("S", "f", null),
      gap("empty", null, null), gap("T", null, "g"), gap("T", "g", "h"), gap("T", "h", null),
    ]);
  assert.deepEqual(moveRowGaps(sections, ["d", "e"]), []);
  assert.deepEqual(moveRowGaps(sections.slice(1), ["e"]), [
    gap("S", "f", null), gap("empty", null, null),
    gap("T", null, "g"), gap("T", "g", "h"), gap("T", "h", null),
  ]);
  for (const destination of [gap(null, "a", "d"), gap(null, "a", "b"), gap(null, "c", "d"),
    gap("S", "e", null), gap("empty", null, "f"), gap("missing", null, null),
    gap("unsectioned-0", null, "a"), {sectionId: "empty", afterRowId: null},
    { ...gap("empty", null, null), extra: true }, null]) {
    assert.equal(moveRowsCommand(sections, ["b", "c"], destination), null);
  }
  assert.deepEqual(moveRowsCommand(sections, ["b", "c"], gap("empty", null, null)),
    { kind: "move_rows", rowIds: ["b", "c"], destination: gap("empty", null, null) });
  assert.deepEqual(moveRowsCommand(sections, ["e"], gap(null, null, "a")),
    { kind: "move_rows", rowIds: ["e"], destination: gap(null, null, "a") });
});

test("section handles use named heading gaps only; empty heading moves with its section", () => {
  assert.deepEqual(moveSectionGaps(sections, "S"), [
    secGap("empty", "T"), secGap("T", null),
  ]);
  assert.deepEqual(moveSectionGaps(sections, "empty"), [secGap(null, "S"), secGap("T", null)]);
  assert.deepEqual(moveSectionGaps(sections, null), []);
  assert.deepEqual(moveSectionGaps(sections, "missing"), []);
  for (const destination of [secGap(null, "S"), secGap("S", "empty"), secGap(null, "empty"),
    secGap("empty", null), secGap("missing", "T"), { beforeSectionId: "S" },
    { ...secGap("T", null), extra: true }]) {
    assert.equal(moveSectionCommand(sections, "S", destination), null);
  }
  assert.deepEqual(moveSectionCommand(sections, "empty", secGap(null, "S")),
    { kind: "move_section", sectionId: "empty", destination: secGap(null, "S") });
});

test("current model includes excluded rows, empty headings and unsectioned identity; stale gaps refuse without mutation", () => {
  const row = (id, state = "active") => ({ id, type: "narration", text: id, state, tokens: [], primaryVisualSequence: { slots: [] } });
  const heading = id => ({ id, type: "section", title: id });
  const document = { activeDraft: { blocks: [row("a"), row("b", "excluded"), row("c"), heading("S"), row("d"), row("e"), heading("empty")] }, stash: [] };
  const original = globalThis.structuredClone(document);
  const view = sortingView(document).sections;
  assert.deepEqual(view.map(s => [s.id, s.rows.map(r => r.id)]), [[null, ["a", "b", "c"]], ["S", ["d", "e"]], ["empty", []]]);
  assert.equal(selectionRun(view, ["a", "c"]), null);
  assert.deepEqual(selectionRun(view, ["a", "b", "c"]).ids, ["a", "b", "c"]);
  const destination = gap("S", "d", "e");
  const command = moveRowsCommand(view, ["b"], destination);
  assert.deepEqual(command, { kind: "move_rows", rowIds: ["b"], destination });
  const newView = sortingView({ ...document, activeDraft: { blocks: [row("a"), row("b"), row("c"), heading("S"), row("d"), row("inserted"), row("e"), heading("empty")] } }).sections;
  assert.equal(moveRowsCommand(newView, ["b"], destination), null);
  assert.equal(moveRowsCommand(newView, ["b", "d"], gap("empty", null, null)), null);
  assert.deepEqual(document, original);
  const ids = ["a", "b"];
  const emitted = moveRowsCommand(view, ids, destination);
  ids.pop();
  destination.beforeRowId = "tampered";
  assert.deepEqual(emitted, { kind: "move_rows", rowIds: ["a", "b"], destination: gap("S", "d", "e") });
});


test("outgoing stash intent is an ordered run at the exact unsectioned root gap", () => {
  const destination = rootStashGap({ stashOutline: [
    { rowId: "root", sectionId: null, parentRowId: null },
    { rowId: "child", sectionId: null, parentRowId: "root" },
    { rowId: "other", sectionId: "section", parentRowId: null },
  ] });
  assert.deepEqual(destination, { sectionId: null, parentRowId: null, afterRowId: "root", beforeRowId: null });
  assert.deepEqual(rootStashGap({ stash: [{ rows: rows("root", "other") }], stashSections: [{ rowIds: ["other"] }] }), destination);
  assert.deepEqual(rootStashGap({}), { ...destination, afterRowId: null });
  const ids = ["b", "c"];
  const command = stashRowsCommand(sections, ids, "bundle", destination);
  const origin = stashRunOrigin(sections, ids);
  ids.reverse();
  destination.afterRowId = "changed";
  assert.deepEqual(command, { kind: "stash_rows", rowIds: ["b", "c"], bundleId: "bundle",
    destination: { ...destination, afterRowId: "root" } });
  assert.deepEqual(origin, { sectionId: null, rowIds: ["b", "c"], before: ["a"], after: ["d"] });
  for (const bad of [[], ["b", "d"], ["c", "b"], ["b", "b"], ["d", "e"], ["S"]]) {
    assert.equal(stashRowsCommand(sections, bad, "bundle", destination), null);
    assert.equal(stashRunOrigin(sections, bad), null);
  }
  assert.equal(stashRowsCommand(sections, ["b"], "", destination), null);
  assert.equal(stashRowsCommand(sections, ["b"], "bundle", { ...destination, parentRowId: "root" }), null);
  assert.equal(stashRowsCommand(sections, ["b"], "bundle", { ...destination, extra: true }), null);
});
