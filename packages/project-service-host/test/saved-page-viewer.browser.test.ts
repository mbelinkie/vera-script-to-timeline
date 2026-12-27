import { createHash } from "node:crypto";
import { build } from "esbuild";
import { PNG } from "pngjs";
import { chromium, type Page } from "playwright";
import { expect, it } from "vitest";
import type { SavedPage, SavedPageText, SavedPageWord } from "@vera/contracts/saved-page";
import type { mountSavedPage, SavedPageSelection } from "../browser/next/saved-page-viewer.js";

const browserFile = (name: string) => new URL("../browser/next/" + name, import.meta.url).pathname;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
declare global {
  interface Window {
    savedPage: { mountSavedPage: typeof mountSavedPage };
    viewer: ReturnType<typeof mountSavedPage>;
    picked: SavedPageSelection | null;
    failStrip: number | null;
    stripBase64: (index: number) => Promise<string>;
  }
}

/** Photograph a real long page at Retina density and measure its words, then cut
 * the picture through the middle of a line, as a long capture may. */
async function longPage(page: Page) {
  await page.setContent(`<!doctype html><meta charset="utf-8"><style>
    body { margin: 0; width: 640px; font: 20px/30px sans-serif; } p { margin: 40px; }
    .band { height: 1500px; background: #000; } </style>
    <p>Opening words of a long page.</p><div class="band"></div>
    <p id="quote">The council said the bridge would close on Monday, and that repairs would take until the spring of next year at least.</p>
    <p dir="rtl">שלום לכל הקוראים</p>`);
  const words = await page.evaluate(() => {
    const found: Omit<SavedPageWord, "before">[] = [];
    for (const [paragraph, block] of [...document.querySelectorAll("p")].entries()) {
      const node = block.firstChild as globalThis.Text;
      for (const match of node.data.matchAll(/\S+/gu)) {
        const range = document.createRange();
        range.setStart(node, match.index); range.setEnd(node, match.index + match[0].length);
        const { x, y, width, height } = range.getBoundingClientRect();
        found.push({ text: match[0], x, y: y + scrollY, width, height, paragraph, rtl: block.dir === "rtl" });
      }
    }
    return found;
  });
  const full = PNG.sync.read(await page.screenshot({ fullPage: true }));
  const inQuote = words.filter(word => word.paragraph === 1);
  // Through the quote's second line of letters, at an odd pixel.
  const secondLine = inQuote.find(word => word.y > inQuote[0]!.y + 5)!;
  const cuts = [0, 1001, Math.round((secondLine.y + secondLine.height / 2) * 2) | 1, full.height];
  const strips = cuts.slice(0, -1).map((top, index) => {
    const height = cuts[index + 1]! - top, part = new PNG({ width: full.width, height });
    PNG.bitblt(full, part, 0, top, full.width, height, 0, 0);
    return { top, height, bytes: PNG.sync.write(part) };
  });
  const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const text: SavedPageText = { version: 1, paragraphs: [{ rtl: false }, { rtl: false }, { rtl: true }],
    words: words.map((word, i) => ({ ...word, before: !i ? "" : words[i - 1]!.paragraph === word.paragraph ? " " : "\n" })) };
  const saved: SavedPage = { version: 1, id: id(3), projectId: id(1), sourceId: id(2), captureId: id(4),
    savedAt: "2026-12-25T00:00:00.000Z", sha256: "0".repeat(64), viewportWidth: 640, documentHeight: full.height / 2, scale: 2,
    raster: { width: full.width, height: full.height }, captured: { width: full.width / 2, height: full.height / 2 },
    strips: strips.map(({ top, height, bytes }, index) => ({ index, top, height, width: full.width, mimeType: "image/png",
      sha256: sha(bytes), byteCount: bytes.length })),
    words: { count: words.length, sha256: "0".repeat(64), byteCount: 1 }, warnings: [] };
  return { saved, text, strips: strips.map(({ bytes }) => bytes), join: cuts[2]! / 2 };
}

// A whole fit, and sizes that put the joins between screen pixels.
it.each([640, 517, 903, 330.4])("selects words across a join, with no visible seam, at %i pixels wide", async width => {
  const { outputFiles: [bundle] } = await build({ entryPoints: [browserFile("saved-page-viewer.js")], bundle: true, write: false,
    format: "iife", globalName: "savedPage" });
  const browser = await chromium.launch();
  try {
    const source = await browser.newPage({ viewport: { width: 640, height: 720 }, deviceScaleFactor: 2 });
    const { saved, text, strips, join } = await longPage(source);
    const page = await browser.newPage({ viewport: { width: 1000, height: 700 }, deviceScaleFactor: 1 });
    const errors: string[] = [];
    page.on("pageerror", error => errors.push(error.message));
    const scale = width / saved.captured.width;
    await page.setContent(`<!doctype html><style>body { margin: 0; } #page { position: relative; margin: 13px;
      width: ${width}px; height: ${saved.captured.height * scale}px; }</style><div id="page"></div>`);
    await page.addStyleTag({ path: browserFile("saved-page-viewer.css") });
    await page.addScriptTag({ content: bundle!.text + "\nwindow.savedPage = savedPage;" });
    await page.exposeFunction("stripBase64", (index: number) => strips[index]!.toString("base64"));
    await page.evaluate(({ saved, text }) => {
      window.picked = null; window.failStrip = 2;
      window.viewer = window.savedPage.mountSavedPage(document.querySelector<HTMLElement>("#page")!, { page: saved, text,
        readStrip: async index => {
          if (window.failStrip === index) { window.failStrip = null; throw new Error("offline"); }
          const bytes = Uint8Array.from(atob(await window.stripBase64(index)), letter => letter.charCodeAt(0));
          return { bytes, mimeType: "image/png" };
        } }, picked => { window.picked = picked; });
    }, { saved, text });

    const quote = text.words.map((word, index) => ({ ...word, index })).filter(word => word.paragraph === 1);
    const first = quote[2]!, last = quote.at(-3)!;
    const crossed = quote.filter(word => word.y < join && word.y + word.height > join);
    expect(crossed.length).toBeGreaterThan(2);
    const place = async (word: SavedPageWord) => {
      const box = (await page.locator("#page").boundingBox())!;
      return [box.x + (word.x + word.width / 2) * scale, box.y + (word.y + word.height / 2) * scale] as const;
    };
    const drag = async () => {
      await page.mouse.move(...await place(first)); await page.mouse.down();
      await page.mouse.move(...await place(last), { steps: 6 }); await page.mouse.up();
      return page.evaluate(() => window.picked);
    };
    await page.evaluate(y => scrollTo(0, y), first.y * scale - 300);
    // Off until the caller turns it on.
    expect(await drag()).toBeNull();
    await page.evaluate(() => { window.viewer.setEnabled(true); });
    // A strip that fails says so, its words still work, and it can be tried again.
    await page.getByRole("alert").waitFor();
    const picked = await drag();
    await page.getByRole("button", { name: "Try again" }).click();
    await page.waitForFunction(() => document.querySelectorAll(".saved-page__strip")[2]!.querySelector("img"));

    const chosen = text.words.slice(first.index, last.index + 1);
    expect(picked!.text).toBe(chosen.map((word, i) => (i ? word.before : "") + word.text).join(""));
    expect(picked!.words).toEqual({ start: first.index, end: last.index });
    // One box a line, exactly around the measured words, whatever the size on screen.
    const rows = [...new Set(chosen.map(word => word.y))].map(y => chosen.filter(word => word.y === y));
    expect(rows.length).toBeGreaterThan(1);
    expect(picked!.rectangles).toHaveLength(rows.length);
    for (const [i, row] of rows.entries()) {
      const box = picked!.rectangles[i]!;
      expect(box.x).toBeCloseTo(row[0]!.x, 6); expect(box.y).toBeCloseTo(row[0]!.y, 6);
      expect(box.x + box.width).toBeCloseTo(row.at(-1)!.x + row.at(-1)!.width, 6);
    }

    // The marks on screen are on those words too, this far down the page.
    const origin = (await page.locator("#page").boundingBox())!;
    for (const [i, mark] of (await page.locator(".saved-page__selected").all()).entries()) {
      const drawn = (await mark.boundingBox())!, box = picked!.rectangles[i]!;
      expect(Math.abs(drawn.y - origin.y - box.y * scale)).toBeLessThan(.1);
      expect(Math.abs(drawn.x - origin.x - box.x * scale)).toBeLessThan(.1);
    }

    // Leaving the tool clears the marks but does not tell the caller the quote is gone.
    await page.evaluate(() => { window.viewer.setEnabled(false); });
    expect(await page.locator(".saved-page__selected").count()).toBe(0);
    expect(await page.evaluate(() => window.picked)).toEqual(picked);
    // Words chosen for the person start a new place across the page for Down.
    await page.evaluate(() => { window.viewer.setEnabled(true); });
    const below = (at: number) => page.evaluate(start => {
      window.viewer.setSelection({ start, end: start });
      const root = document.querySelector(".saved-page")!;
      root.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", shiftKey: true, bubbles: true, cancelable: true }));
      return window.viewer.getSelection()!.words.end;
    }, at);
    const line = quote.filter(word => word.y === quote[0]!.y);
    const left = await below(line[0]!.index), right = await below(line.at(-1)!.index);
    expect(right).toBeGreaterThan(left);
    expect(await below(line[0]!.index)).toBe(left);

    // Saved words come back as the same selection. Shift and an arrow grow it.
    await page.evaluate(range => { window.viewer.setEnabled(false); window.viewer.setEnabled(true); window.viewer.setSelection(range); },
      picked!.words);
    expect(await page.evaluate(() => window.viewer.getSelection())).toEqual(picked);
    await page.locator(".saved-page").focus();
    await page.keyboard.press("Shift+ArrowRight");
    expect((await page.evaluate(() => window.picked))!.words.end).toBe(last.index + 1);
    await page.keyboard.press("Escape");
    expect(await page.evaluate(() => window.picked)).toBeNull();
    await page.evaluate(() => { window.viewer.setEnabled(false); });

    // The first join crosses solid black. Any gap would let the white page through.
    await page.evaluate(y => scrollTo(0, y), 1001 / 2 * scale - 300);
    // Pictures load only when they are near, so the first may not have until now.
    await page.waitForFunction(() => document.querySelectorAll(".saved-page__picture").length === 3);
    const shot = PNG.sync.read(await page.screenshot());
    const y = Math.round((await page.locator("#page").boundingBox())!.y + 1001 / 2 * scale);
    for (let row = y - 4; row <= y + 4; row++) expect(shot.data[(row * shot.width + 200) * 4], `row ${row - y} from the join`).toBeLessThan(4);

    await page.evaluate(() => { window.viewer.dispose(); });
    expect(await page.locator(".saved-page").count()).toBe(0);
    expect(errors).toEqual([]);
  } finally { await browser.close(); }
}, 60_000);
