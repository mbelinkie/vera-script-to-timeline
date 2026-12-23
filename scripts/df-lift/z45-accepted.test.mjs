// DF-45 (#1156): pin the two accepted differences from PR #1377.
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

test("the title row and signed-in sidebar are locked", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z45-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z45-comments.comments": "locked",
    "s03.dfz-z45-comments.header": "locked",
  });
});

test("comments-close-subpixel: the ✕ corners only, pixels only, linked to the Producer's yes", () => {
  const headers = z45.filter(e => e.region === HEADER);
  assert.deepEqual(headers.map((exception) => exception.id), ["z45-comments-close-subpixel-1280", "z45-comments-close-subpixel-1024"]);
  for (const exception of headers) {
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

test("only the eight metadata leaves and visible author/time suffixes are excepted", () => {
  const list = z45.filter(e => e.region === "s03.dfz-z45-comments.comments");
  assert.equal(z45.length, 4);
  assert.deepEqual(list.map(e => e.viewport), ["1280x800", "1024x768"]);
  const paths = Array.from({ length: 8 }, (_, i) =>
    "aside>div:1>div:0>button:" + (i + 1) + ">span:2>span:0");
  for (const e of list) {
    assert.deepEqual(e.approval, { by: "Producer", link: APPROVAL });
    assert.deepEqual(e.structure, { ignoreProperties: paths.flatMap(path => [path + " text", path + " box.width"]) });
    const suffixes = [[91,147,124,12], [91,236,120,12], [91,325,118,12], [83,414,122,11]];
    if (e.viewport === "1280x800") suffixes.push([83,486,122,11], [83,573,121,12]);
    // #1768: the panel is 30 px taller, so the sixth line is in view at this size too.
    else suffixes.push([83,503,122,11], [83,591,120,12]);
    assert.deepEqual(e.pixels.rectangles, suffixes.map(([x,y,width,height]) => ({ x,y,width,height })));
  }
});
