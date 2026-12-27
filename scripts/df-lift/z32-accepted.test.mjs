// DF-32 (#1147): the Producer accepted PR #1366's named difference z32-card-subpixel on
// 2026-12-09. These tests pin it exactly, so widening a mask, adding an ignored property
// or locking another z32 region fails here first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareStructure, exceptionsFor, loadFidelityInputs } from "../visual-fidelity.mjs";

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

test("only the default still card locks at both sizes", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z32-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z32-still.default": "locked",
    // Left at 1024x768 (#1529): the Reselect label's "still image" where r36 says "footage",
    // and r36's connector dot, which keeps its 1280 position after the size switch.
    "s03.dfz-z32-unpicked.default": "pending",
    // The seed saves c2 as a narration row, so the Hold card is not drawn.
    "s03.dfz-z32-hold.default": "pending",
    // The df-lift Viewer state hook is not built yet.
    "s03.dfz-z32-still.role-viewer": "pending",
  });
});

test("z32-card-subpixel: pixels only, one entry per region and size, linked to the Producer's yes", () => {
  assert.deepEqual(z32.slice(0, 2).map((exception) => exception.id), Object.keys(ACCEPTED));
  for (const exception of z32.slice(0, 2)) {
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

const path = "div>div:0>span:0>span:0";
const glyph = (width, location = path) => ({ path: location, tag: "span", text: "1", box: { width } });

test("#1463: only the header glyph may measure 6.61 in design and 6.63 in the app", () => {
  assert.equal(z32.filter((exception) => !exception.id.startsWith("z32-action-name-")).length, 4);
  for (const [index, kind, viewport, x, y] of [
    [2, "still", "1280x800", 19, 13], [3, "still", "1024x768", 19, 13],
  ]) {
    const region = "s03.dfz-z32-" + kind + ".default";
    const entry = z32[index];
    assert.equal(entry.id, "z32-glyph-" + kind + "-" + viewport);
    assert.equal(entry.region, region);
    assert.equal(entry.viewport, viewport);
    assert.deepEqual(entry.approval, { by: "Producer",
      link: "https://github.com/mbelinkie/vera-script-to-timeline/issues/1463#issuecomment-7621356476" });
    assert.deepEqual(entry.structure, { exactWidth: { path, design: 6.61, app: 6.63 } });
    assert.equal(entry.size, undefined);
    const rows = ["0011100", "0110100", "1110100", "1110100", "0010100", "0010100", "0010100", "1110111", "0111111"];
    const rectangles = rows.flatMap((row, dy) => [...row.matchAll(/1+/g)].map((run) =>
      ({ x: x + run.index, y: y + dy, width: run[0].length, height: 1 })));
    assert.deepEqual(entry.pixels, { rectangles });
    const options = exceptionsFor(inputs.exceptions, region, viewport);
    const matches = (left, right) => compareStructure([left], [right], options).match;
    assert.equal(matches(glyph(6.61), glyph(6.63)), true);
    assert.equal(matches(glyph(6.61), glyph(6.64)), false);
    assert.equal(matches(glyph(6.60), glyph(6.62)), false);
    assert.equal(matches(glyph(6.61, "other"), glyph(6.63, "other")), false);
    assert.equal(matches(glyph(6.61), glyph(6.63, "other")), false);
    assert.equal(matches(glyph(6.61), { ...glyph(6.63), text: "2" }), false);
  }
});

// #1591: the ⋯ names the items in the Still Image menu, which has no Trim. Approved for one
// property at both sizes and nothing else, so any wider entry fails here.
test("action-name: exactly four entries, one label property, no pixels, linked to the Producer's yes", () => {
  const named = z32.slice(4);
  assert.deepEqual(named.map(({ id, region, viewport }) => [id, region, viewport]), ["still", "unpicked"].flatMap((kind) =>
    ["1280x800", "1024x768"].map((viewport) =>
      [`z32-action-name-${kind}-${viewport}`, `s03.dfz-z32-${kind}.default`, viewport])));
  for (const exception of named) {
    assert.deepEqual(exception.structure, { ignoreProperties: ["div>div:0>button:3 aria.aria-label"] });
    assert.equal(exception.pixels, undefined, "every pixel is still compared");
    assert.equal(exception.size, undefined);
    assert.deepEqual(exception.approval, { by: "Producer",
      link: "https://github.com/mbelinkie/vera-script-to-timeline/issues/1591#issuecomment-7964815244" });
  }
});
