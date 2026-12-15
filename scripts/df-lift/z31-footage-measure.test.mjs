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
    if (variant !== "default") {
      assert.equal(plan, null, r.id + " must not capture the default as another state");
      if (!variant.endsWith("viewer")) assert.match(r.app.unreachable, /Footage.*View settings.*#1168/u);
    }
    else {
      assert.equal(typeof plan.verify, "function");
      assert.deepEqual(plan.query, {});
      const signedIn = /-k[12]\.default$/u.test(r.id);
      assert.equal(Boolean(plan.signedIn), signedIn, "only saved card-thread fixtures use the account");
      const template = r.id.includes("-nrq30.") ? "z31-footage-narrated"
        : signedIn ? "z31-footage-wordless-comment" : "z31-footage-wordless";
      let markerCount = 1, markerText = "❝ 1";
      const page = { locator: selector => {
        assert.equal(selector, r.app.selector);
        return { count: async () => 1, getAttribute: async name => name === "data-df-lift" ? template : "1280x800",
          locator: marker => {
            assert.equal(marker, "[data-cmt-marker]");
            return { count: async () => markerCount, innerText: async () => markerText };
          } };
      } };
      await plan.verify({ page, viewport: "1280x800" });
      if (signedIn) {
        markerCount = 0;
        await assert.rejects(plan.verify({ page, viewport: "1280x800" }), /saved card thread marker/u);
        markerCount = 1;
        markerText = "1";
        await assert.rejects(plan.verify({ page, viewport: "1280x800" }), /one saved script thread/u);
        markerText = "❝ 2";
        await assert.rejects(plan.verify({ page, viewport: "1280x800" }), /one saved script thread/u);
      }
    }
  }
  assert.equal(selectPairs(owned, VIEWPORTS).length, 32);
  for (const state of Object.keys(expected)) {
    const group = owned.filter(r => footageVariant(r) === state);
    assert.equal(new Set(group.map(r => r.app.selector)).size, group.length);
    assert.equal(new Set(group.map(r => r.design.selector)).size, group.length);
  }
});
