/* global document, getComputedStyle, URL */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { chromium } from "playwright";
import { setupHeader, stateHook } from "./z10-header.measure-state.mjs";

const next = new URL("../../packages/project-service-host/browser/next/", import.meta.url);
const selector = "#next-z10-header [data-topline1]";
const region = { id: "s03.dfz-z10.header-row1.long-sync-failed", state: "tl1104.authoring-long-sync-failed",
  design: { selector: "[data-topline1]" }, app: { selector } };
const dotColor = page => page.locator(selector + " [data-sync]").evaluate(status =>
  getComputedStyle(status.parentElement.querySelector(':scope > [aria-hidden="true"]')).backgroundColor);

test("Z10 failed dot is red in the enrolled synthetic capture at both sizes, with inert retry", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const unexpectedRequests = [];
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route("**/*", async route => {
      const url = new URL(route.request().url());
      if (url.origin !== "http://z10.test" || route.request().method() !== "GET") {
        unexpectedRequests.push(route.request().method() + " " + url.href);
        return route.abort();
      }
      const pathname = url.pathname;
      if (pathname === "/next/") return route.fulfill({ contentType: "text/html", body:
        '<!doctype html><div id="next-z10-header"></div>' });
      if (pathname === "/next/app.js") return route.fulfill({ contentType: "text/javascript", body:
        'export const currentProject = () => ({project: {title: "Harbor Lights Explainer"}, headerContext: {mode: "local", role: "producer"}});' });
      // Settings, and Sorting's way out through the Research switch (#2460), share these browser modules outside /next/.
      if (["/member-controls.js", "/spellcheck-dictionary-key.js", "/spellcheck-preference.js",
        "/plain-research-card.js", "/range-proposal.js", "/row-model.js", "/stash-actions.js", "/table-paste.js",
        "/visual-only-actions.js", "/visual-selection.js"].includes(pathname)) return route.fulfill({ contentType: "text/javascript",
        body: await readFile(new URL(".." + pathname, next)) });
      if (["/contracts/browser/authoring-v2-json.js", "/contracts/browser/graphic-background-effect.js"].includes(pathname)) return route.fulfill({ contentType: "text/javascript",
        body: await readFile(new URL("../../.." + pathname, next)) });
      if (!/^\/next\/[a-zA-Z0-9_.-]+\.(js|css)$/u.test(pathname)) return route.abort();
      return route.fulfill({ contentType: pathname.endsWith(".js") ? "text/javascript" : "text/css",
        body: await readFile(new URL(pathname.slice(6), next)) });
    });
    for (const viewport of ["1280x800", "1024x768"]) {
      const [width, height] = viewport.split("x").map(Number);
      await page.setViewportSize({ width, height });
      await page.goto("http://z10.test/next/");
      await page.evaluate(async () => {
        const { loadStyles } = await import("/next/region-runtime.js");
        await loadStyles(document, ["z10-header-base.generated.css", "z10-header.css", "z10-sync-retry.generated.css"]);
      });
      await setupHeader({ page, viewport, state: "long-title" });
      assert.equal(await dotColor(page), "rgb(111, 191, 138)", viewport + " healthy dot");
      // Exercise the explicit presentation separately: the scoped synthetic
      // projection below must not hide a regression in renderHeader itself.
      await page.evaluate(async viewport => {
        const { renderHeader } = await import("/next/z10-header.js");
        const { headerModel } = await import("/next/z10-header-model.js");
        const { currentProject } = await import("/next/app.js");
        const model = { ...headerModel(currentProject()), role: "editor", saveStatus: "Sync failed" };
        document.getElementById("next-z10-header").replaceChildren(
          renderHeader(document, viewport, model, "authoring-long-name"));
      }, viewport);
      assert.equal(await dotColor(page), "rgb(224, 122, 122)", viewport + " explicit failed dot");
      assert.equal(await page.locator(selector + " [data-sync-retry]").count(), 0);
      await setupHeader({ page, viewport, state: "long-sync-failed" });
      assert.equal(await dotColor(page), "rgb(224, 122, 122)", viewport + " failed dot");
      const retry = page.locator(selector + " [data-sync-retry]");
      assert.equal(await retry.count(), 1);
      assert.equal(await retry.textContent(), "Try again");
      assert.equal(await retry.getAttribute("aria-disabled"), "true");
      assert.ok(await retry.isVisible());
      await stateHook.plan(region).verify({ page, viewport });
      await retry.evaluate(button => button.click());
      await retry.press("Enter");
      assert.deepEqual(unexpectedRequests, []);
      assert.deepEqual(errors, []);
      assert.equal(await dotColor(page), "rgb(224, 122, 122)");
      await setupHeader({ page, viewport, state: "researcher-long-sync" });
      assert.equal(await retry.count(), 0);
      assert.equal(await dotColor(page), "rgb(224, 122, 122)");
      await setupHeader({ page, viewport, state: "long-title" });
      assert.equal(await retry.count(), 0);
      assert.equal(await dotColor(page), "rgb(111, 191, 138)");
    }
  } finally {
    await browser.close();
  }
});
