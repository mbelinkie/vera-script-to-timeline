import assert from "node:assert/strict";
import { stateHook } from "./z40-library.measure-state.mjs";

const library = "#next-side-panel > [data-fpanel]";
const states = ["default", "library-quotes", "library-footage", "library-empty", "library-unavailable", "research-none"];

async function assertFrame(next, viewport) {
  const panel = next.locator(library);
  assert.equal(await panel.count(), 1, "one Library interior in the shared side panel");
  assert.ok(await panel.isVisible());
  assert.equal(await panel.getAttribute("data-df-lift"), "z40-library-shell");
  assert.equal(await panel.getAttribute("data-df-variant"), viewport);
  assert.equal(await panel.locator("[data-q30kind]").count(), 3);
  const search = panel.locator("input[data-fp-q]");
  assert.equal(await search.count(), 1);
  assert.ok(await search.isDisabled());
  // Saved placements are not proof of an authorized Library catalog.
  assert.equal(await panel.locator("[data-fitem], [data-q30card], [data-q30state], [data-fp-empty]").count(), 0);
  assert.equal(await panel.locator("[data-fp-count]").innerText(), "Library count unavailable");
}

export default {
  id: "z40-library",
  async setup({ inputs }) {
    const regions = inputs.regions.regions.filter(stateHook.matches);
    assert.deepEqual(regions.map(region => region.id), states.map(state => "s03.dfz-z40-library." + state));
    for (const region of regions) {
      assert.equal(region.status, "pending");
      assert.equal(region.design.selector, "[data-cmt-sidebar]");
      assert.equal(region.app.selector, "#next-side-panel");
      assert.equal(Boolean(stateHook.plan(region)), region.state === "s03.default");
    }
  },
  async afterLoad({ next, viewport, receipt, saved, requests, origin }) {
    assert.deepEqual(receipt.head, saved);
    await assertFrame(next, viewport);
    assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
  },
  async resized({ next, viewport }) {
    await next.locator(library + '[data-df-variant="' + viewport + '"]').waitFor();
    await assertFrame(next, viewport);
  },
  async empty({ next, emptySaved, viewport }) {
    // An authorized empty Script still gets the read-only chrome, not a fabricated empty Library.
    const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
    assert.deepEqual(receipt.head, emptySaved);
    await assertFrame(next, viewport);
  },
  async denied({ denied }) {
    assert.equal(await denied.locator("[data-fpanel]").count(), 0);
  },
};
