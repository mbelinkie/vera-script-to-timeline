// DF-45 (#1156): the Producer accepted PR #1377's named difference
// comments-close-subpixel on 2026-12-09. These tests pin it exactly, so
// widening a mask, ignoring structure or locking the whole sidebar (no saved
// threads reach the seed yet, #1346) fails here first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1156#issuecomment-7573108897";
const HEADER = "s03.dfz-z45-comments.header";
// Measured on 2026-12-10: the ✕ button's four corners, changed pixels grown by 1 px and merged.
const RECTANGLES = {
  "1280x800": [{ x: 286, y: 0, width: 7, height: 6 }, { x: 305, y: 0, width: 6, height: 6 }, { x: 286, y: 18, width: 6, height: 7 }, { x: 306, y: 18, width: 5, height: 7 }],
  "1024x768": [{ x: 246, y: 0, width: 7, height: 6 }, { x: 265, y: 0, width: 6, height: 6 }, { x: 246, y: 18, width: 6, height: 7 }, { x: 266, y: 18, width: 5, height: 7 }],
};
// The title row's region size at each viewport.
const SIZE = { "1280x800": [311, 35], "1024x768": [271, 35] };

const inputs = await loadFidelityInputs();
const z45 = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z45-"));

test("the title row is locked; the whole sidebar stays pending (#1346)", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z45-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z45-comments.comments": "pending",
    "s03.dfz-z45-comments.header": "locked",
  });
});

test("comments-close-subpixel: the ✕ corners only, pixels only, linked to the Producer's yes", () => {
  assert.deepEqual(z45.map((exception) => exception.id), ["z45-comments-close-subpixel-1280", "z45-comments-close-subpixel-1024"]);
  for (const exception of z45) {
    assert.equal(exception.region, HEADER);
    assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
    assert.equal(exception.structure, undefined, "no structure is ignored: the title row's elements match");
    assert.deepEqual(exception.pixels.rectangles, RECTANGLES[exception.viewport]);
    const [width, height] = SIZE[exception.viewport];
    const area = exception.pixels.rectangles.reduce((sum, r) => sum + r.width * r.height, 0);
    assert.ok(area * 100 < width * height * 2, "masks stay under 2% of the title row");
    for (const r of exception.pixels.rectangles) assert.ok(r.x + r.width <= width && r.y + r.height <= height);
  }
});
