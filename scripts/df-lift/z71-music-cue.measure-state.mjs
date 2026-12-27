import { verifyTemplate } from "./measure-region.mjs";

const prefix = "s17.dfz-z71-music-body.";
export const stateHook = {
  matches: region => region.id.startsWith(prefix),
  plan(region) {
    if (region.id !== prefix + "range-to-end") return null;
    return {
      query: { float: "music" },
      label: "live saved music cue range (read-only)",
      async verify(args) {
        await verifyTemplate({ ...args, selector: "[data-z70-dark-panel]", template: "z70-floating-shell" });
        await verifyTemplate({ ...args, selector: region.app.selector, template: "z71-music-body" });
        const root = args.page.locator("[data-z70-dark-panel]");
        if (await root.count() !== 1 || !await root.getAttribute("data-z70-dark-panel")) {
          throw Error("Z71 must use the single saved music panel");
        }
        if (await args.page.locator('[data-f="float"]').count() !== 1) throw Error("Duplicate floating panel");
      },
    };
  },
};
