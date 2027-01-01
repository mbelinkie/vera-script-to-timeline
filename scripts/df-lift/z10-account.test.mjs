// Account menu uses the verified receipt, never a role, sample identity or local proof.
/* global document, window, getComputedStyle, MouseEvent, URL */
import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { headerModel } from "../../packages/project-service-host/browser/next/z10-header-model.js";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { setupAccount } from "./z10-account.measure-state.mjs";

const proof = { "X-VERA-Authoring": "1", "X-VERA-CSRF": "synthetic-csrf" };
const receipt = (mode, role, requestHeaders) => ({
  project: { title: "Saved title", projectId: "11111111-2222-4333-8444-555555555555" },
  headerContext: { mode, role }, requestHeaders,
});

test("only a verified account receipt enables sign out, independent of role", () => {
  for (const role of ["producer", "editor", "viewer", null]) {
    assert.equal(headerModel(receipt("account", role, proof)).canSignOut, true);
  }
  for (const saved of [
    receipt("local", "producer", proof), receipt(undefined, "producer", proof),
    receipt("account", "viewer", {}), receipt("account", "viewer", { ...proof, "X-VERA-CSRF": "" }),
    receipt("account", "viewer", { ...proof, "X-VERA-CSRF": "  " }),
    receipt("account", "viewer", { ...proof, "X-VERA-CSRF": 1 }),
    receipt("account", "viewer", { ...proof, "X-VERA-CSRF": null }),
    receipt("account", "viewer", { ...proof, "X-VERA-Authoring": "0" }),
    receipt("account", "viewer", { ...proof, "X-VERA-Session": "local-proof" }),
  ]) assert.equal(headerModel(saved).canSignOut, false);
  assert.equal(headerModel(receipt("local", "producer")).account, "Local browser");
  assert.equal(headerModel(receipt(undefined, "producer")).account, "Account unavailable");
});

test("the account label and email come from the verified account context", () => {
  const saved = receipt("account", "editor", proof);
  Object.assign(saved.headerContext, { accountName: "Sam Lee", accountEmail: "sam@example.test" });
  assert.equal(headerModel(saved).account, "Sam Lee");
  assert.equal(headerModel(saved).accountEmail, "sam@example.test");
  saved.headerContext.mode = "local";
  assert.equal(headerModel(saved).account, "Local browser");
  assert.equal(headerModel(saved).accountEmail, "");
});

test("live account menu: keyboard, resize, outside dismissal and fake signout", { timeout: 120_000 }, async () => {
  const { chromium } = await import("playwright");
  const { startStaticServer, LAUNCH_ARGS } = await import("../visual-fidelity-capture.mjs");
  const server = await startStaticServer(join(REPOSITORY_ROOT, "packages/project-service-host/browser"));
  const startUrl = server.baseUrl + "/next/frame.css";
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    // The header's Research switch loads Sorting, which imports this shared contract.
    await page.route(server.baseUrl + "/contracts/browser/authoring-v2-json.js", route => route.fulfill({
      contentType: "text/javascript",
      path: join(REPOSITORY_ROOT, "packages/contracts/browser/authoring-v2-json.js"),
    }));
    // Project settings, opened from the header's gear, start from these shared amounts.
    await page.route(server.baseUrl + "/contracts/browser/graphic-background-effect.js", route => route.fulfill({
      contentType: "text/javascript",
      path: join(REPOSITORY_ROOT, "packages/contracts/browser/graphic-background-effect.js"),
    }));
    await page.goto(startUrl);
    // The comparison fixture must include the full approved Administrator menu.
    for (const viewport of ["1280x800", "1024x768"]) {
      await page.setContent('<div id="next-z10-header"><div data-popwrap="acct"></div></div>');
      await setupAccount({ page, viewport });
      const menu = page.getByRole("menu", { name: "Alex Rivera" });
      assert.equal(await menu.getByText("alex@harborlights.org").count(), 1, viewport);
      assert.equal(await menu.getByRole("menuitem", { name: /Planned downtime notice/ }).count(), 1, viewport);
    }
    await page.setContent('<div id="host"></div><button id="outside">Outside</button>');
    await page.addStyleTag({ url: server.baseUrl + "/next/z10-account.generated.css" });
    await page.evaluate(async () => {
      const { mountHeader, releaseHeader } = await import("/next/z10-header.js");
      const host = document.getElementById("host");
      window.mount = (saved) => {
        window.cleanup?.(); releaseHeader(host);
        window.cleanup = mountHeader(host, saved);
      };
      window.release = () => { window.cleanup(); releaseHeader(host); };
    });
    const calls = [];
    let answer, received;
    const nextCall = () => new Promise(resolve => { received = resolve; });
    await page.route("**/authoring/account/sign-out", async route => {
      const req = route.request();
      calls.push({ method: req.method(), headers: req.headers(), path: new URL(req.url()).pathname, body: req.postData() });
      const status = await new Promise(resolve => { answer = resolve; received?.(); });
      await route.fulfill({ status, body: "{}" });
    });
    const button = page.locator("[data-acct-btn]");
    const panel = page.locator('[data-pop="acct"]');
    const signout = page.locator("[data-acct-signout]");
    for (const saved of [receipt("local", "producer", proof), receipt(undefined, "viewer", proof),
      receipt("account", "viewer", {})]) {
      await page.evaluate(saved => window.mount(saved), saved);
      await button.focus();
      await page.keyboard.press("Enter");
      assert.equal(await panel.count(), 1);
      assert.equal(await signout.count(), 0);
      assert.equal(await panel.getAttribute("role"), "group");
      assert.equal(await button.getAttribute("aria-haspopup"), null);
      assert.equal(await button.getAttribute("aria-expanded"), "true");
      await page.keyboard.press("Escape");
      assert.equal(await panel.count(), 0);
      assert.equal(await button.evaluate(el => el === document.activeElement), true);
    }
    assert.equal(calls.length, 0);
    // Stub at the request port to prove the busy guard even against a dispatched
    // event on the disabled item, and prove a late success cannot navigate a
    // replacement mount even when the fake request ignores its abort signal.
    await page.evaluate(saved => {
      const realFetch = window.fetch;
      window.fakeCalls = [];
      window.fetch = (path, options) => {
        window.fakeCalls.push({ path, options });
        return new Promise(resolve => { window.finishFake = resolve; });
      };
      window.mount(saved);
      window.fetch = realFetch;
    }, receipt("account", "producer", proof));
    await button.click();
    await signout.click();
    await signout.evaluate(el => el.dispatchEvent(new MouseEvent("click", { bubbles: true })));
    assert.equal(await page.evaluate(() => window.fakeCalls.length), 1);
    const opts = await page.evaluate(() => {
      const { path, options } = window.fakeCalls[0];
      return { path, method: options.method, credentials: options.credentials, cache: options.cache,
        redirect: options.redirect, aborted: options.signal.aborted };
    });
    assert.deepEqual(opts, { path: "/authoring/account/sign-out", method: "POST",
      credentials: "same-origin", cache: "no-store", redirect: "error", aborted: false });
    await page.evaluate(async saved => {
      window.mount(saved);
      window.finishFake({ ok: true, redirected: false });
      await Promise.resolve();
    }, receipt("local", "producer", proof));
    assert.equal(await page.evaluate(() => window.fakeCalls[0].options.signal.aborted), true);
    assert.equal(page.url(), startUrl);
    await button.click();
    assert.equal(await signout.count(), 0);
    assert.equal(await panel.getAttribute("aria-label"), "Local browser");
    await page.evaluate(saved => window.mount(saved), receipt("account", "viewer", proof));
    await button.focus();
    await page.keyboard.press("Space");
    assert.equal(await signout.count(), 1);
    assert.equal(await panel.getAttribute("role"), "menu");
    assert.equal(await button.getAttribute("aria-haspopup"), "menu");
    assert.equal(await signout.evaluate(el => el === document.activeElement), true);
    assert.match(await panel.innerText(), /Account/);
    assert.equal(await panel.evaluate(el => getComputedStyle(el).backgroundColor), "rgb(23, 26, 32)");
    assert.doesNotMatch(await panel.innerText(), /@|Alex Rivera|downtime/i);
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.waitForFunction(() => document.querySelector("[data-topline1]")?.dataset.dfVariant === "1024x768");
    assert.equal(await signout.evaluate(el => el === document.activeElement), true);
    await page.keyboard.press("Tab");
    assert.equal(await panel.count(), 0);
    await button.click();
    await page.locator("#outside").click();
    assert.equal(await panel.count(), 0);
    assert.equal(await page.locator("#outside").evaluate(el => el === document.activeElement), true);
    await button.click();
    const first = nextCall();
    await signout.click();
    await first;
    await page.waitForFunction(() => document.querySelector("[data-acct-signout]")?.disabled);
    await signout.evaluate(el => el.click());
    assert.equal(calls.length, 1);
    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].path, "/authoring/account/sign-out");
    assert.equal(calls[0].headers["x-vera-authoring"], "1");
    assert.equal(calls[0].headers["x-vera-csrf"], "synthetic-csrf");
    assert.equal(calls[0].headers["x-vera-session"], undefined);
    assert.equal(calls[0].body, null);
    // Dismissal while busy does not cancel or duplicate the explicit request.
    await page.keyboard.press("Escape");
    assert.equal(await panel.count(), 0);
    await button.click();
    assert.equal(await signout.isEnabled(), false);
    answer(403);
    await page.waitForFunction(() => document.querySelector('[data-pop="acct"]')?.textContent.includes("Couldn’t sign out"));
    assert.equal(await signout.isEnabled(), true);
    const second = nextCall();
    await signout.click();
    await second;
    answer(200);
    await page.waitForURL(server.baseUrl + "/");
    assert.equal(calls.length, 2);
  } finally {
    await browser.close();
    await server.close();
  }
});
