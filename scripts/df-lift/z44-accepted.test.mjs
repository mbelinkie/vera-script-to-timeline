// DF-44 (#1155): the Producer accepted PR #1381's named differences on
// 2026-12-09. The control strip and the Ending ideas section lock with them;
// the unsectioned and Openings blocks differ in size (attribution lines, #1381
// stash-attribution), which no exception can cover, so they stay pending.
// These tests pin the entries exactly, so widening a mask, ignoring structure
// or locking another z44 region fails here first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1155#issuecomment-7573108505";
// Measured on 2026-12-10: the changed pixels grown by 1 px and merged.
const RECTANGLES = {"z44-controls-frame-offset-1280":[{"x":0,"y":18,"width":100,"height":13},{"x":104,"y":22,"width":91,"height":22},{"x":10,"y":31,"width":26,"height":12},{"x":37,"y":32,"width":28,"height":12},{"x":0,"y":44,"width":100,"height":18},{"x":104,"y":44,"width":91,"height":9},{"x":130,"y":55,"width":56,"height":19},{"x":0,"y":67,"width":4,"height":5},{"x":9,"y":67,"width":5,"height":5},{"x":0,"y":78,"width":311,"height":3}],"z44-ending-frame-offset-1280":[{"x":17,"y":12,"width":45,"height":11},{"x":65,"y":12,"width":35,"height":11},{"x":275,"y":12,"width":9,"height":11},{"x":4,"y":14,"width":8,"height":10},{"x":293,"y":15,"width":14,"height":5},{"x":0,"y":68,"width":311,"height":11}],"z44-controls-frame-offset-1024":[{"x":0,"y":18,"width":100,"height":13},{"x":104,"y":22,"width":91,"height":22},{"x":10,"y":31,"width":26,"height":12},{"x":37,"y":32,"width":28,"height":12},{"x":0,"y":44,"width":100,"height":13},{"x":104,"y":44,"width":91,"height":9},{"x":130,"y":55,"width":56,"height":19},{"x":0,"y":78,"width":271,"height":3}],"z44-ending-frame-offset-pointer-note-1024":[{"x":0,"y":5,"width":271,"height":91}]};
const REGION = {
  "z44-controls-frame-offset-1280": ["s03.dfz-z44-stash.controls", "1280x800", [311, 81]],
  "z44-ending-frame-offset-1280": ["s03.dfz-z44-stash.ending", "1280x800", [311, 79]],
  "z44-controls-frame-offset-1024": ["s03.dfz-z44-stash.controls", "1024x768", [271, 81]],
  "z44-ending-frame-offset-pointer-note-1024": ["s03.dfz-z44-stash.ending", "1024x768", [271, 96]],
};

const inputs = await loadFidelityInputs();
const z44 = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z44-"));

test("controls and ending are locked; the blocks that differ in size and the empty state stay pending", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z44-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z44-stash.controls": "locked",
    "s03.dfz-z44-stash.unsectioned": "pending",
    "s03.dfz-z44-stash.openings": "pending",
    "s03.dfz-z44-stash.ending": "locked",
    "s03.dfz-z44-stash.empty": "pending",
  });
});

test("stash-frame-offset and ending-pointer-note: pixels only, linked to the Producer's yes", () => {
  assert.deepEqual(z44.map((exception) => exception.id), Object.keys(REGION));
  for (const exception of z44) {
    const [region, viewport, [width, height]] = REGION[exception.id];
    assert.equal(exception.region, region);
    assert.equal(exception.viewport, viewport);
    assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
    assert.equal(exception.structure, undefined, "no structure is ignored: every element matches");
    assert.deepEqual(exception.pixels.rectangles, RECTANGLES[exception.id]);
    for (const r of exception.pixels.rectangles) assert.ok(r.x + r.width <= width && r.y + r.height <= height);
  }
});
