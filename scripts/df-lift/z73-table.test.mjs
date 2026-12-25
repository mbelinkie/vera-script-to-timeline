import { test } from "node:test";
import assert from "node:assert/strict";
import { blankTable, pasteTable, tableGroups, tableAction, tableBasis, rangeTokens } from "../../packages/project-service-host/browser/next/z73-table-model.js";
import { captureSelection } from "../../packages/project-service-host/browser/next/z51-selection-model.js";
const schema = { revision: "pinned", defaults: { layout: "auto", highlightRows: [], tableTextSize: 60, shrinkToFit: false },
  limits: { single: { maxColumns: 6, maxRows: 13 }, twoGroups: { minColumns: 2, maxColumns: 3, maxRows: 26 } } };
const document = () => ({ id: "doc", projectId: "project", activeDraft: { id: "draft", blocks: [{
  type: "narration", state: "active", id: "r", version: 1, text: "one two", tokens: [
    { id: "a", value: "one", startOffset: 0, endOffset: 3 }, { id: "b", value: "two", startOffset: 4, endOffset: 7 }],
  primaryVisualSequence: { version: 1 }, overlayEvents: [{ id: "unrelated" }],
}] } });
const data = () => pasteTable("A\tB\nx\ty", blankTable(schema), schema).values;
test("paste refuses bad or header-only rectangles without changing values", () => {
  const original = data(), before = structuredClone(original);
  for (const text of ["A\tB", "A\tB\nx", '"unclosed', ""]) assert.equal(pasteTable(text, original, schema).ok, false);
  assert.deepEqual(original, before);
  assert.deepEqual(pasteTable('A\tB\n"x\ty"\t', original, schema).values.tableData, [["A","B"],["x\ty",""]]);
});
test("grouped preview repeats the header and preserves one-based row identity", () => {
  const values = { ...data(), tableData: [["A","B"], ...Array.from({length: 15}, (_,i) => [String(i), ""])] };
  const groups = tableGroups(values, "two_groups");
  assert.deepEqual(groups.map(group => group.body.length), [8,7]);
  assert.deepEqual(groups.map(group => group.body[0].index), [1,9]);
  assert.deepEqual(groups[0].header, groups[1].header);
});
test("placement is an anchored overlay; stale selection refuses before allocating IDs", () => {
  const doc = document();
  const snapshot = captureSelection(doc, { rowId: "r", text: "one two", selection: { start: 0, end: 7 } });
  let next = 0;
  const place = () => tableAction(doc, { type: "place", snapshot, values: data() }, schema, () => String(++next));
  const result = place();
  assert.equal(result.ok, true);
  const row = result.command.row, event = row.overlayEvents[1];
  assert.deepEqual(row.overlayEvents[0], { id: "unrelated" });
  assert.deepEqual(rangeTokens(row, event.timing).map(t => t.id), ["a","b"]);
  assert.equal(event.table.templateRevision, schema.revision);
  assert.equal(event.timing.end.anchor.affinity, "after");
  assert.equal(doc.activeDraft.blocks[0].overlayEvents.length, 1);
  doc.activeDraft.blocks[0].version++;
  assert.equal(place().ok, false);
  assert.equal(next, 4);
});
test("field writes preserve siblings and highlight changes use the exact guarded command", () => {
  const doc = document(), row = doc.activeDraft.blocks[0];
  const snapshot = captureSelection(doc, { rowId: "r", text: row.text, selection: { start: 0, end: 7 } });
  let next = 0;
  const placed = tableAction(doc, { type: "place", snapshot, values: data() }, schema, () => String(++next));
  doc.activeDraft.blocks[0] = placed.command.row;
  const basis = tableBasis(doc, "r", placed.overlayId);
  const fields = tableAction(doc, { type: "fields", basis, values: { ...data(), title: "New title" } }, schema);
  assert.equal(fields.command.row.overlayEvents[1].version, 2);
  assert.deepEqual(fields.command.row.overlayEvents[0], { id: "unrelated" });
  const highlight = tableAction(doc, { type: "highlight", basis, edit: { kind: "set_rows", rows: [1] } }, schema);
  assert.deepEqual(highlight.command, {kind: "edit_table_highlights", rowId: "r", overlayId: placed.overlayId, expectedRowVersion: 1, expectedOverlayVersion: 1, edit: {kind:"set_rows", rows:[1]}});
  doc.activeDraft.blocks[0] = fields.command.row;
  assert.equal(tableAction(doc, { type: "highlight", basis, edit: { kind:"clear_word" } }, schema).ok, false);
});
