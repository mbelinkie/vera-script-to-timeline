import { assertUnique } from "./measure-region.mjs";

export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z41-footage-"),
  plan(region) {
    if (!region.id.endsWith(".default")) return null;
    return {
      query: {},
      label: "authorized catalog footage in All (no labels or preview)",
      async verify({ page, viewport }) {
        await assertUnique(page, region.app.selector, "app");
        const card = page.locator(region.app.selector);
        if (await card.getAttribute("data-df-family") !== "z41-footage" ||
            await card.getAttribute("data-df-variant") !== viewport ||
            await card.getAttribute("data-z41-media") !== "unavailable") {
          throw new Error("wrong seeded state: authorized Z41 footage card or viewport");
        }
      },
    };
  },
};
