import { verifyTemplate } from "./measure-region.mjs";

const states = new Set(["default", "role-producer", "role-viewer", "stash", "comments"]);
// The book reaches Stash and Comments by clicking their tab, so the design's
// pointer rests on it (r36's style-hover). The app is reached the same way.
const clicked = { stash: "[data-stash-btn]", comments: "[data-cmt-view-btn]" };
export const stateHook = {
  matches: region => region.design.selector === "[data-topline2]"
    && /^\[data-df-lift="z11-row2-[a-z-]+"\]$/.test(region.app.selector),
  plan(region) {
    const state = region.state.startsWith("s03.") ? region.state.slice(4) : "";
    if (!states.has(state)) return null;
    return {
      query: { "z11-state": state },
      label: "seeded row2 " + state,
      ...(clicked[state] ? { setup: ({ page }) => page.locator(region.app.selector + " " + clicked[state]).hover() } : {}),
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z11-row2-" + state }),
    };
  },
};
