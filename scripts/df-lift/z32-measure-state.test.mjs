import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { isZ32StillViewer, stateHook } from "./z32-cards.measure-state.mjs";
import { selectPairs, resolveState, withMeasurementState } from "./measure-region.mjs";

const regions = JSON.parse(readFileSync(new URL("../../design/fidelity/regions.json",import.meta.url))).regions;
const owned = regions.filter(stateHook.matches);
test("Z32 measures actual whole roots in both sizes; Viewer requires a separate role", () => {
  assert.equal(owned.length,4);
  // #1463 locks the default still card; the measure tool only re-measures pending regions.
  const locked=owned.filter(r=>r.status==="locked").map(r=>r.id).sort();
  assert.deepEqual(locked,["s03.dfz-z32-still.default"]);
  const pending=owned.filter(r=>r.status==="pending");
  assert.equal(pending.length,3);
  const pairs=selectPairs(pending,{"1280x800":{},"1024x768":{}},{regions:pending.map(r=>r.id)});
  assert.equal(pairs.length,6);
  assert.throws(()=>selectPairs(owned,{"1280x800":{}},{regions:locked}),/not a pending unique next-project region/);
  for(const region of owned) {
    assert.match(region.design.selector,/^\[data-slot="[^"]+"\]$/);
    assert.match(region.app.selector,/^#z20-script > \[data-z20-block="[^"]+"\] > \[data-z20-mount="right"\] > \[data-z32-kind="[^"]+"\]/);
    const plan=resolveState(region,[stateHook]);
    if(region.id.endsWith(".role-viewer")) assert.equal(plan,null);
    else {
      assert.deepEqual(plan.query,{});
      // The shared measure tool scrolls; the hook only verifies the saved occurrence.
      assert.deepEqual(Object.keys(plan).sort(),["label","query","verify"]);
    }
  }
  assert.equal(stateHook.plan({id:"s03.dfz-z32-unknown",state:"s03.default"}),null);
});

test("Z32 Viewer requires the exact tuple and verified role; default states stay distinct", () => {
  const viewer = owned.find(r => r.id === "s03.dfz-z32-still.role-viewer");
  assert.equal(isZ32StillViewer(viewer), true);
  for (const role of [undefined, null, "producer", "editor"]) {
    assert.equal(stateHook.plan(viewer, { role }), null);
    assert.equal(resolveState(viewer, [stateHook], { role }), null);
  }
  assert.deepEqual(resolveState(viewer, [stateHook], { role: "viewer" }).query, {});
  for (const wrong of [
    { ...viewer, state: undefined }, { ...viewer, state: "s03.default" },
    { ...viewer, state: "s03.selected-words-role-viewer" },
    { ...viewer, id: "s03.dfz-z32-unpicked.role-viewer" },
    { ...viewer, id: "s03.dfz-z32-still.extra.role-viewer" },
  ]) {
    assert.equal(isZ32StillViewer(wrong), false);
    assert.equal(stateHook.plan(wrong, { role: "viewer" }), null);
    assert.equal(resolveState(wrong, [stateHook], { role: "viewer" }), null);
  }
  for (const region of owned.filter(r => r !== viewer)) {
    assert.ok(stateHook.plan(region));
    assert.equal(stateHook.plan(region, { role: "viewer" }), null);
    assert.equal(stateHook.plan({ ...region, state: "s03.role-viewer" }), null);
  }
});

function fixture(region, viewport = "1280x800") {
  const row = /data-z20-block="([^"]+)"/u.exec(region.app.selector)[1];
  const viewer = isZ32StillViewer(region);
  const selected = !region.id.includes("unpicked");
  const hold = region.id.includes("hold");
  const detail = hold ? "Harbor door" : selected ? "Harbor entrance overview" : "Blank slate sign";
  const template = viewer ? "z32-still-viewer" : "z32-still-default";
  const card = { kind: "still", detail, occurrenceId: "s", payloadId: "p", rowId: row,
    placement: "content", ordinal: 0, selected, pending: !selected, rowWords: !hold, holdSeconds: null };
  return { card, occurrence: "s", firstOccurrence: "s", payload: "p", slot: "s", row, rowId: row,
    block: row, mount: "right", blockType: "narration", rowType: "narration", kind: "still",
    placement: "content", order: "0", selected: String(selected), pending: String(!selected),
    variant: viewport, template, expectedTemplate: template, mode: viewer ? "account" : "local",
    role: viewer ? "viewer" : "producer", controls: viewer ? 0 : 1 };
}

function verify(region, result, { role, viewport = "1280x800", count = 1 } = {}) {
  const plan = stateHook.plan(region, { role });
  return plan.verify({ viewport, page: { locator(selector) {
    assert.equal(selector, region.app.selector);
    return { count: async () => count, evaluate: async () => result };
  } } });
}

test("measurement verifier rejects wrong identity, kind, template, placement and viewport", async () => {
  const region = owned.find(r => r.id === "s03.dfz-z32-still.default");
  const good = fixture(region);
  await verify(region, good);
  const sameKindWrongOccurrence = { card: { ...good.card, occurrenceId: "x", payloadId: "q", ordinal: 1 },
    occurrence: "x", slot: "x", payload: "q", order: "1" };
  for (const change of [
    { occurrence: "x" }, { firstOccurrence: "x" }, sameKindWrongOccurrence, { payload: "x" },
    { slot: "x" }, { row: "x" }, { rowId: "x" }, { block: "x" }, { mount: "left" },
    { blockType: "visual_only" }, { rowType: "visual_only" }, { placement: "waiting" },
    { order: "1" }, { variant: "1024x768" }, { template: "wrong" }, { kind: "need-to-find" },
    { template: "wrong", expectedTemplate: "wrong" }, { card: null },
    { card: { ...good.card, kind: "need-to-find" } }, { card: { ...good.card, detail: "wrong" } },
    { card: { ...good.card, rowId: "x" } }, { card: { ...good.card, placement: "waiting" }, placement: "waiting" },
    { card: { ...good.card, selected: false } }, { card: { ...good.card, pending: true } },
    { selected: "false" }, { pending: "true" },
  ]) {
    await assert.rejects(() => verify(region, { ...good, ...change }), /expected saved occurrence/);
  }
  for (const count of [0, 2]) await assert.rejects(() => verify(region, good, { count }), /matched/);
});

test("Viewer checks the actual account receipt and inert first saved still before and after capture", async () => {
  const region = owned.find(isZ32StillViewer);
  for (const viewport of region.viewports) {
    const good = fixture(region, viewport);
    const options = { role: "viewer", viewport };
    await verify(region, good, options);
    for (const change of [
      { mode: "local" }, { mode: undefined }, { role: "producer" }, { role: "editor" }, { role: null },
      { role: undefined }, { controls: 1 }, { controls: undefined },
    ]) await assert.rejects(() => verify(region, { ...good, ...change }, options), /real Viewer receipt/);
    for (const change of [
      { template: "z32-still-default", expectedTemplate: "z32-still-default" },
      { occurrence: "another" }, { firstOccurrence: "another" }, { placement: "waiting" },
      { payload: "stale" }, { slot: "stale" }, { row: "another" },
      { variant: viewport === "1280x800" ? "1024x768" : "1280x800" },
    ]) await assert.rejects(() => verify(region, { ...good, ...change }, options), /expected saved occurrence/);
    for (const count of [0, 2]) await assert.rejects(() => verify(region, good, { ...options, count }), /matched/);
    let result = good;
    const plan = stateHook.plan(region, { role: "viewer" });
    await assert.rejects(withMeasurementState(plan, { viewport, page: {
      locator: () => ({ count: async () => 1, evaluate: async () => result }),
    } }, async () => { result = { ...good, role: "producer" }; }), /real Viewer receipt/);
  }
});

test("unpicked remains a pending still; blank narration can never prove a locked Hold", async () => {
  const unpicked = owned.find(r => r.id.includes("unpicked"));
  const pending = fixture(unpicked);
  await verify(unpicked, pending);
  await assert.rejects(() => verify(unpicked, { ...pending, card: { ...pending.card, selected: true, pending: false } }),
    /expected saved occurrence/);
  const hold = owned.find(r => r.id.includes("hold"));
  const blank = fixture(hold);
  assert.match(stateHook.plan(hold).label, /blank narration is not standalone Hold evidence/);
  await verify(hold, blank);
  await assert.rejects(() => verify({ ...hold, status: "locked" }, blank), /expected saved occurrence/);
  const standalone = { ...blank, rowType: "visual_only", blockType: "visual_only", placement: "standalone",
    template: "z32-still-standalone", expectedTemplate: "z32-still-standalone",
    card: { ...blank.card, placement: "standalone", holdSeconds: "4" } };
  await verify(hold, standalone);
  for (const holdSeconds of [null, "0", "-1", "NaN", "Infinity"]) {
    await assert.rejects(() => verify(hold, { ...standalone, card: { ...standalone.card, holdSeconds } }),
      /expected saved occurrence/);
  }
});
