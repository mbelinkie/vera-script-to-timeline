import assert from "node:assert/strict";

// The ordinary seed has catch-up off. The enabled, signed-in contribution
// journey is exercised in next-catch-up.browser.test.ts; do not activate it here.
export default {
  id: "z63-contributions",
  async afterLoad({ next }) {
    const button = next.locator("#next-z11-row2 [data-cxbtn]");
    await button.waitFor();
    assert.equal(await button.count(), 1);
    assert.notEqual(await button.getAttribute("data-z11-unwired"), null);
    // r36 draws the closed button as aria-expanded="false" (Z11's lifted markup), wired or not.
    assert.equal(await button.getAttribute("aria-expanded"), "false");
    assert.equal(await next.evaluate(async () => (await import("/next/app.js")).currentCatchUp() === undefined), true);
    await button.evaluate(element => element.click());
    assert.equal(await next.locator("#next-contributions, [data-cxbar], [data-cx-note], .contribution-annotation-layer").count(), 0);
    assert.equal(await button.getAttribute("aria-expanded"), "false");
  },
};
