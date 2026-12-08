import { verifyTemplate } from "./measure-region.mjs";

// Only the unique saved Harbor Lights overlay with its revision-matched
// host metadata is a live fixture. Missing/unavailable are design-only states.
export const stateHook = {
  matches: region => region.id.startsWith("s17.dfz-z72-"),
  plan(region) {
    if (region.id !== "s17.dfz-z72-fields") return null;
    return {
      query: { float: "lower-third" },
      label: "live seeded pinned lower-third fields",
      async verify(args) {
        await verifyTemplate({ ...args, selector: region.app.selector, template: "z70-floating-shell" });
        await verifyTemplate({ ...args, selector: region.app.selector + ' > [data-df-family="z72-fields"]', template: "z72-fields-default" });
        if (await args.page.locator("[data-z70-dark-panel]").count()) throw Error("Z72 must be the only floating panel");
      },
    };
  },
};
