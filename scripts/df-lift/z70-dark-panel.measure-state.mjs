import { verifyTemplate } from "./measure-region.mjs";

export const floatingRegionId = "s17.dfz-z70-floating-base.fields";

export const stateHook = {
  matches: region => region.id.startsWith("s17.dfz-z70-"),
  plan(region) {
    if (region.id !== floatingRegionId) return null;
    return {
      query: { float: "lower-third" },
      label: "live seeded pinned lower-third fields on the shared shell (read-only)",
      async verify(args) {
        await verifyTemplate({ ...args, selector: region.app.selector, template: "z70-floating-shell" });
        await verifyTemplate({ ...args, selector: region.app.selector + ' > [data-df-family="z72-fields"]', template: "z72-fields-default" });
        const occurrenceId = await args.page.locator(region.app.selector).getAttribute("data-z72-panel");
        if (!occurrenceId) throw Error("Z70 must bind a real saved lower-third occurrence");
        if (await args.page.locator("[data-z70-dark-panel]").count()) throw Error("Z72 must be the only floating panel");
      },
    };
  },
};
