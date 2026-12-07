/* global document */
import { verifyTemplate } from "./measure-region.mjs";

const states = new Set(["default", "role-producer", "role-viewer", "sync-offline",
  "sync-hold", "presence-jonah", "long-title", "made-viewer"]);

// Test-only synthetic presentation, derived from the authorized saved receipt.
export async function setupHeader({ page, viewport, state }) {
  if (!states.has(state)) throw new Error("unsupported header state: " + state);
  return page.evaluate(async ({ viewport, state }) => {
    const { currentProject } = await import("/next/app.js");
    const { headerModel, headerLabels } = await import("/next/z10-header-model.js");
    const { headerTemplate, renderHeader } = await import("/next/z10-header.js");
    const { loadStateStyles } = await import("/next/region-runtime.js");
    const host = document.getElementById("next-z10-header");
    const actual = headerModel(currentProject());
    const base = { ...actual, role: "editor", memberCount: null };
    const cases = {
      default: base,
      "role-producer": actual,
      "role-viewer": { ...base, role: "viewer", saveStatus: "" },
      "sync-offline": { ...base, saveStatus: "Offline" },
      "sync-hold": base,
      "presence-jonah": { ...base, presence: { label: "Synthetic participant activity", initials: "SP" } },
      "long-title": { ...base, title: base.title.repeat(8) },
      "made-viewer": { ...base, role: "viewer", saveStatus: "" },
    };
    const model = cases[state];
    // Producer is measured from the actual live mount. Other
    // variants use the production renderer with synthetic inputs.
    if (state !== "role-producer") {
      // Only the live state's delta is loaded by the page; load the synthetic one before rendering it.
      await loadStateStyles(document, headerTemplate(state));
      host.replaceChildren(renderHeader(document, viewport, model, state));
    }
    return { title: model.title, role: headerLabels(model, viewport).role,
      presence: model.presence?.label ?? null, saveStatus: model.saveStatus };
  }, { viewport, state });
}

export async function restoreHeader({ page, viewport }) {
  return page.evaluate(async (viewport) => {
    const { currentProject } = await import("/next/app.js");
    const { headerModel } = await import("/next/z10-header-model.js");
    const { renderHeader } = await import("/next/z10-header.js");
    document.getElementById("next-z10-header").replaceChildren(
      renderHeader(document, viewport, headerModel(currentProject())));
  }, viewport);
}

export const stateHook = {
  matches: region => region.design.selector === "[data-topline1]"
    && region.app.selector === "#next-z10-header [data-topline1]",
  plan(region) {
    // Since 2026-12-07 the Z10 regions measure against TL1104 r2 states; the
    // draft's fixtures are still keyed by the r36 variant, which the region id keeps.
    const prefix = "s03.dfz-z10.header-row1.";
    const state = region.state.startsWith("tl1104.") && region.id.startsWith(prefix) ? region.id.slice(prefix.length)
      : region.state.startsWith("s03.") ? region.state.slice(4) : "";
    if (!states.has(state)) return null;
    return {
      query: {},
      label: state === "role-producer" ? "live seeded producer" : "synthetic state on saved seed",
      setup: args => setupHeader({ ...args, state }),
      restore: restoreHeader,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z10-header-" + state }),
    };
  },
};
