import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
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
