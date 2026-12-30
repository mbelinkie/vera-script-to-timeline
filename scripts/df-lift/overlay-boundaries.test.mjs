import assert from "node:assert/strict";
import { test } from "node:test";
import { assertContained, assertMenuAnchor, assertStacking } from "./overlay-boundaries.mjs";

const bounds = { left: 0, right: 1024, top: 100, bottom: 700 };
const trigger = { left: 900, right: 930, top: 610, bottom: 634 };
const box = { left: 650, right: 930, top: 400, bottom: 604 };
const observation = { box, trigger, bounds, align: "right", scrollable: false };

test("menu oracle accepts flipped, below, edge-clamped and internally scrolling placements", () => {
  assertMenuAnchor(observation, "flipped");
  assertMenuAnchor({ ...observation, trigger: { ...trigger, top: 200, bottom: 224 },
    box: { ...box, top: 230, bottom: 434 } }, "below");
  assertMenuAnchor({ ...observation, trigger: { ...trigger, left: 995, right: 1019 },
    box: { ...box, left: 724, right: 1004 } }, "right edge");
  assertMenuAnchor({ ...observation, align: "left", trigger: { left: 1, right: 20, top: 400, bottom: 424 },
    box: { left: 10, right: 290, top: 106, bottom: 394 }, scrollable: true }, "left edge, scrolling");
});

test("independent oracle rejects detached and clipped geometry, obscured content and missing samples", () => {
  assert.throws(() => assertMenuAnchor({ ...observation, box: { ...box, left: 550, right: 830 } }, "mutant"), /horizontal anchor/);
  assert.throws(() => assertMenuAnchor({ ...observation, box: { ...box, top: 380, bottom: 584 } }, "mutant"), /vertical anchor/);
  assert.throws(() => assertContained({ ...box, right: 1050 }, bounds, "mutant"), /escapes bounds/);
  assert.throws(() => assertContained({ ...box, top: NaN }, bounds, "mutant"), /finite geometry/);
  assert.throws(() => assertStacking([{ hit: true }, { hit: false }], "mutant"), /clipped or obscured/);
  assert.throws(() => assertStacking([], "mutant"), /no visible/);
  assertStacking([{ hit: true }], "healthy");
});
