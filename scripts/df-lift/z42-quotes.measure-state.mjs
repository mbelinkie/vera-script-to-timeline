import assert from "node:assert/strict";
import { savedUses, expectedQuoteStates } from "./99-z42-quotes.seed-check.mjs";

const list = '[role="list"][aria-label="Quotes"][data-z42-state="available"]';
const filter = kind => '#next-side-panel [data-q30kind="' + kind + '"]';
const suffix = region => region.id.split(".").at(-1);
const variants = new Set(["quote-gazette", "library-unavailable"]);

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z42-"),
  plan(region) {
    const state = suffix(region);
    if (!["default", "library-quotes", ...variants].includes(state)) return null;
    const variant = variants.has(state) ? state : "default";
    const quotesOnly = state === "library-quotes";
    return {
      query: {},
      ...(variant === "default" ? {} : { seedVariant: variant }),
      label: "live authorized saved quote: " + state,
      ...(quotesOnly ? {
        async setup({ page }) {
          await page.locator(list).waitFor({ state: "attached", timeout: 30_000 });
          await page.locator(filter("quotes")).click();
        },
        async restore({ page }) { await page.locator(filter("all")).click(); },
      } : {}),
      async verify({ page, viewport, saved, report }) {
        await page.locator(list).waitFor({ state: "attached", timeout: 30_000 });
        const root = page.locator(region.app.selector);
        await root.waitFor({ timeout: 30_000 });
        assert.equal(await root.count(), 1, "unique real quote card");
        assert.equal(await root.getAttribute("data-df-variant"), viewport, "wrong seeded state: viewport");
        assert.equal(await page.locator(filter(quotesOnly ? "quotes" : "all")).getAttribute("aria-checked"), "true");
        if (quotesOnly) {
          assert.equal(await page.locator("[data-z42-card]:not([data-z40-hidden])").count(), 4);
          assert.equal(await page.locator("[data-z41-card]:not([data-z40-hidden])").count(), 0);
        }
        const id = await root.getAttribute("data-z42-card");
        const project = await root.getAttribute("data-z42-project");
        assert.ok(id && project);
        // Gate default capture also supplies the live saved document via app.js.
        // A variant must have the isolated seed's actual report, not a default
        // receipt or a DOM flag pretending the data was changed.
        if (!report) {
          assert.equal(variant, "default", "isolated variant receipt required");
          saved = await page.evaluate(async () => (await import("/next/app.js")).currentProject().head);
          assert.equal(savedUses(saved, { researchProjectId: project, itemId: id }), 0, "default receipt has no placed quote");
          assert.equal(await root.getAttribute("data-z42-picture"),
            region.id.includes("-interview.") ? "missing" : "available");
        } else {
          assert.equal(report.quoteVariant ?? "default", variant);
          assert.equal(report.projectId, saved.document.projectId);
          const identities = expectedQuoteStates(report);
          for (const expected of identities) {
            assert.equal(savedUses(saved, { researchProjectId: report.research.projectId, itemId: expected.id }),
              expected.uses, "saved variant use counts");
            const card = page.locator('[data-z42-card="' + expected.id + '"]');
            assert.equal(await card.count(), 1, "every real saved quote remains in the Library");
            assert.equal(await card.getAttribute("data-z42-picture"), expected.picture);
            assert.equal(Number(await card.getAttribute("data-z42-use-count")), expected.uses);
          }
          const identity = identities.find(q => q.id === id);
          assert.ok(identity && project === report.research.projectId, "actual seeded quote identity");
          assert.equal(await root.getAttribute("data-z42-source"), identity.sourceId);
          assert.equal(Number(await root.getAttribute("data-z42-version")), identity.version);
          assert.equal(await root.getAttribute("data-z42-picture"), identity.picture);
          assert.equal(savedUses(saved, { researchProjectId: project, itemId: id }), identity.uses);
        }
        assert.equal(Number(await root.getAttribute("data-z42-use-count")),
          savedUses(saved, { researchProjectId: project, itemId: id }));
      },
    };
  },
};
