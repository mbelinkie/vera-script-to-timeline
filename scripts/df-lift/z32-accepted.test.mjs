// DF-32 (#1147): the Producer accepted PR #1366's named difference z32-card-subpixel on
// 2026-12-09. These tests pin it exactly, so widening a mask, adding an ignored property
// or locking another z32 region fails here first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1147#issuecomment-7573113030";
// Measured on 2026-12-11: the changed pixels grown by 1 px, boxed and merged.
const ACCEPTED = {
  "z32-card-subpixel-still-1024": {
    region: "s03.dfz-z32-still.default",
    viewport: "1024x768",
    size: [226, 92],
    // The bottom band is the shade over the card's last 29 rows (see the entry's difference).
    maxPercent: 37,
    rectangles: [{"x":0,"y":0,"width":11,"height":17},{"x":44,"y":12,"width":33,"height":12},{"x":79,"y":12,"width":38,"height":11},{"x":11,"y":19,"width":3,"height":3},{"x":36,"y":19,"width":3,"height":3},{"x":11,"y":35,"width":6,"height":4},{"x":51,"y":35,"width":7,"height":4},{"x":0,"y":63,"width":226,"height":29}],
  },
  "z32-card-subpixel-unpicked-1280": {
    region: "s03.dfz-z32-unpicked.default",
    viewport: "1280x800",
    size: [297, 141],
    maxPercent: 2,
    rectangles: [{"x":0,"y":0,"width":8,"height":15},{"x":289,"y":0,"width":8,"height":8},{"x":12,"y":71,"width":108,"height":3},{"x":0,"y":133,"width":8,"height":8},{"x":289,"y":133,"width":8,"height":8}],
  },
};

const inputs = await loadFidelityInputs();
const z32 = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z32-"));

test("every z32 region stays pending", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z32-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    // Identical in the Linux container at 1280x800, but CI's runner shows 32 px and one
    // structure difference there (on main too, 2026-12-11), so it cannot lock yet.
    "s03.dfz-z32-still.default": "pending",
    // The app card is 36 px taller at 1024x768 (it keeps its focus look); a size difference
    // waits on the exact-size design check (#1449).
    "s03.dfz-z32-unpicked.default": "pending",
    // The seed saves c2 as a narration row, so the Hold card is not drawn.
    "s03.dfz-z32-hold.default": "pending",
    // The df-lift Viewer state hook is not built yet.
    "s03.dfz-z32-still.role-viewer": "pending",
  });
});

test("z32-card-subpixel: pixels only, one entry per region and size, linked to the Producer's yes", () => {
  assert.deepEqual(z32.map((exception) => exception.id), Object.keys(ACCEPTED));
  for (const exception of z32) {
    const expected = ACCEPTED[exception.id];
    assert.equal(exception.region, expected.region);
    assert.equal(exception.viewport, expected.viewport);
    assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
    assert.equal(exception.structure, undefined, "no structure is ignored: the card's elements match");
    assert.deepEqual(exception.pixels.rectangles, expected.rectangles);
    const [width, height] = expected.size;
    const area = exception.pixels.rectangles.reduce((sum, r) => sum + r.width * r.height, 0);
    assert.ok(area * 100 < width * height * expected.maxPercent, `masks stay under ${expected.maxPercent}% of the card`);
    for (const r of exception.pixels.rectangles) assert.ok(r.x + r.width <= width && r.y + r.height <= height);
  }
});
