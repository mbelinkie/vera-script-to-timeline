import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { discoverStateHooks, resolveState, withMeasurementState } from "./measure-region.mjs";
import { needsViewer } from "./measure-seed.mjs";
import { stateHook } from "./narration-region.measure-state.mjs";
const { regions, exceptions } = await loadFidelityInputs();
const base = regions.regions.find(r => r.id === "s03.dfz-z21-prose.default");
const id = "s03.dfz-z21-prose.role-viewer";
const region = regions.regions.find(r => r.id === id);
const hooks = await discoverStateHooks();
test("only exact new pending Viewer recipe is enrolled; no exceptions", () => {
  assert.ok(base && region);
  assert.deepEqual(regions.regions.filter(r => r.id.startsWith("s03.dfz-z21-prose.")).map(r => r.status),
    ["pending", "pending", "pending", "pending"]);
  assert.equal(region.status, "pending");
  assert.equal(region.state, "s03.role-viewer");
  assert.equal(region.authority, "s03-r36", "the + Visual Viewer state is owned by r36");
  for (const key of ["kind", "reference", "viewports", "design", "app"]) {
    assert.deepEqual(region[key], base[key], key);
  }
  assert.ok(!exceptions.exceptions.some(e => e.region.startsWith("s03.dfz-z21-prose.")));
  assert.ok(needsViewer(region));
  assert.ok(!needsViewer({...region, id: "s03.dfz-other.role-viewer"}));
  assert.ok(!needsViewer({...region, state: "s03.default"}));
  assert.ok(!needsViewer({...region, id: id + ".extra"}));
  assert.deepEqual(hooks.filter(h => h.matches(region)), [stateHook]);
  for (const role of [undefined, null, "producer", "editor", "unknown"]) {
    assert.equal(resolveState(region, hooks, { role }), null);
  }
  const plan = resolveState(region, hooks, { role: "viewer" });
  assert.deepEqual(plan.query, {});
  assert.equal(plan.setup, undefined);
  assert.equal(plan.signedIn, undefined);
  assert.equal(stateHook.plan({ ...region, state: "s03.default" }), null);
  assert.equal(stateHook.plan({ ...region, id: id + ".extra" }), null);
});
test("Viewer plan verifies account, role, selector and template around capture", async () => {
  const plan = resolveState(region, hooks, { role: "viewer" });
  for (const viewport of region.viewports) {
    const good = { mode: "account", role: "viewer" };
    let context = good, variant = viewport, template = "z21-prose-default", count = 1, captures = 0;
    const page = {
      evaluate: async fn => {
        assert.match(String(fn), /currentProject/);
        return context;
      },
      locator: selector => {
        assert.equal(selector, region.app.selector);
        return {
          count: async () => count,
          getAttribute: async key => ({ "data-df-lift": template, "data-df-variant": variant })[key],
        };
      },
    };
    const run = change => withMeasurementState(plan, {page, viewport}, () => {
      captures++; change?.(); return "captured";
    });
    assert.equal(await run(), "captured");
    for (const bad of [null, {mode:"account",role:"producer"}, {mode:"account",role:"editor"}, {mode:"local",role:"viewer"}]) {
      context = bad;
      await assert.rejects(run(), /real Viewer receipt/);
    }
    context = good;
    variant = "wrong";
    await assert.rejects(run(), /wrong seeded state/);
    variant = viewport;
    template = "wrong";
    await assert.rejects(run(), /wrong seeded state/);
    template = "z21-prose-default";
    count = 2;
    await assert.rejects(run(), /matched 2 elements/);
    count = 1;
    assert.equal(captures, 1);
    await assert.rejects(run(() => { context = {mode:"account",role:"editor"}; }), /real Viewer receipt/);
    context = good;
    await assert.rejects(run(() => { template = "wrong"; }), /wrong seeded state/);
    assert.equal(captures, 3);
  }
});
