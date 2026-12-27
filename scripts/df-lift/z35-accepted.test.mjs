// DF-35: pin the Producer-approved default (#1150) and Viewer (#1559) exceptions.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1150#issuecomment-7573108071";
const VIEWER_APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1559#issuecomment-7937712680";
const RETURN = "s03.dfz-z35-return.default";
const VIEWER_RETURN = "s03.dfz-z35-return.role-viewer";
const inputs = await loadFidelityInputs();
const z35 = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z35-"));
const byId = Object.fromEntries(z35.map((exception) => [exception.id, exception]));

test("default and Viewer chips and at-rest add zones are locked; type menu stays pending", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z35-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z35-return.default": "locked",
    "s03.dfz-z35-addzone.default": "locked",
    [VIEWER_RETURN]: "locked",
    "s03.dfz-z35-addzone.role-viewer": "locked",
    "s03.dfz-z35-addzone.add-visual": "pending",
  });
  assert.equal(regions.find((region) => region.id === RETURN).alignPageY, true);
});

test("only the approved default and Viewer differences are present", () => {
  assert.deepEqual(Object.keys(byId), [
    "z35-presenter-name-1280", "z35-hidden-rail-origin-1280",
    "z35-presenter-name-1024", "z35-hidden-rail-origin-1024",
    "z35-presenter-name-viewer-1280", "z35-hidden-rail-origin-viewer-1280", "z35-subpixel-row-viewer-1280",
    "z35-presenter-name-viewer-1024", "z35-hidden-rail-origin-viewer-1024", "z35-subpixel-row-viewer-1024",
  ]);
  for (const exception of z35) {
    const viewer = exception.id.includes("-viewer-");
    const subpixel = exception.id.startsWith("z35-subpixel-row-");
    assert.equal(exception.region, viewer ? VIEWER_RETURN : RETURN);
    assert.equal(exception.viewport, exception.id.endsWith("-1280") ? "1280x800" : "1024x768");
    assert.deepEqual(exception.approval, { by: "Producer", link: subpixel ? VIEWER_APPROVAL : APPROVAL });
    assert.equal(exception.size, undefined);
  }
});

test("z35-presenter-name: the picture's aria-label only, structure only", () => {
  for (const size of ["1280", "1024", "viewer-1280", "viewer-1024"]) {
    const exception = byId[`z35-presenter-name-${size}`];
    assert.deepEqual(exception.structure, { ignoreProperties: ["div>div:1>span:1 aria.aria-label"] });
    assert.equal(exception.pixels, undefined);
  }
});

test("z35-hidden-rail-origin: the hidden rail's position only, structure only", () => {
  for (const size of ["1280", "1024", "viewer-1280", "viewer-1024"]) {
    const exception = byId[`z35-hidden-rail-origin-${size}`];
    assert.deepEqual(exception.structure, { ignoreProperties: ["div>div:1>span:0 box.x", "div>div:1>span:0 box.y"] });
    assert.equal(exception.pixels, undefined);
  }
});

test("subpixel-row masks are pixel-only and scoped to the Viewer chip", () => {
  assert.equal(byId["z35-subpixel-row-1024"], undefined);
  const at1280 = byId["z35-subpixel-row-viewer-1280"];
  const at1024 = byId["z35-subpixel-row-viewer-1024"];
  assert.equal(at1280.structure, undefined);
  assert.equal(at1024.structure, undefined);
  assert.deepEqual(at1280.pixels, { rectangles: [{ x: 0, y: 10, width: 297, height: 33 }] });
  assert.deepEqual(at1024.pixels, { rectangles: [{ x: 0, y: 9, width: 226, height: 53 }] });
});
