/* global document, URL */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { chromium } from "playwright";
import { LAUNCH_ARGS } from "../visual-fidelity-capture.mjs";
import { enrolledContext, withSeed } from "./measure-seed.mjs";
import { waitForAsync } from "./wait-async.mjs";

const stepTimeout = 30_000;
const ready = '#next-frame[data-state="ready"]';
const states = [
  ["default", {}, [40, 41, 42], [43, 44, 45, 60, 62, 70, 72], "#next-side-panel > [data-fpanel]"],
  ["stash", {panel: "stash"}, [44], [40, 41, 42, 43, 45, 60, 62, 70, 72], "#next-side-panel > [data-cmt-stash]"],
  ["comments", {panel: "comments"}, [45], [40, 41, 42, 43, 44, 60, 62, 70, 72], "[data-z45-comments-panel]"],
  ["music", {float: "music"}, [40, 41, 42, 70], [43, 44, 45, 60, 62, 72], "[data-z70-dark-panel]"],
  ["lower-third", {float: "lower-third"}, [40, 41, 42, 70, 72], [43, 44, 45, 60, 62], "[data-z72-panel]"],
  ["history", {float: "history"}, [40, 41, 42, 62], [43, 44, 45, 60, 70, 72], "[data-z62-history]"],
];

function address(origin, projectId, query = {}) {
  const url = new URL("/next/", origin);
  url.searchParams.set("project", projectId);
  for (const [key, value] of Object.entries(query)) url.searchParams.set(key, value);
  return url.href;
}

function observe(next, origin) {
  const requests = [], failures = [], bodies = [];
  const localStyle = request => ["stylesheet", "fetch"].includes(request.resourceType()) &&
    new URL(request.url()).origin === origin && new URL(request.url()).pathname.startsWith("/next/") && new URL(request.url()).pathname.endsWith(".css");
  next.on("request", request => {
    if (localStyle(request)) requests.push(new URL(request.url()).pathname);
  });
  next.on("requestfailed", request => {
    if (localStyle(request)) failures.push(request.url());
  });
  next.on("response", response => {
    if (localStyle(response.request())) {
      bodies.push(response.body().then(body => ({
        path: new URL(response.url()).pathname, status: response.status(), bytes: body.byteLength,
      })));
    }
  });
  return { requests, failures, bodies };
}

async function receipt(next, saved) {
  await next.locator(ready).waitFor({ timeout: 30_000 });
  assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
}

async function sheets(next) {
  return next.evaluate(() => ({
    links: [...document.querySelectorAll('head link[rel="stylesheet"]')].map(node => ({
      path: new URL(node.href).pathname, loaded: Boolean(node.sheet)
    })).filter(node => node.path.startsWith("/next/")),
    aggregate: document.adoptedStyleSheets.map(sheet => [...sheet.cssRules].map(rule => rule.cssText)),
  }));
}

// Every lifted element must arrive with its stylesheet already installed: a mount
// ahead of its CSS would paint unstyled. Mutation records are delivered before the
// next paint. "late" counts lifts whose CSS came after the element, "never" those
// whose shared base was missing. A state with no declarations of its own has no CSS.
function watchFirstPaint() {
  const names = new WeakMap(), arrivals = [];
  const installed = () => {
    const found = new Set();
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) {
      if (!names.has(sheet)) {
        const own = new Set();
        try {
          for (const rule of sheet.cssRules) {
            for (const [, name] of (rule.selectorText ?? "").matchAll(/\[data-df-(?:lift|family)="([^"]+)"\]/gu)) own.add(name);
          }
        } catch { continue; }
        names.set(sheet, own);
      }
      for (const name of names.get(sheet)) found.add(name);
    }
    return found;
  };
  new globalThis.MutationObserver(records => {
    let known;
    for (const record of records) for (const node of record.addedNodes) {
      if (node.nodeType !== 1) continue;
      for (const el of [node, ...node.querySelectorAll("[data-df-lift]")]) {
        const lift = el.getAttribute("data-df-lift");
        if (!lift) continue;
        known ??= installed();
        const family = el.getAttribute("data-df-family");
        arrivals.push({ lift, family, lifted: known.has(lift), based: !family || known.has(family) });
      }
    }
  }).observe(document, { childList: true, subtree: true });
  globalThis.liftArrivals = () => {
    const known = installed();
    const unique = list => [...new Set(list.map(entry => entry.lift))];
    return { count: arrivals.length,
      late: unique(arrivals.filter(entry => !entry.lifted && known.has(entry.lift))),
      never: unique(arrivals.filter(entry => !entry.based || (!entry.family && !entry.lifted))) };
  };
}

// One tab, the real controls: every panel opens, closes and opens again looking the same.
async function reopenPanels({ browser, page, origin, projectId, saved, stage }) {
  const panels = { library: "#next-side-panel > [data-fpanel]", stash: "#next-side-panel > [data-cmt-stash]",
    comments: "[data-z45-comments-panel]", history: "[data-z62-history]" };
  await Promise.all([{width: 1280, height: 800}, {width: 1024, height: 768}].map(async size => {
    const context = await enrolledContext(browser, page);
    try {
      const next = await context.newPage();
      next.setDefaultTimeout(stepTimeout);
      next.setDefaultNavigationTimeout(stepTimeout);
      await next.setViewportSize(size);
      await next.addInitScript(watchFirstPaint);
      const looks = new Map();
      const check = async name => {
        await receipt(next, saved);
        const panel = next.locator(panels[name]);
        await panel.waitFor();
        const { count, late, never } = await next.evaluate(() => globalThis.liftArrivals());
        assert.ok(count > 0, name + " mounted lifted elements");
        assert.deepEqual({ late, never }, { late: [], never: [] }, name + " mounted before its styles");
        // Keep the pointer and its hover style off the panel being compared.
        await next.mouse.move(0, 0);
        const look = await panel.evaluate(el => [el, ...el.querySelectorAll("*")].map(node => {
          const style = node.ownerDocument.defaultView.getComputedStyle(node);
          return [node.tagName, style.display, style.color, style.backgroundColor, style.font, style.padding, style.borderWidth].join("|");
        }));
        if (looks.has(name)) assert.deepEqual(look, looks.get(name), name + " looks the same when opened again");
        else looks.set(name, look);
        stage(`${size.width}: ${name}, ${look.length} elements styled`);
      };
      const press = async (control, arrived) => {
        await next.locator("#next-z11-row2 [" + control + "]").click();
        await next.waitForURL(arrived);
      };
      await next.goto(address(origin, projectId));
      await check("library");
      for (let round = 0; round < 2; round++) {
        await press("data-stash-btn", url => url.searchParams.get("panel") === "stash");
        await check("stash");
        await press("data-cmt-view-btn", url => url.searchParams.get("panel") === "comments");
        await check("comments");
        await press("data-foot-btn", url => !["stash", "comments"].includes(url.searchParams.get("panel")));
        await check("library");
        await press("data-r32hist-btn", url => url.searchParams.get("float") === "history");
        await check("history");
        await next.locator(panels.history + " [data-r32hist-close]").click();
        await next.locator(panels.history).waitFor({ state: "detached" });
        await check("library");
      }
    } finally { await context.close(); }
  }));
}

// This is a multi-context integration test, not a startup latency threshold.
// The managed six-CPU runner completed all twelve cold cases, both held-CSS
// cases and the saved edit/undo assertions just beyond 300 seconds. Allow
// headroom for the full seeded walkthrough while retaining the 30-second
// action/navigation/readiness bounds and every assertion.
test("cold region CSS requests, readiness, filter, resize and reopening", { timeout: 600_000 }, async () => {
  const started = Date.now();
  const stage = label => console.log(`${label} (+${Date.now() - started}ms)`);
  await withSeed(async ({ page, origin, projectId, saved, readSaved }) => {
    const browser = await chromium.launch({ args: LAUNCH_ARGS });
    try {
      for (const [name, query, required, forbidden, root] of states) {
        for (const size of [{width: 1280, height: 800}, {width: 1024, height: 768}]) {
          const context = await enrolledContext(browser, page);
          try {
            const next = await context.newPage();
            next.setDefaultTimeout(stepTimeout);
            next.setDefaultNavigationTimeout(stepTimeout);
            await next.setViewportSize(size);
            const traffic = observe(next, origin);
            await next.goto(address(origin, projectId, query));
            await receipt(next, saved);
            await next.locator(root).waitFor();
            await next.evaluate(() => document.fonts.ready.then(() => true));
            const installed = await sheets(next);
            const responses = await Promise.all(traffic.bodies);
            assert.deepEqual(traffic.failures, []);
            assert.equal(new Set(traffic.requests).size, traffic.requests.length, "no duplicate requests");
            assert.ok(installed.links.every(sheet => sheet.loaded) && installed.aggregate.length === 1 && installed.aggregate[0].length > 0, "ready waits for every stylesheet");
            assert.ok(responses.every(response => response.status === 200 && response.bytes > 0));
            assert.ok(installed.links.every(sheet => traffic.requests.includes(sheet.path)));
            assert.deepEqual(responses.map(response => response.path).sort(), [...traffic.requests].sort());
            for (const id of required) assert.ok(traffic.requests.some(file => file.startsWith("/next/z" + id + "-")), name + " requires Z" + id);
            const sharedHeader = ["/next/z40-library-header.generated.css", "/next/z40-library.css"];
            if (name === "stash") {
              for (const path of sharedHeader) assert.ok(traffic.requests.includes(path), "Stash mounts the shared header");
            }
            for (const id of forbidden) assert.ok(!traffic.requests.some(file => file.startsWith("/next/z" + id + "-")
              && !(name === "stash" && sharedHeader.includes(file))), name + " excludes hidden Z" + id);
            console.log(JSON.stringify({name, size, responses, total: responses.reduce((sum, entry) => sum + entry.bytes, 0)}));
            const count = traffic.requests.length;
            if (name === "default") {
              // Library owns these rules; hidden Z45 must not supply them.
              // Removing hidden CSS must not change the Library close affordance.
              const close = next.locator('#next-side-panel > [data-df-lift="z40-library-header"] [data-z40-side-close]');
              await close.hover();
              assert.equal(await close.evaluate(el => el.ownerDocument.defaultView.getComputedStyle(el).backgroundColor),
                "rgb(241, 242, 244)", "preserve base Library close hover");
              await next.keyboard.press("Tab");
              await close.focus();
              assert.equal(await close.evaluate(el => el.matches(":focus-visible")), true);
              assert.deepEqual(await close.evaluate(el => {
                const style = el.ownerDocument.defaultView.getComputedStyle(el);
                return [style.outlineStyle, style.outlineWidth, style.outlineColor, style.outlineOffset];
              }), ["solid", "2px", "rgb(196, 155, 80)", "2px"], "preserve base Library close focus ring");
              for (const kind of ["quotes", "footage", "all"]) {
                await next.locator('[data-q30kind="' + kind + '"]').click();
                assert.equal(await next.locator('[data-q30kind="' + kind + '"]').getAttribute("aria-checked"), "true");
              }
            }
            assert.equal(traffic.requests.length, count, "filter did not fetch CSS");
            const coldSize = size.width === 1280 ? "1280x800" : "1024x768";
            const otherSize = size.width === 1280 ? "1024x768" : "1280x800";
            const rowRules = (sheet, variant) => sheet.filter(rule => rule.startsWith('[data-df-lift="z20-row"][data-df-variant="' + variant + '"]'));
            assert.ok(rowRules(installed.aggregate[0], coldSize).length > 0, "cold mount has active row rules");
            assert.equal(rowRules(installed.aggregate[0], otherSize).length, 0, "cold mount omits inactive row rules");
            await next.setViewportSize(size.width === 1280 ? {width: 1024, height: 768} : {width: 1280, height: 800});
            await next.locator('#next-side-panel[data-df-variant="' + (size.width === 1280 ? "1024x768" : "1280x800") + '"]').waitFor();
            await receipt(next, saved);
            assert.equal(traffic.requests.length, count, "resize/filter did not fetch CSS");
            const expanded = await sheets(next);
            assert.deepEqual(expanded.links, installed.links);
            assert.equal(expanded.aggregate.length, 1);
            assert.deepEqual(rowRules(expanded.aggregate[0], coldSize), rowRules(installed.aggregate[0], coldSize));
            assert.ok(rowRules(expanded.aggregate[0], otherSize).length > 0, "resize restores opposite row rules");
            // The original cascade must be an ordered subsequence of the full
            // sheet; only previously inactive scoped rules may have been added.
            let i = 0;
            for (const rule of expanded.aggregate[0]) {
              if (rule === installed.aggregate[0][i]) i++;
              else {
                assert.ok(rule.startsWith('[data-df-lift=') || rule.startsWith('[data-df-family='), "resize added only lifted rules");
                assert.ok(rule.split("{", 1)[0].includes('[data-df-variant="' + otherSize + '"]'), "only inactive variant restored");
              }
            }
            assert.equal(i, installed.aggregate[0].length, "all original CSS survives in order");
            await next.setViewportSize(size);
            await next.locator('#next-side-panel[data-df-variant="' + coldSize + '"]').waitFor();
            await receipt(next, saved);
            assert.equal(traffic.requests.length, count, "reverse resize did not fetch CSS");
            assert.deepEqual(await sheets(next), expanded, "reverse resize does not duplicate or reorder CSS");
            stage(`completed cold ${name} ${size.width}x${size.height}`);
          } finally { await context.close(); }
        }
      }
      await reopenPanels({ browser, page, origin, projectId, saved, stage });
      for (const fail of [false, true]) {
        const context = await enrolledContext(browser, page);
        try {
          const next = await context.newPage();
          next.setDefaultTimeout(stepTimeout);
          next.setDefaultNavigationTimeout(stepTimeout);
          stage(`starting held stylesheet (${fail ? "error" : "success"})`);
          let requested, release;
          const seen = new Promise(resolve => { requested = resolve; });
          const held = new Promise(resolve => { release = resolve; });
          await next.route("**/next/z44-stash-base.generated.css", async route => {
            requested();
            await held;
            if (fail) await route.abort();
            else await route.continue();
          });
          try {
            await next.goto(address(origin, projectId, {panel: "stash"}), { waitUntil: "commit" });
            await Promise.race([seen, next.locator('#next-frame[data-state="ready"], #next-frame[data-state="error"]').waitFor({timeout: 30_000}).then(() => { throw Error("frame settled before required stylesheet was requested"); })]);
            assert.equal(await next.locator("#next-frame").getAttribute("data-state"), "loading");
            assert.equal(await next.locator(ready).count(), 0);
          } finally { release(); }
          if (fail) {
            await next.locator('#next-frame[data-state="error"]').waitFor({timeout: 30_000});
            assert.equal(await next.locator("#next-frame").getAttribute("data-project-id"), null);
            assert.equal(await next.evaluate(async () => (await import("/next/app.js")).currentProject() === undefined), true);
          } else await receipt(next, saved);
          stage(`completed held stylesheet (${fail ? "error" : "success"})`);
        } finally { await context.close(); }
      }
      // Use a separate synthetic project for a genuine saved edit/undo remount.
      const copyId = randomUUID();
      const copy = JSON.parse(JSON.stringify(saved.document).replaceAll(projectId, copyId));
      copy.id = randomUUID();
      const fixture = async (pathname, method = "GET", body) => {
        const result = await page.evaluate(async ({pathname, method, body}) => {
          const headers = {"X-VERA-Authoring": "1",
            "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? ""};
          if (body !== undefined) headers["Content-Type"] = "application/json";
          const response = await globalThis.fetch(pathname, {method, headers,
            body: body === undefined ? undefined : JSON.stringify(body)});
          return {status: response.status, body: await response.json()};
        }, {pathname, method, body});
        assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status);
        return result.body;
      };
      await fixture("/authoring/projects", "POST", {projectId: copyId, title: copy.title,
        clientRequestId: randomUUID(), document: copy});
      const original = await fixture("/authoring/projects/" + copyId + "/document");
      const row = original.document.activeDraft.blocks.find(block => block.type === "narration" &&
        !block.plainDirection && block.text.length > 20);
      const context = await enrolledContext(browser, page);
      try {
        const next = await context.newPage();
        next.setDefaultTimeout(stepTimeout);
        next.setDefaultNavigationTimeout(stepTimeout);
        stage("starting saved edit and undo remount");
        const traffic = observe(next, origin);
        await next.setViewportSize({width: 1280, height: 800});
        await next.goto(address(origin, copyId, {float: "music"}));
        await receipt(next, original);
        const installed = await sheets(next);
        const count = traffic.requests.length;
        const panel = next.locator("[data-z70-dark-panel]");
        await panel.waitFor();
        const prose = next.locator('[data-prose="' + row.id + '"]');
        await prose.focus();
        await prose.evaluate(el => {
          const range = el.ownerDocument.createRange();
          range.selectNodeContents(el);
          range.collapse(false);
          el.ownerDocument.getSelection().removeAllRanges();
          el.ownerDocument.getSelection().addRange(range);
        });
        await next.evaluate(async () => { globalThis.z50Edits = (await import("/next/app.js")).currentEdits; });
        const settled = text => next.waitForFunction(({id, text}) => {
          const state = globalThis.z50Edits();
          return state?.save === "saved" && state.document.activeDraft.blocks.find(block => block.id === id)?.text === text;
        }, {id: row.id, text}, {timeout: 15_000});
        await next.keyboard.type(" ahoy");
        await settled(row.text + " ahoy");
        const edited = await fixture("/authoring/projects/" + copyId + "/document");
        const editedRow = edited.document.activeDraft.blocks.find(block => block.id === row.id);
        assert.equal(editedRow.text, row.text + " ahoy");
        assert.ok(edited.revision > original.revision);
        const last = editedRow.tokens.at(-1);
        assert.equal(last.value, "ahoy");
        // Narration renders whole style runs until a word is individually
        // requested. A [data-w] selector cannot prove a normal remount.
        const previousProse = await prose.elementHandle();
        await next.keyboard.press("Escape");
        await next.waitForFunction(el => !el.isConnected, previousProse, {timeout: stepTimeout});
        await previousProse.dispose();
        await waitForAsync(next, async ({id, last, text}) => {
          const { locateWord } = await import("/next/narration-region.js");
          const mounted = document.querySelector('[data-prose="' + id + '"]');
          const point = locateWord(mounted, last.id);
          return mounted?.textContent === text && point?.node.data.slice(point.offset, point.offset + last.value.length) === last.value;
        }, {id: row.id, last, text: editedRow.text}, {timeout: stepTimeout});
        stage("completed saved edit remount");
        await panel.waitFor();
        assert.deepEqual(await sheets(next), installed);
        assert.equal(traffic.requests.length, count, "saved remount did not fetch CSS");
        await next.locator("#next-z11-row2 [data-undo]").click();
        await settled(row.text);
        await next.waitForFunction(({id, text}) => document.querySelector('[data-prose="' + id + '"]')?.textContent === text, {id: row.id, text: row.text}, {timeout: stepTimeout});
        await next.waitForFunction(() => document.activeElement?.hasAttribute("data-undo"), null, {timeout: stepTimeout});
        await panel.waitFor();
        const restored = await fixture("/authoring/projects/" + copyId + "/document");
        assert.deepEqual(restored.document, original.document);
        assert.deepEqual(await sheets(next), installed);
        assert.equal(traffic.requests.length, count, "undo remount did not fetch CSS");
        assert.deepEqual(traffic.failures, []);
        await Promise.all(traffic.bodies);
        stage("completed undo remount");
      } finally { await context.close(); }
      assert.deepEqual(await readSaved(), saved);
      stage("verified unchanged original seed");
    } finally { await browser.close(); }
  });
  stage("completed seed teardown");
});
