import assert from "node:assert/strict";
import { test } from "node:test";
import { controlFindings, observeControl } from "./shown-control.mjs";

const shown = { width: 30, height: 24, opacity: 1, visible: true, samples: Array(9).fill(true) };

// A 200x40 control at (20, 20) with 8 px rounded corners, hit-tested the way a browser does:
// a point outside a rounded corner misses. `cut` says which points something cuts off or covers.
function rounded(cut = () => false) {
  const width = 200, height = 40, radius = 8;
  const element = {
    parentElement: null,
    style: { opacity: "1", visibility: "visible", display: "block", borderTopLeftRadius: "8px", borderTopRightRadius: "8px",
      borderBottomLeftRadius: "8px", borderBottomRightRadius: "8px" },
    contains: node => node === element,
    getBoundingClientRect: () => ({ left: 20, top: 20, width, height }),
    ownerDocument: {
      defaultView: { getComputedStyle: node => node.style },
      elementFromPoint: (left, top) => {
        const x = left - 20, y = top - 20;
        const dx = Math.max(radius - x, x - (width - radius), 0), dy = Math.max(radius - y, y - (height - radius), 0);
        return x < 0 || y < 0 || x >= width || y >= height || Math.hypot(dx, dy) > radius || cut(x, y) ? null : element;
      },
    },
  };
  return element;
}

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

test("rounded corners are not mistaken for a cut", () => {
  assert.deepEqual(controlFindings(observeControl(rounded())), []);
});

test("a cut or cover only 3 px deep is caught on every side and corner", () => {
  for (const [name, cut] of Object.entries({
    left: x => x < 3,
    right: x => x >= 197,
    top: (_x, y) => y < 3,
    bottom: (_x, y) => y >= 37,
    "top left corner": (x, y) => x < 6 && y < 6,
    "bottom right corner": (x, y) => x >= 194 && y >= 34,
  })) {
    assert.deepEqual(controlFindings(observeControl(rounded(cut))), ["not-fully-reachable"], name);
  }
});
