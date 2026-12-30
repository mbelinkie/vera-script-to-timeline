import { verifyTemplate } from "./measure-region.mjs";

// Measured only from the separate seeded Viewer account (measure-seed.mjs).
export const stateHook = {
  matches: region => region.id === "s03.dfz-z60-read-only-note.role-viewer",
  plan(region, { role } = {}) {
    if (role !== "viewer" || region.state !== "s03.role-viewer") return null;
    return {
      query: {},
      label: "live seeded viewer account",
      verify: ({ page, viewport }) => verifyTemplate({ page, viewport, selector: region.app.selector, template: "z60-read-only-note" }),
    };
  },
};
