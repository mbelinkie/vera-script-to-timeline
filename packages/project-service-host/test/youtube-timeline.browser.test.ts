import { readFile } from "node:fs/promises";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import type { TimelineState } from "../browser/next/youtube-timeline-model.js";
import type { mountYoutubeTimeline, YoutubeTimelineController } from "../browser/next/youtube-timeline.js";

declare global {
  interface Window {
    mountYoutubeTimeline: typeof mountYoutubeTimeline;
    timeline: YoutubeTimelineController;
    timelineState: TimelineState;
    timelineEvents: unknown[][];
    setTimeline: (patch: Partial<TimelineState>) => void;
  }
}

function fixture(): TimelineState {
  let end = 10;
  const words = Array.from({ length: 65 }, (_, i) => {
    const startSeconds = end + (i % 3) * 0.07;
    end = startSeconds + 0.2 + (i % 5) * 0.13;
    return { id: `w${i}`, text: i % 4 === 0 ? "extraordinary" : "repeat", startSeconds, endSeconds: end };
  });
  return {
    footage: { startSeconds: 10, endSeconds: end },
    use: { startSeconds: words[1]!.startSeconds + 0.05, endSeconds: words[63]!.endSeconds - 0.03 },
    words, holds: [{ ...words[2]!, id: "hold", label: "Camera hold" }],
    highlights: [
      { id: "h1", startSeconds: words[2]!.startSeconds, endSeconds: words[4]!.endSeconds, label: "First highlight" },
      { id: "h2", startSeconds: words[3]!.startSeconds, endSeconds: words[5]!.endSeconds, label: "Second highlight" },
    ],
    sourceTimeSeconds: words[2]!.startSeconds, clockAvailable: true, playing: false, editable: true,
  };
}

async function mount(page: Page, state: TimelineState, cameraEdges = false) {
  const assets = new Map<string, string>();
  for (const name of ["youtube-timeline.js", "youtube-timeline-model.js", "youtube-timeline.css", "youtube-trim-projection.js", "youtube-trim-impact.js"]) {
    assets.set(name, await readFile(new URL(`../browser/next/${name}`, import.meta.url), "utf8"));
  }
  await page.route("https://timeline.test/**", async route => {
    const name = new URL(route.request().url()).pathname.slice(1);
    if (name === "") {
      await route.fulfill({ contentType: "text/html", body: '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/youtube-timeline.css"><main id="root" style="width: 75%; margin: 16px auto"></main><button id="outside">Outside</button><script type="module" src="/test-entry.js"></script>' });
    } else if (name === "test-entry.js") {
      // Run the native browser import outside Vitest's transformed page.evaluate callback.
      await route.fulfill({ contentType: "text/javascript", body: 'import { mountYoutubeTimeline } from "/youtube-timeline.js"; window.mountYoutubeTimeline = mountYoutubeTimeline;' });
    } else if (assets.has(name)) {
      await route.fulfill({ contentType: name.endsWith(".css") ? "text/css" : "text/javascript", body: assets.get(name)! });
    } else await route.abort();
  });
  await page.goto("https://timeline.test/");
  await page.waitForFunction(() => typeof window.mountYoutubeTimeline === "function");
  await page.evaluate(({ initial, cameraEdges }) => {
    window.timelineState = initial;
    window.timelineEvents = [];
    window.setTimeline = patch => {
      window.timelineState = { ...window.timelineState, ...patch };
      window.timeline.update(window.timelineState);
    };
    window.timeline = window.mountYoutubeTimeline(document.querySelector<HTMLElement>("#root")!, initial, {
      onSeek: time => { window.timelineEvents.push(["seek", time]); window.setTimeline({ sourceTimeSeconds: time }); },
      onPlay: (start, end) => { window.timelineEvents.push(["play", start, end]); window.setTimeline({ sourceTimeSeconds: start, playing: true }); },
      onPause: () => { window.timelineEvents.push(["pause"]); },
      onAdd: intent => { window.timelineEvents.push(["add", intent]); },
      onSelect: selection => { window.timelineEvents.push(["select", selection]); window.setTimeline({ selected: selection }); },
      ...(cameraEdges ? { onHoldEdge: () => {} } : {}),
    });
  }, { initial: state, cameraEdges });
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  it(`mounts actual word timeline at ${viewport.width}×${viewport.height}: alignment, choice, transport and disposal`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage({ viewport });
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      const state = fixture();
      const w = state.words;
      await mount(page, state);
      const word = (i: number) => page.locator(`[data-word-id="w${i}"]`);
      const section = page.getByRole("region", { name: "YouTube word timeline" });
      const toolbar = section.locator(".youtube-timeline__toolbar");
      const add = (kind: string) => toolbar.getByRole("button", { name: `Add ${kind}`, exact: true });
      const menu = section.getByRole("group", { name: "Word actions" });
      const scroll = section.locator(".youtube-timeline__scroll");
      const slider = section.getByRole("slider", { name: "Source time" });
      const events = () => page.evaluate(() => window.timelineEvents);
      const clear = () => page.evaluate(() => { window.timelineEvents.length = 0; });
      const update = (patch: Partial<TimelineState>) => page.evaluate(p => window.setTimeline(p), patch);
      expect(await events()).toEqual([]);
      expect(await word(2).getAttribute("aria-current")).toBe("true");
      expect(await word(0).isDisabled()).toBe(true);
      expect(await word(0).evaluate(n => getComputedStyle(n).textDecorationLine)).toBe("line-through");
      expect(await word(2).evaluate(n => getComputedStyle(n).fontSize)).toBe("13.5px");
      const background = () => word(3).evaluate(n => getComputedStyle(n).backgroundColor);
      const resting = await background();
      await word(3).hover();
      expect(await background()).not.toBe(resting);
      await page.mouse.move(0, 0);
      expect(await background()).toBe(resting);
      expect(await word(2).getAttribute("aria-current")).toBe("true");
      expect(await events()).toEqual([]);
      const alignment = await section.evaluate(n => {
        const rect = (selector: string) => n.querySelector(selector)!.getBoundingClientRect();
        return {
          word: rect('[data-word-id="w2"]').left, hold: rect('[data-item-id="hold"]').left,
          holdEnd: rect('[data-item-id="hold"]').right,
          inWord: { left: rect('[data-word-id="w1"]').left, width: rect('[data-word-id="w1"]').width },
          outWord: { left: rect('[data-word-id="w63"]').left, width: rect('[data-word-id="w63"]').width },
          highlight: rect('[data-item-id="h1"]').left, playhead: rect(".youtube-timeline__playhead").left,
          h1: rect('[data-item-id="h1"]').top, h2: rect('[data-item-id="h2"]').top,
        };
      });
      // A single camera frame paints the entire used range; its authored
      // word remains unchanged. Derive the trim positions from measured
      // word rectangles, rather than the implementation's time mapper.
      const inFraction = (state.use.startSeconds - w[1]!.startSeconds) / (w[1]!.endSeconds - w[1]!.startSeconds);
      const outFraction = (state.use.endSeconds - w[63]!.startSeconds) / (w[63]!.endSeconds - w[63]!.startSeconds);
      expect(alignment.hold).toBeCloseTo(alignment.inWord.left + inFraction * alignment.inWord.width, 0);
      expect(alignment.holdEnd).toBeCloseTo(alignment.outWord.left + outFraction * alignment.outWord.width, 0);
      expect(await page.evaluate(() => window.timelineState.holds)).toEqual(state.holds);
      expect(alignment.highlight).toBeCloseTo(alignment.word, 1);
      expect(Math.abs(alignment.playhead - alignment.word)).toBeLessThan(1);
      expect(alignment.h2 - alignment.h1).toBeGreaterThanOrEqual(22);
      expect(await section.locator(".youtube-timeline__elapsed").textContent()).toBe(
        `${(w[2]!.startSeconds - state.use.startSeconds).toFixed(1)} / ${(state.use.endSeconds - state.use.startSeconds).toFixed(1)} s`);
      expect(await section.locator(".youtube-timeline__source").textContent()).toBe(`Source ${w[2]!.startSeconds.toFixed(1)} s`);

      await add("camera frame").click();
      expect(await section.getByText("Choose a word for the camera frame.").isVisible()).toBe(true);
      expect(await word(1).isDisabled()).toBe(true); // partially trimmed onset
      expect(await word(2).isDisabled()).toBe(true); // existing hold
      expect(await word(3).evaluate(n => getComputedStyle(n).textDecorationLine)).toBe("underline");
      // Synthetic dispatch bypasses native disabled-button activation; the handler must still reject.
      await clear();
      await word(1).dispatchEvent("click");
      await word(2).dispatchEvent("click");
      expect(await events()).toEqual([]);
      await page.keyboard.press("Escape");
      expect(await add("camera frame").getAttribute("aria-pressed")).toBe("false");
      await add("highlight").click();
      await add("highlight").click();
      expect(await add("highlight").getAttribute("aria-pressed")).toBe("false");
      await add("highlight").click();
      await section.getByRole("button", { name: "Cancel" }).click();
      expect(await add("highlight").getAttribute("aria-pressed")).toBe("false");
      await word(2).click();
      expect(await menu.isVisible()).toBe(true);
      expect(await menu.getByRole("button", { name: /Add camera frame/ }).isDisabled()).toBe(true);
      await clear();
      await menu.getByRole("button", { name: /Add camera frame/ }).dispatchEvent("click");
      expect(await events()).toEqual([]);
      await menu.getByRole("button", { name: "Add highlight" }).click();
      expect(await events()).toContainEqual(["add", { kind: "highlight", wordId: "w2" }]);
      await add("camera frame").click();
      await word(3).click();
      expect(await events()).toContainEqual(["add", { kind: "camera", wordId: "w3" }]);
      await section.getByRole("button", { name: "Camera hold" }).click();
      expect(await events()).toContainEqual(["select", { kind: "camera", id: "hold" }]);
      expect(await section.getByRole("button", { name: "Camera hold" }).getAttribute("aria-pressed")).toBe("true");

      await word(3).click();
      await update({ editable: false });
      expect(await menu.isVisible()).toBe(false);
      expect(await add("highlight").isDisabled()).toBe(true);
      expect(await section.getByRole("button", { name: "Camera hold" }).isDisabled()).toBe(true);
      await clear();
      await section.getByRole("button", { name: "Camera hold" }).dispatchEvent("click");
      await add("highlight").dispatchEvent("click");
      await word(3).click();
      expect(await events()).toEqual([["seek", w[3]!.startSeconds]]);
      expect(await menu.isVisible()).toBe(false);
      await update({ editable: true });
      await clear();
      await page.locator("#outside").focus();
      await page.keyboard.press("ArrowRight");
      expect(await events()).toEqual([]);

      await clear();
      await slider.focus();
      await page.keyboard.press("Home");
      await page.keyboard.press("ArrowLeft");
      await page.keyboard.press("ArrowRight");
      expect(await events()).toEqual([["seek", state.use.startSeconds], ["seek", state.use.startSeconds], ["seek", w[2]!.startSeconds]]);
      const toolbarBefore = await toolbar.boundingBox();
      await page.keyboard.press("End");
      await page.keyboard.press("ArrowRight");
      expect(await slider.getAttribute("aria-valuenow")).toBe(String(w[63]!.startSeconds));
      await page.keyboard.press("End");
      expect(await scroll.evaluate(n => n.scrollLeft)).toBeGreaterThan(500);
      expect(await toolbar.boundingBox()).toEqual(toolbarBefore);
      expect(await slider.getAttribute("aria-valuenow")).toBe(String(state.use.endSeconds));
      await clear();
      await slider.focus();
      await page.keyboard.press("Space");
      expect(await events()).toEqual([["play", state.use.startSeconds, state.use.endSeconds]]);
      const stable = await word(60).elementHandle();
      await update({ sourceTimeSeconds: w[60]!.startSeconds });
      expect(await word(60).evaluate((n, original) => n === original, stable)).toBe(true);
      await stable?.dispose();
      expect(await scroll.evaluate(n => n.scrollLeft)).toBeGreaterThan(500);
      expect(await word(60).getAttribute("aria-current")).toBe("true");
      const visible = await scroll.boundingBox();
      const late = await word(60).boundingBox();
      expect(late!.x).toBeGreaterThanOrEqual(visible!.x - 1);
      expect(late!.x).toBeLessThan(visible!.x + visible!.width);
      await update({ sourceTimeSeconds: state.use.endSeconds });
      await update({ sourceTimeSeconds: state.footage.endSeconds });
      expect(await events()).toEqual([["play", state.use.startSeconds, state.use.endSeconds], ["pause"]]);
      await update({ playing: false, sourceTimeSeconds: state.use.startSeconds });
      await slider.focus();
      await page.keyboard.press("Home");
      // Click the scrub strip aligned with the middle of a visible word.
      const box = (await word(3).boundingBox())!;
      const strip = (await slider.boundingBox())!;
      await clear();
      await page.mouse.click(box.x + box.width / 2, strip.y + 8);
      const seek = (await events())[0]!;
      expect(seek[0]).toBe("seek");
      expect(seek[1]).toBeCloseTo((w[3]!.startSeconds + w[3]!.endSeconds) / 2, 1);
      await clear();
      await page.mouse.move(box.x + box.width / 2, strip.y + 8);
      await page.mouse.down();
      await page.mouse.move(0, strip.y + 8);
      await page.mouse.up();
      expect((await events()).at(-1)).toEqual(["seek", state.use.startSeconds]);

      const single = { startSeconds: w[3]!.startSeconds + 0.01, endSeconds: w[3]!.endSeconds - 0.01 };
      await update({ use: single, sourceTimeSeconds: single.endSeconds });
      const retained = section.locator('[data-item-id="hold"]');
      const clipped = section.locator('[data-item-id="h1"]');
      expect(await retained.getAttribute("data-trim-status")).toBe("inactive");
      expect(await retained.evaluate(node => getComputedStyle(node).borderTopStyle)).toBe("dotted");
      expect(await clipped.getAttribute("data-trim-status")).toBe("clipped");
      await retained.click();
      expect(await retained.getAttribute("aria-pressed")).toBe("true");
      expect(await events()).toContainEqual(["select", { kind: "camera", id: "hold" }]);
      await update({ use: state.use, sourceTimeSeconds: w[2]!.startSeconds });
      expect(await retained.getAttribute("data-trim-status")).toBe("active");
      expect(await retained.getAttribute("aria-pressed")).toBe("true");
      await update({ use: single, sourceTimeSeconds: single.endSeconds });
      expect(await word(2).isDisabled()).toBe(true);
      expect(await word(4).isDisabled()).toBe(true);
      expect(await add("highlight").isDisabled()).toBe(true);
      await clear();
      await toolbar.getByRole("button", { name: "Play" }).click();
      expect(await events()).toEqual([["play", single.startSeconds, single.endSeconds]]);
      await update({ playing: false, clockAvailable: false, sourceTimeSeconds: null });
      expect(await toolbar.getByRole("button", { name: "Play" }).isDisabled()).toBe(true);
      await update({ words: [w[0]!, w[0]!] });
      expect(await section.getByText("Timeline data unavailable").isVisible()).toBe(true);
      await clear();
      await page.evaluate(() => {
        const stale = document.querySelector<HTMLButtonElement>(".youtube-timeline__control")!;
        window.timeline.dispose();
        window.timeline.dispose();
        stale.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        window.timeline.update(window.timelineState);
      });
      expect(await section.count()).toBe(0);
      expect(await events()).toEqual([]);
      expect(errors).toEqual([]);
    } finally {
      await browser.close();
    }
  }, 30_000);
}

it("keeps an intersecting eased transition inactive until both authored holds overlap the trim", async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1024, height: 768 } });
    const words = Array.from({ length: 5 }, (_, i) => ({
      id: `w${i}`, text: `Word ${i}`, startSeconds: i, endSeconds: i + 1,
    }));
    const a = { id: "a", label: "A", startSeconds: 1, endSeconds: 2 };
    const b = { id: "b", label: "B", startSeconds: 4, endSeconds: 5 };
    const pair = { from: a.id, to: b.id, gap: 2, canMove: true, effective: "ease" as const };
    const use = { startSeconds: 2.5, endSeconds: 4.5 };
    await mount(page, { footage: { startSeconds: 0, endSeconds: 5 }, use, words,
      holds: [a, b], pairs: [pair], sourceTimeSeconds: null, playing: false, clockAvailable: false, editable: true }, true);
    const connector = page.locator('[data-from="a"][data-to="b"]');
    const update = (patch: Partial<TimelineState>) => page.evaluate(p => window.setTimeline(p), patch);
    const inactiveLabel = "Transition A to B: Eased · Inactive";
    expect(await connector.count()).toBe(1);
    expect(await connector.getAttribute("data-type")).toBe("ease");
    expect(await connector.getAttribute("data-trim-status")).toBe("inactive");
    expect(await connector.getAttribute("aria-label")).toBe(inactiveLabel);
    expect(await connector.evaluate(n => getComputedStyle(n).borderTopStyle)).toBe("dotted");
    await page.getByRole("button", { name: inactiveLabel, exact: true }).click();
    expect(await connector.getAttribute("aria-pressed")).toBe("true");
    expect(await page.evaluate(() => window.timelineEvents)).toEqual([["select", { kind: "transition", from: "a", to: "b" }]]);

    // Both partly intersecting holds are enough; keep the authored ease.
    await update({ use: { startSeconds: 1.5, endSeconds: 4.5 } });
    expect(await connector.getAttribute("data-trim-status")).toBe("active");
    expect(await connector.getAttribute("data-type")).toBe("ease");
    expect(await connector.getAttribute("aria-label")).toBe("Transition A to B: Eased");
    expect(await connector.evaluate(n => getComputedStyle(n).borderTopStyle)).not.toBe("dotted");
    expect(await connector.getAttribute("aria-pressed")).toBe("true");

    // Half-open boundary: A ending exactly at In is not active.
    await update({ use: { startSeconds: 2, endSeconds: 4.5 } });
    expect(await connector.getAttribute("data-trim-status")).toBe("inactive");
    // A touching cut strictly inside use is active; exactly at In or Out it is hidden.
    await update({ holds: [{ ...a, endSeconds: 4 }, b], pairs: [{ ...pair, gap: 0, canMove: false, effective: "cut" }],
      use: { startSeconds: 3, endSeconds: 5 } });
    expect(await connector.getAttribute("data-type")).toBe("touching");
    expect(await connector.getAttribute("data-trim-status")).toBe("active");
    await update({ use: { startSeconds: 4, endSeconds: 5 } });
    expect(await connector.count()).toBe(0);
    await update({ use: { startSeconds: 1, endSeconds: 4 } });
    expect(await connector.count()).toBe(0);
  } finally { await browser.close(); }
});
