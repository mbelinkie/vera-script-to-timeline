import { verifyTemplate } from "./measure-region.mjs";

// Wide cards are below the fold; the shared measure tool scrolls them into view.
// Viewer states are left to the shared real-session rule.
export const stateHook = {
  matches: region => /^s03\.dfz-z30-oc-(wide|tight)\./u.test(region.id),
  plan(region) {
    if (!region.id.endsWith(".default")) return null;
    const framing = region.id.includes("-tight.") ? "tight" : "wide";
    return {
      query: {},
      label: "saved full camera " + framing,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z30-oc-" + framing }),
    };
  },
};
