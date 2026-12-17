import assert from "node:assert/strict";

// The YouTube Footage entry region wires Footage cards that have a usable clip and creates its
// occurrence panel only once a card is opened. Opening, trimming and closing are exercised in
// 81-z31-footage.seed-check.mjs; here the entry owns the load-time state.
export default {
  id: "youtube-footage-entry",
  async afterLoad({ next }) {
    assert.ok(await next.locator("[data-z31-footage]:not([data-z31-unwired])").count() > 0, "clip-backed cards are wired");
    // Visible only: an earlier check on this page can leave a closed panel in the DOM.
    assert.equal(await next.locator("[data-next-occurrence-footage]:visible").count(), 0);
    assert.equal(await next.locator('[data-z31-footage][aria-expanded="true"]').count(), 0);
  },
};
