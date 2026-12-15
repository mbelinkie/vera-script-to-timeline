import assert from "node:assert/strict";
export default {
  id: "z55-library-player",
  async afterLoad({ next }) {
    assert.equal(await next.locator(".z55-player").count(), 0, "Library player never opens on initial load");
  },
};
