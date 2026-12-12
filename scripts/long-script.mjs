/* global document, localStorage, performance, requestAnimationFrame */
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { chromium } from "playwright";
import { AppSession, blankNarrationRow, seedId, startHost } from "./seed-design-script.mjs";

export function longScript(size) {
  const projectId = seedId("long", String(size));
  // Two words per row keeps 600 complete narration rows below the 512 KiB API ceiling.
  const blocks = Array.from({ length: size }, (_, i) => {
    const key = String(size) + "-" + i;
    const row = blankNarrationRow(key);
    row.text = `Scene ${i}`;
    row.tokens = [...row.text.matchAll(/\S+/gu)].map(({ 0: value, index }, j) => ({
      id: seedId(key, String(j)), value, startOffset: index, endOffset: index + value.length,
    }));
    return row;
  });
  return { schemaVersion: "script-document/v2", id: seedId("document", projectId), projectId, title: "Long script",
    activeDraft: { blocks, supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}` };
}

export function metrics(events, keys, frames) {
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
  assert.equal(ticks.length, frames);
  return { typing: latency("start", keys), undo: latency("undo", 1),
    scroll: Math.max(...ticks.slice(1).map((e, i) => (e.ts - ticks[i].ts) / 1000)) };
}

export function check(result) {
  assert.equal(result.preserved, true, "Undo replaced an unchanged row");
  for (const [name, limit] of Object.entries({ typing: 100, scroll: 65, undo: 250, first: 1000 })) {
    assert.ok(result[name] <= limit, name + " exceeded " + limit + " ms");
  }
}

async function run(browser, host, session, size) {
  const script = longScript(size);
  const { projectId, title } = script;
  await session.request("/authoring/projects", "POST", { projectId, title,
    clientRequestId: seedId("create", projectId), document: script });
  const page = await browser.newPage({ storageState: await session.page.context().storageState() });
  page.on("pageerror", console.error);
  const cdp = await page.context().newCDPSession(page);
  const events = [];
  cdp.on("Tracing.dataCollected", ({ value }) => events.push(...value));
  await cdp.send("Tracing.start", { categories: "devtools.timeline,blink.user_timing,v8.execute" });
  await page.goto(host.origin + "/next/?project=" + projectId);
  await page.locator('#next-frame[data-state="ready"]').waitFor();
  const row = script.activeDraft.blocks[size / 2];
  const prose = page.locator(`[data-prose="${row.id}"]`);
  await prose.evaluate(el => el.scrollIntoView({ block: "center" }));
  const frames = 61;
  const first = await page.evaluate(async count => {
    const scroller = document.querySelector("#next-page-scroller");
    const top = scroller.scrollTop;
    for (let i = 0; i < count; i++) {
      await new Promise(requestAnimationFrame);
      performance.mark("df-frame");
      scroller.scrollTop = top + Math.min(i, count - i - 1) * 60;
      if (i === 30 && scroller.scrollTop <= top) throw new Error("No scroll");
    }
    // Capture on window before the app's document listener runs Undo.
    globalThis.addEventListener("beforeinput", e => {
      if (e.inputType === "insertText") performance.mark("df-start");
    }, true);
    globalThis.addEventListener("keydown", e => {
      if (e.ctrlKey && e.key === "z") performance.mark("df-undo");
    }, true);
    globalThis.readEdits = (await import("/next/app.js")).currentEdits;
    return performance.getEntriesByName("first-paint")[0].startTime;
  }, frames);
  await page.evaluate(() => { globalThis.firstRow = document.querySelector("[data-prose]"); });
  await prose.focus();
  await page.keyboard.press("Control+End");
  const word = "testing";
  for (const key of word) {
    await page.keyboard.press(key);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  }
  const saved = text => page.waitForFunction(({ id, text }) => {
    const state = globalThis.readEdits();
    return state.save === "saved" && state.document.activeDraft.blocks.find(b => b.id === id).text === text &&
      document.querySelector(`[data-prose="${id}"]`)?.textContent === text;
  }, { id: row.id, text });
  await saved(row.text + word);
  await page.keyboard.press("Control+z");
  await saved(row.text);
  const complete = new Promise(resolve => cdp.once("Tracing.tracingComplete", resolve));
  await cdp.send("Tracing.end");
  await complete;
  const preserved = await page.evaluate(() => globalThis.firstRow === document.querySelector("[data-prose]"));
  // Exercise the retained input handler, including its saved-text basis.
  await page.keyboard.press("x");
  await saved(row.text + "x");
  await page.close();
  if (process.env.DF_TRACE) await writeFile(process.env.DF_TRACE + size + ".json", JSON.stringify(events));
  const result = { preserved, first, ...metrics(events, word.length, frames) };
  console.log(size, result);
  return result;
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
      results.forEach(check);
    } finally { await browser.close(); }
  } finally { host.stop(); }
}
