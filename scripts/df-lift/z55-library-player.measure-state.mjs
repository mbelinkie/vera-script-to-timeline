import assert from "node:assert/strict";

const panel = ".z55-player";
export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z55-player."),
  plan(region) {
    const collapsed = region.id.endsWith(".collapsed");
    if (!collapsed && !region.id.endsWith(".expanded")) return null;
    return {
      query: {},
      label: "real logged Library clip with verified paused local frame",
      async setup({ page }) {
        await page.locator('[data-z41-title="Harbor mouth, tide running out"] [data-ftitle]').click();
        await page.locator(panel + "[data-z55-frame] img").waitFor({ timeout: 120_000 });
        if (collapsed) {
          await page.locator(panel + " [data-player-trimbtn]").click();
          await page.locator(panel + "[data-z55-frame] img").waitFor({ timeout: 120_000 });
        }
      },
      async verify({ page }) {
        const wrong = why => { throw new Error("wrong seeded state: " + why); };
        if (await page.locator(panel).count() !== 1) wrong("expected one clip player");
        if (await page.locator(panel + " [data-player-trimbtn]").getAttribute("aria-expanded") !== String(!collapsed)) {
          wrong("trim controls are not " + (collapsed ? "collapsed" : "expanded"));
        }
        if (await page.locator(panel + " video").count() !== 0) wrong("player shows a live video, not the paused frame");
        if (await page.locator(panel + " img").evaluate(img => img.complete && img.naturalWidth > 0) !== true) wrong("paused frame has not decoded");
      },
      async restore({ page }) {
        const dialog = page.locator(panel);
        if (await dialog.count()) await dialog.getByRole("button", { name: "Close the clip player" }).click();
      },
    };
  },
};
