import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import { nextStatePlan } from "../visual-fidelity-capture.mjs";

test("Escape restores the same locked s01 still with only its existing Z32 differences", async () => {
  const { regions, exceptions } = await loadFidelityInputs();
  const find = id => regions.regions.find(region => region.id === id);
  const still = find("s03.dfz-z32-still.default");
  const cancelled = find("s03.dfz-z53-card.cancelled");
  const { plan } = await nextStatePlan(cancelled);
  assert.equal(typeof plan.setup, "function");
  assert.equal(cancelled.status, "locked");
  assert.deepEqual(cancelled.app, still.app);
  assert.deepEqual(cancelled.design, still.design);
  assert.deepEqual(cancelled.viewports, still.viewports);
  const bounds = region => exceptions.exceptions.filter(entry => entry.region === region.id)
    .map(({ viewport, pixels, structure, approval }) => ({ viewport, pixels, structure, approval }));
  assert.deepEqual(bounds(cancelled), bounds(still));
});
