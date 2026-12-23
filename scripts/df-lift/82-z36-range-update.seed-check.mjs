import assert from "node:assert/strict";

// The seeded host has no per-person Research read (#688), so its answer is "unknown":
// no card may claim an update, or that there is none. The flag, Compare and both choices
// run against a real host in packages/project-service-host/test/research-range.browser.test.ts.
export default {
  id: "z36-range-update",
  async afterLoad({ next }) {
    assert.ok(await next.locator("#z20-script [data-z31-clip]").count() > 0, "the seed has Research clips to ask about");
    assert.equal(await next.locator("[data-z36-live]").count(), 1);
    assert.equal(await next.locator("[data-z36-card], [data-z36-overlay]").count(), 0);
  },
};
