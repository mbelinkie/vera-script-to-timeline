import assert from "node:assert/strict";

// The seeded session is one person's local editor, which has nobody to lock out and no strip.
// script-lock.browser.test.ts checks every role with real accounts.
export default {
  id: "z59-script-lock",
  async afterLoad({ next }) {
    assert.equal(await next.locator("#next-script-lock").count(), 0);
    assert.equal(await next.locator("#next-frame[data-script-locked]").count(), 0);
  },
};
