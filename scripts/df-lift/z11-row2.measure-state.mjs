import { verifyTemplate } from "./measure-region.mjs";

const states = new Set(["default", "role-producer", "role-viewer", "stash", "comments"]);
export const stateHook = {
  matches: region => region.design.selector === "[data-topline2]"
    && /^\[data-df-lift="z11-row2-[a-z-]+"\]$/.test(region.app.selector),
  plan(region) {
    const state = region.state.startsWith("s03.") ? region.state.slice(4) : "";
    if (!states.has(state)) return null;
    return {
      query: { "z11-state": state },
      label: "seeded read-only row2 preview " + state,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z11-row2-" + state }),
    };
  },
};
