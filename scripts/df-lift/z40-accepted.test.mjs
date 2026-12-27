// DF-40 (#1568): the Producer accepted three differences on 2026-12-14: E1
// Any-only dropdowns, E2/E3 sub-pixel glyph placement and the close-button
// corner on the empty Library header. The values here are literals, so removing
// or widening any exception fails.
import assert from "node:assert/strict";
import { test } from "node:test";
import { exceptionsFor, loadFidelityInputs } from "../visual-fidelity.mjs";

const inputs = await loadFidelityInputs();
const APPROVAL = "https://github.com/mbelinkie/vera-script-to-timeline/issues/1151#issuecomment-7721122959";
const OMITTED = [[0, 5], [1, 7]].flatMap(([select, count]) => Array.from({ length: count - 1 }, (_, index) => {
  const option = "div>div:3>select:" + select + ">option:" + (index + 1);
  return [option, option + ">span:0"];
}).flat());
// [region, viewport, changed pixels, largest channel difference, rectangles [x, y, width, height]]
const PIXELS = [
  ["s03.dfz-z40-filters.default","1280x800",1916,177,[[10,44,77,14],[91,44,68,14],[163,45,44,13],[211,45,57,13],[272,47,16,9],[0,211,56,13]]],
  ["s03.dfz-z40-filters.library-quotes","1280x800",3249,177,[[10,44,77,14],[91,44,68,14],[163,45,44,13],[211,45,57,13],[272,47,16,9],[0,211,19,11],[23,211,47,11],[74,211,87,12],[165,211,88,11],[257,211,47,11]]],
  ["s03.dfz-z40-filters.library-footage","1280x800",2227,138,[[10,44,77,14],[91,44,68,14],[163,45,44,13],[211,45,57,13],[272,47,16,9],[0,219,311,2]]],
  ["s03.dfz-z40-filters.library-unavailable","1280x800",335,17,[[0,97,2,4],[103,97,2,4],[111,97,2,4],[253,97,2,4],[0,234,311,1]]],
  ["s03.dfz-z40-filters.quote-caret","1280x800",1916,177,[[10,44,77,14],[91,44,68,14],[163,45,44,13],[211,45,57,13],[272,47,16,9],[0,211,56,13]]],
  ["s03.dfz-z40-filters.quote-select","1280x800",1916,177,[[10,44,77,14],[91,44,68,14],[163,45,44,13],[211,45,57,13],[272,47,16,9],[0,211,56,13]]],
  ["s03.dfz-z40-header.library-empty","1280x800",35,2,[[287,0,5,5],[306,0,5,5],[39,9,1,1],[287,19,5,5],[306,19,5,5]]],
  ["s03.dfz-z40-filters.default","1024x768",1865,177,[[10,44,77,14],[91,44,68,14],[163,45,44,13],[211,45,37,13],[0,231,33,13],[37,231,56,13]]],
  ["s03.dfz-z40-filters.library-quotes","1024x768",2613,177,[[10,44,77,14],[91,44,68,14],[163,45,44,13],[211,45,37,13],[0,231,54,11],[58,231,47,11],[109,231,87,12],[200,232,39,10]]],
  ["s03.dfz-z40-filters.library-footage","1024x768",1684,177,[[10,44,77,14],[91,44,68,14],[163,45,44,13],[211,45,37,13],[0,231,56,13]]],
  ["s03.dfz-z40-filters.library-unavailable","1024x768",296,17,[[0,97,2,4],[103,97,2,4],[111,97,2,4],[253,97,2,4],[84,195,1,1],[0,254,271,1]]],
  ["s03.dfz-z40-filters.quote-caret","1024x768",1865,177,[[10,44,77,14],[91,44,68,14],[163,45,44,13],[211,45,37,13],[0,231,33,13],[37,231,56,13]]],
  ["s03.dfz-z40-filters.quote-select","1024x768",1865,177,[[10,44,77,14],[91,44,68,14],[163,45,44,13],[211,45,37,13],[0,231,33,13],[37,231,56,13]]],
  ["s03.dfz-z40-header.library-empty","1024x768",35,2,[[247,0,5,5],[266,0,5,5],[39,9,1,1],[247,19,5,5],[266,19,5,5]]],
];

for (const [region, viewport, changedPixels, maxChannelDelta, boxes] of PIXELS) {
  test("DF-40 accepted difference is exact: " + region + " at " + viewport, () => {
    const effective = exceptionsFor(inputs.exceptions, region, viewport);
    const rectangles = boxes.map(([x, y, width, height]) => ({ x, y, width, height }));
    assert.deepEqual(effective.rectangles, rectangles);
    assert.deepEqual(effective.limits.map(({ id: _id, ...limit }) => limit), [{ rectangles, changedPixels, maxChannelDelta }]);
    assert.deepEqual(effective.omitDesignOptions, region.includes("-filters.") ? OMITTED : undefined);
    assert.deepEqual(effective.ignoreProperties, []);
    assert.deepEqual(effective.sizes, []);
    assert.equal(effective.exactWidths, undefined);
    assert.equal(inputs.regions.regions.find(entry => entry.id === region).status, "locked");
  });
}

test("DF-40 has no other exception, each has the Producer's approval, and the sidebar stays pending", () => {
  const z40 = inputs.exceptions.exceptions.filter(entry => entry.region.startsWith("s03.dfz-z40-"));
  assert.equal(z40.length, 26);
  assert.ok(z40.every(entry => entry.approval.link === APPROVAL && entry.viewport));
  assert.equal(inputs.regions.regions.find(entry => entry.id === "s03.dfz-z40-library.default").status, "pending");
});
