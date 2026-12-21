// DF-44 (#1155): the Producer accepted PR #1381's named differences on
// 2026-12-09. The control strip and the Ending ideas section lock with them;
// the unsectioned and Openings blocks differ in size (attribution lines, #1381
// stash-attribution). Exact-size support (#1449) has landed, but these blocks
// stay pending until both actual viewport comparisons prove the exceptions.
// These tests pin the entries exactly, so widening a mask, ignoring structure
// or locking another z44 region fails here first.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareRgba, compareStructure, exceptionsFor, loadFidelityInputs, maskRectangles, validateExceptions } from "../visual-fidelity.mjs";

const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1155#issuecomment-7573108505";
// Measured on 2026-12-10: the changed pixels grown by 1 px and merged.
const RECTANGLES = {"z44-controls-frame-offset-1280":[{"x":0,"y":18,"width":100,"height":13},{"x":104,"y":22,"width":91,"height":22},{"x":10,"y":31,"width":26,"height":12},{"x":37,"y":32,"width":28,"height":12},{"x":0,"y":44,"width":100,"height":18},{"x":104,"y":44,"width":91,"height":9},{"x":130,"y":55,"width":56,"height":19},{"x":0,"y":67,"width":4,"height":5},{"x":9,"y":67,"width":5,"height":5},{"x":0,"y":78,"width":311,"height":3}],"z44-ending-frame-offset-1280":[{"x":17,"y":12,"width":45,"height":11},{"x":65,"y":12,"width":35,"height":11},{"x":275,"y":12,"width":9,"height":11},{"x":4,"y":14,"width":8,"height":10},{"x":293,"y":15,"width":14,"height":5},{"x":0,"y":68,"width":311,"height":11}],"z44-controls-frame-offset-1024":[{"x":0,"y":18,"width":100,"height":13},{"x":104,"y":22,"width":91,"height":22},{"x":10,"y":31,"width":26,"height":12},{"x":37,"y":32,"width":28,"height":12},{"x":0,"y":44,"width":100,"height":13},{"x":104,"y":44,"width":91,"height":9},{"x":130,"y":55,"width":56,"height":19},{"x":0,"y":78,"width":271,"height":3}],"z44-ending-frame-offset-pointer-note-1024":[{"x":0,"y":5,"width":271,"height":91}]};
const REGION = {
  "z44-controls-frame-offset-1280": ["s03.dfz-z44-stash.controls", "1280x800", [311, 81]],
  "z44-ending-frame-offset-1280": ["s03.dfz-z44-stash.ending", "1280x800", [311, 79]],
  "z44-controls-frame-offset-1024": ["s03.dfz-z44-stash.controls", "1024x768", [271, 81]],
  "z44-ending-frame-offset-pointer-note-1024": ["s03.dfz-z44-stash.ending", "1024x768", [271, 96]],
};

const inputs = await loadFidelityInputs();
const z44 = inputs.exceptions.exceptions.filter((exception) => exception.region.startsWith("s03.dfz-z44-"));

test("controls and ending are locked; the blocks that differ in size and the empty state stay pending", () => {
  const regions = inputs.regions.regions.filter((region) => region.id.startsWith("s03.dfz-z44-"));
  assert.deepEqual(Object.fromEntries(regions.map((region) => [region.id, region.status])), {
    "s03.dfz-z44-stash.controls": "locked",
    "s03.dfz-z44-stash.unsectioned": "pending",
    "s03.dfz-z44-stash.openings": "pending",
    "s03.dfz-z44-stash.ending": "locked",
    "s03.dfz-z44-stash.empty": "pending",
  });
});

test("locked ending reveals the full section at both viewports without forcing a mismatched hover", () => {
  const ending = inputs.regions.regions.find(region => region.id === "s03.dfz-z44-stash.ending");
  assert.equal(ending.status, "locked");
  assert.deepEqual(ending.viewports, ["1280x800", "1024x768"]);
  assert.equal(ending.app.selector, '[data-df-lift="z44-stash-populated"] [data-z44-section-index="2"]');
  assert.deepEqual(ending.app.setup, [{ action: "reveal", target: { selector: ending.app.selector }, center: true }]);
});

test("stash-frame-offset and ending-pointer-note: pixels only, linked to the Producer's yes", () => {
  assert.deepEqual(z44.map((exception) => exception.id), Object.keys(REGION));
  for (const exception of z44) {
    const [region, viewport, [width, height]] = REGION[exception.id];
    assert.equal(exception.region, region);
    assert.equal(exception.viewport, viewport);
    assert.deepEqual(exception.approval, { by: "Producer", link: APPROVAL });
    assert.equal(exception.structure, undefined, "no structure is ignored: every element matches");
    assert.equal(exception.size, undefined, "existing locks have no size allowance");
    assert.equal(exception.pixels.limit, undefined, "existing pixel records are unchanged");
    assert.deepEqual(exception.pixels.rectangles, RECTANGLES[exception.id]);
    for (const r of exception.pixels.rectangles) assert.ok(r.x + r.width <= width && r.y + r.height <= height);
  }
});

test("existing Z44 allowances select only their exact region and viewport", () => {
  for (const [id, [region, viewport]] of Object.entries(REGION)) {
    const selected = exceptionsFor(inputs.exceptions, region, viewport);
    assert.deepEqual(selected.ids, [id]);
    assert.deepEqual(selected.rectangles, RECTANGLES[id]);
    assert.deepEqual(selected.sizes, []);
    assert.deepEqual(selected.ignoreProperties, []);
    assert.deepEqual(selected.limits, []);
  }
  for (const region of ["unsectioned", "openings", "empty"]) {
    for (const viewport of ["1280x800", "1024x768"]) {
      const selected = exceptionsFor(inputs.exceptions, `s03.dfz-z44-stash.${region}`, viewport);
      assert.deepEqual(selected, { rectangles: [], ignoreProperties: [], sizes: [], ids: [], limits: [] });
    }
  }
});

// Deliberately tiny synthetic pairs, not historical or current measurements,
// and never written to the manifest. The design is taller than the app due to
// absent metadata; the pair itself must not waive any pixels or structure.
test("Z44 exact-size allowances are directional, viewport-specific and do not mask drift", () => {
  const region = "s03.dfz-z44-stash.unsectioned";
  const other = "s03.dfz-z44-stash.openings";
  const fixtures = [
    ["1280x800", 6, 5, 3],
    ["1024x768", 4, 7, 4],
  ].map(([viewport, width, designHeight, appHeight]) => ({
    id: `fixture-${viewport}`, region, viewport,
    difference: "Synthetic absent metadata line", reason: "Test fixture only, not a measured allowance",
    approval: { by: "Producer", link: APPROVAL },
    size: { design: { width, height: designHeight }, app: { width, height: appHeight } },
  }));
  const list = { schemaVersion: 1, exceptions: fixtures };
  assert.doesNotThrow(() => validateExceptions(list, inputs.regions));
  const flat = (width, height) => ({ width, height, data: new Uint8Array(width * height * 4).fill(255) });
  for (const fixture of fixtures) {
    const { viewport, size } = fixture;
    const { width, height } = size.design;
    const appHeight = size.app.height;
    const design = flat(width, height);
    const app = flat(width, appHeight);
    const selected = exceptionsFor(list, region, viewport);
    assert.deepEqual(selected.ids, [fixture.id]);
    assert.deepEqual(selected.sizes, [size]);
    assert.deepEqual(selected.rectangles, []);
    assert.deepEqual(selected.ignoreProperties, []);
    const unmasked = compareRgba(design, app, selected);
    assert.deepEqual(unmasked.acceptedSize, size);
    assert.equal(unmasked.geometryMatch, true);
    assert.equal(unmasked.changedPixels, width * (height - appHeight));
    assert.equal(unmasked.pixelIdentical, false);

    const rectangles = [{ x: 0, y: appHeight, width, height: height - appHeight }];
    const compare = (left, right, options = selected, masks = rectangles) => compareRgba(
      maskRectangles(left, masks), maskRectangles(right, masks), { ...options, rectangles: masks });
    assert.equal(compare(design, app).pixelIdentical, true);
    assert.equal(compare(design, app, selected, [{ ...rectangles[0], width: width - 1 }]).changedPixels, height - appHeight);
    for (const [left, right] of [[design, flat(width, appHeight + 1)], [design, flat(width + 1, appHeight)],
      [flat(width, height + 1), app], [app, design]]) {
      assert.equal(compare(left, right).geometryMatch, false);
    }
    const wrongViewport = fixtures.find(entry => entry.viewport !== viewport).viewport;
    assert.equal(compare(design, app, exceptionsFor(list, region, wrongViewport)).geometryMatch, false);
    assert.equal(compare(design, app, exceptionsFor(list, other, viewport)).geometryMatch, false);
    const changed = flat(width, appHeight);
    changed.data[0] = 254;
    const overlap = compare(design, changed);
    assert.equal(overlap.changedPixels, 1);
    assert.equal(overlap.pixelIdentical, false);

    const note = { path: "0.0", tag: "button", role: "button", text: "Saved note", aria: { label: "Edit note" } };
    assert.equal(compareStructure([note], [note], selected).match, true);
    for (const mutated of [{ ...note, text: "Prototype note" }, { ...note, aria: { label: "Different action" } }]) {
      assert.equal(compareStructure([note], [mutated], selected).match, false);
    }
    assert.equal(compareStructure([note], [], selected).match, false);
  }
});
