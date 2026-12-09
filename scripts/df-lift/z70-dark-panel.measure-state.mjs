import { verifyTemplate } from "./measure-region.mjs";

export const floatingRegionId = "s17.dfz-z70-floating-base.fields";

export const stateHook = {
  matches: region => region.id.startsWith("s17.dfz-z70-"),
  plan(region) {
    if (region.id !== floatingRegionId) return null;
    return {
      query: { float: "music" },
      label: "live saved music base preview (read-only; not S17 fields feature)",
      async verify(args) {
        await verifyTemplate({ ...args, selector: region.app.selector, template: "z70-floating-shell" });
        const cueId = await args.page.locator(region.app.selector).getAttribute("data-z70-dark-panel");
        if (!cueId) throw Error("Z70 must bind a real saved music cue");
      },
    };
  },
};
