// Report a problem (#1138): every lifted panel state binds, and the controller
// opens, sends to #1396's endpoint and shows each r3 state in a real browser.
/* global document, window, Event */
import assert from "node:assert/strict";
import { test } from "node:test";
import { REPOSITORY_ROOT } from "../visual-fidelity.mjs";
import { reportState, reportValues, renderReportPanel, renderReportTip, reportTemplates, REPORT_PATH } from
  "../../packages/project-service-host/browser/next/z10-report.js";

const states = ["empty", "typing", "sending", "sent", "failed", "offline"];

test("Report a problem picks the r3 state from its data; offline wins over a failure", () => {
  const at = (text, phase, online = true) => reportState({ text, phase, online });
  assert.equal(at("", "idle"), "empty");
  assert.equal(at("   ", "idle"), "empty");
  assert.equal(at("It broke", "idle"), "typing");
  assert.equal(at("It broke", "sending"), "sending");
  assert.equal(at("It broke", "sent"), "sent");
  assert.equal(at("It broke", "failed"), "failed");
  assert.equal(at("It broke", "failed", false), "offline");
  assert.equal(at("", "idle", false), "offline");
  assert.equal(REPORT_PATH, "/api/problem-reports");
  assert.equal(reportTemplates.length, 6);
});

test("every lifted panel state binds the design's words at both sizes, no sample text", () => {
  const nodes = [];
  const fake = {
    createTextNode: text => ({ text }),
    createElementNS: (namespace, tag) => {
      const node = { tag, attrs: {}, children: [], setAttribute(k, v) { this.attrs[k] = v; },
        removeAttribute(k) { delete this.attrs[k]; }, append(c) { this.children.push(c); },
        querySelector(selector) {
          const attr = selector.slice(1, -1);
          const walk = n => n.attrs?.[attr] !== undefined ? n : (n.children ?? []).map(walk).find(Boolean);
          return walk(this) ?? null;
        } };
      nodes.push(node);
      return node;
    },
  };
  const text = (n) => n.text ?? (n.children ?? []).map(text).join("");
  for (const viewport of ["1280x800", "1024x768"]) {
    for (const state of states) {
      const panel = renderReportPanel(fake, viewport, state, "Typed words");
      assert.equal(panel.attrs["data-df-lift"], "z10-report-" + state);
      assert.equal(panel.attrs["data-pop"], "report");
      assert.equal(panel.attrs.role, "dialog");
      assert.match(text(panel), /^Report a problem/u);
      assert.doesNotMatch(text(panel), /Build button stayed grey|Mira|3 pm/u);
      const box = panel.querySelector("[data-report-text]");
      if (state === "sent") {
        assert.equal(box, null);
        assert.match(text(panel), /Thanks, it’s been sent\./u);
        continue;
      }
      assert.equal(box.attrs.disabled, undefined, "the text box is live");
      assert.equal(box.value, "Typed words");
      assert.equal(box.readOnly, state === "sending");
      assert.equal(box.attrs.rows, "5");
      assert.equal(box.attrs.placeholder, "What went wrong? What were you trying to do?");
      assert.match(text(panel), /We’ll include the mode, page, app version and your role\./u);
      const send = panel.querySelector("[data-report-send]");
      assert.equal(send.attrs.disabled !== undefined, ["empty", "sending", "offline"].includes(state), state);
      assert.equal(text(send), state === "sending" ? "Sending…" : "Send");
      assert.equal(text(panel.querySelector("[data-report-cancel]")), "Cancel");
      if (state === "failed") assert.match(text(panel), /Couldn’t send\. Your text is kept\.Try again/u);
      if (state === "offline") assert.match(text(panel), /You’re offline\. Try again when you’re back\./u);
    }
    assert.equal(text(renderReportTip(fake, viewport)), "Report a problem");
    assert.equal(renderReportTip(fake, viewport).attrs.role, "tooltip");
  }
  for (const state of states) assert.ok(Object.keys(reportValues(state, "x")).length > 5);
});

test("the header's bug button opens the panel, sends to the endpoint and shows each state", { timeout: 120_000 }, async () => {
  const { chromium } = await import("playwright");
  const { startStaticServer, LAUNCH_ARGS } = await import("../visual-fidelity-capture.mjs");
  const server = await startStaticServer(REPOSITORY_ROOT);
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  try {
    const page = await browser.newPage();
    await page.goto(server.baseUrl + "/package.json");
    await page.setContent("<!doctype html><div id=host></div><p id=outside>outside</p>");
    const run = (body) => page.evaluate(body);
    await run(async () => {
      const base = "/packages/project-service-host/browser/next/";
      const { renderHeader } = await import(base + "z10-header.js");
      const { headerModel } = await import(base + "z10-header-model.js");
      const { createReportController } = await import(base + "z10-report.js");
      const receipt = { project: { title: "Saved title", projectId: "11111111-2222-4333-8444-555555555555" },
        headerContext: { mode: "account", role: "viewer" } };
      const host = document.getElementById("host");
      host.append(renderHeader(document, "1280x800", headerModel(receipt)));
      const timers = [];
      window.calls = [];
      window.answer = null;
      window.online = true;
      const report = createReportController({
        document,
        context: () => ({ projectId: receipt.project.projectId, headers: { "X-VERA-Authoring": "1", "X-VERA-CSRF": "token" } }),
        request: (path, init) => new Promise((resolve, reject) => {
          window.calls.push({ path, init: { ...init, body: JSON.parse(init.body) } });
          window.answer = { resolve, reject };
        }),
        navigator: { get onLine() { return window.online; } },
        timers: { setTimeout: (fn) => timers.push(fn) },
        location: { pathname: "/next/", search: "?project=x" },
      });
      report.attach(host.querySelector('[data-popwrap="report"]'), "1280x800");
      report.start();
      window.report = report;
      window.flushTimers = () => timers.splice(0).forEach(fn => fn());
    });
    const shown = () => page.evaluate(() => window.report.state().shown);
    const bug = page.locator("[data-report]");
    assert.equal(await bug.getAttribute("aria-disabled"), null, "a Viewer can report");

    await bug.hover();
    assert.equal(await page.locator("[data-report-tip]").textContent(), "Report a problem");
    assert.equal(await bug.getAttribute("aria-describedby"), "report-tip");
    await page.mouse.move(0, 400);
    assert.equal(await page.locator("[data-report-tip]").count(), 0);
    await bug.focus();
    assert.equal(await page.locator("[data-report-tip]").count(), 1, "tooltip on keyboard focus");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("[data-report-tip]").count(), 0, "Escape hides it");

    await bug.click();
    assert.equal(await shown(), "empty");
    assert.equal(await bug.getAttribute("aria-expanded"), "true");
    assert.equal(await page.locator("[data-report-tip]").count(), 0);
    assert.ok(await page.locator("[data-report-text]").evaluate(el => el === document.activeElement));
    assert.ok(await page.locator("[data-report-send]").isDisabled());

    await page.keyboard.type("The build stalled");
    assert.equal(await shown(), "typing");
    const box = page.locator("[data-report-text]");
    assert.ok(await box.evaluate(el => el === document.activeElement), "focus kept across the state change");
    await page.keyboard.type(".");
    assert.equal(await box.inputValue(), "The build stalled.");
    assert.ok(!(await page.locator("[data-report-send]").isDisabled()));

    await page.locator("[data-report-send]").click();
    assert.equal(await shown(), "sending");
    assert.ok(await page.locator("[data-report-text]").evaluate(el => el.readOnly));
    const [call] = await page.evaluate(() => window.calls);
    assert.equal(call.path, "/api/problem-reports");
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.credentials, "same-origin");
    assert.deepEqual(call.init.headers, { "X-VERA-Authoring": "1", "X-VERA-CSRF": "token", "Content-Type": "application/json" });
    assert.deepEqual(call.init.body, { projectId: "11111111-2222-4333-8444-555555555555", description: "The build stalled.",
      context: { mode: "authoring", page: "/next/?project=x", appVersion: "authoring-next" } });

    await page.evaluate(() => window.answer.resolve({ status: 502 }));
    await page.waitForFunction(() => window.report.state().shown === "failed");
    assert.equal(await page.locator("[data-report-text]").inputValue(), "The build stalled.", "text kept");
    assert.ok(await page.locator("[data-report-text]").evaluate(el => el === document.activeElement));
    assert.equal(await page.locator("[data-report-failed]").getAttribute("role"), "alert");

    await page.evaluate(() => { window.online = false; window.dispatchEvent(new Event("offline")); });
    assert.equal(await shown(), "offline");
    assert.ok(await page.locator("[data-report-send]").isDisabled());
    assert.equal(await page.locator("[data-report-text]").inputValue(), "The build stalled.");
    await page.evaluate(() => { window.online = true; window.dispatchEvent(new Event("online")); });
    assert.equal(await shown(), "failed");

    await page.locator("[data-report-retry]").click();
    assert.equal(await shown(), "sending");
    await page.evaluate(() => window.answer.resolve({ status: 201 }));
    await page.waitForFunction(() => window.report.state().shown === "sent");
    assert.match(await page.locator("[data-report-sent]").textContent(), /Thanks, it’s been sent\./u);
    await page.evaluate(() => window.flushTimers());
    assert.equal(await page.locator('[data-pop="report"]').count(), 0, "closes on its own");
    assert.ok(await bug.evaluate(el => el === document.activeElement), "focus returns to the button");
    assert.equal(await page.evaluate(() => window.report.state().text), "");

    // A network error is a failed send too; Escape closes and keeps the text; Cancel discards it.
    await bug.click();
    await page.keyboard.type("Second");
    await page.locator("[data-report-send]").click();
    await page.evaluate(() => window.answer.reject(new Error("offline")));
    await page.waitForFunction(() => window.report.state().shown === "failed");
    await page.keyboard.type("!");
    assert.equal(await shown(), "typing", "typing after a failure clears it");
    await page.keyboard.press("Escape");
    assert.equal(await page.locator('[data-pop="report"]').count(), 0);
    assert.ok(await bug.evaluate(el => el === document.activeElement));
    await bug.click();
    assert.equal(await page.locator("[data-report-text]").inputValue(), "Second!");
    await page.locator("#outside").click();
    assert.equal(await page.locator('[data-pop="report"]').count(), 0, "a click outside closes it");
    await bug.click();
    await page.locator("[data-report-cancel]").click();
    await bug.click();
    assert.equal(await shown(), "empty", "Cancel discards the text");
    // Tab stays inside the panel.
    await page.keyboard.type("x");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    assert.ok(await page.locator("[data-report-text]").evaluate(el => el === document.activeElement));
    assert.equal(await page.evaluate(() => window.calls.length), 3, "send, Try again, second send");
  } finally {
    await browser.close();
    await server.close();
  }
});
