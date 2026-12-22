import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";

import { chromium } from "playwright";
import { PNG } from "pngjs";

import { decideSelfRender, hideCaptureWindow, LAUNCH_ARGS, screenshotRegion } from "./visual-fidelity-capture.mjs";
import { compareRgba } from "./visual-fidelity.mjs";

const same = { pixelIdentical: true, changedPixels: 0, geometryMatch: true };
const differs = (count) => ({ pixelIdentical: false, changedPixels: count, geometryMatch: true });

test("capture aligns text rasterization while preserving differences within a region", async () => {
  const browser = await chromium.launch({ args: LAUNCH_ARGS });
  try {
    const page = await browser.newPage();
    const render = async (pageY, textShift = 0, fixed = false) => {
      await page.setContent(`
        <style>
          body { margin: 0; }
          .card { position: ${fixed ? "fixed" : "relative"}; top: ${pageY}px; width: 250px; height: 80px; background: #ececec; }
          .line { position: relative; top: ${0.375 + textShift}px; font: 16px Arial; }
        </style>
        <div class="card"><div class="line">Harbor Lights: sample footage</div></div>
      `);
      const raw = await screenshotRegion(page, ".card");
      const aligned = await screenshotRegion(page, ".card", { alignPageY: true });
      assert.deepEqual(await screenshotRegion(page, ".card"), raw, "capture restores the original rendering");
      return { raw: PNG.sync.read(raw), aligned: PNG.sync.read(aligned) };
    };
    // Both coordinates round to 20, but span almost a full raster pixel.
    const first = await render(19.515625);
    const second = await render(20.484375);
    const changed = await render(20.484375, 1);
    const fixed = await render(20.484375, 0, true);
    assert.ok(compareRgba(first.raw, second.raw).changedPixels > 0, "different phases reproduce the false diff");
    assert.equal(compareRgba(first.aligned, second.aligned).changedPixels, 0);
    assert.equal(compareRgba(first.aligned, fixed.aligned).changedPixels, 0);
    assert.ok(compareRgba(first.aligned, changed.aligned).changedPixels > 0, "a real change still differs");
  } finally {
    await browser.close();
  }
});

test("two identical renders pass with no retry", () => {
  assert.deepEqual(decideSelfRender({ firstSecond: same }), { needsRetry: false, pass: true, retried: false, keep: [0, 1] });
});

test("two different renders ask for a third", () => {
  assert.equal(decideSelfRender({ firstSecond: differs(2) }).needsRetry, true);
  assert.equal(decideSelfRender({ firstSecond: differs(2) }).pass, false);
});

test("a third render that matches the first or the second passes, keeping the matching pair", () => {
  assert.deepEqual(decideSelfRender({ firstSecond: differs(2), thirdFirst: same, thirdSecond: differs(2) }),
    { needsRetry: false, pass: true, retried: true, matched: "first", keep: [0, 2] });
  assert.deepEqual(decideSelfRender({ firstSecond: differs(43), thirdFirst: differs(43), thirdSecond: same }),
    { needsRetry: false, pass: true, retried: true, matched: "second", keep: [1, 2] });
});

test("a third render that differs from both fails: still 0 px, no tolerance", () => {
  const outcome = decideSelfRender({ firstSecond: differs(2), thirdFirst: differs(1), thirdSecond: differs(3) });
  assert.equal(outcome.pass, false);
  assert.equal(outcome.retried, true);
  assert.equal(outcome.matched, null);
});

test("a whole-screen region uses each independently settled screen, not an extra raster", async () => {
  const { captureState } = await import("./visual-fidelity-capture.mjs");
  const { compareRgba } = await import("./visual-fidelity.mjs");
  const { PNG } = await import("pngjs");
  const pixel = (red) => PNG.sync.write({ width: 1, height: 1, data: Buffer.from([red, 0, 0, 255]) });
  const render = async (settledRed, laterRed) => {
    const screenshots = [pixel(settledRed), pixel(settledRed), pixel(laterRed)];
    const calls = [];
    const structure = [{ tag: "div" }];
    const page = {
      clock: { pauseAt: async () => {}, runFor: async () => {} },
      evaluate: async (_fn, args) => args ? structure : 0,
      waitForTimeout: async () => {},
      locator: (selector) => ({ first: () => ({ evaluate: async () => ({ x: selector === "#screen" ? 0 : 1, y: 0, width: 1, height: 1 }) }) }),
      screenshot: async (options) => {
        calls.push(options.clip.x);
        assert.ok(screenshots.length, "unexpected duplicate capture");
        return screenshots.shift();
      },
    };
    const result = await captureState(page, "#screen", [
      { id: "overview", design: { selector: "#screen" } },
      { id: "other", design: { selector: "#other" } },
    ]);
    assert.deepEqual(calls, [0, 0, 1], "only the separate region needs another screenshot");
    assert.equal(result.captures.get("overview").base.bytes, result.screen.bytes);
    assert.deepEqual(result.captures.get("overview").base.structure, structure);
    assert.equal(result.captures.get("other").base.png.data[0], laterRed);
    assert.equal(result.captures.get("overview").base.stable, true);
    return result.captures.get("overview").base.png;
  };
  const first = await render(10, 20);
  const repeat = await render(10, 30);
  const changed = await render(11, 30);
  assert.equal(compareRgba(first, repeat).changedPixels, 0);
  assert.equal(compareRgba(first, changed).changedPixels, 1, "actual differences across independent renders still fail exact comparison");
});

// #1245: a thumbnail can raster two ways. The tie-break only checks the screen, so a region
// inside the screen must be cut from that screen, never screenshotted a second time.
test("a region inside the screen is cut from the settled screen, not rastered again", async () => {
  const { captureState } = await import("./visual-fidelity-capture.mjs");
  const { PNG } = await import("pngjs");
  const screenPng = PNG.sync.write({ width: 3, height: 2, data: Buffer.from([1, 2, 3, 4, 5, 6].flatMap((red) => [red, 0, 0, 255])) });
  const boxes = {
    "#screen": { x: 10, y: 20, width: 3, height: 2 },
    "#inside": { x: 11, y: 20, width: 2, height: 2 },
  };
  let screenshots = 0;
  const page = {
    clock: { pauseAt: async () => {}, runFor: async () => {} },
    evaluate: async (_fn, args) => args ? [] : 0,
    waitForTimeout: async () => {},
    locator: (selector) => ({ first: () => ({ evaluate: async () => boxes[selector] }) }),
    screenshot: async () => { screenshots += 1; return screenPng; },
  };
  const result = await captureState(page, "#screen", [{ id: "inside", design: { selector: "#inside" } }]);
  assert.equal(screenshots, 2, "only the two settling screenshots");
  const { png, bytes } = result.captures.get("inside").base;
  assert.deepEqual([png.width, png.height], [2, 2]);
  assert.deepEqual([0, 4, 8, 12].map((offset) => png.data[offset]), [2, 3, 5, 6]);
  assert.deepEqual([...PNG.sync.read(bytes).data], [...png.data]);
});

// A busy CI runner can take over a second between installing the page clock and pausing it.
test("a slow runner does not leave the design's clock past its pause time", async () => {
  const { openDesign } = await import("./visual-fidelity-capture.mjs");
  let now = 0;
  let loadedAt = null;
  const page = {
    on: () => {},
    clock: {
      install: async ({ time }) => { now = time.getTime(); },
      pauseAt: async (time) => {
        now += 5_000;
        const target = new Date(time).getTime();
        assert.ok(target >= now, "Cannot fast-forward to the past");
        now = target;
      },
    },
    addInitScript: async () => {},
    goto: async () => { loadedAt = new Date(now).toISOString(); },
  };
  const browser = { newContext: async () => ({ route: async () => {}, newPage: async () => page }) };
  const references = { runtime: {}, designs: [{ id: "d", entries: { default: "index.html" } }] };
  await openDesign(browser, { baseUrl: "http://127.0.0.1:1" }, references, new Map([["d", "out/d"]]), { design: "d", entry: "default" }, "1280x800");
  assert.equal(loadedAt, "2026-12-04T15:00:01.000Z", "the design still loads at the same fixed, paused time");
});

// Chromium makes the window 1x1 for a moment to photograph an area below the fold. r36's Clip
// player re-laid itself out when its resize handler ran then, for up to 30 seconds.
test("a design is not told about the capture's 1x1 window, only about its real size", async () => {
  const browser = await chromium.launch({ args: LAUNCH_ARGS });
  try {
    const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
    await hideCaptureWindow(page);
    await page.goto("data:text/html,<script>window.seen=[];window.onresize=()=>seen.push(innerWidth+'x'+innerHeight)</script>");
    await page.setViewportSize({ width: 1, height: 1 });
    await page.evaluate(() => new Promise((resolve) => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
    assert.deepEqual(await page.evaluate(() => [globalThis.innerWidth, globalThis.innerHeight]), [1, 1]);
    assert.deepEqual(await page.evaluate(() => globalThis.seen), []);
    await page.setViewportSize({ width: 800, height: 600 });
    await page.waitForFunction(() => globalThis.seen.includes("800x600"));
  } finally {
    await browser.close();
  }
});
