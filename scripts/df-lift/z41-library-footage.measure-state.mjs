import { assertUnique } from "./measure-region.mjs";

// All and Footage show the same cards; the region's own app setup clicks the
// Footage kind (as the state book does) and focuses the card's thumbnail.
export const stateHook = {
  matches: region => region.id.startsWith("s03.dfz-z41-"),
  plan(region) {
    if (!/\.(default|library-footage)$/u.test(region.id)) return null;
    return {
      query: {},
      label: "authorized catalog footage card (no picture or preview)",
      async verify({ page, viewport }) {
        await assertUnique(page, region.app.selector, "app");
        // A footer or transcript region is a part of one card.
        const card = page.locator(region.app.selector.split(" > ")[0]);
        if (await card.getAttribute("data-df-family") !== "z41-footage" ||
            await card.getAttribute("data-df-variant") !== viewport ||
            await card.getAttribute("data-z41-media") !== "unavailable") {
          throw new Error("wrong seeded state: authorized Z41 footage card or viewport");
        }
      },
    };
  },
};
