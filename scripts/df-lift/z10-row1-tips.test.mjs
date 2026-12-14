// DF-10 (#1138) slice 2: header row 1's own tooltips in a real browser. The gear
// shows r3's "Project settings" tooltip; every control not wired yet looks as drawn
// and says "Not available yet" only on hover or keyboard focus (r3's #na-tip).
/* global document, window */
import assert from "node:assert/strict";
import { test } from "node:test";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { renderGearTip, renderUnwiredTip, unwiredControls } from
  "../../packages/project-service-host/browser/next/z10-row1-tips.js";

test("the lifted tooltips bind only the design's words at both sizes", () => {
  const fake = {
    createTextNode: text => ({ text }),
    createElementNS: (namespace, tag) => ({ tag, attrs: {}, children: [],
      setAttribute(k, v) { this.attrs[k] = v; }, removeAttribute(k) { delete this.attrs[k]; },
      append(c) { this.children.push(c); } }),
  };
  const text = n => n.text ?? (n.children ?? []).map(text).join("");
  for (const viewport of ["1280x800", "1024x768"]) {
    const gear = renderGearTip(fake, viewport);
    assert.equal(gear.attrs["data-df-lift"], "z10-gear-tip");
    assert.deepEqual([gear.attrs.id, gear.attrs.role, text(gear)], ["gear-tip", "tooltip", "Project settings"]);
    const note = renderUnwiredTip(fake, viewport);
    assert.equal(note.attrs["data-df-lift"], "z10-na-tip");
    assert.deepEqual([note.attrs.id, note.attrs.role, text(note)], ["na-tip", "tooltip", "Not available yet"]);
  }
  assert.deepEqual(unwiredControls, ["[data-vera-home]", '[data-mode="research"]', "[data-vs-btn]", "[data-acct-btn]"]);
});

test("row 1 shows the gear tooltip and 'Not available yet' only on hover or focus", { timeout: 120_000 }, async () => {
  const { chromium } = await import("playwright");
  const { startStaticServer, LAUNCH_ARGS } = await import("../visual-fidelity-capture.mjs");
  const server = await startStaticServer(REPOSITORY_ROOT);
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await page.goto(server.baseUrl + "/package.json");
    await page.setContent("<!doctype html><div id=next-z10-header></div><p id=outside tabindex=0>outside</p>");
    await page.evaluate(async () => {
      const base = "/packages/project-service-host/browser/next/";
      const { mountHeader, headerReport, releaseHeader } = await import(base + "z10-header.js");
      const host = document.getElementById("next-z10-header");
      const media = { matches: false, addEventListener() {}, removeEventListener() {} };
      const receipt = { project: { title: "Saved title", projectId: "11111111-2222-4333-8444-555555555555" },
        headerContext: { mode: "local", role: "editor" } };
      window.cleanup = mountHeader(host, receipt, media);
      window.headerReport = () => headerReport(host);
      window.release = () => releaseHeader(host);
      window.holds = () => Boolean(document.activeElement?.closest('[role="dialog"]'));
    });
    const tips = () => page.evaluate(() => [...document.querySelectorAll('[role="tooltip"]')].map(t => t.id + ":" + t.textContent));
    assert.deepEqual(await tips(), [], "nothing shows at rest");

    // The gear: r3's own tooltip, on hover and on keyboard focus; Escape hides it.
    const gear = page.locator("[data-gear]");
    await gear.hover();
    assert.deepEqual(await tips(), ["gear-tip:Project settings"]);
    assert.equal(await gear.getAttribute("aria-describedby"), "gear-tip");
    assert.equal(await page.locator('[data-popwrap="settings"] > [data-gear-tip]').count(), 1);
    await page.mouse.move(5, 790);
    assert.deepEqual(await tips(), []);
    assert.equal(await gear.getAttribute("aria-describedby"), null);
    await gear.focus();
    assert.deepEqual(await tips(), ["gear-tip:Project settings"]);
    await page.keyboard.press("Escape");
    assert.deepEqual(await tips(), []);
    await page.locator("#outside").focus();

    // Every unwired control: "Not available yet" in its own container, on hover or focus.
    const containers = { "[data-vera-home]": "#next-z10-header", '[data-mode="research"]': "[data-modeswitch]",
      "[data-vs-btn]": '[data-popwrap="vs"]', "[data-acct-btn]": '[data-popwrap="acct"]' };
    for (const [selector, container] of Object.entries(containers)) {
      const control = page.locator("#next-z10-header " + selector);
      assert.equal(await control.getAttribute("aria-disabled"), "true", selector + " still looks as drawn and is inert");
      await control.hover();
      assert.deepEqual(await tips(), ["na-tip:Not available yet"], selector);
      assert.equal(await control.getAttribute("aria-describedby"), "na-tip");
      assert.equal(await page.locator(container + " > #na-tip").count(), 1, selector + " note sits in " + container);
      await page.mouse.move(5, 790);
      assert.deepEqual(await tips(), [], selector + " note goes on leave");
      await control.focus();
      assert.deepEqual(await tips(), ["na-tip:Not available yet"], selector + " on focus");
      await page.keyboard.press("Escape");
      assert.deepEqual(await tips(), [], selector + " Escape hides");
      await control.focus();
      await page.locator("#outside").focus();
      assert.deepEqual(await tips(), [], selector + " blur hides");
      assert.equal(await control.getAttribute("aria-describedby"), null);
    }
    // A click on an unwired control does nothing beyond the note.
    await page.locator("#next-z10-header [data-vs-btn]").click({ force: true });
    assert.deepEqual(await tips(), ["na-tip:Not available yet"]);
    assert.equal(await page.locator("[data-pop]").count(), 0);

    // Report a problem keeps its own tooltip and the notes stay out of it.
    await page.locator("[data-report]").hover();
    assert.deepEqual(await tips(), ["report-tip:Report a problem"]);

    // app.js keeps a remount's script focus out of an open dialog: the report panel is one.
    assert.equal(await page.evaluate(() => window.holds()), false);
    await page.locator("[data-report]").click();
    assert.equal(await page.evaluate(() => document.activeElement.matches("[data-report-text]")), true);
    assert.equal(await page.evaluate(() => window.holds()), true);
    await page.keyboard.press("Escape");
    assert.equal(await page.evaluate(() => window.holds()), false);

    // A real teardown (the load-error path) releases the report controller.
    assert.equal(await page.evaluate(() => typeof window.headerReport()), "object");
    await page.evaluate(() => { window.cleanup(); window.release(); });
    assert.equal(await page.evaluate(() => window.headerReport()), undefined);
    assert.equal(await page.evaluate(() => document.getElementById("next-z10-header").childElementCount), 0);
  } finally {
    await browser.close();
    await server.close();
  }
});
