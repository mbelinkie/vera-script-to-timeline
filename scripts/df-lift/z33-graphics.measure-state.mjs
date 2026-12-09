import { verifyTemplate } from "./measure-region.mjs";

const prefix = "s03.dfz-z33-graphic.";

// Viewer states are left to the shared real-session rule.
export const stateHook = {
  matches: region => region.id.startsWith(prefix) && region.app.selector.includes("[data-z33-card="),
  plan(region) {
    if (region.id !== prefix + "default") return null;
    return {
      query: {},
      label: "s03.default (seeded read-only graphic)",
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z33-graphic-default" }),
    };
  },
};
