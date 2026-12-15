import { verifyTemplate } from "./measure-region.mjs";

export const historyRegionId = "s03.dfz-z62-history.history";
export const historySelector = "[data-z62-history]";
export const darkSelectors = '[data-f="float"], [data-z70-dark-panel], [data-z72-panel]';

export const stateHook = {
  matches: region => region.id === historyRegionId && region.state === "s03.history" && !region.app?.unreachable,
  plan(region) {
    return {
      query: { float: "history" },
      label: "live seeded saved revision and checkpoint history",
      async verify({ page, viewport }) {
        await verifyTemplate({ page, viewport, selector: region.app.selector, template: "z62-history" });
        const root = page.locator(region.app.selector);
        if (await root.getAttribute("data-z62-history") !== "available" ||
            !await root.locator("[data-z62-revision]").count()) {
          throw Error("wrong seeded state: populated History unavailable or empty; inspect real seed response");
        }
        if (await page.locator(darkSelectors).count()) throw Error("History must be the only floating dialog");
      },
    };
  },
};
