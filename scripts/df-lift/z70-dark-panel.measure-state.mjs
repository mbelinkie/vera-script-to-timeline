import { verifyTemplate } from "./measure-region.mjs";

export const floatingRegionId = "s17.dfz-z70-floating-base.fields";
export const audioRegionId = "s17.dfz-z70-floating-base.audio-trim";
export const sideRegionId = "s17.dfz-z70-side-base.audio-role";

export const stateHook = {
  matches: region => region.id.startsWith("s17.dfz-z70-"),
  plan(region) {
    if (region.id === audioRegionId) return {
      query: { float: "music" },
      label: "live seeded music cue on the shared audio-trim shell (read-only)",
      async verify(args) {
        const selector = region.app.selector;
        const bodySelector = selector + ' > [data-z71-music-body]';
        await verifyTemplate({ ...args, selector, template: "z70-floating-shell" });
        await verifyTemplate({ ...args, selector: bodySelector, template: "z71-music-body" });
        const root = args.page.locator(selector);
        const cue = await root.getAttribute("data-z70-dark-panel");
        if (!cue || await args.page.locator(bodySelector).getAttribute("data-z71-music-body") !== cue) {
          throw Error("Z70 must bind the real saved cue and its own Z71 body");
        }
        if (await root.getAttribute("data-z70-shell-tone") !== "audio-trim") throw Error("Z70 must use the audio-trim shell");
        if (await args.page.locator('[data-f="float"]').count() !== 1 || await args.page.locator("[data-z72-panel]").count()) {
          throw Error("Z70 music must be the only floating panel");
        }
      },
    };
    if (region.id !== floatingRegionId) return null;
    return {
      query: { float: "lower-third" },
      label: "live seeded pinned lower-third fields on the shared shell (read-only)",
      async verify(args) {
        await verifyTemplate({ ...args, selector: region.app.selector, template: "z70-floating-shell" });
        await verifyTemplate({ ...args, selector: region.app.selector + ' > [data-df-family="z72-fields"]', template: "z72-fields-default" });
        const occurrenceId = await args.page.locator(region.app.selector).getAttribute("data-z72-panel");
        if (!occurrenceId) throw Error("Z70 must bind a real saved lower-third occurrence");
        if (await args.page.locator(region.app.selector).getAttribute("data-z70-shell-tone")) throw Error("Z72 must use the neutral fields shell");
        if (await args.page.locator("[data-z70-dark-panel]").count()) throw Error("Z72 must be the only floating panel");
      },
    };
  },
};
