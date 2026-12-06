import assert from "node:assert/strict";
import { test } from "node:test";
import { compactReturns, projectReturnCards, eligibleVisualRow } from "../../packages/project-service-host/browser/next/z35-data.js";

import { cases, rowOf } from "./z35-test-fixtures.mjs";

test("compact appearance depends on actual covered passages rather than stored return slots", () => {
  const c = cases();
  const chips = name => compactReturns(rowOf(c[name]));
  assert.equal(chips("visual").length, 1);
  assert.equal(chips("visual")[0].kind, "visual");
  assert.equal(chips("visual")[0].humanOrdinal, 1);
  assert.deepEqual(chips("tight").map(item => [item.kind, item.framing, item.start, item.end]), [["on_camera", "tight", 2, 3]]);
  for (const name of ["terminal", "adjacent", "changed", "stale", "unresolved", "badParent", "wordless"]) {
    assert.deepEqual(chips(name), [], name);
  }
  assert.equal(chips("sequential").length, 1, "visible resume without a structural return");
  assert.equal(chips("repeated").length, 2);
  assert.notEqual(chips("repeated")[0].key, chips("repeated")[1].key);
});

test("projected join validates occurrence bounds, content kind, row identity and duplicates", () => {
  const row = rowOf(cases().tight);
  const projected = projectReturnCards(row);
  const card = projected.cards.at(-1);
  assert.deepEqual(compactReturns(row, { ...projected, blockId: "other" }), []);
  assert.deepEqual(compactReturns(row, { ...projected, renderable: false }), []);
  assert.throws(() => compactReturns(row, { ...projected, cards: [card, card] }), /Duplicate/);
  for (const bad of [{ slotId: "unknown" }, { kind: "visual" }, { framing: "invalid" },
    { startTokenIndex: -1 }, { endTokenIndexExclusive: 4 }, { endTokenIndexExclusive: 2 }]) {
    assert.throws(() => compactReturns(row, { ...projected, cards: [{ ...card, ...bad }] }), /Invalid/);
  }
  const duplicate = structuredClone(row);
  duplicate.primaryVisualSequence.slots.push(duplicate.primaryVisualSequence.slots[0]);
  assert.deepEqual(compactReturns(duplicate), []);
  assert.deepEqual(compactReturns({ ...row, plainDirection: true }), []);
  assert.deepEqual(compactReturns({ ...row, state: "excluded" }), []);
});

test("addzone eligibility is saved row type and state, not a sample row or token count", () => {
  assert.equal(eligibleVisualRow(rowOf(cases().wordless)), true);
  assert.equal(eligibleVisualRow({ type: "visual_only" }), true);
  for (const row of [{ type: "direction" }, { type: "note_draft" }, { type: "section" },
    { type: "narration", state: "excluded" }, { type: "narration", state: "active", plainDirection: true }]) {
    assert.equal(eligibleVisualRow(row), false);
  }
});
