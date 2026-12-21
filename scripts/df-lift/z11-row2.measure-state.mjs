import { URL } from "node:url";
import { verifyTemplate } from "./measure-region.mjs";
import { VIEWPORTS } from "../visual-fidelity.mjs";

const prefix = "s03.dfz-z11-header-row2.";
const states = new Set(["default", "role-producer", "role-viewer", "stash", "comments"]);
// The dispatcher and state hook agree on the exact enrolled Viewer pair.
export function isZ11Viewer(region) {
  return region.id === prefix + "role-viewer" && region.state === "s03.role-viewer";
}
const root = "#next-z11-row2 > [data-topline2]";
const markers = { library: "[data-foot-btn]", stash: "[data-stash-btn]", comments: "[data-cmt-view-btn]" };

const panels = { library: "#next-side-panel > [data-fpanel]", stash: "#next-side-panel > [data-cmt-stash]", comments: "#next-side-panel[data-z45-comments-panel]" };

export const stateHook = {
  matches: region => region.id.startsWith(prefix),
  plan(region, { role } = {}) {
    if (!region.id.startsWith(prefix)) return null;
    const state = region.id.slice(prefix.length);
    const selector = state === "default" ? root : '[data-df-lift="z11-row2-' + state + '"]';
    if (!states.has(state) || region.state !== "s03." + state ||
        region.design?.selector !== "[data-topline2]" || region.app?.selector !== selector ||
        region.app?.state !== "next-project") return null;
    const panel = state === "stash" || state === "comments" ? state : "library";
    const roles = state === "role-viewer" ? ["viewer"] : state === "role-producer" ? ["producer"] : ["producer", "editor"];
    if (state === "role-viewer" && (!isZ11Viewer(region) || role !== "viewer")) return null;
    if (role !== undefined && !roles.includes(role)) return null;
    return {
      query: panel === "library" ? {} : { panel },
      label: state === "default" ? "live seeded Library landing (actual editing role)" : "live seeded row2 " + state,
      ...(panel !== "library" ? { setup: ({ page }) => page.locator(selector + " " + markers[panel]).hover() } : {}),
      async verify({ page, viewport }) {
        const receipt = await page.evaluate(async () => (await import("/next/app.js")).currentProject()?.headerContext ?? null);
        if (state === "role-viewer") {
          if (receipt?.mode !== "account") throw new Error("wrong seeded state: Z11 Viewer requires an account receipt");
          if (receipt.role !== "viewer") throw new Error("wrong seeded state: Z11 requires a real Viewer receipt");
        }
        const context = receipt;
        const actual = context?.role;
        const wrong = () => new Error("wrong seeded state: expected " + state + " with actual role and sidebar " + panel);
        if (!roles.includes(actual) || (role !== undefined && actual !== role) ||
            (state === "role-viewer" && context?.mode !== "account")) throw wrong();
        const expected = state === "default" && actual === "producer" ? "role-producer" : state;
        await verifyTemplate({ page, viewport, selector, template: "z11-row2-" + expected });
        const size = page.viewportSize();
        if (!VIEWPORTS[viewport] || size?.width !== VIEWPORTS[viewport].width || size?.height !== VIEWPORTS[viewport].height) throw wrong();
        const query = new URL(page.url()).searchParams.get("panel");
        if (query !== (panel === "library" ? null : panel)) throw wrong();
        if (await page.locator(panels[panel]).count() !== 1) throw wrong();
        const row = page.locator(selector);
        for (const [name, marker] of Object.entries(markers)) {
          const tab = row.locator(marker);
          if (await tab.count() !== 1 || await tab.getAttribute("aria-pressed") !== String(name === panel)) throw wrong();
        }
      },
    };
  },
};
