import assert from "node:assert/strict";
import test from "node:test";

import { decideSelfRender } from "./visual-fidelity-capture.mjs";

const same = { pixelIdentical: true, changedPixels: 0, geometryMatch: true };
const differs = (count) => ({ pixelIdentical: false, changedPixels: count, geometryMatch: true });

test("two identical renders pass with no retry", () => {
  assert.deepEqual(decideSelfRender({ firstSecond: same }), { needsRetry: false, pass: true, retried: false, keep: [0, 1] });
});

test("two different renders ask for a third", () => {
  assert.equal(decideSelfRender({ firstSecond: differs(2) }).needsRetry, true);
  assert.equal(decideSelfRender({ firstSecond: differs(2) }).pass, false);
});

test("a third render that matches the first or the second passes, keeping the matching pair", () => {
  assert.deepEqual(decideSelfRender({ firstSecond: differs(2), thirdFirst: same, thirdSecond: differs(2) }),
    { needsRetry: false, pass: true, retried: true, matched: "first", keep: [0, 2] });
  assert.deepEqual(decideSelfRender({ firstSecond: differs(43), thirdFirst: differs(43), thirdSecond: same }),
    { needsRetry: false, pass: true, retried: true, matched: "second", keep: [1, 2] });
});

test("a third render that differs from both fails: still 0 px, no tolerance", () => {
  const outcome = decideSelfRender({ firstSecond: differs(2), thirdFirst: differs(1), thirdSecond: differs(3) });
  assert.equal(outcome.pass, false);
  assert.equal(outcome.retried, true);
  assert.equal(outcome.matched, null);
});
