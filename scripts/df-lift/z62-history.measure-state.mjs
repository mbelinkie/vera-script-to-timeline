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
        if (await root.locator("[data-r32cp]").count() !== 2 ||
            await root.locator('[data-z62-approved="true"]').count() !== 1 ||
            await root.locator('[data-z62-approved="false"]').count() !== 1) {
          throw Error("wrong seeded state: expected two real checkpoint cards with one approval");
        }
        if (await page.locator(darkSelectors).count()) throw Error("History must be the only floating dialog");
        if (await root.locator("[data-r32cp-form]").count() !== 1 ||
            await root.locator("[data-z62-comparison], [data-z62-restore-confirmation]").count()) {
          throw Error("wrong seeded state: expected the initial History dialog, not a transient operation");
        }
      },
    };
  },
};
