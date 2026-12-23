// DF-35 (#1150): the Producer accepted PR #1379's three named differences on
// 2026-12-09. These tests pin them exactly, so widening a mask, ignoring
// another property or element, or locking another z35 region fails here first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1150#issuecomment-7573108071";
const RETURN = "s03.dfz-z35-return.default";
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
  assert.equal(regions.find((region) => region.id === RETURN).alignPageY, true);
});

test("only the four retained accepted differences remain; removed pixel mask is absent", () => {
  assert.deepEqual(Object.keys(byId), [
    "z35-presenter-name-1280", "z35-hidden-rail-origin-1280",
    "z35-presenter-name-1024", "z35-hidden-rail-origin-1024",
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

test("the removed subpixel-row mask is absent; retained 1280 exceptions stay pixel-free", () => {
  assert.equal(byId["z35-subpixel-row-1024"], undefined);
  assert.ok(z35.filter((entry) => entry.viewport === "1280x800").every((entry) => entry.pixels === undefined));
});
