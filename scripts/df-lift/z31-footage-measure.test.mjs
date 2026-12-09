import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs, VIEWPORTS } from "../visual-fidelity.mjs";
import { footageVariant, stateHook } from "./z31-footage.measure-state.mjs";
import { selectPairs, resolveState } from "./measure-region.mjs";

test("Z31 manifest declares six complete default cards and honest supported/unreachable variants", async () => {
  const { regions: { regions } } = await loadFidelityInputs();
  const owned = regions.filter(stateHook.matches);
  const expected = {
    default: ["nrq30", "k1", "k2", "fpr1", "fpr2", "fpr3"],
    "thumbs-off": ["nrq30", "fpr1"],
    "text-small": ["nrq30", "fpr1"],
    "role-viewer": ["nrq30", "k1", "fpr1"],
    "made-viewer": ["nrq30", "k1", "fpr1"],
  };
  assert.deepEqual(owned.map(r => r.id), Object.entries(expected).flatMap(([state, rows]) =>
    rows.map(row => "s03.dfz-z31-" + row + "." + state)));
  for (const r of owned) {
    assert.equal(r.status, "pending");
    assert.deepEqual(r.viewports, Object.keys(VIEWPORTS));
    assert.match(r.design.selector, /\[data-anchor\] > \[data-slot\$="-[^"]+"\]$/u);
    assert.match(r.app.selector, /^#z20-script > \[data-z20-kind="row"\] > \[data-z20-mount="right"\] > \[data-z31-footage\]/u);
    const plan = resolveState(r, [stateHook]);
    const variant = footageVariant(r);
    if (variant.endsWith("viewer")) assert.equal(plan, null);
    else {
      assert.equal(typeof plan.verify, "function");
      assert.deepEqual(plan.query, variant === "thumbs-off" ? { thumbs: "0" }
        : variant === "text-small" ? { text: "small" } : {});
      const template = r.id.includes("-nrq30.") ? "z31-footage-narrated" : "z31-footage-wordless";
      const page = { locator: selector => {
        assert.equal(selector, r.app.selector);
        return { count: async () => 1, getAttribute: async name => name === "data-df-lift" ? template : "1280x800" };
      } };
      await plan.verify({ page, viewport: "1280x800" });
    }
  }
  assert.equal(selectPairs(owned, VIEWPORTS).length, 32);
  for (const state of Object.keys(expected)) {
    const group = owned.filter(r => footageVariant(r) === state);
    assert.equal(new Set(group.map(r => r.app.selector)).size, group.length);
    assert.equal(new Set(group.map(r => r.design.selector)).size, group.length);
  }
});
