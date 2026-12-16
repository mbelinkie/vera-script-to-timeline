import { isViewerState, verifyTemplate } from "./measure-region.mjs";

const states = new Set(["default", "role-producer", "stash", "comments"]);
// The gate and state hook must agree on the exact enrolled Viewer pair.
export function isZ11Viewer(region) {
  return region.id === "s03.dfz-z11-header-row2.role-viewer" && region.state === "s03.role-viewer";
}
// The book reaches Stash and Comments by clicking their tab, so the design's
// pointer rests on it (r36's style-hover). The app is reached the same way.
const clicked = { stash: "[data-stash-btn]", comments: "[data-cmt-view-btn]" };
export const stateHook = {
  matches: region => region.design.selector === "[data-topline2]"
    && /^\[data-df-lift="z11-row2-[a-z-]+"\]$/.test(region.app.selector),
  plan(region, { role } = {}) {
    const state = region.state?.startsWith("s03.") ? region.state.slice(4) : "";
    if (state === "role-viewer" || isViewerState(region)) {
      if (!isZ11Viewer(region) || role !== "viewer") return null;
      return {
        query: {},
        label: "saved header row2 Viewer",
        async verify(args) {
          // Verify the capture page itself, not just the enrolled session probe.
          const receipt = await args.page.evaluate(async () =>
            (await import("/next/app.js")).currentProject()?.headerContext ?? null);
          if (receipt?.mode !== "account") throw new Error("Z11 Viewer requires an account receipt");
          if (receipt.role !== "viewer") throw new Error("Z11 requires a real Viewer receipt");
          await verifyTemplate({ ...args, selector: region.app.selector, template: "z11-row2-role-viewer" });
        },
      };
    }
    if (!states.has(state)) return null;
    return {
      query: { "z11-state": state },
      label: "seeded row2 " + state,
      ...(clicked[state] ? { setup: ({ page }) => page.locator(region.app.selector + " " + clicked[state]).hover() } : {}),
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z11-row2-" + state }),
    };
  },
};
