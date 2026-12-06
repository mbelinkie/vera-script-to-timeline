import { verifyTemplate } from "./measure-region.mjs";

export const stateHook = {
  matches: region => /^s03\.dfz-z30-oc-(wide|tight)\./u.test(region.id),
  plan(region) {
    const state = region.state;
    if (!["s03.default", "s03.role-viewer"].includes(state)) return null;
    const viewer = state === "s03.role-viewer";
    const framing = region.id.includes("-tight.") ? "tight" : "wide";
    return {
      query: viewer ? { "z30-state": "role-viewer" } : {},
      label: "saved full camera " + framing + (viewer ? " viewer" : ""),
      verify: args => verifyTemplate({ ...args, selector: region.app.selector,
        template: "z30-oc-" + (viewer ? "viewer-" : "") + framing }),
    };
  },
};
