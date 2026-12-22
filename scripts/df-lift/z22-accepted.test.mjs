// DF-22 (#1143): the Producer accepted PR #1367's named differences on
// 2026-12-09 and #1675’s CI-only cap font difference on 2026-12-21.
// The Director reviewed run 49990484273; the two caps may lock, but the
// paragraph, page scroller and row frame remain pending.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRgba, compareStructure, exceptionsFor, loadFidelityInputs, maskRectangles } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1143#issuecomment-7573106879";
const FONT_APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1675#issuecomment-7930264876";
const FONT_SIZE = { design: [21, 14], app: [22, 14] };
const FONT_WIDTH = { path: "button", appPath: "span", design: 20.8, app: 22.27 };
const FONT_RECTANGLES = [{ x: 2, y: 0, width: 18, height: 14 }, { x: 21, y: 0, width: 1, height: 14 }];
const INERT = ["element count", "tag", "style.cursor"];
// The historical close-cap masks were recorded within a 22×14 crop.
const CAP = { width: 22, height: 14 };

const inputs = await loadFidelityInputs();
const z22 = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z22-"));
const byId = Object.fromEntries(z22.map((exception) => [exception.id, exception]));

test("only the two Director-approved cap regions lock", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z22-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z22-annotations.default": "pending",
    "s03.dfz-z22-annotations.text-small": "pending",
    "s03.dfz-z22-annotations.thumbs-off": "pending",
    "s03.dfz-z22-open-cap.default": "locked",
    "s03.dfz-z22-close-cap.default": "locked",
  });
});

test("z22 has exactly the historical and CI-only font approvals", () => {
  assert.deepEqual(Object.keys(byId).sort(), [
    "z22-close-cap-first-row-open-visible-1024",
    "z22-close-cap-first-row-open-visible-1280",
    "z22-close-cap-inert-mark",
    "z22-open-cap-inert-mark",
    ...["close", "open"].flatMap(edge => ["1024x768", "1280x800"].map(vp => `z22-${edge}-cap-linux-font-${vp}`)),
  ].sort());
  for (const exception of z22) {
    const font = exception.id.includes("-linux-font-");
    assert.deepEqual(exception.approval, { by: "Producer", link: font ? FONT_APPROVAL : APPROVAL });
    if (!font) assert.equal(exception.size, undefined, `${exception.id} has no approved crop-size exception`);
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

test("cap approvals apply only to their region, viewport and exact size, never to containing regions", () => {
  const open = "s03.dfz-z22-open-cap.default";
  const close = "s03.dfz-z22-close-cap.default";
  const capOnly = { exceptions: z22.filter(exception => [open, close].includes(exception.region)) };
  const empty = { rectangles: [], ignoreProperties: [], sizes: [], ids: [], limits: [] };
  const image = width => ({ width, height: CAP.height, data: new Uint8Array(width * CAP.height * 4) });
  for (const viewport of ["1280x800", "1024x768"]) {
    const captures = { design: image(21), app: image(22) };
    const openRules = exceptionsFor(inputs.exceptions, open, viewport, captures);
    const closeRules = exceptionsFor(inputs.exceptions, close, viewport, captures);
    const maskId = `z22-close-cap-first-row-open-visible-${viewport.split("x")[0]}`;
    for (const [edge, rules] of [["open", openRules], ["close", closeRules]]) {
      const fontId = `z22-${edge}-cap-linux-font-${viewport}`;
      const exception = byId[fontId];
      assert.equal(exception.region, `s03.dfz-z22-${edge}-cap.default`);
      assert.equal(exception.viewport, viewport);
      assert.equal(exception.whenSizeMatches, true);
      assert.deepEqual(exception.size, FONT_SIZE);
      assert.deepEqual(exception.structure, { exactWidth: FONT_WIDTH });
      assert.deepEqual(exception.pixels, { rectangles: FONT_RECTANGLES });
      const otherRectangles = edge === "close" ? byId[maskId].pixels.rectangles : [];
      assert.deepEqual({ ...rules, ids: [...rules.ids].sort() }, {
        ...empty, ignoreProperties: INERT, sizes: [FONT_SIZE], exactWidths: [FONT_WIDTH],
        rectangles: [...FONT_RECTANGLES, ...otherRectangles],
        ids: [fontId, `z22-${edge}-cap-inert-mark`, ...(edge === "close" ? [maskId] : [])].sort(),
      });
      assert.equal(compareRgba(image(21), image(22), rules).pixelIdentical, true, viewport);
      assert.equal(compareRgba(image(21), image(23), rules).geometryMatch, false, viewport);
      assert.equal(compareRgba(image(22), image(21), rules).geometryMatch, false, viewport);
      const candidate = image(22);
      const glyphOffset = (2 * candidate.width + 5) * 4;
      candidate.data[glyphOffset] = 255;
      const maskedCompare = (left, right, allowed) =>
        compareRgba(maskRectangles(left, allowed.rectangles), maskRectangles(right, allowed.rectangles), allowed);
      assert.equal(maskedCompare(image(21), candidate, rules).pixelIdentical, true, "approved glyph raster");
      candidate.data[0] = 255;
      assert.equal(maskedCompare(image(21), candidate, rules).pixelIdentical, false, "unmasked padding is strict");
      const region = `s03.dfz-z22-${edge}-cap.default`;
      const sameSize = { design: image(21), app: image(21) };
      const inactive = exceptionsFor(inputs.exceptions, region, viewport, sameSize);
      assert.ok(!inactive.ids.includes(fontId));
      assert.deepEqual(inactive.sizes, []);
      assert.equal(inactive.exactWidths, undefined);
      assert.deepEqual(inactive.rectangles, otherRectangles);
      assert.ok(!exceptionsFor(inputs.exceptions, region, viewport).ids.includes(fontId));
      assert.ok(!exceptionsFor(inputs.exceptions, region, viewport, { design: image(21), app: image(23) }).ids.includes(fontId));
      const design = [{ path: "button", tag: "button", box: { width: 20.8, height: 14 }, style: { color: "blue" } }];
      const app = [{ path: "span", tag: "span", box: { width: 22.27, height: 14 }, style: { color: "blue" } }];
      assert.equal(compareStructure(design, app, rules).match, true);
      assert.equal(compareStructure(design, [{ ...app[0], path: "div" }], rules).match, false);
      assert.equal(compareStructure(design, [{ ...app[0], box: { width: 22.28, height: 14 } }], rules).match, false);
      assert.equal(compareStructure(design, [{ ...app[0], box: { width: 22.27, height: 15 } }], rules).match, false);
      assert.equal(compareStructure(design, [{ ...app[0], style: { color: "red" } }], rules).match, false);
    }
    for (const parent of ["s03.dfz-page-scroller.default", "s03.dfz-z20-row-frame.default",
      "s03.dfz-z22-annotations.default", "s03.dfz-z22-annotations.text-small", "s03.dfz-z22-annotations.thumbs-off"]) {
      assert.deepEqual(exceptionsFor(capOnly, parent, viewport, captures), empty, `${parent} @ ${viewport}`);
    }
  }
});
