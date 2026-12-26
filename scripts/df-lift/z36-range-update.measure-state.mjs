import assert from "node:assert/strict";
import { assertUnique } from "./measure-region.mjs";

// Each state's whole picture, and named parts of it compared on their own. The
// open preview is not in the state book: its video moves, so a whole screen of it
// never draws the same twice. Its parts carry the design's own steps instead, and
// stop the design's clock at Preview so its player never leaves the start.
const named = /^f19\.z36-(flag|compare|revoked|not-confirmed|fails|preview)(?:\.[a-z][a-z-]*)?$/u;
const stateOf = region => named.exec(region.id)?.[1];
export const isF19Capture = region => {
  const state = stateOf(region);
  return state === "preview" ? region.state === undefined : state !== undefined && region.state === "f19." + state;
};
const flag = '[data-z36-control="flag"]';
const dialog = "[data-z36-dialog]";

export const stateHook = {
  matches: isF19Capture,
  plan(region) {
    if (!isF19Capture(region)) return null;
    const state = stateOf(region), compare = state !== "flag", preview = state === "preview";
    // The design's three simulator modes change the result of a choice,
    // not the opened dialog. Capture the real pre-choice dialog in each;
    // the disposable browser behavior suite separately exercises the writes
    // and the denial/failed-preparation paths.
    return {
      seedVariant: "f19", query: {},
      label: "isolated F19 real-host f19." + state + (compare ? " (pre-choice)" : ""),
      // Loading a preview is a read, but the app asks for it with a POST.
      ...(preview ? { readPosts: [/^\/authoring\/projects\/[0-9a-f-]{36}\/research-choices\/[0-9a-f-]{36}\/preview$/u] } : {}),
      async setup({ page }) {
        await page.locator(flag).waitFor({ timeout: 30_000 });
        await assertUnique(page, flag, "F19 flag");
        if (compare) {
          await page.locator(flag).click();
          await page.locator(dialog).waitFor({ timeout: 30_000 });
        }
        if (preview) {
          await page.locator('[data-z36-preview="saved"]').click();
          await page.locator("[data-z36-label]", { hasText: "Playing: " }).waitFor({ timeout: 30_000 });
          await page.locator("[data-z36-toggle]").click();
          // The design is paused before its first tick, so hold the app at the start too.
          // Before its details load, a video keeps a seek for later and never reports it.
          await page.locator("[data-z36-player] video").evaluate(video => new Promise((resolve, reject) => {
            globalThis.setTimeout(() => reject(Error("the preview did not return to its start")), 30_000);
            const rewind = () => {
              video.addEventListener("seeked", () => resolve(), { once: true });
              video.currentTime = 0;
            };
            if (video.readyState >= 1) rewind(); else video.addEventListener("loadedmetadata", rewind, { once: true });
          }));
          await page.locator("[data-z36-label]", { hasText: "Paused: " }).waitFor({ timeout: 30_000 });
          await page.locator("[data-z36-clock]", { hasText: "00:26 of 00:26–00:30" }).waitFor({ timeout: 30_000 });
        }
      },
      async verify({ page }) {
        await assertUnique(page, region.app.selector, "F19 app");
        if (compare) {
          assert.match(await page.locator('[data-z36-panel="saved"]').innerText(), /00:26–00:30/u);
          assert.match(await page.locator('[data-z36-panel="changed"]').innerText(), /02:14–02:22/u);
          assert.equal(await page.locator("[data-z36-player]").count(), Number(preview));
          if (preview) assert.match(await page.locator("[data-z36-label]").innerText(), /^Paused: Saved in this script · 00:26–00:30$/u);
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
