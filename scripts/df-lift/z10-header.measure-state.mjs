/* global document, getComputedStyle */
import { URL } from "node:url";
import { verifyTemplate } from "./measure-region.mjs";
import { stateHook as row2StateHook } from "./z11-row2.measure-state.mjs";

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
// Exact basic role states must be captured from genuine account membership, never a synthetic role override.
const accountRoles = Object.freeze({ default: "editor", "role-viewer": "viewer", "role-researcher": "researcher" });
// DF-65's production-root S03 default is a named Editor state, even for
// regions outside the header. Keep this enrollment exact; existing region
// locks and compatibility fixtures retain their original role contracts.
const productionDefaults = Object.freeze({
  "s03.app-window": ["s03-r36", "[data-frame]", "#next-frame"],
  "s03.header-row2.default": ["s03-r36", "[data-topline2]", "#next-z11-row2 > [data-topline2]"],
  "s03.script-page.default": ["s03-r29", "[data-scroller]", "#next-page-scroller"],
});
function productionDefault(region) {
  if (!Object.hasOwn(productionDefaults, region?.id)) return false;
  const [authority, design, selector] = productionDefaults[region.id];
  return region.state === "s03.default" && region.authority === authority &&
    region.reference?.design === "s03-r36" && region.reference?.entry === "default" &&
    region.design?.selector === design && region.app?.state === "next-project" &&
    region.app?.entryPath === "/" && region.app?.selector === selector;
}
export function headerRoleAccount(region) {
  if (productionDefault(region)) return "editor";
  const entry = headerFixtureFor(region);
  if (!entry || !Object.hasOwn(accountRoles, entry.fixture) ||
      region.authority !== "tl1104-shell-r3" || region.reference?.design !== "tl1104-shell-r3" ||
      region.reference?.entry !== "default" || region.design?.selector !== "[data-topline1]" ||
      region.app?.state !== "next-project" || region.app?.selector !== "#next-z10-header [data-topline1]") return null;
  return accountRoles[entry.fixture];
}
export const headerFixtureKeys = Object.freeze(Object.keys(bySuffix));
export function headerFixtureFor(region) {
  // Research #848: the same live Producer row, against the design that has the logo.
  if (region?.id === "s03.header-row1.logo-848") {
    return region.state === "tl1104-848.authoring-producer"
      ? { fixture: "role-producer", template: "authoring-producer", live: true } : null;
  }
  // The DF-65 production-root overview is the same exact Editor fixture,
  // not a synthetic role override or a distinct presentation state.
  const productionOverview = region?.id === "s03.header-row1.default" && region.app?.entryPath === "/";
  if (!productionOverview && !region?.id?.startsWith(prefix)) return null;
  const fixture = productionOverview ? "default" : region.id.slice(prefix.length);
  if (!Object.hasOwn(bySuffix, fixture)) return null;
  const template = bySuffix[fixture];
  const state = { "long-sync-failed": "authoring-long-sync-failed",
    "researcher-long-sync": "authoring-researcher-long-sync" }[fixture] ?? template;
  if (region.state !== "tl1104." + state) return null;
  return { fixture, template, live: fixture === "role-producer" };
}

// DF-61 owns only these status subtrees, not the existing row fixtures.
const syncPrefix = "s03.dfz-z10.save-status.";
const syncSelector = "[data-topstatus] > :has(> [data-sync])";
const syncCases = Object.freeze({
  saved: { design: "tl1104-shell-r3", state: "tl1104.authoring-producer", selector: syncSelector, label: "Saved", save: "saved" },
  held: { design: "s03-r36", state: "s03.sync-hold", selector: "span:has(> [data-r32sync])", label: "Saving…", save: "saving" },
  failed: { design: "tl1104-shell-r3", state: "tl1104.authoring-sync-failed", selector: syncSelector, label: "Sync failed", save: "failed" },
  retry: { design: "tl1104-shell-r3", state: "tl1104.authoring-sync-failed", selector: "[data-sync-retry]", label: "Sync failed", save: "failed" },
});
export const syncFixtureIds = Object.freeze(Object.keys(syncCases).map(key => syncPrefix + key));
export function syncFixtureFor(region) {
  if (!region?.id.startsWith(syncPrefix)) return null;
  const key = region.id.slice(syncPrefix.length);
  if (!Object.hasOwn(syncCases, key)) return null;
  const entry = syncCases[key];
  if (region.state !== entry.state || region.authority !== entry.design ||
      region.reference?.design !== entry.design || region.reference?.entry !== "default" ||
      region.design?.selector !== entry.selector || region.app?.state !== "next-project" ||
      region.app?.selector !== "#next-z10-header " + (key === "retry" ? entry.selector : syncSelector)) return null;
  return { key, ...entry };
}

// Exercise the production projection without granting write authority or
// modifying the enrolled project's saved head. The retry image is inert.
async function projectSyntheticSave({ page, viewport, save, retry }) {
  await page.evaluate(async ({ viewport, save, retry }) => {
    const { createSaveStatus } = await import("/next/z10-save-status.js");
    const host = document.getElementById("next-z10-header");
    const row = host.querySelector("[data-topline1]");
    const controller = createSaveStatus({
      state: () => ({ save, writable: false }),
      subscribe: () => () => {},
    }, "");
    controller.attach(row, viewport);
    controller.dispose();
    if (retry) {
      const template = await import("/next/z10-sync-retry.generated.js");
      const button = template.instantiate(document, viewport, {
        "0:data-sync-retry": "1", "0.0:text": "Try again",
      });
      button.setAttribute("aria-disabled", "true");
      row.querySelector("[data-topstatus]").insertBefore(button,
        row.querySelector("[data-pres]") ?? row.querySelector("[data-chip-pad]"));
    }
  }, { viewport, save, retry });
}

export async function setupSyncFixture({ page, viewport, entry }) {
  if (entry.key === "saved") return setupHeader({ page, viewport, state: "role-producer" });
  await setupHeader({ page, viewport, state: "default" });
  await projectSyntheticSave({ page, viewport, save: entry.save, retry: entry.key === "retry" });
}

export async function verifySyncFixture({ page, viewport, entry }) {
  const header = page.locator("#next-z10-header [data-topline1]");
  if (await header.count() !== 1 || await header.getAttribute("data-df-variant") !== viewport ||
      await header.getAttribute("data-df-lift") !== "z10-header-authoring-" + (entry.key === "saved" ? "producer" : "editor") ||
      await header.locator("[data-sync]").textContent() !== entry.label ||
      await header.locator("[data-sync-retry]").count() !== (entry.key === "retry" ? 1 : 0)) {
    throw Error("wrong seeded state for scoped save status: " + entry.key);
  }
  if (await header.locator(syncSelector).getAttribute("data-save-tone") !== entry.save) {
    throw Error("wrong seeded state: status tone does not match " + entry.save);
  }
  if (entry.key === "saved" && !await page.evaluate(async () =>
    (await import("/next/app.js")).currentEdits()?.save === "saved")) {
    throw Error("wrong seeded state: saved fixture requires an acknowledged writer");
  }
  if (entry.key === "retry" && await header.locator("[data-sync-retry]").getAttribute("aria-disabled") !== "true") {
    throw Error("wrong seeded state: synthetic retry must be inert");
  }
}

// Test-only synthetic presentation, derived from the authorized saved receipt.
export async function setupHeader({ page, viewport, state }) {
  if (!Object.hasOwn(bySuffix, state)) throw new Error("unsupported header state: " + state);
  const template = bySuffix[state];
  const expected = await page.evaluate(async ({ viewport, state, template }) => {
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
  if (state === "long-sync-failed" || state === "researcher-long-sync") {
    await projectSyntheticSave({ page, viewport, save: "failed", retry: state === "long-sync-failed" });
  }
  return expected;
}

export async function verifyLongSyncFailed({ page, viewport, selector }) {
  await verifyTemplate({ page, viewport, selector, template: "z10-header-authoring-long-name" });
  const capture = await page.locator(selector).evaluate(row => {
    const status = row.querySelector("[data-sync]");
    const wrap = status?.parentElement;
    const dot = wrap?.querySelector(':scope > [aria-hidden="true"]');
    const retries = row.querySelectorAll("[data-sync-retry]");
    const retry = retries[0];
    const box = retry?.getBoundingClientRect();
    return {
      label: status?.textContent,
      tone: wrap?.getAttribute("data-save-tone"),
      color: dot && getComputedStyle(dot).backgroundColor,
      retryCount: retries.length,
      retryLabel: retry?.textContent,
      retryDisabled: retry?.getAttribute("aria-disabled"),
      retryVisible: Boolean(box?.width && box?.height && getComputedStyle(retry).visibility === "visible"),
      retryOrder: Boolean(retry && wrap?.nextElementSibling === retry &&
        retry.nextElementSibling === row.querySelector("[data-pres]")),
    };
  });
  if (capture.label !== "Sync failed" || capture.tone !== "failed" || capture.color !== "rgb(224, 122, 122)" ||
      capture.retryCount !== 1 || capture.retryLabel !== "Try again" || capture.retryDisabled !== "true" ||
      !capture.retryVisible || !capture.retryOrder) {
    throw Error("wrong seeded state for long-sync-failed: " + JSON.stringify(capture));
  }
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
  matches: region => Object.hasOwn(productionDefaults, region.id) || (region.design.selector === "[data-topline1]"
    && region.app.selector === "#next-z10-header [data-topline1]") || region.id.startsWith(syncPrefix),
  plan(region, { role } = {}) {
    if (Object.hasOwn(productionDefaults, region.id)) {
      if (!productionDefault(region) || role !== "editor") return null;
      // Reuse the live Z11 Editor/Library landing verifier, without changing
      // that existing fixture or selecting its compatibility entry.
      const landing = row2StateHook.plan({
        id: "s03.dfz-z11-header-row2.default", state: "s03.default",
        design: { selector: "[data-topline2]" },
        app: { state: "next-project", selector: "#next-z11-row2 > [data-topline2]" },
      }, { role });
      return {
        query: {},
        label: "live seeded editor account",
        async verify({ page, viewport }) {
          const context = await page.evaluate(async () => (await import("/next/app.js")).currentProject()?.headerContext);
          if (context?.mode !== "account" || context.role !== "editor" ||
              new URL(page.url()).pathname !== "/") throw Error("wrong seeded state: production-root Editor account required");
          await verifyTemplate({ page, viewport, selector: "#next-z10-header [data-topline1]", template: "z10-header-authoring-editor" });
          await landing.verify({ page, viewport });
        },
      };
    }
    const sync = syncFixtureFor(region);
    if (sync) return {
      query: {},
      label: sync.key === "saved" ? "live acknowledged writer" : "synthetic scoped save presentation",
      setup: args => setupSyncFixture({ ...args, entry: sync }),
      restore: restoreHeader,
      verify: args => verifySyncFixture({ ...args, entry: sync }),
    };
    const entry = headerFixtureFor(region);
    if (!entry || entry.fixture === "made-viewer") return null;
    if (Object.hasOwn(accountRoles, entry.fixture)) {
      const accountRole = headerRoleAccount(region);
      if (!accountRole || role !== accountRole) return null;
      return {
        query: {},
        label: "live seeded " + accountRole + " account",
        async verify({ page, viewport }) {
          const context = await page.evaluate(async () => (await import("/next/app.js")).currentProject()?.headerContext);
          if (context?.mode !== "account" || context.role !== accountRole) throw Error("wrong seeded state: actual " + accountRole + " account required");
          await verifyTemplate({ page, viewport, selector: region.app.selector, template: "z10-header-" + entry.template });
        },
      };
    }
    return {
      query: {},
      label: entry.live ? "live seeded producer" : "synthetic state on saved seed",
      setup: args => setupHeader({ ...args, state: entry.fixture }),
      restore: restoreHeader,
      verify: args => entry.fixture === "long-sync-failed"
        ? verifyLongSyncFailed({ ...args, selector: region.app.selector })
        : verifyTemplate({ ...args, selector: region.app.selector, template: "z10-header-" + entry.template }),
    };
  },
};
