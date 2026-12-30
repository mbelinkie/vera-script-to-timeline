// DF-10 (#1138) slice 2: header row 1's own tooltips in a real browser. The gear
// shows r3's "Project settings" tooltip; every control not wired yet looks as drawn
// and says "Not available yet" only on hover or keyboard focus (r3's #na-tip).
/* global document, window */
import assert from "node:assert/strict";
import { test } from "node:test";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { renderGearTip, renderUnwiredTip, unwiredControls } from
  "../../packages/project-service-host/browser/next/z10-row1-tips.js";
import { researchMissing } from "../../packages/project-service-host/browser/next/open-research.js";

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
    assert.equal(text(renderUnwiredTip(fake, viewport, researchMissing)), "Research isn’t connected to this page");
  }
  assert.deepEqual(unwiredControls, ["[data-vera-home]", '[data-mode="research"]', "[data-vs-btn]"]);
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

    // Every unwired control: its note in its own container, on hover or focus. This page doesn't know where Research is (#2460).
    const containers = { "[data-vera-home]": "#next-z10-header", '[data-mode="research"]': "[data-modeswitch]",
      "[data-vs-btn]": '[data-popwrap="vs"]' };
    for (const [selector, container] of Object.entries(containers)) {
      const control = page.locator("#next-z10-header " + selector);
      const note = "na-tip:" + (selector === '[data-mode="research"]' ? researchMissing : "Not available yet");
      assert.equal(await control.getAttribute("aria-disabled"), "true", selector + " still looks as drawn and is inert");
      await control.hover();
      assert.deepEqual(await tips(), [note], selector);
      assert.equal(await control.getAttribute("aria-describedby"), "na-tip");
      assert.equal(await page.locator(container + " > #na-tip").count(), 1, selector + " note sits in " + container);
      await page.mouse.move(5, 790);
      assert.deepEqual(await tips(), [], selector + " note goes on leave");
      await control.focus();
      assert.deepEqual(await tips(), [note], selector + " on focus");
      await page.keyboard.press("Escape");
      assert.deepEqual(await tips(), [], selector + " Escape hides");
      await control.focus();
      await page.locator("#outside").focus();
      assert.deepEqual(await tips(), [], selector + " blur hides");
      assert.equal(await control.getAttribute("aria-describedby"), null);
    }
    // The actual approved gated fixture has no selected segment; only the
    // disabled Authoring target has the gated note. Normal Authoring has none.
    const authoring = page.locator('[data-mode="authoring"]');
    await authoring.focus();
    assert.deepEqual(await tips(), []);
    assert.equal(await authoring.getAttribute("aria-current"), "page");
    await page.evaluate(async () => {
      const base = "/packages/project-service-host/browser/next/";
      const { renderHeader, headerRowTips } = await import(base + "z10-header.js");
      const { headerModel } = await import(base + "z10-header-model.js");
      const host = document.getElementById("next-z10-header");
      const row = renderHeader(document, "1280x800", {
        ...headerModel({ project: { title: "Invited project" }, headerContext: { role: "editor", mode: "local" } }),
        authoringUnavailable: true });
      headerRowTips(host).detach();
      host.replaceChildren(row);
      headerRowTips(host).attach(row, "1280x800");
    });
    await authoring.hover();
    assert.deepEqual(await tips(), ["na-tip:Not available yet"]);
    assert.equal(await authoring.getAttribute("aria-describedby"), "na-tip");
    assert.equal(await authoring.getAttribute("aria-disabled"), "true");
    assert.notEqual(await authoring.getAttribute("aria-current"), "page");
    const before = page.url();
    await authoring.click({ force: true });
    await authoring.focus();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    assert.equal(page.url(), before);
    assert.deepEqual(await tips(), ["na-tip:Not available yet"]);
    await page.keyboard.press("Escape");
    assert.deepEqual(await tips(), []);
    await page.locator("#outside").focus();
    await authoring.focus();
    assert.deepEqual(await tips(), ["na-tip:Not available yet"]);
    await page.locator("#outside").focus();
    assert.deepEqual(await tips(), []);
    // Restore the live row before exercising the real report controller.
    await page.evaluate(() => { window.cleanup(); window.release(); });
    await page.evaluate(async () => {
      const { mountHeader, headerReport, releaseHeader } = await import("/packages/project-service-host/browser/next/z10-header.js");
      const host = document.getElementById("next-z10-header");
      window.cleanup = mountHeader(host, { project: { title: "Saved title" }, headerContext: { mode: "local", role: "editor" } });
      window.headerReport = () => headerReport(host);
      window.release = () => releaseHeader(host);
    });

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

test("header long title truncates before the switch and role at both sizes", { timeout: 120_000 }, async () => {
  const { chromium } = await import("playwright");
  const { startStaticServer, LAUNCH_ARGS } = await import("../visual-fidelity-capture.mjs");
  const server = await startStaticServer(REPOSITORY_ROOT);
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  try {
    for (const viewport of ["1280x800", "1024x768"]) {
      const [width, height] = viewport.split("x").map(Number);
      const page = await browser.newPage({ viewport: { width, height } });
      await page.goto(server.baseUrl + "/package.json");
      await page.setContent('<style>body{margin:0}</style><div id="next-z10-header"></div>');
      const base = server.baseUrl + "/packages/project-service-host/browser/next/";
      for (const file of ["z10-header-base.generated.css", "z10-header-authoring-not-available.generated.css",
        "z10-header-authoring-researcher.generated.css", "z10-header.css"]) {
        await page.addStyleTag({ url: base + file });
      }
      const result = await page.evaluate(async viewport => {
        const { renderHeader } = await import("/packages/project-service-host/browser/next/z10-header.js");
        const { headerModel } = await import("/packages/project-service-host/browser/next/z10-header-model.js");
        const host = document.getElementById("next-z10-header");
        const base = { ...headerModel({ project: { title: "Short title" }, headerContext: { role: "editor", mode: "account" } }),
          role: "researcher", saveStatus: "Sync failed",
          presence: { label: "Synthetic participant activity", initials: "SP" } };
        const title = "A very long saved title with many words ".repeat(12);
        const describe = model => {
          const row = renderHeader(document, viewport, model);
          host.replaceChildren(row);
          const q = selector => row.querySelector(selector);
          const t = q("[data-toptitle]");
          const bounds = row.getBoundingClientRect();
          const sizes = ["[data-modeswitch]", "[data-chip]", "[data-report]", "[data-gear]", "[data-acct-btn]"].map(selector => {
            const el = q(selector), r = el.getBoundingClientRect();
            return { selector, width: r.width, inside: r.left >= bounds.left && r.right <= bounds.right + 0.5 &&
              r.top >= bounds.top && r.bottom <= bounds.bottom + 0.5,
              contentFits: el.scrollWidth <= el.clientWidth + 1 };
          });
          return { truncated: t.scrollWidth > t.clientWidth, titleWidth: t.clientWidth, title: t.title,
            role: q("[data-chip]").textContent, presence: q("[data-pres]").textContent,
            account: q("[data-acct-btn]").textContent, sizes };
        };
        return { short: describe(base), long: describe({ ...base, title }), title };
      }, viewport);
      assert.equal(result.long.title, result.title);
      assert.equal(result.long.truncated, true, viewport);
      assert.equal(result.long.role, "Researcher · read only");
      assert.equal(result.long.presence, viewport === "1024x768" ? "SP" : "SPSynthetic participant activity");
      assert.equal(result.long.account, viewport === "1024x768" ? "A▾" : "AAccount▾");
      for (let i = 0; i < result.long.sizes.length; i++) {
        const a = result.long.sizes[i], b = result.short.sizes[i];
        assert.ok(a.inside && a.contentFits && a.width > 0, JSON.stringify({ viewport, a }));
        assert.ok(Math.abs(a.width - b.width) <= 1, JSON.stringify({ viewport, a, b }));
      }
      await page.close();
    }
  } finally {
    await browser.close();
    await server.close();
  }
});
