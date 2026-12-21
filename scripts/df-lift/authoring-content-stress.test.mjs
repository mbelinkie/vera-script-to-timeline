import assert from "node:assert/strict";
import { test } from "node:test";
import { geometryFailures, stressDocument, stressSizes } from "./authoring-content-stress.mjs";

const box = (left, top, right, bottom) => ({ left, top, right, bottom });
const baseline = () => ({ panel: box(0, 0, 300, 200), items: [
  { name: "offscreen row", box: box(10, 300, 290, 350), controls: [
    { name: "select", box: box(10, 305, 30, 325) },
    { name: "move", box: box(40, 305, 60, 325) },
  ] },
] });

test("geometry permits vertical scrolling but rejects displaced or collapsed controls", () => {
  assert.deepEqual(geometryFailures(baseline()), []);
  const displaced = baseline();
  displaced.items[0].controls[1].box = box(280, 305, 310, 325);
  assert.match(geometryFailures(displaced).join(), /clipped or collapsed move/);
  const collapsed = baseline();
  collapsed.items[0].controls[1].box = box(40, 305, 40, 325);
  assert.match(geometryFailures(collapsed).join(), /clipped or collapsed move/);
});

test("geometry rejects owner overflow, overlap and missing controls", () => {
  const overflow = baseline();
  overflow.items[0].box.right = 320;
  assert.match(geometryFailures(overflow).join(), /owner outside panel/);
  const overlap = baseline();
  overlap.items[0].controls[1].box = box(20, 305, 40, 325);
  assert.match(geometryFailures(overlap).join(), /overlapping select \/ move/);
  const missing = baseline();
  missing.items[0].controls = [];
  assert.match(geometryFailures(missing).join(), /missing controls/);
  assert.deepEqual(geometryFailures({ panel: box(0, 0, 0, 0), items: [] }), ["panel has no geometry"]);
});

test("synthetic dense/short/empty documents have fresh IDs and accurate token offsets", () => {
  let i = 0;
  const id = () => "id-" + ++i;
  const dense = stressDocument("synthetic", 18, id);
  assert.equal(dense.activeDraft.blocks.length, 19);
  assert.ok(dense.activeDraft.blocks[0].title.length > 100);
  const ids = new Set();
  for (const row of dense.activeDraft.blocks.slice(1)) {
    for (const entity of [row, ...row.tokens, row.primaryVisualSequence, ...row.primaryVisualSequence.slots]) {
      assert.ok(!ids.has(entity.id));
      ids.add(entity.id);
    }
    for (const token of row.tokens) assert.equal(row.text.slice(token.startOffset, token.endOffset), token.value);
  }
  assert.equal(stressDocument("short", 1, id).activeDraft.blocks.length, 2);
  assert.deepEqual(stressDocument("empty", 0, id).activeDraft.blocks, []);
  assert.deepEqual(stressSizes.map(size => size.width), [1280, 1152, 1024]);
});
