// DF-22 (#1143): the Producer accepted PR #1367's named differences on
// 2026-12-09. These tests pin each accepted difference exactly, so widening a
// mask or an ignored property fails here first. CI run 49669626445 still reports
// 21×14 design vs 22×14 app for both caps at both viewports. That width was
// not approved in PR #1367. The paragraph also has unexplained residuals;
// the accepted visible opening mark is not a blanket paragraph exception.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRgba, exceptionsFor, loadFidelityInputs } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1143#issuecomment-7573106879";
const INERT = ["element count", "tag", "style.cursor"];
// The historical close-cap masks were recorded within a 22×14 crop.
const CAP = { width: 22, height: 14 };

const inputs = await loadFidelityInputs();
const z22 = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z22-"));
const byId = Object.fromEntries(z22.map((exception) => [exception.id, exception]));

test("every z22 region stays pending until its own unexplained differences are resolved", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z22-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z22-annotations.default": "pending",
    "s03.dfz-z22-annotations.text-small": "pending",
    "s03.dfz-z22-annotations.thumbs-off": "pending",
    "s03.dfz-z22-open-cap.default": "pending",
    "s03.dfz-z22-close-cap.default": "pending",
  });
});

test("z22 has exactly the four accepted differences, each linked to the Producer's yes", () => {
  assert.deepEqual(Object.keys(byId).sort(), [
    "z22-close-cap-first-row-open-visible-1024",
    "z22-close-cap-first-row-open-visible-1280",
    "z22-close-cap-inert-mark",
    "z22-open-cap-inert-mark",
  ]);
  for (const exception of z22) {
    assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
    assert.equal(exception.size, undefined, `${exception.id} has no approved crop-size exception`);
  }
});

test("difference 1, inert marks: only tag, cursor and the glyph's child element, at both sizes", () => {
  for (const edge of ["open", "close"]) {
    const id = `z22-${edge}-cap-inert-mark`;
    assert.equal(byId[id].region, `s03.dfz-z22-${edge}-cap.default`, id);
    assert.equal(byId[id].viewport, undefined, id);
    assert.deepEqual(byId[id].structure, { ignoreProperties: INERT }, id);
    assert.equal(byId[id].pixels, undefined, `${id} masks no pixels`);
  }
});

test("difference 2, the visible first ⟦1: only the close cap's glyph is masked, structure untouched", () => {
  const expected = {
    "1280x800": [{ x: 12, y: 0, width: 6, height: 13 }],
    "1024x768": [{ x: 3, y: 1, width: 4, height: 10 }, { x: 8, y: 1, width: 1, height: 9 },
      { x: 10, y: 9, width: 1, height: 2 }, { x: 12, y: 0, width: 6, height: 13 }],
  };
  for (const [viewport, rectangles] of Object.entries(expected)) {
    const exception = byId[`z22-close-cap-first-row-open-visible-${viewport.split("x")[0]}`];
    assert.equal(exception.region, "s03.dfz-z22-close-cap.default");
    assert.equal(exception.viewport, viewport);
    assert.equal(exception.structure, undefined);
    assert.deepEqual(exception.pixels, { rectangles });
    for (const r of rectangles) assert.ok(r.x + r.width <= CAP.width && r.y + r.height <= CAP.height, "inside the cap");
  }
});

test("cap approvals apply only to their own region and viewport, never to containing regions or crop size", () => {
  const open = "s03.dfz-z22-open-cap.default";
  const close = "s03.dfz-z22-close-cap.default";
  const capOnly = { exceptions: z22.filter(exception => [open, close].includes(exception.region)) };
  const empty = { rectangles: [], ignoreProperties: [], sizes: [], ids: [], limits: [] };
  const image = width => ({ width, height: CAP.height, data: new Uint8Array(width * CAP.height * 4) });
  for (const viewport of ["1280x800", "1024x768"]) {
    const openRules = exceptionsFor(inputs.exceptions, open, viewport);
    const closeRules = exceptionsFor(inputs.exceptions, close, viewport);
    const maskId = `z22-close-cap-first-row-open-visible-${viewport.split("x")[0]}`;
    assert.deepEqual(openRules, { ...empty, ignoreProperties: INERT, ids: ["z22-open-cap-inert-mark"] });
    assert.deepEqual({ ...closeRules, ids: [...closeRules.ids].sort() }, {
      ...empty, ignoreProperties: INERT, rectangles: byId[maskId].pixels.rectangles,
      ids: [maskId, "z22-close-cap-inert-mark"].sort(),
    });
    for (const rules of [openRules, closeRules]) {
      assert.equal(compareRgba(image(21), image(22), rules).geometryMatch, false, viewport);
    }
    for (const parent of ["s03.dfz-page-scroller.default", "s03.dfz-z20-row-frame.default",
      "s03.dfz-z22-annotations.default", "s03.dfz-z22-annotations.text-small", "s03.dfz-z22-annotations.thumbs-off"]) {
      assert.deepEqual(exceptionsFor(capOnly, parent, viewport), empty, `${parent} @ ${viewport}`);
    }
  }
});
