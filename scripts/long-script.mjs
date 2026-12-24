/* global document, localStorage, MutationObserver, performance, requestAnimationFrame, setTimeout */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { AppSession, blankNarrationRow, seedId, startHost } from "./seed-design-script.mjs";

// Whole-document edits and saves have their own larger request ceiling (#1534).
// #1578 raises the 300-row timed fixture. Keep the historical fixture available
// for same-density baseline comparisons and the separate network diagnostic.
export const LEGACY_WORDS_PER_ROW = { 300: 11, 600: 2 };
export const WORDS_PER_ROW = { 300: 15, 600: 2 };
const NARRATION = ("the harbor gate opened at dawn while the ferry crew argued about a bell " +
  "nobody could explain and the caretaker wrote every answer into a blue notebook").split(" ");

export function longScript(size, wordsPerRow = WORDS_PER_ROW[size]) {
  const fixtureKey = wordsPerRow === LEGACY_WORDS_PER_ROW[size] ? String(size) : `${size}-${wordsPerRow}`;
  const projectId = seedId("long", fixtureKey);
  const blocks = Array.from({ length: size }, (_, i) => {
    const key = fixtureKey + "-" + i;
    const row = blankNarrationRow(key);
    const words = Array.from({ length: wordsPerRow - 2 }, (_, j) => NARRATION[(i * 7 + j) % NARRATION.length]);
    row.text = [`Scene ${i}`, ...words].join(" ");
    row.tokens = [...row.text.matchAll(/\S+/gu)].map(({ 0: value, index }, j) => ({
      id: seedId(key, String(j)), value, startOffset: index, endOffset: index + value.length,
    }));
    return row;
  });
  return { schemaVersion: "script-document/v2", id: seedId("document", projectId), projectId, title: "Long script",
    activeDraft: { blocks, supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}` };
}

export function createPayload(script) {
  const { projectId, title } = script;
  return { projectId, title, clientRequestId: seedId("create", projectId),
    document: { ...script, activeDraft: { ...script.activeDraft, blocks: script.activeDraft.blocks.slice(0, 1) } } };
}

export function savePayload(script, revision) {
  return { expectedRevision: revision, clientMutationId: seedId("save", script.projectId, String(revision)), document: script };
}

const documentPath = projectId => `/authoring/projects/${projectId}/document`;

function checkReceipt(receipt, previousRevision) {
  assert.ok(Number.isSafeInteger(receipt.revision) && receipt.revision > previousRevision, "save did not advance revision");
  assert.match(receipt.digest, /^sha256:[0-9a-f]{64}$/u);
}

export async function seedLongScript(session, script) {
  const created = await session.request("/authoring/projects", "POST", createPayload(script));
  assert.equal(created.documentRevision, 0);
  const route = documentPath(script.projectId);
  const receipt = await session.request(route, "PUT", savePayload(script, created.documentRevision));
  checkReceipt(receipt, created.documentRevision);
  const head = await session.request(route);
  assert.equal(head.revision, receipt.revision);
  assert.equal(head.digest, receipt.digest);
  assert.deepEqual(head.document, script);
  return receipt;
}

async function assertSavedHead(session, script, row, text, receipt) {
  const head = await session.request(documentPath(script.projectId));
  assert.equal(head.revision, receipt.revision);
  assert.equal(head.digest, receipt.digest);
  assert.equal(head.document.id, script.id);
  assert.equal(head.document.activeDraft.blocks.length, script.activeDraft.blocks.length);
  assert.equal(head.document.activeDraft.blocks.find(b => b.id === row.id)?.text, text);
}

// Identical real writer/persistence exercise for the timed and functional cases.
async function exercise(page, session, script, initial, word, finishTrace = async () => {}) {
  const row = script.activeDraft.blocks[script.activeDraft.blocks.length / 2];
  const prose = page.locator(`[data-prose="${row.id}"]`);
  await page.evaluate(async () => {
    globalThis.readEdits = (await import("/next/app.js")).currentEdits;
    globalThis.firstRow = document.querySelector("[data-prose]");
  });
  assert.equal(await prose.textContent(), row.text);
  let receipt = initial;
  const saved = async text => {
    const handle = await page.waitForFunction(({ id, text, revision }) => {
      const state = globalThis.readEdits();
      return state.save === "saved" && state.revision > revision &&
        state.document.activeDraft.blocks.find(b => b.id === id).text === text &&
        document.querySelector(`[data-prose="${id}"]`)?.textContent === text &&
        { revision: state.revision, digest: state.digest };
    }, { id: row.id, text, revision: receipt.revision });
    const next = await handle.jsonValue();
    await handle.dispose();
    checkReceipt(next, receipt.revision);
    await assertSavedHead(session, script, row, text, next);
    receipt = next;
  };
  await prose.focus();
  await page.keyboard.press("Control+End");
  for (const key of word) {
    await page.keyboard.press(key);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  await saved(row.text + word);
  await page.keyboard.press("Control+z");
  await saved(row.text);
  await finishTrace();
  const preserved = await page.evaluate(() => globalThis.firstRow === document.querySelector("[data-prose]"));
  // Exercise the retained input handler, including its saved-text basis.
  await page.keyboard.press("x");
  await saved(row.text + "x");
  // A fresh navigation must read the persisted head, not the old writer's state.
  // This is outside the typing/Undo trace and first-load measurements.
  await page.reload();
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  assert.equal(await prose.textContent(), row.text + "x");
  const reloaded = await page.evaluate(async () => {
    const state = (await import("/next/app.js")).currentEdits();
    return { revision: state.revision, digest: state.digest, save: state.save };
  });
  assert.deepEqual(reloaded, { revision: receipt.revision, digest: receipt.digest, save: "saved" });
  return preserved;
}

const median = values => [...values].sort((a, b) => a - b)[values.length >> 1];

// Scroll is the median over `passes` of each pass's slowest frame: one runner hiccup
// cannot fail the check, while a real regression (slow in most passes) still does.
export function metrics(events, keys, frames, passes = 1) {
  const thread = events.find(e => e.name === "df-start");
  assert.ok(thread, "missing input trace");
  const timeline = events.filter(e => e.pid === thread.pid && e.tid === thread.tid).sort((a, b) => a.ts - b.ts);
  const marks = name => timeline.filter(e => e.name === "df-" + name);
  function latency(name, count) {
    const starts = marks(name);
    assert.equal(starts.length, count);
    return Math.max(...starts.map((start, i) => {
      const paint = timeline.find(e => e.name === "Paint" && e.ts > start.ts);
      assert.ok(paint && (!starts[i + 1] || paint.ts < starts[i + 1].ts), "missing paint after " + name);
      return (paint.ts + (paint.dur ?? 0) - start.ts) / 1000;
    }));
  }
  const ticks = marks("frame");
  assert.equal(ticks.length, frames * passes);
  const worst = Array.from({ length: passes }, (_, p) => {
    const pass = ticks.slice(p * frames, (p + 1) * frames);
    return Math.max(...pass.slice(1).map((e, i) => (e.ts - pass[i].ts) / 1000));
  });
  return { typing: latency("start", keys), undo: latency("undo", 1), scroll: median(worst), scrollPasses: worst };
}

export function check(result, timings = "enforce") {
  assert.equal(result.preserved, true, "Undo replaced an unchanged row");
  // "first" (until the script is painted) measured 1.44-1.70 s on CI runners at 300 and 600
  // rows, mostly one style recalculation across ~21,600 elements and 138 stylesheets.
  // #1535 asks for loaded-script paint within 1 s at both sizes. This PR measures 1.2-1.6 s on CI
  // (fastest of three loads), so the enforced limit is the original 2 s, which tightens #1563's
  // temporary 2.5 s. Reaching 1 s needs a generator change (see the held follow-up issue).
  //
  // Wall-clock budgets swing about 1.5x between GitHub's shared runners (the 600-row load took
  // 1.64-1.73 s on most runners and 2.28-2.64 s on slow ones, on the same code), so PRs and main
  // only report an over-budget timing ("report"); manual runs enforce it (Producer, 2026-12-16). Undo
  // correctness does not depend on runner speed and is always enforced.
  const over = Object.entries(BUDGETS)
    .filter(([name, limit]) => !(result[name] <= limit))
    .map(([name, limit]) => name + " exceeded " + limit + " ms" + (result.size ? " at " + result.size + " rows" : "") + " (" + result[name] + " ms)");
  if (timings === "enforce") assert.ok(over.length === 0, over.join("; "));
  return over;
}

export const BUDGETS = { typing: 100, scroll: 65, undo: 250, first: 2000 };

// Additional repeatability samples are report-only. Do not let the best of
// twenty loads silently relax the original best-of-three 2 s budget.
export function firstPaintSummary(samples) {
  assert.ok(samples.length >= 3 && samples.every(ms => Number.isFinite(ms) && ms >= 0), "invalid first-paint samples");
  const sorted = [...samples].sort((a, b) => a - b);
  const at = p => sorted[Math.ceil(sorted.length * p) - 1];
  return { first: Math.min(...samples.slice(0, 3)), count: samples.length,
    p50: at(.5), p95: at(.95), max: sorted.at(-1),
    over1000: samples.filter(ms => ms > 1000).length,
    over2000: samples.filter(ms => ms > BUDGETS.first).length };
}

export function loadOptions(env) {
  const samples = Number(env.DF80_LOAD_SAMPLES ?? 3);
  assert.ok(Number.isSafeInteger(samples) && samples >= 3 && samples <= 100, "DF80_LOAD_SAMPLES must be 3–100");
  const viewport = env.DF80_VIEWPORT;
  assert.ok(viewport === undefined || ["1280x800", "1024x768"].includes(viewport), "unsupported DF80_VIEWPORT");
  const density = Number(env.DF80_WORDS_300 ?? WORDS_PER_ROW[300]);
  assert.ok([LEGACY_WORDS_PER_ROW[300], WORDS_PER_ROW[300]].includes(density), "unsupported DF80_WORDS_300");
  const selectorStats = env.DF80_SELECTOR_STATS ?? "1";
  assert.ok(["0", "1"].includes(selectorStats), "DF80_SELECTOR_STATS must be 0 or 1");
  const [width, height] = viewport?.split("x").map(Number) ?? [];
  return { samples, density, selectorStats: selectorStats === "1", ...(viewport ? { viewport: { width, height } } : {}) };
}

// Selector stats make style recalculation far slower, so they get their own load: only the
// per-selector attempt and match counts are used, never the timings of this load.
async function selectorStats(page, cdp, events, host, projectId) {
  const before = events.length;
  try {
    await cdp.send("Tracing.start", { categories: "devtools.timeline,disabled-by-default-blink.debug" });
    await page.goto(host.origin + "/next/?project=" + projectId, { timeout: 120000 });
    await page.locator('#next-frame[data-state="ready"]').waitFor({ timeout: 120000 });
    const complete = new Promise(resolve => cdp.once("Tracing.tracingComplete", resolve));
    await cdp.send("Tracing.end");
    await complete;
    if (process.env.DF_TRACE) await writeFile(process.env.DF_TRACE + "300-selectors.json", JSON.stringify(events.slice(before)));
    const rows = new Map();
    let sample;
    for (const e of events.slice(before)) {
      for (const t of e.args?.selector_stats?.selector_timings ?? []) {
        sample ??= t;
        const key = String(t.selector ?? t["selector"]);
        const row = rows.get(key) ?? { attempts: 0, matches: 0, fastReject: 0 };
        row.attempts += Number(t["match_attempts"] ?? 0); row.matches += Number(t["match_count"] ?? 0);
        row.fastReject += Number(t["fast_reject_count"] ?? 0);
        rows.set(key, row);
      }
    }
    const worst = [...rows].sort((a, b) => b[1].attempts - a[1].attempts).slice(0, 15)
      .map(([k, v]) => k.slice(0, 100) + " attempts=" + v.attempts + " matches=" + v.matches + " fastReject=" + v.fastReject);
    console.log("selector stats sample:", JSON.stringify(sample ?? null));
    console.log("selector stats (300 rows, most match attempts):", rows.size ? worst.join(" | ") : "none emitted");
  } catch (error) {
    console.log("selector stats failed:", error.message);
  } finally { events.length = before; }
}

// Diagnostic only, after every budget measurement: one more traced load, summarised so a
// miss can be traced to its cause. It never feeds the budgets (events is restored).
async function diagnoseLoad(page, cdp, events, host, projectId, size, includeSelectorStats) {
  const before = events.length;
  try {
    await cdp.send("Profiler.enable");
    await cdp.send("Profiler.setSamplingInterval", { interval: 500 });
    await cdp.send("Profiler.start");
    await cdp.send("Tracing.start", { categories: "devtools.timeline,v8.execute,blink.user_timing" });
    await page.goto(host.origin + "/next/?project=" + projectId);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await page.waitForFunction(() => globalThis.dfPainted !== undefined);
    const complete = new Promise(resolve => cdp.once("Tracing.tracingComplete", resolve));
    await cdp.send("Tracing.end");
    await complete;
    if (process.env.DF_TRACE) await writeFile(process.env.DF_TRACE + size + "-load.json", JSON.stringify(events.slice(before)));
    const totals = {};
    for (const e of events.slice(before)) {
      if (e.ph === "X" && e.dur) totals[e.name] = (totals[e.name] ?? 0) + e.dur / 1000;
    }
    const top = Object.entries(totals).sort((a, b) => b[1] - a[1]).slice(0, 20)
      .map(([name, ms]) => name + "=" + ms.toFixed(0) + "ms").join(" ");
    const { profile } = await cdp.send("Profiler.stop");
    const self = new Map(), byId = new Map(profile.nodes.map(n => [n.id, n]));
    profile.samples.forEach((id, i) => {
      const { functionName, url, lineNumber } = byId.get(id).callFrame;
      const key = (functionName || "(anon)") + " " + url.split("/").slice(-2).join("/") + ":" + lineNumber;
      self.set(key, (self.get(key) ?? 0) + (profile.timeDeltas[i] ?? 0) / 1000);
    });
    const hot = [...self].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([k, ms]) => k + "=" + ms.toFixed(0) + "ms");
    const counts = await page.evaluate(() => {
      const rules = sheet => { try { return sheet.cssRules.length; } catch { return -1; } };
      return {
        elements: document.getElementsByTagName("*").length, sheets: document.styleSheets.length,
        adopted: document.adoptedStyleSheets.length, painted: globalThis.dfPainted,
        rules: [...document.styleSheets, ...document.adoptedStyleSheets].map(rules),
        resources: performance.getEntriesByType("resource").length,
      };
    });
    console.log(size, "load diagnostic (traced, not scored)", JSON.stringify(counts), top);
    console.log(size, "load diagnostic CPU self time:", hot.join(" | "));
    if (size === 300 && includeSelectorStats) await selectorStats(page, cdp, events, host, projectId);
  } catch (error) {
    console.log(size, "load diagnostic failed:", error.message);
  } finally { events.length = before; }
}

async function run(browser, host, session, size, options) {
  const wordsPerRow = size === 300 ? options.density : WORDS_PER_ROW[size];
  const script = longScript(size, wordsPerRow);
  const { projectId } = script;
  const initial = await seedLongScript(session, script);
  const page = await browser.newPage({ storageState: await session.page.context().storageState(),
    ...(options.viewport ? { viewport: options.viewport } : {}) });
  const viewport = page.viewportSize();
  page.on("pageerror", console.error);
  const cdp = await page.context().newCDPSession(page);
  const events = [];
  cdp.on("Tracing.dataCollected", ({ value }) => events.push(...value));
  // "first" is the time from navigation until the loaded script itself is painted,
  // not the browser's first-paint (that is the "Loading project…" status line).
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (document.querySelector('#next-frame[data-state="ready"]')) {
        observer.disconnect();
        requestAnimationFrame(() => setTimeout(() => { globalThis.dfPainted = performance.now(); }));
      }
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ["data-state"] });
  });
  // "first" is the fastest of three loads. Runner noise only adds time: on one main run the
  // same code loaded in 1.58, 2.24 and 2.26 s, so even the median crossed 2 s. A real
  // regression slows every load, the fastest included.
  const firstLoads = [];
  for (let load = 0; load < options.samples; load++) {
    if (load) await page.reload();
    else await page.goto(host.origin + "/next/?project=" + projectId);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    await page.waitForFunction(() => globalThis.dfPainted !== undefined);
    firstLoads.push(await page.evaluate(() => globalThis.dfPainted));
  }
  await cdp.send("Tracing.start", { categories: "devtools.timeline,blink.user_timing,v8.execute" });
  const row = script.activeDraft.blocks[size / 2];
  const prose = page.locator(`[data-prose="${row.id}"]`);
  await prose.evaluate(el => el.scrollIntoView({ block: "center" }));
  const frames = 61, passes = 5;
  await page.evaluate(async ({ count, passes }) => {
    const scroller = document.querySelector("#next-page-scroller");
    const top = scroller.scrollTop;
    for (let pass = 0; pass < passes; pass++) {
      for (let i = 0; i < count; i++) {
        await new Promise(requestAnimationFrame);
        performance.mark("df-frame");
        scroller.scrollTop = top + Math.min(i, count - i - 1) * 60;
        if (i === 30 && scroller.scrollTop <= top) throw new Error("No scroll");
      }
    }
    // Capture on window before the app's document listener runs Undo.
    globalThis.addEventListener("beforeinput", e => {
      if (e.inputType === "insertText") performance.mark("df-start");
    }, true);
    globalThis.addEventListener("keydown", e => {
      if (e.ctrlKey && e.key === "z") performance.mark("df-undo");
    }, true);
  }, { count: frames, passes });
  const word = "testing";
  const preserved = await exercise(page, session, script, initial, word, async () => {
    const complete = new Promise(resolve => cdp.once("Tracing.tracingComplete", resolve));
    await cdp.send("Tracing.end");
    await complete;
  });
  const paint = firstPaintSummary(firstLoads);
  const result = { size, wordsPerRow, viewport, preserved, first: paint.first, firstLoads, paint, ...metrics(events, word.length, frames, passes) };
  console.log(size, result);
  // Persist the scored result independently of optional, much slower traces.
  if (process.env.DF_TRACE) await writeFile(process.env.DF_TRACE + size + ".json", JSON.stringify(events));
  if (process.env.DF_LOAD_DIAGNOSTIC) await diagnoseLoad(page, cdp, events, host, projectId, size, options.selectorStats);
  await page.close();
  return result;
}

async function runDenseFunctional(browser, host, session, size, wordsPerRow) {
  const script = longScript(size, wordsPerRow);
  const initial = await seedLongScript(session, script);
  const page = await browser.newPage({ storageState: await session.page.context().storageState() });
  try {
    page.on("pageerror", console.error);
    await page.goto(host.origin + "/next/?project=" + script.projectId);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    assert.equal(await exercise(page, session, script, initial, "t"), true, "Undo replaced an unchanged row");
    console.log(`${size} rows x ${wordsPerRow} words: typed, saved, undone, retyped and reloaded`);
  } finally { await page.close(); }
}

if (import.meta.main) {
  const options = loadOptions(process.env);
  const { chromium } = await import("playwright");
  const host = await startHost();
  try {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(host.origin + "/#launch=" + host.launchCode);
      await page.waitForFunction(() => Boolean(localStorage.getItem("vera.authoring.sessionProof")));
      const session = new AppSession(page, host.origin);
      const results = [];
      for (const size of [300, 600]) results.push(await run(browser, host, session, size, options));
      // At the new default density the timed run already exercises the exact
      // same full save/Undo/reload path. Do not seed the same project twice.
      if (options.density !== 15) await runDenseFunctional(browser, host, session, 300, 15);
      await runDenseFunctional(browser, host, session, 40, 130);
      const timings = process.env.DF80_TIMINGS === "report" ? "report" : "enforce";
      const over = results.flatMap(result => check(result, timings));
      // In report mode an over-budget timing is a warning on the PR, not a failure.
      for (const line of over) console.log("::warning title=DF-80 budget (report only on PRs)::" + line);
    } finally { await browser.close(); }
  } finally { host.stop(); }
}
