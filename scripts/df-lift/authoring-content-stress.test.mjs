import assert from "node:assert/strict";
import { test } from "node:test";
import { geometryFailures, stressDocument, stressSizes, withLibraryStressPage } from "./authoring-content-stress.mjs";

const box = (left, top, right, bottom) => ({ left, top, right, bottom });
const baseline = () => ({ viewport: box(0, 0, 300, 200), frame: box(0, 0, 300, 200),
  scrollport: box(0, 0, 300, 200), panel: box(0, 0, 300, 200), items: [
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

test("geometry rejects a wholly displaced panel even when its controls fit", () => {
  const viewport = box(0, 0, 1152, 784);
  const displaced = { viewport, frame: viewport, scrollport: box(954, 100, 1265, 750),
    panel: box(954, 100, 1265, 750), items: [
      { name: "card", box: box(960, 120, 1255, 200), controls: [
        { name: "action", box: box(1195, 130, 1240, 160) },
      ] },
    ] };
  assert.match(geometryFailures(displaced).join(), /panel outside viewport/);
  const tall = { ...baseline(), viewport, frame: viewport, scrollport: box(0, 0, 300, 200) };
  tall.panel = box(0, -100, 300, 900);
  assert.deepEqual(geometryFailures(tall), []);
  assert.match(geometryFailures({ ...tall, frame: box(0, 0, 1280, 800) }).join(), /frame outside viewport/);
  assert.match(geometryFailures({ ...tall, scrollport: box(0, 0, 300, 800) }).join(), /scrollport outside viewport/);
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
  assert.deepEqual(stressSizes.map(size => size.width), [1280, 1152, 1025, 1024]);
});

test("Library stress uses a fresh page per viewport and closes even a stalled probe", async () => {
  const pages = [];
  const context = { async newPage() {
    const page = { closed: false, setDefaultTimeout() {}, setDefaultNavigationTimeout() {},
      async close() { this.closed = true; } };
    pages.push(page);
    return page;
  } };
  assert.equal(await withLibraryStressPage(context, stressSizes[0], page => {
    assert.equal(page, pages[0]);
    return "captured";
  }), "captured");
  await assert.rejects(withLibraryStressPage(context, stressSizes[1], page => {
    assert.notEqual(page, pages[0]);
    return new Promise(() => {});
  }, 10), /Library stress 1152x784 timed out/);
  assert.equal(pages.length, 2);
  assert.ok(pages.every(page => page.closed));
});
