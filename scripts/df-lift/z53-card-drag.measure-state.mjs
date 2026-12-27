import assert from "node:assert/strict";
import { runStep } from "../visual-fidelity-capture.mjs";

export const stateHook = {
  matches: region => region.id === "s03.dfz-z53-card.cancelled",
  plan(region) {
    const target = { selector: region.app.selector };
    return {
      query: {},
      label: "Cancel a real drag of the first saved still",
      async setup({ page }) {
        const card = page.locator(target.selector);
        const order = () => page.locator("[data-next-card-payload]").evaluateAll(cards =>
          cards.map(node => [node.closest("[data-rowid]")?.dataset.rowid, node.dataset.nextCardPayload]));
        const before = await order();
        const pane = page.locator("#next-page-scroller");
        const scrollTop = await pane.evaluate(node => node.scrollTop);
        // Focusing a partially visible card can scroll the pane and cancel a gesture.
        await card.evaluate(node => node.focus({ preventScroll: true }));
        await runStep(page, { action: "pointer-preview", target, x: 0.03, y: 0.25, dx: -80, dy: 24 }, "app");
        assert.equal(await card.getAttribute("data-z53-source"), "", "the still must be dragging");
        assert.equal(await page.locator("[data-z53-ghost]").count(), 1);
        await runStep(page, { action: "pointer-cancel" }, "app");
        assert.equal(await page.locator("[data-z53-source],[data-z53-ghost],[data-z53-line],[data-z53-words]").count(), 0);
        // Leave the row so its hover and focus controls return to their resting state.
        await page.mouse.click(1, 1);
        assert.deepEqual(await order(), before, "Escape must preserve card placement and order");
        // Restore the original crop if Chromium scrolled the partially clipped card into view.
        await pane.evaluate((node, top) => node.scrollTo({ top, behavior: "instant" }), scrollTop);
      },
    };
  },
};
