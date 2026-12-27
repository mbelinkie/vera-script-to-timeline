import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { planRenderWork } from "../visual-fidelity-capture.mjs";

test("Z57 pending captures wait for the authoring frame before replaying state controls", async () => {
  const { states, regions } = await loadFidelityInputs();
  const pending = regions.regions.filter(region => region.id.startsWith("s03.dfz-z57-stash."));
  assert.equal(pending.length, 9);
  assert.ok(pending.every(region => region.status === "pending"));
  const selected = states.states.filter(state => pending.some(region => region.state === state.id));
  assert.equal(selected.length, pending.length);
  const work = planRenderWork(selected, pending, states, {});
  assert.deepEqual(work.map(view => view.viewportName), ["1280x800", "1024x768"]);
  for (const view of work) {
    assert.equal(view.groups.length, 9);
    for (const group of view.groups) {
      assert.equal(group.screen, '[data-frame="1"]');
      assert.equal(group.routed, undefined);
      assert.equal(group.regions.length, 1);
      const [region] = group.regions;
      assert.notEqual(region.design.selector, group.screen);
      assert.match(region.design.selector, /^\[data-(smenu="(?:nrq30|sn1|sn2|sc1)"|place|r32from="nrq30")\]$/u);
      assert.ok(group.side.setup.some(step => step.target?.selector === "[data-stash-btn]"));
      assert.equal(group.side.viewportSetup["1024x768"].length, 1);
      assert.equal(group.side.viewportSetup["1280x800"], undefined);
    }
  }
});
