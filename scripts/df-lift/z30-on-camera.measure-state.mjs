import { verifyTemplate } from "./measure-region.mjs";

// Wide cards are below the fold; the shared measure tool scrolls them into view.
// Wide replays its own controls, whereas Tight names the book state. Share
// this exact tuple rule with the account enrollment so neither path can drift.
export function viewerFraming(region) {
  if (region.id === "s03.dfz-z30-oc-wide.role-viewer" && region.state === undefined) return "wide";
  if (region.id === "s03.dfz-z30-oc-tight.role-viewer" && region.state === "s03.role-viewer") return "tight";
  return null;
}
export const stateHook = {
  matches: region => /^s03\.dfz-z30-oc-(wide|tight)\./u.test(region.id),
  plan(region, { role } = {}) {
    if (!region.id.endsWith(".default")) {
      const framing = viewerFraming(region);
      if (!framing || role !== "viewer") return null;
      return {
        query: {},
        label: "saved full camera Viewer " + framing,
        async verify(args) {
          // The separately enrolled probe is not proof of the capture page's role.
          const receipt = await args.page.evaluate(async () =>
            (await import("/next/app.js")).currentProject()?.headerContext ?? null);
          if (receipt?.mode !== "account") throw new Error("Z30 Viewer requires an account receipt");
          if (receipt.role !== "viewer") throw new Error("Z30 requires a real Viewer receipt");
          await verifyTemplate({ ...args, selector: region.app.selector, template: "z30-oc-viewer-" + framing });
        },
      };
    }
    const framing = region.id.includes("-tight.") ? "tight" : "wide";
    return {
      query: {},
      label: "saved full camera " + framing,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z30-oc-" + framing }),
    };
  },
};
