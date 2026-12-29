import assert from "node:assert/strict";

export default {
  id: "z81-presenter-takes",
  async afterLoad({ next }) {
    const button = next.getByRole("button", { name: "Presenter takes", exact: true });
    await button.waitFor();
    assert.equal(await button.getAttribute("aria-pressed"), "false");
    assert.equal(await next.getByRole("region", { name: "Takes panel", exact: true }).count(), 0);
  },
};
