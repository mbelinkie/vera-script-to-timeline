import assert from "node:assert/strict";
import { assertUnique } from "./measure-region.mjs";

const states = new Set(["f19.flag", "f19.compare", "f19.revoked", "f19.not-confirmed", "f19.fails"]);
export const isF19Capture = region => states.has(region.state) && region.id === "f19.z36-" + region.state.slice(4);
const flag = '[data-z36-control="flag"]';
const dialog = "[data-z36-dialog]";

export const stateHook = {
  matches: isF19Capture,
  plan(region) {
    if (!isF19Capture(region)) return null;
    const compare = region.state !== "f19.flag";
    // The design's three simulator modes change the result of a choice,
    // not the opened dialog. Capture the real pre-choice dialog in each;
    // the disposable browser behavior suite separately exercises the writes
    // and the denial/failed-preparation paths.
    return {
      seedVariant: "f19", query: {},
      label: "isolated F19 real-host " + region.state + (compare ? " (pre-choice)" : ""),
      async setup({ page }) {
        await page.locator(flag).waitFor({ timeout: 30_000 });
        await assertUnique(page, flag, "F19 flag");
        if (compare) {
          await page.locator(flag).click();
          await page.locator(dialog).waitFor({ timeout: 30_000 });
        }
      },
      async verify({ page }) {
        await assertUnique(page, region.app.selector, "F19 app");
        if (compare) {
          assert.match(await page.locator('[data-z36-panel="saved"]').innerText(), /00:26–00:30/u);
          assert.match(await page.locator('[data-z36-panel="changed"]').innerText(), /02:14–02:22/u);
        } else {
          assert.equal(await page.locator(dialog).count(), 0);
          assert.match(await page.locator("[data-z36-card]").innerText(), /Plays 00:26–00:30/u);
        }
      },
      async restore({ page }) {
        if (compare && await page.locator(dialog).count()) await page.keyboard.press("Escape");
      },
    };
  },
};

// A pending pixel mismatch is not a lock failure. Missing real app evidence is
// different: every selected state/viewport must actually have been measured.
export function f19MeasurementFailures(work, results, skipApp) {
  const failures = [];
  if (!skipApp) for (const { viewportName, groups } of work) {
    for (const region of groups.flatMap(group => group.regions).filter(isF19Capture)) {
      if (!results.some(result => result.region === region.id && result.viewport === viewportName && result.app?.measured))
        failures.push(`${region.id} at ${viewportName}: F19 app capture missing`);
    }
  }
  return failures;
}
