// DF-30 (#1145): the Producer accepted PR #1362's named difference
// wide-card-subpixel on 2026-12-09. These tests pin it exactly, so widening a
// mask, adding an ignored property or locking another z30 region fails here first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1145#issuecomment-7573107496";
const WIDE = "s03.dfz-z30-oc-wide.default";
// Measured on 2026-12-10: the changed pixels grown by 1 px and merged.
const RECTANGLES = {
  "1280x800": [{"x":0,"y":0,"width":9,"height":9},{"x":288,"y":0,"width":9,"height":9},{"x":241,"y":17,"width":5,"height":5},{"x":246,"y":17,"width":4,"height":5},{"x":250,"y":17,"width":5,"height":5},{"x":0,"y":96,"width":8,"height":9},{"x":289,"y":97,"width":8,"height":8}],
  "1024x768": [{"x":0,"y":0,"width":9,"height":9},{"x":217,"y":0,"width":9,"height":9},{"x":170,"y":17,"width":5,"height":5},{"x":175,"y":17,"width":4,"height":5},{"x":179,"y":17,"width":5,"height":5},{"x":30,"y":69,"width":32,"height":11},{"x":73,"y":69,"width":20,"height":11},{"x":93,"y":69,"width":17,"height":8},{"x":18,"y":70,"width":11,"height":10},{"x":93,"y":77,"width":4,"height":3},{"x":98,"y":77,"width":4,"height":3},{"x":103,"y":77,"width":4,"height":3},{"x":0,"y":85,"width":9,"height":9},{"x":218,"y":86,"width":8,"height":8}],
};
// The Wide card's region size at each viewport.
const SIZE = { "1280x800": [297, 105], "1024x768": [226, 94] };

const inputs = await loadFidelityInputs();
const z30 = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z30-"));

test("Wide and Tight are locked; the Viewer pair stays pending (#1346)", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z30-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z30-oc-wide.default": "locked",
    "s03.dfz-z30-oc-tight.default": "locked",
    "s03.dfz-z30-oc-wide.role-viewer": "pending",
    "s03.dfz-z30-oc-tight.role-viewer": "pending",
  });
});

test("wide-card-subpixel: pixels only, one entry per size, linked to the Producer's yes", () => {
  const subpixel = z30.filter((exception) => !exception.id.includes("-action-name-"));
  assert.deepEqual(subpixel.map((exception) => exception.id), ["z30-wide-card-subpixel-1280", "z30-wide-card-subpixel-1024"]);
  for (const exception of subpixel) {
    assert.equal(exception.region, WIDE);
    assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
    assert.equal(exception.structure, undefined, "no structure is ignored: the card's elements match");
    assert.deepEqual(exception.pixels.rectangles, RECTANGLES[exception.viewport]);
    const [width, height] = SIZE[exception.viewport];
    const area = exception.pixels.rectangles.reduce((sum, r) => sum + r.width * r.height, 0);
    assert.ok(area * 100 < width * height * 6, "masks stay under 6% of the card");
    for (const r of exception.pixels.rectangles) assert.ok(r.x + r.width <= width && r.y + r.height <= height);
  }
});

// #1173: the ⋯ names the three actions its menu has. Approved for one property of the two
// locked cards at both sizes and nothing else, so any wider entry fails here.
test("action-name: exactly four entries, one label property, no pixels, linked to the Producer's yes", () => {
  const named = z30.filter((exception) => exception.id.includes("-action-name-"));
  assert.deepEqual(named.map(({ id, region, viewport }) => [id, region, viewport]), ["wide", "tight"].flatMap((framing) =>
    ["1280x800", "1024x768"].map((viewport) =>
      [`z30-oc-${framing}-action-name-${viewport}`, `s03.dfz-z30-oc-${framing}.default`, viewport])));
  for (const exception of named) {
    assert.deepEqual(exception.structure, { ignoreProperties: ["div>div:0>button:2 aria.aria-label"] });
    assert.equal(exception.pixels, undefined, "every pixel is still compared");
    assert.deepEqual(exception.approval, { by: "Producer",
      link: "https://github.com/mbelinkie/vera-script-to-timeline/issues/1591#issuecomment-7914000912" });
  }
});
