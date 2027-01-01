import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import { createAuthoringHandler } from "../src/authoring.js";

const origin = "http://ev24-preview.test";
const item = { id: "quote", kind: "quote_box", card: null, startFrame: 0, endFrame: 90,
  quote: "The bell rang.\nNobody answered.", speaker: "Ada Keeper", speakerTitle: "", citation: "The Harbor Log", italicSpan: { start: 0, end: 14 } };
type Item = typeof item & { templateProjectRevisionId?: string };
interface Controller { load(plan: object): void; show(frame: number): void; close(): void }
type PreviewWindow = Window & { quoteTest?: Controller };
const within = (actual: number, expected: number) => expect(Math.abs(actual - expected)).toBeLessThanOrEqual(4);

async function show(page: Page, frame: number) {
  await page.evaluate(frame => (window as PreviewWindow).quoteTest!.show(frame), frame);
}
async function load(page: Page, value: Item) {
  await page.evaluate(value => {
    (window as PreviewWindow).quoteTest!.load({ graphics: [value], shots: [], pictures: [], frameRate: { numerator: 24, denominator: 1 } });
  }, value);
}
async function measure(page: Page) {
  return page.locator(".preview-ev24-quote").evaluate(box => {
    const rect = (node: Element) => node.getBoundingClientRect();
    const bounds = rect(box), stage = rect(box.parentElement!);
    const words = box.querySelector(".preview-ev24-words")!, name = box.querySelector(".preview-speaker");
    const rule = box.querySelector(".preview-ev24-rule"), citation = box.querySelector(".preview-citation");
    const width = stage.width, scale = 1920 / width;
    const textWidth = (node: Element) => { const range = document.createRange(); range.selectNodeContents(node); return range.getBoundingClientRect().width * scale; };
    const metrics = (node: Element) => ({ top: (rect(node).top - bounds.top) * scale, bottom: (rect(node).bottom - bounds.top) * scale,
      left: (rect(node).left - bounds.left) * scale, right: (bounds.right - rect(node).right) * scale, width: rect(node).width * scale, textWidth: textWidth(node) });
    return { width: bounds.width * scale, height: bounds.height * scale, centerX: (bounds.left + bounds.width / 2 - stage.left) * scale,
      centerY: (bounds.top + bounds.height / 2 - stage.top) * scale, size: Number((box as HTMLElement).style.getPropertyValue("--quote-size")),
      words: metrics(words), name: name && metrics(name), rule: rule && metrics(rule), citation: citation && metrics(citation),
      text: words.textContent, spills: box.scrollHeight > box.clientHeight + 1 || box.scrollWidth > box.clientWidth + 1 };
  });
}

it("measures the four EV24 layouts, fitting and frame-driven animation in the real browser renderer", async () => {
  const host = createAuthoringHandler(origin, "synthetic", () => Promise.resolve(new Response(null, { status: 404 })));
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    await page.route(origin + "/**", async route => {
      if (route.request().url() === origin + "/fixture") {
        await route.fulfill({ contentType: "text/html", body: '<!doctype html><link rel="stylesheet" href="/next/script-preview.css"><style>body{margin:0} #next-preview .preview-picture{width:1920px;height:1080px;background:#40617a} @font-face{font-family:"EV24 Franklin";src:url("/next/saira-extra-condensed-semibold.ttf");font-weight:600}</style><div id="next-preview"><div class="preview-picture"></div></div>' });
        return;
      }
      const response = await host.handle(new Request(route.request().url()));
      if (!response) { await route.fulfill({ status: 404 }); return; }
      await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
    });
    await page.goto(origin + "/fixture");
    await page.evaluate(async () => {
      const path = "/next/script-preview-graphics.js";
      const { createPreviewGraphics } = await import(path) as { createPreviewGraphics(options: object): Controller };
      // Explicitly load the bundled face before the first fit (also makes this deterministic on a Mac).
      await document.fonts.load('600 70px "EV24 Franklin"');
      (window as PreviewWindow).quoteTest = createPreviewGraphics({ picture: document.querySelector(".preview-picture"), countdown: () => Promise.reject(new Error("no countdown")) });
    });
    const capture = async (name: string) => {
      const dir = process.env.VERA_PREVIEW_SHOTS;
      if (dir) {
        await mkdir(dir, { recursive: true });
        await writeFile(join(dir, "ev24-" + name + ".png"), await page.locator(".preview-picture").screenshot());
      }
    };
    await show(page, 30);
    for (const [label, speaker, citation, lineCount] of [
      ["name", "Ada Keeper", "", 2], ["citation", "", "The Harbor Log", 3],
      ["both", "Ada Keeper", "The Harbor Log", 2], ["quote", "", "", 2],
    ] as const) {
      await load(page, { ...item, quote: Array.from({ length: lineCount }, () => "The bell rang.").join("\n"), speaker, citation, italicSpan: citation ? item.italicSpan : { start: 0, end: 0 } });
      const m = await measure(page);
      expect(m.size).toBe(70);
      expect(m.spills).toBe(false);
      within(m.width, 1600); within(m.centerX, 960); within(m.centerY, 540);
      within(m.words.left, 114); within(m.words.right, 114);
      within(m.words.top, 14 + 1.25 * 70);
      within(m.words.bottom - m.words.top, 46 + (lineCount - 1) * 100.1);
      let last = m.words.bottom;
      if (speaker) {
        expect(m.name).not.toBeNull(); expect(m.rule).not.toBeNull();
        within(m.rule!.top - last, 63); within(m.rule!.bottom - m.rule!.top, 8.4);
        within(m.name!.top - m.rule!.bottom, 28); within(m.name!.bottom - m.name!.top, 46);
        within(m.name!.right, 114); within(m.rule!.width, m.name!.textWidth);
        last = m.name!.bottom;
      } else { expect(m.name).toBeNull(); expect(m.rule).toBeNull(); }
      if (citation) {
        expect(m.citation).not.toBeNull();
        within(m.citation!.top - last, speaker ? 42 : 63);
        within(m.citation!.bottom - m.citation!.top, 26.28); within(m.citation!.left, 114);
        expect(await page.locator(".preview-citation i").innerText()).toBe(citation);
        last = m.citation!.bottom;
      } else expect(m.citation).toBeNull();
      within(m.height - last, 84);
      if (label === "name") within(m.height, 476);
      if (label === "citation") within(m.height, 522);
      await capture(label);
    }

    await load(page, item);
    const held = await measure(page);
    for (const frame of [3, 8, 14]) {
      await show(page, frame);
      const state = () => page.locator(".preview-ev24-quote").evaluate(box => ["border", "panel", "quote", "rule", "name", "citation"].map(part => Number((box as HTMLElement).style.getPropertyValue("--ev24-" + part))));
      const scrubbed = await state();
      const ease = (v: number) => 1 - (1 - Math.min(1, Math.max(0, v))) ** 3;
      expect(scrubbed).toEqual([[0, 12], [2, 12], [5, 10], [8, 9], [9, 8], [10, 8]].map(([start, length]) => ease((frame - start!) / length!)));
      await show(page, 0);
      for (let i = 1; i <= frame; i++) await show(page, i);
      expect(await state()).toEqual(scrubbed);
      await capture("frame-" + frame);
    }
    await show(page, 30);
    await page.locator(".preview-picture").evaluate(node => { (node as HTMLElement).style.width = "960px"; (node as HTMLElement).style.height = "540px"; });
    await expect.poll(async () => (await measure(page)).width).toBeCloseTo(held.width, 0);
    const small = await measure(page);
    within(small.height, held.height); within(small.words.top, held.words.top); within(small.rule!.width, held.rule!.width);

    await page.locator(".preview-picture").evaluate(node => { (node as HTMLElement).style.width = "1920px"; (node as HTMLElement).style.height = "1080px"; });
    for (const [lineCount, size, shortened] of [[2, 70, false], [10, 58, false], [12, 50, false], [20, 50, true]] as const) {
      const quote = Array.from({ length: lineCount }, () => "The bell rang.").join("\n");
      await load(page, { ...item, quote, speaker: "", citation: "" });
      const m = await measure(page);
      expect(m.size).toBe(size);
      expect(m.spills).toBe(false);
      if (shortened) expect(m.text).toMatch(/…$/u);
      else expect(m.text).toBe(quote);
    }
    await load(page, { ...item, templateProjectRevisionId: "custom" });
    expect(await page.locator(".preview-quote").count()).toBe(1);
    expect(await page.locator(".preview-ev24-quote").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}, 60_000);
