// The real enrolled Producer's default card; no writes or fabricated role receipts.
const id = "tl1106.image-background.default";
const selector = '#highlight-appearance-dialog [data-sub="bg"]';
export const stateHook = {
  matches: region => region.id === id && region.state === id &&
    region.authority === "tl1106-settings-r7" && region.reference?.design === "tl1106-settings-r7" &&
    region.reference?.entry === "default" && region.design?.selector === '[data-sub="bg"]' &&
    region.app?.state === "next-project" && region.app?.selector === selector,
  plan(region) {
    if (!this.matches(region)) return null;
    return {
      query: {}, label: "live enrolled Producer, verified default background",
      async setup({ page }) {
        await page.locator('[data-gear]').click();
        const card = page.locator(selector);
        await card.locator('input[type="radio"][value="black"]:checked:enabled').waitFor({ state: "visible" });
        if (await card.getAttribute("data-phase") !== "ready" ||
            await card.locator('[data-ps-reset="bg"]').isVisible() ||
            !await card.getByLabel("Solid background color").isDisabled()) {
          throw Error("not the verified default Producer background state");
        }
      },
    };
  },
};
