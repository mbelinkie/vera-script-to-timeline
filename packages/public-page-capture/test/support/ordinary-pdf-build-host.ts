/* Test-only processes for the Python Build agent's ordinary PDF step (#1871).
 *
 *   page   <raster.png> <original.pdf> <page index> <points wide> <points high>   prints one synthetic Research page
 *   saved  <folder>                                   prints what a script stores for the saved page in it
 *   serve  <words.json>                               serves one real job
 *
 * Only the parser is synthetic. It paints each word from its PDF points and the
 * resolution and offsets of the actual crop command, so a mask can be compared
 * with a picture that never saw the mask's own arithmetic. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createPage, pinNewPlacement } from "@vera/contracts/page-revision";
import { RESEARCH_PDF_PAGE_MANIFEST_SCHEMA, researchPdfPageManifestDigest } from "@vera/contracts/pdf-page-representation";
import { verifySavedPage, type SavedPage } from "@vera/contracts/saved-page";
import { pageSource } from "@vera/contracts/research-clip-client";
import { PNG } from "pngjs";
import { sha256 } from "../../src/crypto.js";
import { serveOrdinaryPdfBuild } from "../../src/ordinary-pdf-build.js";
import { SavedPagePicture, savedPageSource } from "../../src/saved-page-picture.js";
import type { PdfCropSandbox } from "../../src/pdf-crop-sandbox.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
interface Words { width: number; height: number; pages: number; words: { x: number; y: number; width: number; height: number }[] }

export function paintingSandbox({ width, height, pages, words }: Words): PdfCropSandbox {
  return { runtimeDigest: sha256("synthetic renderer"), async run(operation) {
    const result = await operation({ execute(command) {
      const argument = (flag: string) => Number(command.args[command.args.indexOf(flag) + 1]);
      if (command.args[0] === "-v")
        return Promise.resolve({ stdout: Buffer.alloc(0), stderr: Buffer.from(`${command.tool} version 26.05.0\n`) });
      if (command.tool === "pdfinfo") {
        const page = command.args.includes("-f") ? argument("-f") : null, box = `0.00 0.00 ${width.toFixed(2)} ${height.toFixed(2)}`;
        return Promise.resolve({ stderr: Buffer.alloc(0), stdout: Buffer.from(`Pages:           ${pages}\nEncrypted:       no\n` +
          (page === null ? `Page rot:        0\nMediaBox: ${box}\nCropBox: ${box}\n` :
            `Page    ${page} rot:  0\nPage    ${page} MediaBox: ${box}\nPage    ${page} CropBox: ${box}\n`)) });
      }
      const scale = argument("-r") / 72, left = argument("-x"), top = argument("-y");
      const png = new PNG({ width: argument("-W"), height: argument("-H") });
      png.data.fill(255);
      for (const word of words) {
        // A pixel is ink when its centre lies in the word.
        const x0 = Math.max(0, Math.ceil(word.x * scale - left - 0.5)), x1 = Math.min(png.width, Math.ceil((word.x + word.width) * scale - left - 0.5));
        const y0 = Math.max(0, Math.ceil(word.y * scale - top - 0.5)), y1 = Math.min(png.height, Math.ceil((word.y + word.height) * scale - top - 0.5));
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) png.data.fill(0, (y * png.width + x) * 4, (y * png.width + x) * 4 + 3);
      }
      return Promise.resolve({ stdout: PNG.sync.write(png, { deflateLevel: 1 }), stderr: Buffer.alloc(0) });
    } });
    return { result, usage: { wallMs: 1, cpuMs: 1, peakBytes: 1 } };
  } };
}

/** The geometry Research #744 publishes: logical pixels at 0.75 points, and the
 * largest whole-pixel picture of exactly the page's own shape. */
function researchPage(raster: Buffer, pdf: Buffer, pageIndex: number, points: { width: number; height: number }) {
  const { width, height } = PNG.sync.read(raster);
  const logical = { width: points.width / 0.75, height: points.height / 0.75 }, scale = width / logical.width;
  const history = createPage({ pageId: id(0x201), sourceId: id(0x202), savedAt: "2026-12-25T00:00:00.000Z",
    capture: { captureId: id(0x203), rasterDigest: sha256(raster), width, height } });
  const revision = history.revisions[0]!, source = pageSource(id(0x204), revision);
  const uniform = (value: number) => ({ scaleX: value, scaleY: value, translateX: 0, translateY: 0 });
  const manifest = { schema: RESEARCH_PDF_PAGE_MANIFEST_SCHEMA, source,
    raster: { artifactId: id(0x205), digest: sha256(raster), byteLength: raster.length, width, height },
    profile: { id: id(0x206), version: 1, digest: sha256("synthetic profile") },
    logicalRegion: { x: 0, y: 0, ...logical }, viewport: logical, scrollOrigin: { x: 0, y: 0 }, deviceScaleFactor: scale,
    pdf: { version: 1, mimeType: "application/pdf", artifactId: id(0x207), digest: sha256(pdf), byteLength: pdf.length,
      pageIndex, rotation: 0, userUnit: 1, pageBox: { x: 0, y: 0, ...points }, playerRect: null,
      logicalToRaster: uniform(scale), logicalToPdf: uniform(0.75) } };
  return { source, revision, manifest, pagePin: pinNewPlacement(history, { placementId: id(0x1f) }),
    pin: { source, manifestDigest: researchPdfPageManifestDigest(manifest), rasterArtifactId: id(0x205),
      pdfArtifactId: id(0x207), pdfDigest: sha256(pdf), pageIndex } };
}

const [mode, first, second, third, wide, high] = process.argv.slice(2);
if (mode === "page") {
  process.stdout.write(JSON.stringify(researchPage(readFileSync(first!), readFileSync(second!), Number(third),
    { width: Number(wide), height: Number(high) })));
} else if (mode === "saved") {
  // page.json and strip-N as Research would send them. Only the overview is made here.
  const page = JSON.parse(readFileSync(join(first!, "page.json"), "utf8")) as SavedPage;
  const pin = { researchProjectId: page.projectId, sourceId: page.sourceId, savedPageId: page.id, digest: "sha256:" + page.sha256 };
  const picture = new SavedPagePicture(verifySavedPage(page, pin), index => Promise.resolve(readFileSync(join(first!, `strip-${index}`))));
  writeFileSync(join(first!, "overview.png"), (await picture.overview()).bytes);
  process.stdout.write(JSON.stringify({ pin, source: await savedPageSource(pin, picture) }));
} else if (mode === "serve") {
  const words = JSON.parse(readFileSync(first!, "utf8")) as Words;
  const ok = await serveOrdinaryPdfBuild(process.stdin, process.stdout, () => paintingSandbox(words));
  process.stdin.destroy();
  process.exitCode = ok ? 0 : 1;
}
