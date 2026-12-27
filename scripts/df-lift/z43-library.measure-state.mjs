import assert from "node:assert/strict";
import { verifyTemplate } from "./measure-region.mjs";
import { fixtureRoutes, ready, receiptOf } from "./z43-library-fixtures.mjs";

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z43-library."),
  plan(region) {
    const status = { "s03.dfz-z43-library.empty": "empty", "s03.dfz-z43-library.media": "media" }[region.id];
    if (!status || region.state !== (status === "empty" ? "s03.library-empty" : "s03.library-unavailable")) return null;
    let routes = [], before, url;
    return {
      query: {},
      label: "authorized seed read variant: " + status,
      async setup({ page }) {
        url = page.url();
        before = await receiptOf(page);
        assert.equal(before.libraryStatus, null, "default seed must not already have status");
        assert.equal(before.libraryFootage.status, "available");
        for (const pair of fixtureRoutes(new URL(url).origin, before.project.projectId, before.libraryFootage.projectId, status)) {
          await page.route(...pair);
          routes.push(pair);
        }
        await page.goto(url);
        await ready(page);
      },
      async verify(args) {
        await verifyTemplate({ ...args, selector: region.app.selector, template: "z43-" + status });
        const receipt = await receiptOf(args.page);
        assert.equal(receipt.libraryStatus, status);
        assert.deepEqual(receipt.head, before.head);
        const quotes = args.page.locator("[data-z42-card]");
        if (status === "empty") {
          assert.equal(await quotes.count(), 0);
          assert.equal(await args.page.locator("[data-z41-card]").count(), 0);
          assert.equal(await args.page.locator("[data-fp-count]").isVisible(), false);
        } else {
          assert.ok(await quotes.count() > 0, "media variant preserves authorized quotes");
          assert.ok(await quotes.first().getAttribute("data-z42-text"));
        }
      },
      async restore({ page }) {
        for (const pair of routes.splice(0)) await page.unroute(...pair);
        if (!before) return;
        await page.goto(url);
        await ready(page);
        const restored = await receiptOf(page);
        assert.equal(restored.libraryStatus, null);
        assert.deepEqual(restored.head, before.head);
      },
    };
  },
};
