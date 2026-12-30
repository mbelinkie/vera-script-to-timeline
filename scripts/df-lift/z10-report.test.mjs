// Report a problem (#1138): every lifted panel state binds, and the controller
// opens, sends to #1396's endpoint and shows each r3 state in a real browser.
/* global document, window, Event, InputEvent, CompositionEvent, URLSearchParams */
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
    const run = (body) => page.evaluate(body);
    const mount = async () => {
      await page.setContent("<!doctype html><div id=host></div><p id=outside>outside</p>");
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
    };
    await mount();
    const waitForCalls = (count) => page.waitForFunction(n => window.calls.length === n, count);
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
    await waitForCalls(1);
    const [call] = await page.evaluate(() => window.calls);
    assert.equal(call.path, "/api/problem-reports");
    assert.equal(call.init.method, "POST");
    assert.equal(call.init.credentials, "same-origin");
    assert.deepEqual(call.init.headers, { "X-VERA-Authoring": "1", "X-VERA-CSRF": "token", "Content-Type": "application/json" });
    const { submissionId, ...report } = call.init.body;
    assert.match(submissionId, /^[0-9a-f-]{36}$/u);
    assert.deepEqual(report, { projectId: "11111111-2222-4333-8444-555555555555", description: "The build stalled.",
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
    await waitForCalls(2);
    assert.equal(await page.evaluate(() => window.calls.at(-1).init.body.submissionId), submissionId);
    await page.evaluate(() => window.answer.resolve({ status: 502 }));
    await page.waitForFunction(() => window.report.state().shown === "failed");

    await page.reload();
    await mount();
    await bug.click();
    assert.equal(await shown(), "empty", "report text was kept out of storage");
    await box.fill("The build stalled.");
    await page.locator("[data-report-send]").click();
    await waitForCalls(1);
    assert.equal(await page.evaluate(() => window.calls.at(-1).init.body.submissionId), submissionId);
    await page.evaluate(() => window.answer.resolve({ status: 201 }));
    await page.waitForFunction(() => window.report.state().shown === "sent");
    assert.match(await page.locator("[data-report-sent]").textContent(), /Thanks, it’s been sent\./u);
    assert.ok(await page.locator('[data-pop="report"]').evaluate(el => el === document.activeElement), "focus stays in the panel");
    await page.evaluate(() => window.flushTimers());
    assert.equal(await page.locator('[data-pop="report"]').count(), 0, "closes on its own");
    assert.ok(await bug.evaluate(el => el === document.activeElement), "focus returns to the button");
    assert.equal(await page.evaluate(() => window.report.state().text), "");

    // An input method's composition is not interrupted: the box is redrawn only when it ends.
    await bug.click();
    const composing = await page.locator("[data-report-text]").evaluate(box => {
      box.value = "あ";
      box.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing: true }));
      const same = document.querySelector("[data-report-text]") === box;
      box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      return same;
    });
    assert.ok(composing, "the box is not replaced mid-composition");
    assert.equal(await shown(), "typing", "and the state follows when it ends");
    await page.locator("[data-report-cancel]").click();

    // A network error is a failed send too; Escape closes and keeps the text; Cancel discards it.
    await bug.click();
    await box.fill("The build stalled.");
    await page.locator("[data-report-send]").click();
    await waitForCalls(2);
    assert.notEqual(await page.evaluate(() => window.calls.at(-1).init.body.submissionId), submissionId);
    await page.evaluate(() => window.answer.reject(new Error("offline")));
    await page.waitForFunction(() => window.report.state().shown === "failed");
    await box.fill("Second!");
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
    assert.equal(await page.evaluate(() => window.calls.length), 2, "retry after reload and new send");
  } finally {
    await browser.close();
    await server.close();
  }
});

// Review on #1452: leaving a narration row remounts every region. Pressing the bug button
// must not start that remount, and a remount or a viewport switch must not lose the panel.
test("Report a problem survives a script remount and a viewport switch", { timeout: 120_000 }, async () => {
  const { chromium } = await import("playwright");
  const { startStaticServer, LAUNCH_ARGS } = await import("../visual-fidelity-capture.mjs");
  const server = await startStaticServer(REPOSITORY_ROOT);
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  try {
    const page = await browser.newPage();
    await page.goto(server.baseUrl + "/package.json");
    await page.setContent("<!doctype html><p id=prose contenteditable>Narration</p><nav id=shell><div id=host></div></nav>");
    await page.evaluate(async () => {
      const { mountHeader, headerReport } = await import("/packages/project-service-host/browser/next/z10-header.js");
      const receipt = { project: { title: "Saved title", projectId: "11111111-2222-4333-8444-555555555555" },
        headerContext: { mode: "local", role: "editor" }, requestHeaders: { "X-VERA-Authoring": "1" } };
      const listeners = [];
      window.media = { matches: false, addEventListener: (_n, fn) => listeners.push(fn),
        removeEventListener: (_n, fn) => listeners.splice(listeners.indexOf(fn), 1), fire: () => listeners.forEach(fn => fn()) };
      const host = document.getElementById("host");
      window.leaves = 0;
      // The script's own rule (z50-typing): leaving a narration row remounts the regions.
      window.remount = () => {
        window.cleanup();
        document.getElementById("shell").before(host); // the header shell moves its anchor
        document.getElementById("shell").append(host);
        window.cleanup = mountHeader(host, receipt, window.media);
      };
      document.getElementById("prose").addEventListener("focusout", () => { window.leaves += 1; window.remount(); });
      window.cleanup = mountHeader(host, receipt, window.media);
      window.report = () => headerReport(host).state();
    });
    await page.locator("#prose").click();
    await page.keyboard.type(" more");
    await page.locator("[data-report]").click();
    assert.equal(await page.evaluate(() => window.report().shown), "empty", "the first click opens the panel");
    assert.equal(await page.evaluate(() => window.leaves), 1, "focus left the row for the text box, not on the press");
    assert.ok(await page.locator("[data-report-text]").evaluate(el => el === document.activeElement), "focus is in the text box");
    await page.keyboard.type("Lost?");
    await page.evaluate(() => window.remount());
    assert.equal(await page.locator("[data-report-text]").inputValue(), "Lost?", "a remount keeps the text");
    assert.ok(await page.locator("[data-report-text]").evaluate(el => el === document.activeElement), "and the focus");
    await page.keyboard.type(" No");
    await page.evaluate(() => { window.media.matches = true; window.media.fire(); });
    assert.equal(await page.locator('[data-pop="report"]').getAttribute("data-df-variant"), "1024x768");
    assert.ok(await page.locator("[data-report-text]").evaluate(el => el === document.activeElement), "a viewport switch keeps focus");
    await page.keyboard.type(".");
    assert.equal(await page.locator("[data-report-text]").inputValue(), "Lost? No.");
    assert.equal(await page.locator("[data-report]").count(), 1);
  } finally {
    await browser.close();
    await server.close();
  }
});

// Unlike the synchronous attachment test above, hold a real runtime state-CSS
// fetch after the script owner has been disposed. Keyboard events must still
// reach the *same connected* textarea while the new script is unavailable.
test("live header accepts keyboard input throughout a held script redraw", { timeout: 120_000 }, async () => {
  const { chromium } = await import("playwright");
  const { startStaticServer, LAUNCH_ARGS } = await import("../visual-fidelity-capture.mjs");
  const server = await startStaticServer(REPOSITORY_ROOT);
  const browser = await chromium.launch({ headless: true, args: LAUNCH_ARGS });
  let release;
  const held = new Promise(resolve => { release = resolve; });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    const base = "/packages/project-service-host/browser/next/";
    await page.goto(server.baseUrl + "/package.json");
    await page.setContent(`<!doctype html><base href="${server.baseUrl + base}"><main id=frame><p id=status></p></main>`);
    await page.route("**/test-redraw-base.css", route => route.fulfill({ contentType: "text/css", body: ".test-redraw {}" }));
    let entered;
    const gap = new Promise(resolve => { entered = resolve; });
    await page.route("**/test-redraw-held.css", async route => {
      entered();
      await held;
      await route.fulfill({ contentType: "text/css", body: ".test-redraw {}" });
    });
    await page.evaluate(async base => {
      const { createRegionRuntime, loadStyles } = await import(base + "region-runtime.js");
      const { default: header } = await import(base + "10-z10-header.region.js");
      const receipt = { project: { title: "Saved title", projectId: "11111111-2222-4333-8444-555555555555" },
        headerContext: { mode: "local", role: "editor" }, requestHeaders: { "X-VERA-Authoring": "1" }, head: { revision: 1 } };
      const compact = document.defaultView.matchMedia("(max-width: 1024px)");
      const runtime = createRegionRuntime({ document, frame: document.getElementById("frame"),
        status: document.getElementById("status"), compact, params: new URLSearchParams() }, [header, {
        id: "test-script", styleOrder: 100, styles: ["test-redraw-base.css"],
        prepare(ctx) { ctx.anchor("row2", "div", "row2"); },
        styleStates(ctx) { return [{ styleFiles: { base: "test-redraw-base.css",
          delta: ctx.savedProject.head.revision === 2 ? "test-redraw-held.css" : null } }]; },
        mount(ctx) {
          const row = ctx.requireSlot("row2");
          row.textContent = String(ctx.savedProject.head.revision);
          ctx.defer(() => row.replaceChildren());
        },
      }]);
      await loadStyles(document, runtime.prepare());
      await runtime.loadStateStyles(receipt);
      await runtime.mount(receipt);
      window.startScriptRedraw = () => {
        const next = { ...receipt, head: { revision: 2 } };
        window.originalNav = document.querySelector("[data-product-nav]");
        window.originalBox = document.querySelector("[data-report-text]");
        // The same production runtime method app.js calls on script edits.
        window.redraw = runtime.remount(next);
      };
      window.closeRuntime = () => runtime.close();
    }, base);
    await page.locator("[data-report]").click();
    await page.keyboard.type("before after");
    await page.locator("[data-report-text]").evaluate(box => box.setSelectionRange(7, 7));
    await page.evaluate(() => window.startScriptRedraw());
    await gap;
    const snapshot = () => page.evaluate(() => ({
      connected: window.originalBox.isConnected, focused: document.activeElement === window.originalBox,
      sameNav: document.querySelector("[data-product-nav]") === window.originalNav,
      value: window.originalBox.value, selection: [window.originalBox.selectionStart, window.originalBox.selectionEnd],
      row: document.getElementById("row2").textContent,
    }));
    assert.deepEqual(await snapshot(), { connected: true, focused: true, sameNav: true,
      value: "before after", selection: [7, 7], row: "" });
    await page.keyboard.type("during ");
    assert.deepEqual(await snapshot(), { connected: true, focused: true, sameNav: true,
      value: "before during after", selection: [14, 14], row: "" });
    release();
    await page.evaluate(() => window.redraw);
    assert.deepEqual(await snapshot(), { connected: true, focused: true, sameNav: true,
      value: "before during after", selection: [14, 14], row: "2" });
    await page.keyboard.type("still ");
    assert.equal(await page.locator("[data-report-text]").inputValue(), "before during still after");
    assert.equal(await page.locator("[data-report]").count(), 1);
    await page.evaluate(() => window.closeRuntime());
    assert.equal(await page.locator("[data-report]").count(), 0);
  } finally {
    release();
    await browser.close();
    await server.close();
  }
});
