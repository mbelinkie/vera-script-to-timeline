import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { stateHook } from "./z32-cards.measure-state.mjs";
import { selectPairs, resolveState } from "./measure-region.mjs";

const regions = JSON.parse(readFileSync(new URL("../../design/fidelity/regions.json",import.meta.url))).regions;
const owned = regions.filter(stateHook.matches);
test("Z32 measures actual whole roots in both sizes; viewer state explicitly unreachable", () => {
  assert.equal(owned.length,4);
  // #1463 locks the two default cards; the measure tool only re-measures pending regions.
  const locked=owned.filter(r=>r.status==="locked").map(r=>r.id).sort();
  assert.deepEqual(locked,["s03.dfz-z32-still.default","s03.dfz-z32-unpicked.default"]);
  const pending=owned.filter(r=>r.status==="pending");
  assert.equal(pending.length,2);
  const pairs=selectPairs(pending,{"1280x800":{},"1024x768":{}},{regions:pending.map(r=>r.id)});
  assert.equal(pairs.length,4);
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
