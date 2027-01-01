import assert from "node:assert/strict";
import { findRow, openTarget } from "./98-z54-quote-placement.seed-check.mjs";

const card = '[data-z42-card][data-z42-text="The west gauge is reporting values that do not match the water."]';
export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z54-"),
  plan(region) {
    const kind = region.id.endsWith(".quote-caret") ? "insert" :
      region.id.endsWith(".quote-select") ? "attach" : null;
    if (!kind) return null;
    return {
      query: {}, label: "native saved quote " + kind,
      async setup({ page, saved }) {
        saved ??= await page.evaluate(async () => (await import("/next/app.js")).currentProject().head);
        const row = findRow(saved);
        assert.ok(row, "saved reference narration");
        const quote = page.locator(card);
        await quote.waitFor();
        // The attach helper deliberately enters the explicit quote picker.
        // A direct Add click would mutate the shared saved document.
        await openTarget(page, row, await quote.getAttribute("data-z42-card"), kind, true);
      },
      async verify({ page }) {
        assert.equal(await page.locator(region.app.selector).count(), 1);
        assert.equal(await page.locator("[data-q30dlg] [data-q30go]").textContent(),
          kind === "insert" ? "Insert quote" : "Attach quote", "wrong seeded state for " + region.id);
      },
      async restore({ page }) {
        await page.keyboard.press("Escape");
        await page.locator("[data-q30dlg]").waitFor({ state: "detached" });
      },
    };
  },
};
