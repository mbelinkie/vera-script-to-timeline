import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { revealWholeCard, stateHook, withState } from "./z32-cards.measure-state.mjs";
import { selectPairs, resolveState, withMeasurementState } from "./measure-region.mjs";

const regions = JSON.parse(readFileSync(new URL("../../design/fidelity/regions.json",import.meta.url))).regions;
const owned = regions.filter(stateHook.matches).map(withState);
test("Z32 measures actual whole roots in both sizes; viewer state explicitly unreachable", () => {
  assert.equal(owned.length,4);
  const pairs=selectPairs(owned,{"1280x800":{},"1024x768":{}},{regions:owned.map(r=>r.id)});
  assert.equal(pairs.length,8);
  for(const {region} of pairs) {
    assert.equal(region.status,"pending");
    assert.match(region.design.selector,/^\[data-slot="[^"]+"\]$/);
    assert.match(region.app.selector,/^#z20-script > \[data-z20-block="[^"]+"\] > \[data-z20-mount="right"\] > \[data-z32-kind="[^"]+"\]/);
    const plan=resolveState(region,[stateHook]);
    if(region.state==="s03.role-viewer") assert.equal(plan,null);
    else {
      assert.deepEqual(plan.query,{});
      for (const hook of ["setup", "prepareDesign", "verify", "restore"]) assert.equal(typeof plan[hook], "function");
    }
  }
  assert.equal(stateHook.plan({id:"s03.dfz-z32-unknown",state:"s03.default"}),null);
  assert.equal(stateHook.plan({...owned[0],state:"s03.made-viewer"}),null);
});

function scrollFixture({ top = 1000, max = 2000, initial = 20, count = 1, height = 100 } = {}) {
  const moves = [];
  const scroller = {
    scrollTop: initial,
    getBoundingClientRect: () => ({ top: 100, bottom: 500, left: 0, right: 340 }),
    scrollTo({ top, behavior }) {
      assert.equal(behavior, "instant");
      this.scrollTop = Math.max(0, Math.min(max, top));
      moves.push(this.scrollTop);
    },
  };
  const card = {
    closest: selector => ["#next-page-scroller", "[data-scroller]"].includes(selector) ? scroller : null,
    getBoundingClientRect: () => ({ top: top - scroller.scrollTop, bottom: top + height - scroller.scrollTop,
      left: 10, right: 310, width: 300, height }),
  };
  const page = { locator: selector => ({ count: async () => count, evaluate: async (fn, arg) =>
    fn(selector === "#next-page-scroller" ? scroller : card, arg) }) };
  return { page, scroller, moves };
}

test("whole-card navigation reveals distant crops without changing already visible cards", async () => {
  const distant = scrollFixture();
  assert.equal(await revealWholeCard(distant.page, "#card", "[data-scroller]"), 20);
  assert.deepEqual(distant.moves, [750]);
  const visible = scrollFixture({ top: 200 });
  assert.equal(await revealWholeCard(visible.page, "#card", "[data-scroller]"), 20);
  assert.deepEqual(visible.moves, []);
  const unreachable = scrollFixture({ max: 30 });
  await assert.rejects(revealWholeCard(unreachable.page, "#card", "[data-scroller]"), /Whole card outside scroller/);
  assert.equal(unreachable.scroller.scrollTop, 20);
  await assert.rejects(revealWholeCard(scrollFixture({ count: 2 }).page, "#card", "[data-scroller]"), /matched 2/);
  await assert.rejects(revealWholeCard(scrollFixture().page, "#card", "#missing"), /Missing card scroller/);
});

test("owned navigation restores app scroll after a failed capture and never hides an unreachable design crop", async () => {
  const region = owned.find(r => r.id === "s03.dfz-z32-unpicked.default");
  const plan = stateHook.plan(region);
  const app = scrollFixture();
  const design = scrollFixture();
  // Receipt verification is independently tested above; exercise the actual
  // state lifecycle and both original whole-card navigation hooks here.
  await assert.rejects(withMeasurementState({ ...plan, verify: async () => {} }, { page: app.page }, async () => {
    assert.equal(app.scroller.scrollTop, 750);
    await plan.prepareDesign({ page: design.page });
    assert.equal(design.scroller.scrollTop, 750);
    throw Error("capture failed");
  }), /capture failed/);
  assert.equal(app.scroller.scrollTop, 20);
  await assert.rejects(plan.prepareDesign({ page: scrollFixture({ max: 30 }).page }), /Whole card outside scroller/);
});
test("measurement verifier rejects wrong identity, kind, template and viewport", async()=>{
  const region=owned.find(r=>r.id==="s03.dfz-z32-still.default");
  const good={card:{kind:"still",detail:"Harbor entrance overview",occurrenceId:"s",payloadId:"p"},
    occurrence:"s",payload:"p",slot:"s",row:"r",rowId:"r",variant:"1280x800",template:"z32-still-default",expectedTemplate:"z32-still-default"};
  const verify=async result=>stateHook.plan(region).verify({viewport:"1280x800",page:{locator:()=>({count:async()=>1,evaluate:async()=>result})}});
  await verify(good);
  for(const change of [{occurrence:"x"},{payload:"x"},{slot:"x"},{row:"x"},{variant:"1024x768"},{template:"wrong"},{card:{...good.card,kind:"need-to-find"}},{card:{...good.card,detail:"wrong"}}]) {
    await assert.rejects(()=>verify({...good,...change}),/expected saved occurrence/);
  }
});
