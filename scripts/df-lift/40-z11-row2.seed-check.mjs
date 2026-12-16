/* global document, getComputedStyle, URL */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { screenshotRegion } from "../visual-fidelity-capture.mjs";
import { measureReference } from "./measure-seed.mjs";
import { withMeasurementState } from "./measure-region.mjs";
import { stateHook } from "./z11-row2.measure-state.mjs";

const row2States = ["default", "role-producer", "role-viewer", "stash", "comments"];
const row2Selector = "#next-z11-row2 > [data-topline2]";

const tabs = { "data-foot-btn": "library", "data-stash-btn": "stash", "data-cmt-view-btn": "comments" };
const openTab = (state) => state === "stash" || state === "comments" ? state : "library";
const note = (button) => button.evaluate((element) => {
  const after = getComputedStyle(element, "::after");
  return { display: after.display, content: after.content };
});

async function assertRow2(page, state, viewport) {
  const row = page.locator(row2Selector);
  await row.waitFor();
  assert.equal(await row.count(), 1);
  assert.equal(await row.getAttribute("data-df-variant"), viewport);
  const role = await page.evaluate(async () => (await import("/next/app.js")).currentProject()?.headerContext?.role);
  assert.equal(role, "producer", "real enrolled Producer");
  assert.equal(await row.getAttribute("data-df-lift"), "z11-row2-" + (state === "default" ? "role-producer" : state));
  // Real counts: the saved Stash outline and the Library's quote and footage catalogs.
  assert.equal(await row.locator("[data-stash-btn] span").last().innerText(), "8");
  assert.match(await row.locator("[data-stash-btn]").getAttribute("aria-label"), /^Stash, 8 items\. /);
  assert.equal(await row.locator("[data-fpcount]").innerText(), "14");
  assert.match(await row.locator("[data-foot-btn]").getAttribute("aria-label"), /^Library, 4 quotes and 10 clips\. /);
  // A local enrollment has no comment read, and contributions have no read route.
  for (const marker of ["[data-cxpend]", "[data-cmt-view-btn] span"]) {
    assert.equal(await row.locator(marker).last().innerText(), "—");
  }
  for (const [marker, tab] of Object.entries(tabs)) {
    const button = row.locator("[" + marker + "]");
    assert.equal(await button.getAttribute("aria-pressed"), String(tab === openTab(state)));
    assert.equal(await button.getAttribute("data-z11-tab"), tab === openTab(state) ? null : tab);
  }
  assert.equal(await row.locator("[data-undo]").count(), state === "role-viewer" ? 0 : 1);
  assert.equal(await row.locator("[data-otosort]").count(), state === "role-viewer" ? 0 : 1);
  assert.equal(await row.locator("[data-r32build-btn]").innerText(), state === "role-viewer" ? "Build results" : "Build");
  const controls = await row.locator("button").evaluateAll((buttons) => buttons.map((button) => ({
    type: button.type, tabIndex: button.tabIndex, tab: button.hasAttribute("data-z11-tab"),
    unwired: button.hasAttribute("data-z11-unwired"),
    disabled: button.getAttribute("aria-disabled"), undo: button.hasAttribute("data-undo"),
    menu: button.hasAttribute("data-undomenu"), sort: button.hasAttribute("data-z56-sort"),
  })));
  assert.ok(controls.length > 0);
  for (const control of controls) {
    assert.equal(control.type, "button");
    assert.equal(control.tabIndex, 0);
    // DF-50: a writable session's Undo and its ▾ menu are wired (neither a tab nor unwired); z50-typing checks them.
    // DF-56: Sort rows is wired too; z56-sorting checks it.
    assert.notEqual(control.tab, control.unwired || control.undo || control.menu || control.sort);
    assert.equal(control.disabled, control.undo ? "true" : null);
  }
  // Unwired controls do nothing, and their note shows only on hover or focus.
  const unwired = row.locator("button[data-z11-unwired]");
  const before = await row.innerHTML();
  const url = page.url();
  await unwired.evaluateAll((buttons) => buttons.forEach((button) => button.click()));
  for (const button of await unwired.all()) {
    assert.equal((await note(button)).display, "none");
    await button.hover();
    assert.deepEqual(await note(button), { display: "block", content: '"Not available yet"' });
    await page.mouse.move(1, 1);
    assert.equal((await note(button)).display, "none");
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

// Keyboard focus shows the note too (focus-visible needs a real Tab press).
async function assertKeyboardNote(page) {
  // The first unwired control (a writable session's Undo is wired, DF-50).
  const first = page.locator(row2Selector + " button[data-z11-unwired]").first();
  await first.focus();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Tab");
  assert.equal(await first.evaluate((element) => element === element.ownerDocument.activeElement), true);
  assert.deepEqual(await note(first), { display: "block", content: '"Not available yet"' });
  await first.evaluate((element) => element.blur());
}

// A tab opens its panel at the same project; the panels read the same address.
async function assertTabs(page, url, frame) {
  await page.goto(url);
  await page.locator(frame + '[data-state="ready"]').waitFor();
  for (const [marker, tab] of [["data-stash-btn", "stash"], ["data-cmt-view-btn", "comments"], ["data-foot-btn", "library"]]) {
    await Promise.all([page.waitForURL((next) => tab === "library" ? !next.searchParams.has("panel") :
      next.searchParams.get("panel") === tab), page.locator(row2Selector + " [" + marker + "]").click()]);
    await page.locator(frame + '[data-state="ready"]').waitFor();
    assert.equal(new URL(page.url()).searchParams.get("project"), new URL(url).searchParams.get("project"));
    assert.equal(await page.locator(row2Selector + " [" + marker + "]").getAttribute("aria-pressed"), "true");
  }
}

export default {
  id: "z11-row2",
  async afterLoad({ next, viewport, url }) {
    await assertRow2(next, "default", viewport);
    await assertKeyboardNote(next);
    assert.equal(next.url(), url);
  },
  async afterAllViewports({ next, inputs, url, requests, saved, origin, browser, server, staged, evidence, frame }) {
    // Use the same real enrolled Producer and saved receipt. Default and
    // role-producer are both the normal Library landing; no role override.
    // Viewer chrome needs a real viewer session; the seeded one is a producer.
    for (const state of row2States.filter((name) => name !== "role-viewer")) {
      const rowRegion = inputs.regions.regions.find((item) =>
        item.id === "s03.dfz-z11-header-row2." + state);
      assert.ok(rowRegion);
      assert.ok(["pending", "locked"].includes(rowRegion.status));
      const plan = stateHook.plan(rowRegion, { role: "producer" });
      assert.ok(plan, state);
      const address = new URL(url);
      for (const [key, value] of Object.entries(plan.query)) address.searchParams.set(key, value);
      const stateUrl = address.href;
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
        assert.equal(await next.locator(rowRegion.app.selector).count(), 1);
        // Use the exact manifest crop, state setup, and existing unmasked comparators.
        const result = await withMeasurementState(plan, { page: next, viewport }, () => measureReference({ browser, server, inputs, staged,
          page: next, region: rowRegion, viewport, fixture: plan.label }));
        // Retain the strict consecutive-paint assertion in addition to shared settling.
        await next.evaluate(() => document.fonts.ready);
        const appFirst = await screenshotRegion(next, rowRegion.app.selector);
        await next.waitForTimeout(250);
        assert.ok(appFirst.equals(await screenshotRegion(next, rowRegion.app.selector)), "seeded row settles");
        await writeFile(path.join(evidence, rowRegion.id + "-" + viewport + ".json"), JSON.stringify(result, null, 2) + "\n");
        console.log("Seeded Z11 regional measurement:", JSON.stringify(result));
      }
    }
    for (const [query, state, panelSelector] of [
      ["panel=administrator", "default", "#next-side-panel > [data-fpanel]"],
      ["panel=role-viewer", "default", "#next-side-panel > [data-fpanel]"],
      ["panel=role-producer", "default", "#next-side-panel > [data-fpanel]"],
      ["role=viewer", "default", "#next-side-panel > [data-fpanel]"],
      ["role=viewer&panel=comments", "comments", "#next-side-panel[data-z45-comments-panel]"],
      ["role=administrator&panel=stash", "stash", "#next-side-panel > [data-cmt-stash]"],
    ]) {
      await next.goto(url + "&" + query);
      await next.locator(frame + '[data-state="ready"]').waitFor();
      await assertRow2(next, state, Object.keys(VIEWPORTS).at(-1));
      assert.equal(await next.locator(panelSelector).count(), 1, query);
      assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
    }
    assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
    await assertTabs(next, url, frame);
    assert.ok(requests.every((req) => req.method === "GET" && new URL(req.url).origin === origin));
  },

  async denied({ denied }) {
    assert.equal(await denied.locator("[data-topline2]").count(), 0);
  },
  async deniedVariants({ denied, url, frame, assertDenied }) {
    for (const query of ["panel=stash", "panel=comments", "panel=role-producer", "panel=role-viewer",
      "role=producer", "role=producer&panel=stash", "role=producer&panel=comments"]) {
      await denied.goto(url + "&" + query);
      await denied.locator(frame + '[data-state="error"]').waitFor();
      await assertDenied(denied);
      assert.equal(await denied.locator(row2Selector).count(), 0, query);
    }
  },
};
