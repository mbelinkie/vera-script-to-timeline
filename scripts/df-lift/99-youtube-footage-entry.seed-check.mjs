import assert from "node:assert/strict";

// The YouTube Footage entry region mounts one hidden occurrence panel in a writable session.
// Opening it from a Footage card is covered by 81-z31-footage.seed-check.mjs.
export default {
  id: "youtube-footage-entry",
  async afterLoad({ next }) {
    const panel = next.locator("[data-next-occurrence-footage]");
    assert.equal(await panel.count(), 1);
    assert.equal(await panel.isHidden(), true);
    assert.equal(await panel.locator("[data-occurrence-toggle]").count(), 1);
    assert.equal(await next.locator("[data-z31-footage][aria-expanded=\"true\"]").count(), 0);
  },
};
