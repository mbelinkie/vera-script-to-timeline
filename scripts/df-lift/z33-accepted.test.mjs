// DF-33 (#1148): the Producer accepted PR #1371's three named differences on
// 2026-12-09 (graphic-card-subpixel, row-band-hover-tint, overlay-lane-mark).
// These tests pin them exactly, so widening a mask, adding an ignored property
// or another entry, or locking a z33 region early fails here first.
// Both regions are captured at the same vertical pixel phase (alignPageY, #1576), so
// graphic-card-subpixel keeps only its 2 badge, which the CI runner still draws differently.
import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1148#issuecomment-7573107770";
const GRAPHIC = "s03.dfz-z33-graphic.default";
// The graphic card's region size at each viewport (the same on both sides).
const SIZE = { "1280x800": [297, 105], "1024x768": [226, 92] };
const r = (x, y, width, height) => ({ x, y, width, height });
// Measured on 2026-12-11: the changed pixels of each cause grown by 1 px and merged.
const ACCEPTED = {
  "z33-graphic-card-subpixel-1280": ["1280x800", [r(18, 12, 8, 12)]],
  "z33-row-band-hover-tint-1280": ["1280x800", [r(0, 0, 9, 8), r(288, 0, 9, 8), r(0, 97, 9, 8), r(288, 98, 9, 7)]],
  "z33-row-band-hover-tint-1024": ["1024x768", [r(0, 0, 9, 8), r(217, 0, 9, 8), r(0, 84, 9, 8), r(217, 84, 9, 8)]],
  "z33-overlay-lane-mark-1024": ["1024x768", [r(0, 19, 11, 13)]],
};

const inputs = await loadFidelityInputs();
const all = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z33-"));
// The card's name is a separate approval (#138, 2026-12-22): Graphic cards are named by their saved text.
const NAME_APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/138#issuecomment-7964815319";
const named = all.filter((exception) => exception.id.startsWith("z33-saved-graphic-name-"));
const actionNames = all.filter((exception) => exception.id.startsWith("z33-action-name-graphic-"));
const z33 = all.filter((exception) => !named.includes(exception) && !actionNames.includes(exception));

test("the Graphic action name exception covers just the button label at both sizes", () => {
  assert.deepEqual(actionNames.map(({ id, region, viewport }) => [id, region, viewport]),
    ["1280x800", "1024x768"].map(viewport => [`z33-action-name-graphic-${viewport}`, GRAPHIC, viewport]));
  for (const exception of actionNames) {
    assert.deepEqual(exception.structure, { ignoreProperties: ["div>div:0>button:3 aria.aria-label"] });
    assert.equal(exception.pixels, undefined);
    assert.equal(exception.size, undefined);
    assert.deepEqual(exception.approval, { by: "Producer",
      link: "https://github.com/mbelinkie/vera-script-to-timeline/issues/1591#issuecomment-8113606749" });
  }
});

test("the approved name changes the card's words and nothing else", () => {
  assert.deepEqual(named.map((exception) => [exception.region.split(".").at(-1), exception.viewport]).sort(),
    ["default", "role-viewer"].flatMap((role) => ["1024x768", "1280x800"].map((viewport) => [role, viewport])));
  for (const exception of named) {
    assert.deepEqual(exception.approval, { by: "Producer", link: NAME_APPROVAL });
    // The card's own label, the small picture and the title: their text, and the box that text needs.
    for (const property of exception.structure.ignoreProperties) {
      assert.match(property, /^div(?:>div:1>(?:span:0(?:>span:0){0,2}|div:1>span:0>span:0))? (?:aria\.aria-label|text|box\.(?:x|width|height))$/u);
    }
    assert.ok(exception.structure.ignoreProperties.every((property) => !/^div box/u.test(property)), "the card keeps its size");
    assert.equal(exception.pixels.rectangles.length, 2);
  }
});

test("both z33 regions stay pending: the lock is blocked by differences nobody accepted", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z33-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z33-graphic.default": "pending",
    "s03.dfz-z33-graphic.role-viewer": "pending",
  });
  assert.ok(regions.every((region) => region.alignPageY === true));
});

test("only the accepted differences still present, pixels only, on the graphic card, linked to the Producer's yes", () => {
  assert.deepEqual(z33.map((exception) => exception.id), Object.keys(ACCEPTED));
  for (const exception of z33) {
    const [viewport, rectangles] = ACCEPTED[exception.id];
    assert.equal(exception.region, GRAPHIC);
    assert.equal(exception.viewport, viewport);
    assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
    assert.equal(exception.structure, undefined, "no structure is ignored: the card's elements match");
    assert.deepEqual(exception.pixels, { rectangles });
    const [width, height] = SIZE[viewport];
    for (const rect of rectangles) assert.ok(rect.x + rect.width <= width && rect.y + rect.height <= height);
  }
});

test("all masks together stay under 3% of the card at each size", () => {
  for (const [viewport, [width, height]] of Object.entries(SIZE)) {
    const area = z33.filter((exception) => exception.viewport === viewport)
      .flatMap((exception) => exception.pixels.rectangles)
      .reduce((sum, rect) => sum + rect.width * rect.height, 0);
    assert.ok(area * 100 < width * height * 3, `${viewport}: ${area} px² masked`);
  }
});
