/* global document, localStorage, MutationObserver, performance, requestAnimationFrame, setTimeout */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { AppSession, blankNarrationRow, seedId, startHost } from "./seed-design-script.mjs";

// Whole-document edits and saves have their own larger request ceiling (#1534).
// The 300- and 40-row fixtures exceed the default 512 KiB ceiling; preserve the
// existing 600-row load for DF-80's row-count performance regression check.
export const WORDS_PER_ROW = { 40: 130, 300: 15, 600: 2 };
const NARRATION = ("the harbor gate opened at dawn while the ferry crew argued about a bell " +
  "nobody could explain and the caretaker wrote every answer into a blue notebook").split(" ");

export function longScript(size) {
  const projectId = seedId("long", String(size));
  const blocks = Array.from({ length: size }, (_, i) => {
    const key = String(size) + "-" + i;
    const row = blankNarrationRow(key);
    const words = Array.from({ length: WORDS_PER_ROW[size] - 2 }, (_, j) => NARRATION[(i * 7 + j) % NARRATION.length]);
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

export function check(result) {
  assert.equal(result.preserved, true, "Undo replaced an unchanged row");
  // "first" (until the script is painted) measured 1.44-1.70 s on CI runners at 300 and 600
  // rows, mostly one style recalculation across ~21,600 elements and 138 stylesheets.
  // TEMPORARY (Producer, 2026-12-14): 2.5 s while slow runners put even the fastest of three
  // loads at 2.46 s. #1535 (getting it under 1 s) restores the 2000 ms limit.
  for (const [name, limit] of Object.entries({ typing: 100, scroll: 65, undo: 250, first: 2500 })) {
    assert.ok(result[name] <= limit, name + " exceeded " + limit + " ms");
  }
}

async function run(browser, host, session, size) {
  const script = longScript(size);
  const { projectId } = script;
  const initial = await seedLongScript(session, script);
  const page = await browser.newPage({ storageState: await session.page.context().storageState() });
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
  for (let load = 0; load < 3; load++) {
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
  await page.close();
  if (process.env.DF_TRACE) await writeFile(process.env.DF_TRACE + size + ".json", JSON.stringify(events));
  const result = { preserved, first: Math.min(...firstLoads), firstLoads, ...metrics(events, word.length, frames, passes) };
  console.log(size, result);
  return result;
}

async function runDenseFunctional(browser, host, session) {
  const script = longScript(40);
  const initial = await seedLongScript(session, script);
  const page = await browser.newPage({ storageState: await session.page.context().storageState() });
  try {
    page.on("pageerror", console.error);
    await page.goto(host.origin + "/next/?project=" + script.projectId);
    await page.locator('#next-frame[data-state="ready"]').waitFor();
    assert.equal(await exercise(page, session, script, initial, "t"), true, "Undo replaced an unchanged row");
    console.log("40 rows x 130 words: typed, saved, undone, retyped and reloaded");
  } finally { await page.close(); }
}

if (import.meta.main) {
  const host = await startHost();
  try {
    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.goto(host.origin + "/#launch=" + host.launchCode);
      await page.waitForFunction(() => Boolean(localStorage.getItem("vera.authoring.sessionProof")));
      const session = new AppSession(page, host.origin);
      const results = [];
      for (const size of [300, 600]) results.push(await run(browser, host, session, size));
      await runDenseFunctional(browser, host, session);
      results.forEach(check);
    } finally { await browser.close(); }
  } finally { host.stop(); }
}
