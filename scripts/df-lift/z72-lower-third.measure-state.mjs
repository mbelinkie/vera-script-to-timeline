import { verifyTemplate } from "./measure-region.mjs";

// Only the unique saved Harbor Lights overlay with its revision-matched
// host metadata is a live fixture. Missing/unavailable are design-only states.
export const stateHook = {
  matches: region => region.id.startsWith("s17.dfz-z72-"),
  plan(region) {
    if (region.id !== "s17.dfz-z72-fields") return null;
    return {
      query: {},
      label: "live seeded pinned lower-third fields",
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z72-fields-default" }),
    };
  },
};
