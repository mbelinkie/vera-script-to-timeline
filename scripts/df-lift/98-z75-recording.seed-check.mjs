import assert from "node:assert/strict";

// The seeded script opens on the Library: Recording is a closed tab with its count, and
// none of its list is drawn. presenter-recording-list.browser.test.ts opens it for real.
export default {
  id: "z75-recording",
  async afterLoad({ next }) {
    await next.getByRole("button", { name: /^Recording, \d+ passages to record\. Opens the recording list in the sidebar\.$/u }).waitFor();
    assert.equal(await next.locator("[data-rec-btn]").getAttribute("aria-pressed"), "false");
    assert.equal(await next.locator("[data-z75-recording]").count(), 0);
  },
};
