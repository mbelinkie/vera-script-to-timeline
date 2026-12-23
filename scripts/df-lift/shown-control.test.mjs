import assert from "node:assert/strict";
import { test } from "node:test";
import { controlFindings, observeControl } from "./shown-control.mjs";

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
