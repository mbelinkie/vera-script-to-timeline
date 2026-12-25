import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { selectPairs, resolveState, withMeasurementState } from "./measure-region.mjs";
import { f19MeasurementFailures, isF19Capture, stateHook } from "./z36-range-update.measure-state.mjs";

const regions = JSON.parse(readFileSync(new URL("../../design/fidelity/regions/z36.json", import.meta.url))).regions;
const sizes = { "1280x800": {}, "1024x768": {} };

test("all five exact F19 states select the isolated real-host capture at both sizes", () => {
  assert.deepEqual(regions.map(r => r.state), ["f19.flag", "f19.compare", "f19.revoked", "f19.not-confirmed", "f19.fails"]);
  assert.equal(selectPairs(regions, sizes, { regions: regions.map(r => r.id) }).length, 10);
  for (const region of regions) {
    assert.equal(region.status, "pending");
    assert.equal(region.app.unreachable, undefined);
    assert.ok(isF19Capture(region));
    const plan = resolveState(region, [stateHook]);
    assert.equal(plan.seedVariant, "f19");
    assert.deepEqual(plan.query, {});
    assert.equal(resolveState({ ...region, id: "f19.flag" }, [stateHook]), null);
    assert.equal(resolveState({ ...region, state: "s03.default" }, [stateHook]).label, "live seeded default");
  }
});

function pageFixture({ flagCount = 1, saved = "00:26–00:30" } = {}) {
  let opened = false;
  const clicks = [];
  const page = {
    locator(selector) {
      return {
        waitFor: async () => {},
        count: async () => selector === "[data-z36-dialog]" ? Number(opened) : flagCount,
        click: async () => {
          assert.equal(selector, '[data-z36-control="flag"]');
          clicks.push(selector);
          opened = true;
        },
        innerText: async () => selector === '[data-z36-panel="changed"]' ? "02:14–02:22" : "Plays " + saved,
      };
    },
    keyboard: { press: async key => { assert.equal(key, "Escape"); opened = false; } },
  };
  return { page, clicks, opened: () => opened };
}

test("capture opens only the real flag, verifies both times, and closes without choosing", async () => {
  for (const region of regions) {
    const fixture = pageFixture();
    const compare = region.state !== "f19.flag";
    await withMeasurementState(stateHook.plan(region), { page: fixture.page }, async () => {
      assert.equal(fixture.opened(), compare);
    });
    assert.equal(fixture.opened(), false);
    assert.equal(fixture.clicks.length, compare ? 1 : 0);
  }
  const wrong = pageFixture({ saved: "00:24–00:32" });
  await assert.rejects(() => withMeasurementState(stateHook.plan(regions[1]), { page: wrong.page }, async () => {}), /00:26/);
  assert.equal(wrong.opened(), false);
  await assert.rejects(() => stateHook.plan(regions[0]).setup({ page: pageFixture({ flagCount: 2 }).page }), /matched 2/);
});

test("pending differences report normally, but omitted real app evidence fails", () => {
  const work = Object.keys(sizes).map(viewportName => ({ viewportName, groups: [{ regions }] }));
  const results = work.flatMap(({ viewportName }) => regions.map(region => ({
    region: region.id, viewport: viewportName, app: { measured: true, pass: false },
  })));
  assert.deepEqual(f19MeasurementFailures(work, results, false), []);
  results.pop();
  assert.deepEqual(f19MeasurementFailures(work, results, false), ["f19.z36-fails at 1024x768: F19 app capture missing"]);
  assert.deepEqual(f19MeasurementFailures(work, [], true), []);
});
