/* global document */
// DF-10 (#1138): Report a problem on the live seeded header. The measurement
// opens the mounted controller in the design's state: the same typed words
// (the user's input, never shipped), the same send outcome, the same network.
import { verifyTemplate } from "./measure-region.mjs";

// The design's typed example (tl1104.report-typing and later), typed by the measurement only.
export const DESIGN_TEXT = "The Build button stayed grey after I placed the last clip in row 12, so I couldn’t start a rough cut. I was trying to build a version for Mira to review before the 3 pm meeting.";
const panelPrefix = "s03.dfz-z10.report-panel.";
const tipId = "s03.dfz-z10.report-tip.default";
export const reportPanels = Object.freeze({
  empty: { open: true, text: "", phase: "idle", online: true },
  typing: { open: true, text: DESIGN_TEXT, phase: "idle", online: true },
  // No sending region: r3's own spinner turns, so the design never renders the same twice.
  sent: { open: true, text: DESIGN_TEXT, phase: "sent", online: true },
  failed: { open: true, text: DESIGN_TEXT, phase: "failed", online: true },
  offline: { open: true, text: DESIGN_TEXT, phase: "idle", online: false },
});

export function reportFixtureFor(region) {
  if (region.id === tipId) return region.state === "tl1104.report-tooltip" ? { fixture: "tip", template: "z10-report-tip" } : null;
  if (!region.id.startsWith(panelPrefix)) return null;
  const fixture = region.id.slice(panelPrefix.length);
  if (!Object.hasOwn(reportPanels, fixture) || region.state !== "tl1104.report-" + fixture) return null;
  return { fixture, template: "z10-report-" + fixture };
}

export async function showReport({ page, fixture }) {
  if (fixture !== "tip" && !Object.hasOwn(reportPanels, fixture)) throw new Error("unsupported report state: " + fixture);
  const patch = fixture === "tip" ? { open: false, tip: true } : { ...reportPanels[fixture], tip: false };
  return page.evaluate(async (patch) => {
    const { headerReport } = await import("/next/z10-header.js");
    const report = headerReport(document.getElementById("next-z10-header"));
    if (!report) throw Error("the live header has no Report a problem controller");
    report.show(patch);
    // Nothing keeps focus from the measurement's own steps.
    document.activeElement?.blur?.();
    return report.state();
  }, patch);
}

export async function hideReport({ page }) {
  return page.evaluate(async () => {
    const { headerReport } = await import("/next/z10-header.js");
    headerReport(document.getElementById("next-z10-header"))?.show({ open: false, tip: false, text: "", phase: "idle" });
  });
}

export const stateHook = {
  matches: region => reportFixtureFor(region) !== null,
  plan(region) {
    const entry = reportFixtureFor(region);
    if (!entry) return null;
    return {
      query: {},
      label: "live seeded header, Report a problem " + entry.fixture,
      setup: args => showReport({ ...args, fixture: entry.fixture }),
      restore: hideReport,
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: entry.template }),
    };
  },
};
