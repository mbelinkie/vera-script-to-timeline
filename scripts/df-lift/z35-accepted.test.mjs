// DF-35 (#1150): the Producer accepted PR #1379's three named differences on
// 2026-12-09. These tests pin them exactly, so widening a mask, ignoring
// another property or element, or locking another z35 region fails here first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1150#issuecomment-7573108071";
const RETURN = "s03.dfz-z35-return.default";
// The chip's region size at each viewport (the same on both sides).
const SIZE = { "1280x800": [297, 43], "1024x768": [226, 62] };

const inputs = await loadFidelityInputs();
const z35 = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z35-"));
const byId = Object.fromEntries(z35.map((exception) => [exception.id, exception]));

// #1555: the measured Viewer spacer is locked; Viewer chip pixels are deferred to #1559.
test("default chip, default add zone and Viewer spacer are locked; Viewer chip and type menu stay pending", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z35-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z35-return.default": "locked",
    "s03.dfz-z35-addzone.default": "locked",
    "s03.dfz-z35-return.role-viewer": "pending",
    "s03.dfz-z35-addzone.role-viewer": "locked",
    "s03.dfz-z35-addzone.add-visual": "pending",
  });
});

test("only the three accepted differences, all on the chip, linked to the Producer's yes", () => {
  assert.deepEqual(Object.keys(byId), [
    "z35-presenter-name-1280", "z35-hidden-rail-origin-1280",
    "z35-presenter-name-1024", "z35-hidden-rail-origin-1024",
    "z35-subpixel-row-1024",
  ]);
  for (const exception of z35) {
    assert.equal(exception.region, RETURN);
    assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
  }
});

test("z35-presenter-name: the picture's aria-label only, structure only", () => {
  for (const size of ["1280", "1024"]) {
    const exception = byId[`z35-presenter-name-${size}`];
    assert.deepEqual(exception.structure, { ignoreProperties: ["div>div:1>span:1 aria.aria-label"] });
    assert.equal(exception.pixels, undefined);
  }
});

test("z35-hidden-rail-origin: the hidden rail's position only, structure only", () => {
  for (const size of ["1280", "1024"]) {
    const exception = byId[`z35-hidden-rail-origin-${size}`];
    assert.deepEqual(exception.structure, { ignoreProperties: ["div>div:1>span:0 box.x", "div>div:1>span:0 box.y"] });
    assert.equal(exception.pixels, undefined);
  }
});

test("z35-subpixel-row: pixels at 1024x768 only, below the gap; 1280x800 has no mask", () => {
  const exception = byId["z35-subpixel-row-1024"];
  assert.equal(exception.viewport, "1024x768");
  assert.equal(exception.structure, undefined, "no structure is ignored");
  assert.deepEqual(exception.pixels.rectangles, [{ x: 0, y: 9, width: 226, height: 53 }]);
  const [width, height] = SIZE["1024x768"];
  for (const r of exception.pixels.rectangles) assert.ok(r.x + r.width <= width && r.y + r.height <= height);
  assert.ok(z35.filter((entry) => entry.viewport === "1280x800").every((entry) => entry.pixels === undefined));
});
