import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { selectPairs, resolveState, withMeasurementState } from "./measure-region.mjs";
import { unexpectedCaptureRequests } from "../visual-fidelity-capture.mjs";
import { f19MeasurementFailures, isF19Capture, stateHook } from "./z36-range-update.measure-state.mjs";

const regions = JSON.parse(readFileSync(new URL("../../design/fidelity/regions/z36.json", import.meta.url))).regions;
const sizes = { "1280x800": {}, "1024x768": {} };

const book = JSON.parse(readFileSync(new URL("../../design/fidelity/states.json", import.meta.url))).states;
const locked = ["f19.z36-compare.title", "f19.z36-compare.saved-name", "f19.z36-compare.changed-name", "f19.z36-preview.label"];

test("every F19 state, its parts and the open preview select the isolated real-host capture at both sizes", () => {
  for (const state of book.filter(state => state.id.startsWith("f19.")))
    assert.ok(regions.some(r => r.state === state.id && r.id === "f19.z36-" + state.id.slice(4)), state.id);
  assert.deepEqual(regions.filter(r => r.status === "locked").map(r => r.id), locked);
  const open = regions.filter(r => r.status === "pending");
  assert.equal(selectPairs(regions, sizes, { regions: open.map(r => r.id) }).length, open.length * 2);
  for (const region of regions) {
    // Each unlocked region says what still differs.
    if (region.status === "pending") assert.match(region.note, /Pending: /u, region.id);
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
  let opened = false, player = false, playing = false, rewound = false;
  const clicks = [];
  const page = {
    locator(selector) {
      return {
        waitFor: async () => {},
        count: async () => selector === "[data-z36-dialog]" ? Number(opened) : selector === "[data-z36-player]" ? Number(player) : flagCount,
        click: async () => {
          clicks.push(selector);
          if (selector === '[data-z36-preview="saved"]') { player = playing = true; return; }
          if (selector === "[data-z36-toggle]") { assert.ok(playing); playing = false; return; }
          assert.equal(selector, '[data-z36-control="flag"]');
          opened = true;
        },
        evaluate: async () => { assert.equal(selector, "[data-z36-player] video"); rewound = true; },
        innerText: async () => selector === "[data-z36-label]" ? (player && !playing && rewound ? "Paused" : "Playing") + ": Saved in this script · " + saved : selector === '[data-z36-panel="changed"]' ? "02:14–02:22" : "Plays " + saved,
      };
    },
    keyboard: { press: async key => { assert.equal(key, "Escape"); opened = player = false; } },
  };
  return { page, clicks, opened: () => opened };
}

test("capture opens only the real flag, verifies both times, and closes without choosing", async () => {
  for (const region of regions) {
    const fixture = pageFixture();
    const compare = region.state !== "f19.flag", preview = region.state === undefined;
    await withMeasurementState(stateHook.plan(region), { page: fixture.page }, async () => {
      assert.equal(fixture.opened(), compare);
    });
    assert.equal(fixture.opened(), false);
    assert.deepEqual(fixture.clicks, [...(compare ? ['[data-z36-control="flag"]'] : []),
      ...(preview ? ['[data-z36-preview="saved"]', "[data-z36-toggle]"] : [])]);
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
  assert.deepEqual(f19MeasurementFailures(work, results, false), [regions.at(-1).id + " at 1024x768: F19 app capture missing"]);
  assert.deepEqual(f19MeasurementFailures(work, [], true), []);
});

test("a capture still loads only same-origin GETs, apart from the one read its plan names", () => {
  const origin = "http://127.0.0.1:1", id = "00000000-0000-4000-8000-000000000001";
  const at = path => origin + "/authoring/projects/" + id + path, preview = at("/research-choices/" + id + "/preview");
  const requests = [{ method: "GET", url: at("/document") }, { method: "POST", url: preview }];
  const plans = Object.fromEntries(regions.map(region => [region.id, stateHook.plan(region)]));
  assert.deepEqual(unexpectedCaptureRequests(requests, origin, plans["f19.z36-preview.heading"]), []);
  // Every other region, F19's own included, still refuses that POST.
  for (const plan of [undefined, {}, plans["f19.z36-compare"], plans["f19.z36-flag"]])
    assert.deepEqual(unexpectedCaptureRequests(requests, origin, plan), [requests[1]]);
  // The named read allows no other address, method or origin, and no writes.
  for (const refused of [{ method: "POST", url: at("/research-choices/" + id + "/keep") }, { method: "POST", url: preview + "/more" },
    { method: "POST", url: preview + "?x=1" }, { method: "PUT", url: preview }, { method: "PUT", url: at("/document") },
    { method: "POST", url: preview.replace(":1/", ":2/") }, { method: "GET", url: "http://127.0.0.1:2/" }])
    assert.deepEqual(unexpectedCaptureRequests([refused], origin, plans["f19.z36-preview.heading"]), [refused]);
  assert.throws(() => unexpectedCaptureRequests([], origin, { readPosts: [/preview/u] }), /whole addresses/);
});
