/* global document */
import { verifyTemplate } from "./measure-region.mjs";

const prefix = "s03.dfz-z10.header-row1.";
const bySuffix = Object.freeze({
  default: "authoring-editor",
  "role-producer": "authoring-producer",
  "role-viewer": "authoring-viewer",
  "sync-offline": "signin-unavailable-in-app",
  "sync-hold": "signin-reconnect-checking",
  "presence-jonah": "authoring-producer",
  "long-title": "authoring-long-name",
  "made-viewer": "other-demoted",
  "role-researcher": "authoring-researcher",
  "long-sync-failed": "authoring-long-name",
  "researcher-long-sync": "authoring-researcher",
  "authoring-gated": "authoring-not-available",
});
export const headerFixtureKeys = Object.freeze(Object.keys(bySuffix));
export function headerFixtureFor(region) {
  if (!region.id.startsWith(prefix)) return null;
  const fixture = region.id.slice(prefix.length);
  if (!Object.hasOwn(bySuffix, fixture)) return null;
  const template = bySuffix[fixture];
  const state = { "long-sync-failed": "authoring-long-sync-failed",
    "researcher-long-sync": "authoring-researcher-long-sync" }[fixture] ?? template;
  if (region.state !== "tl1104." + state) return null;
  return { fixture, template, live: fixture === "role-producer" };
}

// Test-only synthetic presentation, derived from the authorized saved receipt.
export async function setupHeader({ page, viewport, state }) {
  if (!Object.hasOwn(bySuffix, state)) throw new Error("unsupported header state: " + state);
  const template = bySuffix[state];
  return page.evaluate(async ({ viewport, state, template }) => {
    const { currentProject } = await import("/next/app.js");
    const { headerModel, headerLabels } = await import("/next/z10-header-model.js");
    const { headerTemplate, renderHeader, headerReport, headerGear, headerRowTips, headerAccount, headerView, headerSaveStatus } = await import("/next/z10-header.js");
    const { loadStateStyles } = await import("/next/region-runtime.js");
    const host = document.getElementById("next-z10-header");
    const actual = headerModel(currentProject());
    const base = { ...actual, canSignOut: false, role: "editor", memberCount: null, saveStatus: "Saved" };
    const cases = {
      default: base,
      "role-producer": actual,
      "role-viewer": { ...base, role: "viewer", saveStatus: "" },
      "sync-offline": { ...base, saveStatus: "Offline · changes kept here" },
      "sync-hold": { ...base, saveStatus: "Checking before saving" },
      "presence-jonah": { ...base, role: "producer", presence: { label: "Synthetic participant activity", initials: "SP" } },
      "long-title": { ...base, title: base.title.repeat(8) },
      "made-viewer": { ...base, role: "viewer", saveStatus: "" },
      "role-researcher": { ...base, role: "researcher", saveStatus: "" },
      "long-sync-failed": { ...base, title: base.title.repeat(8), saveStatus: "Sync failed",
        presence: { label: "Synthetic participant activity", initials: "SP" } },
      "researcher-long-sync": { ...base, title: base.title.repeat(8), role: "researcher", saveStatus: "Sync failed" },
      "authoring-gated": { ...base, authoringUnavailable: true, saveStatus: "" },
    };
    const model = cases[state];
    // Producer is measured from the actual live mount. Other variants use
    // the production renderer with synthetic presentation inputs only.
    if (state === "role-producer") {
      if (actual.role !== "producer") throw Error("live producer fixture requires a producer receipt");
    } else {
      const lifted = headerTemplate(template);
      if (lifted.styleFiles) await loadStateStyles(document, lifted);
      headerSaveStatus(host)?.detach();
      headerRowTips(host)?.detach();
      headerGear(host)?.detach();
      headerReport(host)?.detach();
      headerAccount(host)?.detach();
      headerView(host)?.detach();
      const row = renderHeader(document, viewport, model, template);
      host.replaceChildren(row);
      headerRowTips(host)?.attach(row, viewport);
      // Report a problem stays live on the synthetic row.
      headerReport(host)?.attach(host.querySelector('[data-popwrap="report"]'), viewport);
    }
    return { title: model.title, ...headerLabels(model), account: model.account,
      accountInitials: model.accountInitials, presence: model.presence, saveStatus: model.saveStatus,
      authoringUnavailable: model.authoringUnavailable === true, template };
  }, { viewport, state, template });
}

export async function restoreHeader({ page, viewport }) {
  return page.evaluate(async (viewport) => {
    const { currentProject } = await import("/next/app.js");
    const { headerModel } = await import("/next/z10-header-model.js");
    const { renderHeader, headerReport, headerGear, headerRowTips, headerAccount, headerView, headerSaveStatus } = await import("/next/z10-header.js");
    const host = document.getElementById("next-z10-header");
    headerSaveStatus(host)?.detach();
    headerRowTips(host)?.detach();
    headerGear(host)?.detach();
    headerReport(host)?.detach();
    headerAccount(host)?.detach();
    headerView(host)?.detach();
    const row = renderHeader(document, viewport, headerModel(currentProject()));
    host.replaceChildren(row);
    headerSaveStatus(host)?.attach(row, viewport);
    headerReport(host)?.attach(host.querySelector('[data-popwrap="report"]'), viewport);
    headerAccount(host)?.attach(host.querySelector('[data-popwrap="acct"]'), viewport);
    headerView(host)?.attach(host.querySelector('[data-popwrap="vs"]'), viewport);
    headerGear(host)?.attach(host.querySelector('[data-popwrap="settings"]'));
    headerRowTips(host)?.attach(row, viewport);
  }, viewport);
}

export const stateHook = {
  matches: region => region.design.selector === "[data-topline1]"
    && region.app.selector === "#next-z10-header [data-topline1]",
  plan(region) {
    const entry = headerFixtureFor(region);
    if (!entry) return null;
    return {
      query: {},
      label: entry.live ? "live seeded producer" : "synthetic state on saved seed",
      setup: args => setupHeader({ ...args, state: entry.fixture }),
      restore: restoreHeader,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z10-header-" + entry.template }),
    };
  },
};
