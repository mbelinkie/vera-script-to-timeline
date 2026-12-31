import assert from "node:assert/strict";

// The seeded script has no Intro or Outro, so the region must leave the page exactly as it was.
// intro-outro.browser.test.ts checks the cards, the panel and the brackets with a made-up show.
export default {
  id: "z83-intro-outro",
  async afterLoad({ next }) {
    assert.equal(await next.locator("[data-z83-card], [data-z83-owner], [data-z83-start], .z83-hit, .z83-chip").count(), 0);
  },
};
