import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { PNG } from "pngjs";
import { chromium, type BrowserContext } from "playwright";
import { expect, it } from "vitest";
import { pdfPageManifestDigest, verifyPdfPagePin, type PdfPagePinV1, type PdfPageRepresentationManifestV1 } from "@vera/contracts/pdf-page-representation";
import type { CaptureTextSelection } from "../browser/next/capture-pdf-selection.js";
import { ttcFace } from "../src/next-font.js";

const origin = "https://capture-selection.test";
const csp = "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; " +
  "media-src blob:; img-src 'self' data: blob:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const logical = { width: 1280, height: 720 };
// The locked Inter maps Greek iota and Latin iota to the same glyph; Chromium
// may emit either codepoint in a PDF ToUnicode map. Use unambiguous Greek
// glyphs here so the fixture tests exact selection, not OCR correction.
const lines = ["Café κόσμος", "Привет déjà vu"];
const anchor = { tokenId: "synthetic-anchor", startMs: 120, endMs: 460 };
const digest = (bytes: Uint8Array) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const map = (scale: number) => ({ scaleX: scale, scaleY: scale, translateX: 0, translateY: 0 });
const require = createRequire(import.meta.url);
const pdfBuild = dirname(require.resolve("pdfjs-dist"));

declare global {
  interface Window {
    captureStatus: string;
    captureSelection: CaptureTextSelection | null;
    captureAnchor: typeof anchor;
    manualClicks: number;
    ocrClicks: number;
    mountFixture(input: { manifest: PdfPageRepresentationManifestV1; pin: PdfPagePinV1 }): Promise<void>;
  }
}

type Asset = { contentType: string; body: string | Buffer };
const html = (body: string, script = "") => '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/next/fixture.css">' + body + script;

async function assetsFor(context: BrowserContext) {
  const assets = new Map<string, Asset>();
  const put = (path: string, contentType: string, body: string | Buffer) => assets.set(path, { contentType, body });
  const outside: string[] = [];
  const requested: string[] = [];
  const font = ttcFace(await readFile(new URL("../../../design/fidelity/fonts/Inter.ttc", import.meta.url)), 0);
  put("/next/Inter.ttf", "font/ttf", Buffer.from(font));
  for (const name of ["capture-pdf-selection.js", "capture-pdf-selection.css"]) {
    put("/next/" + name, name.endsWith(".css") ? "text/css" : "text/javascript", await readFile(new URL("../browser/next/" + name, import.meta.url)));
  }
  for (const name of ["pdf.mjs", "pdf.worker.mjs", "pdf.renderer.mjs"]) {
    put("/next/" + name, "text/javascript", await readFile(join(pdfBuild, name)));
  }
  put("/next/fixture.css", "text/css", `
    @font-face { font-family: Inter; src: url('/next/Inter.ttf') format('truetype'); }
    * { box-sizing: border-box; } html, body { margin: 0; } img { display: block; }
    .source { width: 1280px; height: 720px; position: relative; background: white; font: 32px/1 Inter, sans-serif; }
    .source p { position: absolute; margin: 0; left: 120px; }
    .source p:nth-child(1) { top: 100px; } .source p:nth-child(2) { top: 160px; }
    .source a { position: absolute; top: 400px; left: 120px; }
    #wrapper { position: absolute; left: 20px; top: 20px; width: 1280px; height: 720px; transform-origin: top left; }
    #raster { position: absolute; inset: 0; width: 100%; height: 100%; }
    #manual, #ocr { position: absolute; top: 300px; left: 120px; }
    #ocr { top: 350px; }
  `);
  put("/source", "text/html", html('<main class="source"><p>' + lines[0] + '</p><p>' + lines[1] +
    '</p><a href="https://example.invalid/synthetic-link">Fixture link</a></main>'));
  put("/image-source", "text/html", html('<img width="1280" height="720" src="/next/raster.png">'));
  put("/next/viewer", "text/html", html('<link rel="stylesheet" href="/next/capture-pdf-selection.css">' +
    '<main id="wrapper"><img id="raster" src="/next/raster.png"><button id="manual">Manual</button><button id="ocr">OCR</button></main>',
    '<script type="module" src="/next/entry.js"></script>'));
  put("/next/entry.js", "text/javascript", `
    import * as pdfjs from "/next/pdf.mjs";
    import { mountCapturePdfTextLayer } from "/next/capture-pdf-selection.js";
    const wrapper = document.querySelector("#wrapper");
    wrapper.style.transform = "scale(" + Math.min((innerWidth - 40) / 1280, (innerHeight - 40) / 720) + ")";
    window.captureAnchor = Object.freeze(${JSON.stringify(anchor)});
    window.manualClicks = window.ocrClicks = 0;
    document.querySelector("#manual").onclick = () => window.manualClicks++;
    document.querySelector("#ocr").onclick = () => window.ocrClicks++;
    window.mountFixture = async ({manifest, pin}) => {
      const controller = mountCapturePdfTextLayer(wrapper, {
        pin, page: {width: 1280, height: 720, rasterWidth: 1280, rasterHeight: 720,
          rasterArtifactId: pin.rasterArtifactId, rasterDigest: pin.rasterDigest},
        readPinned: async (_, signal) => ({manifest, bytes: new Uint8Array(await (await fetch("/next/fixture.pdf", {signal})).arrayBuffer())}),
        pdfjs, createWorker: () => {
          const port = new Worker("/next/pdf.worker.mjs", {type: "module"});
          const worker = new pdfjs.PDFWorker({port});
          return {worker, dispose: () => {worker.destroy(); port.terminate();}};
        },
        onStatus: status => window.captureStatus = status,
      }, selection => window.captureSelection = selection);
      await controller.ready;
      controller.setEnabled(true);
    };
  `);
  context.on("request", request => {
    const url = new URL(request.url());
    if (url.origin !== origin) outside.push(request.url());
    else requested.push(url.pathname);
  });
  await context.route("**/*", async route => {
    const url = new URL(route.request().url());
    const asset = url.origin === origin ? assets.get(url.pathname) : undefined;
    if (!asset) { await route.abort(); return; }
    await route.fulfill({ ...asset, headers: { "Content-Security-Policy": csp } });
  });
  return { put, outside, requested };
}

function registration(pdf: Buffer, raster: Buffer) {
  const sha = digest(pdf), rasterSha = digest(raster);
  const manifest = {
    schema: "vera.pdf-page-representation-manifest.v1", sourceDigest: sha, projectId: id(1), captureId: id(2), revisionId: id(3),
    raster: { ...logical, artifactId: id(4), digest: rasterSha, byteLength: raster.length },
    profile: { id: id(5), version: 1, digest: sha }, logicalRegion: { x: 0, y: 0, ...logical },
    viewport: logical, scrollOrigin: { x: 0, y: 0 }, deviceScaleFactor: 1, outcome: "pdf",
    pdf: { version: 1, mimeType: "application/pdf", artifactId: id(6), digest: sha, byteLength: pdf.length,
      pageIndex: 1, rotation: 0, userUnit: 1, pageBox: { x: 0, y: 0, width: 960, height: 540 },
      logicalToPdf: map(.75), logicalToRaster: map(1), playerRect: { x: 16, y: 20, width: 640, height: 360 } },
  } as const satisfies PdfPageRepresentationManifestV1;
  const pin: PdfPagePinV1 = { projectId: manifest.projectId, captureId: manifest.captureId, revisionId: manifest.revisionId,
    rasterArtifactId: manifest.raster.artifactId, rasterDigest: rasterSha, manifestDigest: pdfPageManifestDigest(manifest),
    pdfArtifactId: manifest.pdf.artifactId, pdfDigest: sha };
  verifyPdfPagePin(manifest, pin, pdf);
  return { manifest, pin };
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  it(`selects registered real PDF text and preserves image-only fallback at ${viewport.width}×${viewport.height}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: logical, deviceScaleFactor: 1, serviceWorkers: "block" });
      const { put, outside, requested } = await assetsFor(context);
      const source = await context.newPage();
      await source.goto(origin + "/source");
      await source.evaluate(() => document.fonts.ready.then(() => undefined));
      const expected = await source.locator(".source p").evaluateAll(elements => elements.map(element => {
        const range = document.createRange(); range.selectNodeContents(element);
        const { x, y, width, height } = range.getBoundingClientRect();
        return { x, y, width, height };
      }));
      const raster = await source.screenshot();
      const pdf = await source.pdf({ width: "1280px", height: "720px", printBackground: true });
      put("/next/raster.png", "image/png", raster);
      put("/next/fixture.pdf", "application/pdf", pdf);
      const page = await context.newPage();
      await page.setViewportSize(viewport);
      const errors: string[] = [];
      page.on("pageerror", error => errors.push(error.message));
      await page.goto(origin + "/next/viewer");
      await page.waitForFunction(() => typeof window.mountFixture === "function");
      await page.evaluate(input => window.mountFixture(input), registration(pdf, raster));
      expect(await page.evaluate(() => window.captureStatus)).toBe("ready");
      const layer = page.locator(".capture-pdf-text-layer");
      expect(await layer.isVisible()).toBe(true);
      // Use source-page positions, not the selectable layer's own rectangles.
      const bounds = (await page.locator("#wrapper").boundingBox())!;
      const scale = bounds.width / logical.width;
      const first = expected[0]!, last = expected[1]!;
      await page.mouse.move(bounds.x + (first.x + 0.5) * scale, bounds.y + (first.y + first.height / 2) * scale);
      await page.mouse.down();
      await page.mouse.move(bounds.x + (last.x + last.width - 0.5) * scale, bounds.y + (last.y + last.height / 2) * scale, { steps: 12 });
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => window.captureSelection?.text)).toBe(lines.join("\n"));
      const selection = await page.evaluate(() => window.captureSelection);
      expect(selection?.rectangles).toHaveLength(2);
      for (const [i, box] of selection!.rectangles.entries()) {
        for (const key of ["x", "y", "width", "height"] as const) {
          // PDF.js text boxes use font metrics; allow at most six logical CSS pixels.
          expect(Math.abs(box[key] - expected[i]![key]), `line ${i} ${key}`).toBeLessThanOrEqual(6);
        }
      }
      expect(await page.evaluate(() => window.captureAnchor)).toEqual(anchor);
      expect(await page.locator("a, .annotationLayer, [data-annotation-id]").count()).toBe(0);
      expect(requested).toContain("/next/pdf.worker.mjs");
      expect(errors).toEqual([]);

      // Ending a drag in the right margin of the first line must not
      // extend the quote into the next line or the distant link text.
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await page.mouse.move(bounds.x + (first.x + 0.5) * scale, bounds.y + (first.y + first.height / 2) * scale);
      await page.mouse.down();
      await page.mouse.move(bounds.x + 900 * scale, bounds.y + (first.y + first.height / 2) * scale, { steps: 12 });
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => window.captureSelection?.text)).toBe(lines[0]);
      expect((await page.evaluate(() => window.captureSelection))?.rectangles).toHaveLength(1);

      // The corresponding reverse drag must keep the second line only.
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await page.mouse.move(bounds.x + (last.x + last.width - 0.5) * scale, bounds.y + (last.y + last.height / 2) * scale);
      await page.mouse.down();
      await page.mouse.move(bounds.x + 30 * scale, bounds.y + (last.y + last.height / 2) * scale, { steps: 12 });
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => window.captureSelection?.text)).toBe(lines[1]);
      expect((await page.evaluate(() => window.captureSelection))?.rectangles).toHaveLength(1);

      // Blank vertical space has no text row to snap to; do not emit an
      // unrelated quote or leave a misleading native selection behind.
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      await page.mouse.move(bounds.x + (first.x + 0.5) * scale, bounds.y + (first.y + first.height / 2) * scale);
      await page.mouse.down();
      await page.mouse.move(bounds.x + 900 * scale, bounds.y + 260 * scale, { steps: 12 });
      await page.mouse.up();
      await expect.poll(() => page.evaluate(() => window.captureSelection)).toBeNull();
      expect(await page.evaluate(() => document.getSelection()?.toString())).toBe("");

      await source.goto(origin + "/image-source");
      await source.locator("img").evaluate((img: HTMLImageElement) => img.decode());
      const imagePdf = await source.pdf({ width: "1280px", height: "720px", printBackground: true });
      put("/next/fixture.pdf", "application/pdf", imagePdf);
      await page.reload();
      await page.waitForFunction(() => typeof window.mountFixture === "function");
      await page.evaluate(input => window.mountFixture(input), registration(imagePdf, raster));
      expect(await page.evaluate(() => window.captureStatus)).toBe("image-or-unmapped");
      expect(await layer.isVisible()).toBe(false);
      await page.getByRole("button", { name: "Manual" }).click();
      await page.getByRole("button", { name: "OCR" }).click();
      expect(await page.evaluate(() => [window.manualClicks, window.ocrClicks])).toEqual([1, 1]);
      expect(await page.evaluate(() => window.captureAnchor)).toEqual(anchor);
      expect(outside).toEqual([]);
      expect(errors).toEqual([]);
    } finally { await browser.close(); }
  }, 30_000);
}

type Spot = { line: string; at: number };
type Point = { x: number; y: number };
type Printed = { text: string; top: number; bottom: number; edges: number[] };

// Text level with a sidebar: 18px letters on 27px lines, so a third of the
// paragraph's height is blank. A4 is a short last line, and A5 follows it in
// the PDF, so running on to the sidebar would also quote A5 and A6.
const columns: readonly (readonly [id: string, x: number, y: number, markup: string])[] = [
  ["H", 80, 30, "<b>Harbour town rebuilds its covered market after a long and difficult winter</b>"],
  ["A1", 80, 120, "The market reopened on Monday with"],
  ["A2", 80, 147, "forty <b>new stalls</b> and a glass roof<sup>2</sup>"],
  ["A3", 80, 174, "that lets in the morning light until"],
  ["A4", 80, 201, "by noon."],
  ["A5", 80, 248, "Traders said the new roof held firm"],
  ["A6", 80, 275, "through the first storm of the year."],
  ["B1", 640, 120, "More from the coast this week"],
  ["B2", 640, 147, "Ferry timetable changes again"],
  ["B3", 640, 174, "Lighthouse open to visitors"],
  ["B4", 640, 201, "Fishing quota agreed at last"],
  ["B5", 640, 228, "Beach clean on Saturday"],
  ["C0", 80, 420, '<span class="cap">O</span>'],
  ["C1", 140, 420, "n the quay the old cranes still turn"],
  ["C2", 140, 447, "slowly above the water, and the crews"],
  ["C3", 140, 474, "still meet there before every dawn"],
  ["E1", 640, 690, "Printed at the very edge of the page"],
];

async function mountedColumns(context: BrowserContext, viewport: { width: number; height: number }) {
  const { put, outside } = await assetsFor(context);
  put("/next/columns.css", "text/css", `
    .source p { font: 18px/27px Inter, sans-serif; white-space: nowrap; }
    ${columns.map(([name, x, y]) => `.source #${name} { left: ${x}px; top: ${y}px; }`).join("\n")}
    .source #H { font-size: 28px; } .source sup { font-size: 11px; line-height: 0; }
    .source .cap { font-size: 81px; line-height: 81px; }
  `);
  put("/columns-source", "text/html", html('<link rel="stylesheet" href="/next/columns.css"><main class="source">' +
    columns.map(([name, , , markup]) => `<p id="${name}">${markup}</p>`).join("") + "</main>"));
  const source = await context.newPage();
  await source.goto(origin + "/columns-source");
  await source.evaluate(() => document.fonts.ready.then(() => undefined));
  const printed: Record<string, Printed> = Object.fromEntries(await source.locator(".source p").evaluateAll(all => all.map(p => {
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), range = document.createRange(), edges: number[] = [];
    let right = 0;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) for (let i = 0; i < node.textContent!.length; i++) {
      range.setStart(node, i); range.setEnd(node, i + 1);
      const box = range.getBoundingClientRect();
      edges.push(box.left); right = box.right;
    }
    // The letters fill the middle of the 27px line; the rest is blank.
    const box = p.getBoundingClientRect(), size = parseFloat(getComputedStyle(p.querySelector(".cap") ?? p).fontSize);
    const middle = (box.top + box.bottom) / 2;
    return [p.id, { text: p.textContent, top: middle - size / 2, bottom: middle + size / 2, edges: [...edges, right] }];
  })));
  const raster = await source.screenshot();
  const pdf = await source.pdf({ width: "1280px", height: "720px", printBackground: true });
  return { ...await mountPdf(context, viewport, put, pdf, raster), printed, outside };
}

async function mountPdf(context: BrowserContext, viewport: { width: number; height: number },
  put: (path: string, contentType: string, body: string | Buffer) => void, pdf: Buffer, raster: Buffer) {
  put("/next/raster.png", "image/png", raster);
  put("/next/fixture.pdf", "application/pdf", pdf);
  const page = await context.newPage();
  await page.setViewportSize(viewport);
  await page.goto(origin + "/next/viewer");
  await page.waitForFunction(() => typeof window.mountFixture === "function");
  await page.evaluate(input => window.mountFixture(input), registration(pdf, raster));
  expect(await page.evaluate(() => window.captureStatus)).toBe("ready");
  const bounds = (await page.locator("#wrapper").boundingBox())!;
  const scale = bounds.width / logical.width;
  const move = ({ x, y }: Point, steps = 1) => page.mouse.move(bounds.x + x * scale, bounds.y + y * scale, { steps });
  const drag = async (from: Point, to: Point) => {
    await page.evaluate(() => document.getSelection()?.removeAllRanges());
    await move(from);
    await page.mouse.down();
    await move(to, 5);
    await page.mouse.up();
  };
  // What the reader sees highlighted must be what the host was given.
  const quote = async () => {
    // selectionchange, which tells the host, follows the release by a task.
    await expect.poll(() => page.evaluate(() => (window.captureSelection?.text ?? "") === document.getSelection()!.toString())).toBe(true);
    return (await page.evaluate(() => window.captureSelection?.text))?.replace(/\s*\n\s*/g, "\n").trim() || null;
  };
  return { page, move, drag, quote };
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  it(`lands a release on the nearest line of its own column at ${viewport.width}×${viewport.height}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: logical, deviceScaleFactor: 1, serviceWorkers: "block" });
      const { page, move, drag, quote, printed, outside } = await mountedColumns(context, viewport);
      const middle = (name: string) => (printed[name]!.top + printed[name]!.bottom) / 2;
      const spot = ({ line, at }: Spot): Point => ({ x: printed[line]!.edges[at]!, y: middle(line) });
      const text = (name: string, from = 0, to?: number) => printed[name]!.text.slice(from, to);
      const above = (name: string, by: number) => printed[name]!.top - by;
      const below = (name: string, by: number) => printed[name]!.bottom + by;
      const a3on = text("A3", 5) + "\n" + text("A4");
      const cases: [name: string, from: Spot | Point, to: Point, expected: string | null][] = [
        // The sidebar starts at 640; A4 ends near 155.
        ["past a short last line, nearer the sidebar", { line: "A3", at: 5 }, { x: 600, y: middle("A4") }, a3on],
        ["the same on one line", { line: "A4", at: 0 }, { x: 600, y: middle("A4") }, text("A4")],
        ["from a headline above both columns", { line: "H", at: 13 }, { x: 600, y: middle("A4") },
          [text("H", 13), text("A1"), text("A2"), a3on.replace(text("A3", 5), text("A3"))].join("\n")],
        ["from the sidebar into the blank beside it, backward", { line: "B4", at: 7 }, { x: 420, y: middle("B4") }, text("B4", 0, 7)],
        ["backward up the sidebar", { line: "B3", at: 10 }, { x: 600, y: middle("B2") }, text("B2") + "\n" + text("B3", 0, 10)],
        ["backward up the paragraph to its margin", { line: "A4", at: 2 }, { x: 40, y: middle("A2") },
          [text("A2"), text("A3"), text("A4", 0, 2)].join("\n")],
        ["just below the letters, between lines", { line: "A1", at: 4 }, { x: printed.A2!.edges[9]!, y: below("A2", 3) },
          text("A1", 4) + "\n" + text("A2", 0, 9)],
        ["just above the letters, between lines", { line: "A1", at: 4 }, { x: printed.A3!.edges[9]!, y: above("A3", 3) },
          [text("A1", 4), text("A2"), text("A3", 0, 9)].join("\n")],
        ["between lines, backward", { line: "A3", at: 9 }, { x: printed.A2!.edges[6]!, y: above("A2", 3) },
          text("A2", 6) + "\n" + text("A3", 0, 9)],
        ["just below a paragraph's end", { line: "A3", at: 5 }, { x: 300, y: below("A4", 7) }, a3on],
        ["just below the last paragraph", { line: "A6", at: 8 }, { x: 500, y: below("A6", 14) }, text("A6", 8)],
        ["between lines and nearer the sidebar", { line: "A3", at: 5 }, { x: 600, y: below("A4", 4) }, a3on],
        ["beside a drop cap", { line: "C1", at: 2 }, { x: 600, y: middle("C2") }, text("C1", 2) + "\n" + text("C2")],
        ["past the page's right edge", { line: "E1", at: 11 }, { x: 1290, y: middle("E1") }, text("E1", 11)],
        ["past the page's bottom edge", { line: "E1", at: 0 }, { x: printed.E1!.edges[10]!, y: 727 }, text("E1", 0, 10)],
        ["past the page's left edge, backward", { line: "A3", at: 4 }, { x: -12, y: middle("A3") }, text("A3", 0, 4)],
        // A press in blank space follows the same rule.
        ["pressed in the margin", { x: 60, y: middle("A2") }, spot({ line: "A3", at: 9 }), text("A2") + "\n" + text("A3", 0, 9)],
        ["pressed a hair before the first letter", { x: 79, y: middle("A2") }, spot({ line: "A3", at: 9 }), text("A2") + "\n" + text("A3", 0, 9)],
        ["pressed and released in the blank beside a short line", { x: 300, y: middle("A4") }, { x: 60, y: middle("A4") }, text("A4")],
        ["pressed beside the sidebar", { x: 620, y: middle("B2") }, { x: 1000, y: middle("B3") }, text("B2") + "\n" + text("B3")],
        // B5 is level with these presses but 560px away; A5 is just below them.
        ["pressed just above a line, level with the far sidebar", { x: 70, y: above("A5", 6) }, spot({ line: "A5", at: 9 }), text("A5", 0, 9)],
        ["the same, released on the next line", { x: 60, y: above("A5", 9) }, spot({ line: "A6", at: 9 }), text("A5") + "\n" + text("A6", 0, 9)],
        ["pressed and released between the lines of one column", { x: printed.A2!.edges[4]!, y: above("A2", 3) },
          { x: printed.A3!.edges[9]!, y: above("A3", 3) }, text("A2", 4) + "\n" + text("A3", 0, 9)],
        ["pressed in far-away blank space", { x: 900, y: 600 }, spot({ line: "A6", at: 9 }), null],
        // Letters are always taken at their word, in any column.
        ["on another column's letters", { line: "B1", at: 0 }, spot({ line: "B2", at: 5 }), text("B1") + "\n" + text("B2", 0, 5)],
        ["in far-away blank space", { line: "A6", at: 8 }, { x: 300, y: 370 }, null],
        ["level with the sidebar but far below the column", { line: "A1", at: 0 }, { x: 300, y: 640 }, null],
      ];
      for (const [name, from, to, expected] of cases) {
        await drag("line" in from ? spot(from) : from, to);
        expect.soft(await quote(), name).toBe(expected);
      }

      // A drop cap keeps its own box: it must not fuse the lines beside it.
      await drag({ x: 60, y: middle("C1") }, { x: 600, y: middle("C2") });
      await quote();
      expect.soft(await page.evaluate(() => window.captureSelection?.rectangles.length), "drop cap boxes").toBe(3);

      // The browser's own word selection and keyboard still work, including
      // after a blank-space release has placed the endpoint.
      await page.evaluate(() => document.getSelection()?.removeAllRanges());
      const word = spot({ line: "A5", at: 10 });
      await move(word);
      await page.mouse.down(); await page.mouse.up(); await page.mouse.down({ clickCount: 2 }); await page.mouse.up({ clickCount: 2 });
      expect.soft(await quote(), "double click").toBe("said");
      await drag(spot({ line: "A4", at: 0 }), { x: 600, y: middle("A4") });
      await page.keyboard.press("Shift+ArrowLeft");
      await page.keyboard.press("Shift+ArrowLeft");
      expect.soft(await quote(), "keyboard").toBe("by noo");

      // Shift+click in blank space continues the quote by the same rule.
      await drag(spot({ line: "A3", at: 5 }), spot({ line: "A3", at: 9 }));
      await page.keyboard.down("Shift");
      await move({ x: 600, y: middle("A4") });
      await page.mouse.down(); await page.mouse.up();
      await page.keyboard.up("Shift");
      expect.soft(await quote(), "shift click").toBe(a3on);
      // A plain click there quotes nothing.
      await page.mouse.down(); await page.mouse.up();
      expect.soft(await quote(), "click in blank space").toBeNull();

      // A control the host puts after the layer stays above the text, even
      // with no z-index of its own.
      const covered = spot({ line: "A1", at: 6 });
      await page.evaluate(({ x, y }) => {
        const control = document.createElement("button");
        control.id = "later"; control.textContent = "Later";
        document.querySelector("#wrapper")!.append(control);
        control.style.position = "absolute"; control.style.left = `${x - 20}px`; control.style.top = `${y - 15}px`;
      }, covered);
      expect.soft(await page.evaluate(() => {
        const box = document.querySelector("#later")!.getBoundingClientRect();
        return document.elementFromPoint((box.left + box.right) / 2, (box.top + box.bottom) / 2)?.id;
      }), "host control").toBe("later");
      expect(outside).toEqual([]);
    } finally { await browser.close(); }
  }, 30_000);
}

/** A one-page PDF whose glyph codes are UTF-16 units, in printed (visual)
 * order. Hebrew, Arabic and Japanese are exact here whatever fonts the
 * machine has, because PDF.js reads characters and widths from the file. */
function scriptPdf(rows: readonly { x: number; y: number; size: number; visual: string }[]) {
  const hex = (value: string) => [...value].map(c => c.charCodeAt(0).toString(16).padStart(4, "0")).join("");
  const codes = [...new Set(rows.flatMap(row => [...row.visual]))];
  const cmap = "/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /U def /CMapType 2 def\n" +
    "1 begincodespacerange <0000> <FFFF> endcodespacerange\n" + codes.length + " beginbfchar\n" +
    codes.map(c => `<${hex(c)}> <${hex(c)}>`).join("\n") + "\nendbfchar endcmap end end";
  const content = rows.map(({ x, y, size, visual }) =>
    `BT /F ${size * .75} Tf ${x * .75} ${540 - (y + size * .8) * .75} Td <${hex(visual)}> Tj ET`).join("\n");
  const stream = (body: string) => `<< /Length ${body.length} >>\nstream\n${body}\nendstream`;
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 960 540] /Contents 4 0 R /Resources << /Font << /F 5 0 R >> >> >>",
    stream(content), "<< /Type /Font /Subtype /Type0 /BaseFont /Fixture /Encoding /Identity-H /DescendantFonts [6 0 R] /ToUnicode 8 0 R >>",
    "<< /Type /Font /Subtype /CIDFontType2 /BaseFont /Fixture /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /DW 600 /FontDescriptor 7 0 R >>",
    "<< /Type /FontDescriptor /FontName /Fixture /Flags 4 /FontBBox [0 -200 1000 800] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 >>",
    stream(cmap)];
  let body = "%PDF-1.7\n";
  const offsets = objects.map((object, i) => { const at = body.length; body += `${i + 1} 0 obj\n${object}\nendobj\n`; return at; });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` + offsets.map(at => String(at).padStart(10, "0") + " 00000 n \n").join("") +
    `trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(body, "latin1");
}

function blankRaster() {
  // The synthetic PDFs supply the text geometry. Their white backdrop can be
  // encoded directly without capturing a freshly opened Chromium page.
  const image = new PNG({ ...logical });
  image.data.fill(255);
  return PNG.sync.write(image);
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  it(`lands releases in right-to-left and multilingual text at ${viewport.width}×${viewport.height}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: logical, deviceScaleFactor: 1, serviceWorkers: "block" });
      const { put, outside } = await assetsFor(context);
      const size = 20, advance = size * .6, right = 600;
      const hebrew = ["שלום לכולם היום", "השוק נפתח"], arabic = "مرحبا بكم جميعا", japanese = "市場は月曜日に再開した", mixed = "Café κόσμος Привет";
      const row = (value: string, y: number, rtl: boolean, x = rtl ? right - value.length * advance : 80) =>
        ({ x, y, size, visual: rtl ? [...value].reverse().join("") : value });
      const rows = [row(hebrew[0]!, 100, true), row(hebrew[1]!, 130, true), row(arabic, 200, true),
        row(japanese, 300, false), row(mixed, 330, false), row("Sidebar one", 100, false, 700), row("Sidebar two", 130, false, 700),
        row("Left column", 100, false, 80), row("goes on", 130, false, 80)];
      const { drag, quote } = await mountPdf(context, viewport, put, scriptPdf(rows), blankRaster());
      const y = (index: number) => rows[index]!.y + size / 2;
      const cases: [name: string, from: Point, to: Point, expected: string | null][] = [
        // Right-to-left lines start at x = 600 and end on the left.
        ["Hebrew, past the line's end and nearer the left column", { x: right - .5, y: y(0) }, { x: 230, y: y(1) }, hebrew.join("\n")],
        ["Hebrew, backward past the line's start", { x: right - 9 * advance + .5, y: y(1) }, { x: 660, y: y(0) }, hebrew.join("\n")],
        ["Hebrew, just below the letters", { x: right - .5, y: y(0) }, { x: 300, y: rows[1]!.y + size + 5 }, hebrew.join("\n")],
        ["Arabic", { x: right - .5, y: y(2) }, { x: 200, y: y(2) }, arabic],
        ["Japanese", { x: 80.5, y: y(3) }, { x: 500, y: y(3) - 13 }, japanese],
        ["Japanese into accented Latin, Greek and Cyrillic", { x: 80.5, y: y(3) }, { x: 500, y: y(4) + 14 }, japanese + "\n" + mixed],
      ];
      for (const [name, from, to, expected] of cases) {
        await drag(from, to);
        expect.soft(await quote(), name).toBe(expected);
      }
      expect(outside).toEqual([]);
    } finally { await browser.close(); }
  }, 30_000);
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  it(`quotes from and into the gaps inside a line at ${viewport.width}×${viewport.height}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: logical, deviceScaleFactor: 1, serviceWorkers: "block" });
      const { put } = await assetsFor(context);
      // 12px letters, 20px tall: each left piece ends at 176, and a 16px gap
      // follows, narrow enough that both pieces read as one printed line.
      // The last row is ordinary words with 8px spaces, each its own piece.
      const rows = [[80, 100, "Left one"], [80, 130, "Left two"], [192, 100, "Right one"], [192, 130, "Right two"],
        [80, 200, "Market"], [160, 200, "hours"], [228, 200, "today"]] as const;
      const { drag, quote } = await mountPdf(context, viewport, put,
        scriptPdf(rows.map(([x, y, visual]) => ({ x, y, size: 20, visual }))), blankRaster());
      const cases: [name: string, from: Point, to: Point, expected: string | null][] = [
        ["one word, from the space before it to the space after", { x: 158, y: 210 }, { x: 222, y: 210 }, "hours"],
        ["the same word, backward", { x: 222, y: 210 }, { x: 158, y: 210 }, "hours"],
        ["letters into the gap", { x: 80.5, y: 110 }, { x: 179, y: 110 }, "Left one"],
        ["margin into the gap", { x: 50, y: 110 }, { x: 179, y: 110 }, "Left one"],
        ["gap onto letters", { x: 189, y: 110 }, { x: 251.5, y: 110 }, "Right"],
      ];
      for (const [name, from, to, expected] of cases) {
        await drag(from, to);
        expect.soft(await quote(), name).toBe(expected);
      }
    } finally { await browser.close(); }
  }, 30_000);
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
  it(`quotes only a clear column at ${viewport.width}×${viewport.height}`, async () => {
    const browser = await chromium.launch({ headless: true });
    try {
      const context = await browser.newContext({ viewport: logical, deviceScaleFactor: 1, serviceWorkers: "block" });
      const { put, outside } = await assetsFor(context);
      const size = 20, advance = size * .6;
      const row = (visual: string, x: number, y: number) => ({ x, y, size, visual });
      // Two columns stored row by row, then an article whose short last line
      // is beside a sidebar that starts 10px lower.
      const rows = [row("Left one", 80, 100), row("Right one", 500, 100), row("Left two", 80, 130), row("Right two", 500, 130),
        row("The article goes on", 80, 300), row("and ends.", 80, 330), row("Sidebar one", 400, 340), row("Sidebar two", 400, 370), row("Sidebar three", 400, 400)];
      const { drag, quote } = await mountPdf(context, viewport, put, scriptPdf(rows), blankRaster());
      const y = (index: number) => rows[index]!.y + size / 2;
      const at = (index: number, letters: number): Point => ({ x: rows[index]!.x + letters * advance + (letters ? -.5 : .5), y: y(index) });
      const cases: [name: string, from: Point, to: Point, expected: string | null][] = [
        ["row by row, into the blank beside the second line", at(0, 0), { x: 300, y: y(2) }, null],
        ["row by row, letter to letter down one column", at(0, 0), at(2, 8), null],
        ["row by row, backward up one column", at(2, 8), at(0, 0), null],
        ["row by row, margin to blank", { x: 40, y: y(0) }, { x: 300, y: y(2) }, null],
        ["row by row, one line", at(0, 0), { x: 300, y: y(0) }, "Left one"],
        ["row by row, on purpose into the next column", at(0, 0), at(1, 9), "Left one Right one"],
        ["from the margin, on purpose onto the next column's letters", { x: 40, y: y(5) }, at(6, 7), "and ends. Sidebar"],
        ["backward from the blank nearer the sidebar to the margin", { x: 380, y: y(5) }, { x: 40, y: y(5) }, "and ends."],
        ["forward from the margin to the blank nearer the sidebar", { x: 40, y: y(5) }, { x: 380, y: y(5) }, "and ends."],
        ["from that blank onto the article's letters", { x: 380, y: y(5) }, at(4, 0), "The article goes on\nand ends."],
        ["from that blank onto the sidebar's letters", { x: 380, y: y(5) + 5 }, at(6, 7), "Sidebar"],
        ["down the article's margin, below it but level with the sidebar", { x: 40, y: y(7) }, { x: 40, y: y(8) }, null],
        ["from blank to blank between two columns", { x: 380, y: y(5) }, { x: 250, y: y(5) }, null],
        ["from one column's margin to the other's", { x: 40, y: y(5) }, { x: 700, y: y(6) }, null],
      ];
      for (const [name, from, to, expected] of cases) {
        await drag(from, to);
        expect.soft(await quote(), name).toBe(expected);
      }
      expect(outside).toEqual([]);
    } finally { await browser.close(); }
  }, 30_000);
}
