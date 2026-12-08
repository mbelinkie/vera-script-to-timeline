import assert from "node:assert/strict";
import { VIEWPORTS } from "../visual-fidelity.mjs";

const selector = "#next-side-panel > [data-cmt-stash]";

export default {
  id: "z44-stash",
  async afterLoad({ next }) {
    assert.equal(await next.locator(selector).count(), 0, "default Library owns the sidebar");
  },
  async afterAllViewports({ next, url, frame, saved }) {
    try {
      for (const [viewport, size] of Object.entries(VIEWPORTS)) {
        await next.setViewportSize(size);
        await next.goto(url + "&z11-state=stash");
        await next.locator(frame + '[data-state="ready"]').waitFor();
        const root = next.locator(selector);
        assert.equal(await root.count(), 1);
        assert.equal(await root.getAttribute("data-df-variant"), viewport);
        assert.equal(await root.locator("[data-stashctl]").count(), 1);
        assert.equal(await root.locator("[data-empty]").count(), 0);
        assert.equal(await root.locator("[data-tree]").count(), 1);
        assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
      }
    } finally {
      await next.goto(url);
      await next.locator(frame + '[data-state="ready"]').waitFor();
    }
  },
};
