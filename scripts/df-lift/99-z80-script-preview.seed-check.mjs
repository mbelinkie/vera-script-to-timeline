import assert from "node:assert/strict";

// The seeded script opens with its preview closed: only the footer's button is there, and the page is laid out as
// if the preview did not exist. script-preview-panel.browser.test.ts opens and plays it for real.
export default {
  id: "z80-script-preview",
  async afterLoad({ next }) {
    const button = next.getByRole("button", { name: "▶ Preview", exact: true });
    await button.waitFor();
    assert.equal(await button.getAttribute("aria-expanded"), "false");
    assert.equal(await next.locator("#next-preview, [data-preview-row]").count(), 0);
    assert.equal(await next.locator("#next-frame").getAttribute("data-preview"), null);
  },
};
