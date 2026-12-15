import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { discoverStateHooks, resolveState, withMeasurementState } from "./measure-region.mjs";
import { stateHook, z35RegionPrefix } from "./z35-visual-chrome.measure-state.mjs";

const inputs = await loadFidelityInputs();
const regions = inputs.regions.regions.filter(stateHook.matches);
const hooks = await discoverStateHooks();
const viewerRegions = regions.filter(region => region.state === "s03.role-viewer");

test("only the two Z35 Viewer crops resolve for an actual Viewer session", () => {
  assert.deepEqual(viewerRegions.map(region => region.id), [
    z35RegionPrefix + "return.role-viewer", z35RegionPrefix + "addzone.role-viewer",
  ]);
  for (const region of viewerRegions) {
    assert.deepEqual(hooks.filter(hook => hook.matches(region)), [stateHook]);
    for (const role of [undefined, null, "producer", "editor", "unknown"]) {
      assert.equal(resolveState(region, hooks, { role }), null, region.id + ": " + role);
    }
    const plan = resolveState(region, hooks, { role: "viewer" });
    assert.equal(plan.label, "live seeded Viewer");
    assert.deepEqual(plan.query, {});
    assert.equal(plan.setup, undefined, "no role simulation");
    assert.equal(stateHook.plan({ ...region, state: "s03.default" }), null);
    assert.equal(stateHook.plan({ ...region, id: region.id + ".extra" }), null);
  }
  for (const region of regions.filter(region => region.state === "s03.default")) {
    assert.equal(resolveState(region, hooks, { role: "producer" }).label, "live seeded default");
  }
  assert.equal(resolveState(regions.find(region => region.id.endsWith(".add-visual")), hooks, { role: "viewer" }), null);
});

test("Viewer measurement verifies receipt role and exact template before and after capture", async () => {
  for (const region of viewerRegions) {
    const template = "z35-" + region.id.slice(z35RegionPrefix.length).split(".")[0] + "-viewer";
    const plan = resolveState(region, hooks, { role: "viewer" });
    for (const viewport of region.viewports) {
      const state = { role: "viewer", template, viewport, count: 1 };
      let checks = 0, captures = 0;
      const page = {
        evaluate: async fn => {
          checks++;
          assert.match(String(fn), /currentProject\(\).*headerContext\?\.role/);
          return state.role;
        },
        locator: selector => {
          assert.equal(selector, region.app.selector);
          return {
            count: async () => state.count,
            getAttribute: async name => ({ "data-df-lift": state.template, "data-df-variant": state.viewport })[name],
          };
        },
      };
      const run = change => withMeasurementState(plan, { page, viewport }, () => { captures++; change?.(); return "measured"; });
      assert.equal(await run(), "measured");
      assert.equal(checks, 2);
      assert.equal(captures, 1);
      for (const role of ["producer", "editor", null, "unknown"]) {
        state.role = role;
        await assert.rejects(run(), /real Viewer receipt/);
      }
      assert.equal(captures, 1);
      state.role = "viewer";
      state.template = template.replace("viewer", "default");
      await assert.rejects(run(), /wrong seeded state\/template/);
      state.template = template;
      state.viewport = "wrong";
      await assert.rejects(run(), /wrong seeded state\/template/);
      state.viewport = viewport;
      state.count = 2;
      await assert.rejects(run(), /matched 2 elements/);
      state.count = 1;
      assert.equal(captures, 1);
      await assert.rejects(run(() => { state.role = "editor"; }), /real Viewer receipt/);
      state.role = "viewer";
      await assert.rejects(run(() => { state.template = "wrong"; }), /wrong seeded state\/template/);
      assert.equal(captures, 3);
    }
  }
});
