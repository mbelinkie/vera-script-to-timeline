/* global document, URL */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { PNG } from "pngjs";
import { compareRgba, compareStructure, designSideOf, VIEWPORTS } from "../visual-fidelity.mjs";
import { collectStructure, openDesign, pauseClock, screenshotRegion, settle } from "../visual-fidelity-capture.mjs";

const row2States = ["default", "role-producer", "role-viewer", "stash", "comments"];
const row2Selector = "#next-z11-row2 > [data-topline2]";

async function assertRow2(page, state, viewport) {
  const row = page.locator(row2Selector);
  await row.waitFor();
  assert.equal(await row.count(), 1);
  assert.equal(await row.getAttribute("data-df-variant"), viewport);
  assert.equal(await row.getAttribute("data-df-lift"), "z11-row2-" + state);
  assert.equal(await row.locator("[data-stash-btn] span").last().innerText(), "8");
  assert.match(await row.locator("[data-stash-btn]").getAttribute("aria-label"), /8 items/);
  for (const marker of ["[data-fpcount]", "[data-cxpend]", "[data-cmt-view-btn] span"]) {
    assert.equal(await row.locator(marker).last().innerText(), "—");
  }
  const selected = state === "stash" ? "data-stash-btn" : state === "comments" ? "data-cmt-view-btn" : "data-foot-btn";
  for (const marker of ["data-foot-btn", "data-stash-btn", "data-cmt-view-btn"]) {
    assert.equal(await row.locator("[" + marker + "]").getAttribute("aria-pressed"), String(marker === selected));
  }
  assert.equal(await row.locator("[data-undo]").count(), state === "role-viewer" ? 0 : 1);
  assert.equal(await row.locator("[data-otosort]").count(), state === "role-viewer" ? 0 : 1);
  assert.equal(await row.locator("[data-r32build-btn]").innerText(), state === "role-viewer" ? "Build results" : "Build");
  const controls = await row.locator("button").evaluateAll((buttons) => buttons.map((button) => ({
    type: button.type, disabled: button.getAttribute("aria-disabled"), tabIndex: button.tabIndex,
    target: button.getAttribute("aria-controls"), popup: button.getAttribute("aria-haspopup"),
  })));
  assert.ok(controls.length > 0);
  for (const control of controls) assert.deepEqual(control, { type: "button", disabled: "true", tabIndex: -1, target: null, popup: null });
  const before = await row.innerHTML();
  const url = page.url();
  await row.locator("button").evaluateAll((buttons) => buttons.forEach((button) => button.click()));
  for (const button of await row.locator("button").all()) {
    await button.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
  }
  await row.evaluate((element) => {
    const focused = element.ownerDocument.activeElement;
    if (element.contains(focused)) focused.blur();
  });
  assert.equal(await row.innerHTML(), before);
  assert.equal(page.url(), url);
  const box = await row.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, "whole row visible");
}

export default {
  id: "z11-row2",
  async afterLoad({ next, viewport, url }) {
    await assertRow2(next, "default", viewport);
    assert.equal(next.url(), url);
  },
  async afterAllViewports({ next, inputs, url, requests, saved, origin, browser, server, staged, evidence, frame }) {
    // Every lifted state is an explicitly selected presentation, never
    // a permission. Use the same real enrolled browser and saved receipt.
    for (const state of row2States) {
      const rowRegion = inputs.regions.regions.find((item) =>
        item.id === "s03.dfz-z11-header-row2." + state);
      assert.ok(rowRegion);
      assert.equal(rowRegion.status, "pending");
      const stateUrl = url + "&z11-state=" + state;
      for (const [viewport, { width, height }] of Object.entries(VIEWPORTS)) {
        await next.setViewportSize({ width, height });
        requests.length = 0;
        await next.goto(stateUrl);
        await next.locator(frame + '[data-state="ready"]').waitFor();
        await assertRow2(next, state, viewport);
        await next.reload();
        await next.locator(frame + '[data-state="ready"]').waitFor();
        await assertRow2(next, state, viewport);
        assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
        const other = Object.keys(VIEWPORTS).find((name) => name !== viewport);
        const { width: otherWidth, height: otherHeight } = VIEWPORTS[other];
        const beforeResize = requests.filter((req) => req.url.includes("/authoring/")).length;
        await next.setViewportSize({ width: otherWidth, height: otherHeight });
        await next.locator(row2Selector + '[data-df-variant="' + other + '"]').waitFor();
        await assertRow2(next, state, other);
        await next.setViewportSize({ width, height });
        await next.locator(row2Selector + '[data-df-variant="' + viewport + '"]').waitFor();
        await assertRow2(next, state, viewport);
        assert.equal(requests.filter((req) => req.url.includes("/authoring/")).length, beforeResize);
        assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
        // Use the exact manifest crop, state setup, and existing unmasked comparators.
        const opened = await openDesign(browser, server, inputs.references, staged,
          designSideOf(rowRegion, inputs.states), viewport, rowRegion.design.selector);
        try {
          await pauseClock(opened.page);
          assert.ok((await settle(opened.page, rowRegion.design.selector)).stable, "locked row settles");
          // The enrolled application runs on its real clock, unlike the
          // paused design. Wait for fonts and consecutive identical paints.
          await next.evaluate(() => document.fonts.ready);
          const appFirst = await screenshotRegion(next, rowRegion.app.selector);
          await next.waitForTimeout(250);
          const appShot = await screenshotRegion(next, rowRegion.app.selector);
          assert.ok(appFirst.equals(appShot), "seeded row settles");
          const designStructure = await collectStructure(opened.page, rowRegion.design.selector);
          const appStructure = await collectStructure(next, rowRegion.app.selector);
          assert.ok(designStructure.length > 0 && appStructure.length > 0);
          const designShot = await screenshotRegion(opened.page, rowRegion.design.selector);
          const result = { region: rowRegion.id, viewport, designSelector: rowRegion.design.selector,
            appSelector: rowRegion.app.selector, structure: compareStructure(designStructure, appStructure),
            pixels: compareRgba(PNG.sync.read(designShot), PNG.sync.read(appShot)) };
          await writeFile(path.join(evidence, rowRegion.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
          console.log("Seeded Z11 regional measurement:", JSON.stringify(result));
        } finally { await opened.context.close(); }
      }
    }
    await next.goto(url + "&z11-state=administrator");
    await next.locator(frame + '[data-state="ready"]').waitFor();
    await assertRow2(next, "default", Object.keys(VIEWPORTS).at(-1));
    assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
  },

  async denied({ denied }) {
    assert.equal(await denied.locator("[data-topline2]").count(), 0);
  },
  async deniedVariants({ denied, url, frame, assertDenied }) {
    for (const state of row2States) {
      await denied.goto(url + "&z11-state=" + state);
      await denied.locator(frame + '[data-state="error"]').waitFor();
      await assertDenied(denied);
    }
  },
};
