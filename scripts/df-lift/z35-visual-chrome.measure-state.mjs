import { verifyTemplate } from "./measure-region.mjs";

export const z35RegionPrefix = "s03.dfz-z35-";

// Only the live default is reachable: viewer states follow the shared
// real-session rule, and add-visual has no seeded way to reach it.
export const stateHook = {
  matches: region => region.id.startsWith(z35RegionPrefix),
  plan(region) {
    const kind = region.id.slice(z35RegionPrefix.length).split(".")[0];
    if (!["return", "addzone"].includes(kind) || region.state !== "s03.default") return null;
    return {
      query: {},
      label: "live seeded default",
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z35-" + kind + "-default" }),
    };
  },
};
