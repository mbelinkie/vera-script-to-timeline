/* global document, performance, PerformanceObserver, requestAnimationFrame, Event, URLSearchParams */
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";
import { expectedLibrary, libraryFixture, percentiles, projectId, sizes } from "./library-scale-fixture.mjs";

// Isolated real Library mount: projected, synthetic catalog, production Z40/41/42/55
// renderers and styles, no native media or account. Existing seeded authorization
// and full-page fidelity gates remain mandatory. One Chromium measures every
// named source with the same fixture and oracle. Opens alternate between the
// sources (A B, then B A) so a machine that slows down slows both alike.
// Usage: library-scale-browser.mjs [--size=N] [--opens=N] [label=checkout ...]
const args = process.argv.slice(2);
const option = name => args.find(arg => arg.startsWith("--" + name + "="))?.split("=")[1];
const opens = Number(option("opens") ?? 5);
assert.ok(Number.isInteger(opens) && opens > 0, "--opens must be a positive whole number");
const measuredSizes = option("size") ? [Number(option("size"))] : sizes;
const named = args.filter(arg => !arg.startsWith("--")).map(arg => [arg.slice(0, arg.indexOf("=")), resolve(arg.slice(arg.indexOf("=") + 1))]);
const sources = named.length ? named : [["checkout", fileURLToPath(new URL("../../", import.meta.url))]];
const origin = "https://library-benchmark.invalid";
const actorId = "00000000-0000-4000-8000-000000000002";
const initial = { kind: "all", use: "all", query: "", sort: "new" };
const { chromium } = await import("playwright");
const browser = await chromium.launch({ headless: true });

async function snapshot(page) {
  return page.evaluate(() => {
    const panel = document.querySelector("#next-side-panel"), nodes = [...panel.querySelectorAll("[data-z41-card]")];
    const ids = (cards, key) => cards.filter(node => node.getClientRects().length > 0).map(node => node.getAttribute(key));
    return { order: nodes.map(node => node.getAttribute("data-z41-card")), footage: ids(nodes, "data-z41-card"),
      quotes: ids([...panel.querySelectorAll("[data-z42-card]")], "data-z42-card"),
      count: panel.querySelector("[data-fp-count]").textContent.trim() };
  });
}

async function measure(page, operation) {
  return page.evaluate(async ({ type, value }) => {
    const panel = document.querySelector("#next-side-panel"), start = performance.now();
    if (type === "query") {
      const input = panel.querySelector("[data-fp-q]");
      input.focus({ preventScroll: true }); input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    } else if (type === "sort") {
      const select = panel.querySelector("[data-fp-sort]");
      select.focus({ preventScroll: true }); select.value = value;
      select.dispatchEvent(new Event("change", { bubbles: true }));
    } else if (type === "scroll") panel.scrollTop = value ? panel.scrollHeight : 0;
    else {
      const button = panel.querySelector(`[${type === "kind" ? "data-q30kind" : "data-fp-use"}="${value}"]`);
      button.focus({ preventScroll: true }); button.click();
    }
    // The Library's own script, including the observer pass it queues. Frames
    // come every 16.7 ms, so elapsed alone hides or exaggerates small changes.
    await null;
    const work = performance.now() - start;
    // Double rAF includes a rendering opportunity; this is an input-to-frame
    // proxy, not a physical display measurement. Correct state is asserted
    // immediately after it, outside the timing interval.
    await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
    const elapsed = performance.now() - start;
    const focused = document.activeElement;
    return { elapsed, work, focused: focused?.getAttribute(type === "query" ? "data-fp-q" : type === "sort" ? "data-fp-sort" :
      type === "kind" ? "data-q30kind" : "data-fp-use"), scrollTop: panel.scrollTop };
  }, operation);
}

// Search and clear, or two sort orders, cost very different amounts. Pooling
// them makes a median that jumps between the two, so keep every step apart.
const stepName = (type, value) => type === "query" ? (value ? "search" : "clear search")
  : type === "scroll" ? "scroll" : type + " " + value;

async function measureOpen(source, fixture, record) {
  const assets = resolve(source, "packages/project-service-host/browser/next");
  const add = (key, elapsed) => (record.samples[key] ??= []).push(elapsed);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const requests = [], errors = [];
  page.on("pageerror", error => errors.push(String(error)));
  try {
    await page.route("**/*", async route => {
      const request = route.request(), url = new URL(request.url());
      if (url.origin !== origin) {
        errors.push("Unexpected external origin: " + url.origin);
        return route.abort();
      }
      requests.push({ path: url.pathname, method: request.method(), body: request.postDataJSON?.() });
      if (url.pathname === "/next/benchmark.html") return route.fulfill({ contentType: "text/html", body:
        '<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0}#frame{width:1280px;height:800px;display:flex}#next-body-row{flex:1;min-height:0}#next-side-panel{height:800px;overflow-y:auto}</style></head><body><main id="frame"></main></body></html>' });
      if (url.pathname === `/authoring/projects/${projectId}/access`) return route.fulfill({ json: { actorId, role: "producer", membershipVersion: 1 } });
      if (url.pathname === "/authoring/research-library-media") return route.fulfill({ status: 404, json: { error: "synthetic unavailable media" } });
      if (/^\/next\/[a-zA-Z0-9_.-]+\.(?:js|css)$/u.test(url.pathname)) {
        return route.fulfill({ path: resolve(assets, url.pathname.split("/").at(-1)),
          contentType: url.pathname.endsWith(".css") ? "text/css" : "text/javascript" });
      }
      return route.fulfill({ status: 404 });
    });
    await page.goto(origin + "/next/benchmark.html");
    const opened = await page.evaluate(async ({ fixture, projectId, actorId }) => {
      const start = performance.now(), longTasks = [];
      const observer = new PerformanceObserver(list => longTasks.push(...list.getEntries().map(e => e.duration)));
      observer.observe({ type: "longtask", buffered: false });
      const [{ default: z40 }, { default: z41 }, { default: z42 }, { default: z55 }, { createBodyRow },
        { loadStyles, loadStateStyleBatch, orderedStyles }, { footageTemplate }, { mountLibraryQuotes }] = await Promise.all([
        import("/next/96-z40-library.region.js"), import("/next/97-z41-library-footage.region.js"),
        import("/next/99-z42-quotes.region.js"), import("/next/99-z55-library-player.region.js"),
        import("/next/body-row.js"), import("/next/region-runtime.js"), import("/next/z41-library-footage.js"), import("/next/z42-quotes.js"),
      ]);
      const frame = document.querySelector("#frame"), viewport = "1280x800";
      const { row, splitter, panel } = createBodyRow(document, viewport);
      const filler = document.createElement("div"); filler.style.flex = "1";
      row.append(filler, splitter, panel); frame.append(row);
      const savedProject = { project: { projectId }, actorId, requestHeaders: { "X-VERA-Authoring": "1" },
        headerContext: { role: "producer" }, libraryFootage: { status: "available", projectId, cards: fixture.footage } };
      const slots = new Map([["sidePanel", panel]]), cleanup = [];
      const ctx = { document, frame, slots, savedProject, params: new URLSearchParams({ project: projectId }),
        viewport: () => viewport, requireSlot: key => slots.get(key), onResize() {}, defer: fn => cleanup.push(fn) };
      await loadStyles(document, ["dfz-body-row.generated.css", "dfz-side-divider.generated.css", "dfz-side-panel.generated.css", ...orderedStyles([z40, z41, z42, z55])]);
      await loadStateStyleBatch(document, [...z40.styleStates(ctx), ...new Set(fixture.footage.map(footageTemplate)), ...z42.styleStates(ctx)]);
      z40.mount(ctx); z41.mount(ctx);
      await mountLibraryQuotes(ctx, async () => ({ status: "available", cards: fixture.quotes }));
      z55.mount(ctx);
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
      globalThis.libraryScale = { observer, longTasks, cleanup };
      return { elapsed: performance.now() - start, domNodes: panel.querySelectorAll("*").length };
    }, { fixture, projectId, actorId });
    add("open", opened.elapsed);
    let filters = { ...initial };
    assert.deepEqual(await snapshot(page), expectedLibrary(fixture, filters));
    const mountedRequests = requests.length;
    const selected = fixture.footage.find(c => c.scriptCount > 0 && c.transcript.startsWith("Harbor"));
    await page.locator(`[data-z41-card="${selected.id}"] [data-ftitle]`).click();
    await page.locator(".z55-status").filter({ hasText: "Verified Library media unavailable" }).waitFor();
    const media = requests.filter(r => r.path === "/authoring/research-library-media");
    assert.equal(media.length, 1);
    assert.equal(media[0].body.clipId, selected.id);
    const player = await page.locator(".z55-player").elementHandle();
    const selectedNode = await page.locator(`[data-z41-card="${selected.id}"]`).elementHandle();
    const filterRequests = requests.length;
    const steps = [["query", "Harbor testimony"], ["use", "used"], ["sort", "title"], ["sort", "old"],
      ["query", ""], ["use", "all"], ["sort", "new"], ["scroll", 1], ["scroll", 0]];
    for (let repetition = 0; repetition < 4; repetition++) {
      for (const [type, value] of steps) {
        const result = await measure(page, { type, value });
        add(stepName(type, value), result.elapsed);
        if (type !== "scroll") add(stepName(type, value) + ", script only", result.work);
        if (type !== "scroll") filters[type] = value;
        assert.deepEqual(await snapshot(page), expectedLibrary(fixture, filters));
        if (type === "query" || type === "sort") assert.equal(result.focused, "1", "control retained keyboard focus");
        if (type === "use") assert.equal(result.focused, value, "Usage radio retained keyboard focus");
        if (type === "scroll") assert.equal(result.scrollTop > 0, Boolean(value));
        assert.ok(await player.evaluate(node => node.isConnected), "still-visible selected clip retains its player");
        assert.ok(await selectedNode.evaluate(node => node.isConnected), "selected card retains identity");
      }
    }
    // Hiding the selected clip intentionally closes its player; it must not
    // silently select a different card or resurrect on the next Show change.
    for (const value of ["quotes", "footage", "all"]) {
      const result = await measure(page, { type: "kind", value });
      add(stepName("kind", value), result.elapsed); filters.kind = value;
      add(stepName("kind", value) + ", script only", result.work);
      assert.deepEqual(await snapshot(page), expectedLibrary(fixture, filters));
      assert.equal(result.focused, value);
      assert.equal(await page.locator(".z55-player").count(), 0);
    }
    assert.equal(requests.length, filterRequests, "filter/sort/scroll must not refetch data or styles");
    const longTasks = await page.evaluate(() => {
      const { observer, longTasks, cleanup } = globalThis.libraryScale;
      longTasks.push(...observer.takeRecords().map(e => e.duration)); observer.disconnect();
      for (const fn of cleanup.reverse()) fn();
      return longTasks;
    });
    assert.deepEqual(errors, []);
    record.observations.push({ domNodes: opened.domNodes, mountAssetRequests: mountedRequests, selectionRequests: filterRequests - mountedRequests,
      interactionRequests: requests.length - filterRequests, longTasks: { scope: "whole observed workload including correctness snapshots", count: longTasks.length, durationsMs: longTasks } });
  } finally { await page.close(); }
}

try {
  for (const size of measuredSizes) {
    const fixture = libraryFixture(size);
    const records = new Map(sources.map(([label]) => [label, { samples: {}, observations: [] }]));
    // One uncounted open per source: the first page of a new browser is slower.
    for (const [, source] of sources) await measureOpen(source, fixture, { samples: {}, observations: [] });
    for (let iteration = 0; iteration < opens; iteration++) {
      for (const [label, source] of iteration % 2 ? [...sources].reverse() : sources) {
        await measureOpen(source, fixture, records.get(label));
      }
    }
    for (const [label, source] of sources) {
      const { samples, observations } = records.get(label);
      console.log(JSON.stringify({ size, label, source, opens, chromium: browser.version(), fixture: "projected-catalog isolated real mounts; media unavailable",
        timingsMs: Object.fromEntries(Object.entries(samples).map(([key, values]) => [key, percentiles(values)])), samples, observations }));
    }
  }
} finally { await browser.close(); }
