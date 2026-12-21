import assert from "node:assert/strict";
import { test } from "node:test";
import { changedPixels, controlFindings, observeControl } from "./1880-coverage-observation.mjs";

const shown = { width: 30, height: 24, opacity: 1, visible: true, samples: Array(5).fill(true) };

test("a layout-visible and reachable control can still be completely unpainted", () => {
  assert.deepEqual(controlFindings(shown), []);
  assert.deepEqual(controlFindings({ ...shown, opacity: 0 }), ["not-painted"]);
  assert.deepEqual(controlFindings({ ...shown, visible: false }), ["not-painted"]);
});

test("a partly clipped or covered control is not fully reachable", () => {
  assert.deepEqual(controlFindings({ ...shown, samples: [true, true, false, true, false] }), ["not-fully-reachable"]);
  assert.deepEqual(controlFindings({ ...shown, width: 0, samples: [] }), ["no-layout", "not-fully-reachable"]);
});

test("a changed pixel outside a fixed crop is invisible to that crop, but not to the window", () => {
  const before = { width: 4, height: 4, data: Buffer.alloc(64, 255) };
  const after = { ...before, data: Buffer.from(before.data) };
  after.data[(3 * 4 + 3) * 4] = 0;
  assert.equal(changedPixels(before, after), 1);
  assert.equal(changedPixels(before, after, { x: 0, y: 0, width: 2, height: 2 }), 0);
  assert.equal(changedPixels(before, after, { x: 3, y: 3, width: 1, height: 1 }), 1);
  assert.throws(() => changedPixels(before, after, { x: 4, y: 0, width: 1, height: 1 }), /outside viewport/);
  assert.throws(() => changedPixels(before, { ...after, width: 3 }), /viewport changed/);
});

test("an invisible ancestor is detected even with a fully hittable control", () => {
  const parent = { parentElement: null, style: { opacity: "0", visibility: "visible", display: "block" } };
  const element = {
    parentElement: parent,
    style: { opacity: "1", visibility: "visible", display: "block" },
    getBoundingClientRect: () => ({ left: 20, top: 20, width: 30, height: 24 }),
    ownerDocument: {
      defaultView: { getComputedStyle: node => node.style },
      elementFromPoint: () => element,
    },
  };
  assert.deepEqual(controlFindings(observeControl(element)), ["not-painted"]);
  parent.style.opacity = "1";
  assert.deepEqual(controlFindings(observeControl(element)), []);
});
