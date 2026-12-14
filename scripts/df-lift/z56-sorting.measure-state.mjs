import { assertUnique } from "./measure-region.mjs";

// DF-56 (#1163): the Sorting list is an address (Sort rows sets it), so the
// seeded project reaches it directly.
const prefix = "s03.dfz-z56-";
export const stateHook = {
  matches: region => region.id.startsWith(prefix),
  plan(region) {
    if (region.state !== "s03.sorting") return null;
    return {
      query: { "z56-state": "sorting" },
      label: "seeded Sorting list",
      async verify({ page }) {
        const state = await page.locator("#next-sort-body").getAttribute("data-z56-state");
        if (state !== "sorting") throw new Error("wrong seeded state: " + state + " for " + region.id);
        await assertUnique(page, region.app.selector, "app");
      },
    };
  },
};
