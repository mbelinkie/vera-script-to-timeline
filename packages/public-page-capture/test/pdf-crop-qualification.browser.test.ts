import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PageRect, PdfPagePinV1 } from "@vera/contracts/pdf-page-representation";
import { PNG } from "pngjs";
import { afterAll, describe, expect, it } from "vitest";

import { popplerPdfInspector } from "../src/pdf-inspector.js";
import type { PdfObservationQualification } from "../src/pdf-observation.js";
import { materializePinnedPdfCrop } from "../src/pdf-crop-worker.js";
import { linuxSandbox, QUALIFY, record } from "./support/pdf-crop-qualification.js";
import {
  pinRevision, PRINCIPAL, PROJECT_ID, requestWatchCapture, watchPage, watchService, watchTransport, watchUrl, watchWorker,
} from "./support/watch-service.js";

/*
 * A real Chromium capture, stored and authorized by the real capture service,
 * cropped by the real worker, and measured against the registered PNG of the
 * same observation. The page and its transport are synthetic.
 */
const roots: string[] = [];
const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  await Promise.all([...closers.map(close => close()), ...roots.map(root => rm(root, { recursive: true, force: true }))]);
});
async function projectRoot() {
  const root = await mkdtemp(join(tmpdir(), "vera-pdf-qualify-")); roots.push(root);
  return root;
}

const output = { width: 1920, height: 1080 };

async function capture(html: string) {
  const { db, service } = await watchService({ inspect: popplerPdfInspector });
  closers.push(() => db.close());
  let words: Parameters<PdfObservationQualification["inspect"]>[0]["words"] = [];
  const captureId = await requestWatchCapture(service);
  const result = await watchWorker(service, watchTransport(html), {
    authorizeScope: page => Promise.resolve(page.url() === watchUrl),
    inspect: (input) => { words = input.words; return popplerPdfInspector(input); },
  }).runOnce();
  if (result.kind !== "committed") throw new Error(`The capture failed: ${result.denial.code}`);
  const { revisionId } = result.response.revision;
  const reference = await pinRevision(service, revisionId);
  const raster = await service.readRasterArtifact(PROJECT_ID, revisionId, reference, PRINCIPAL);
  const saved = await service.readPageRepresentationManifest(PROJECT_ID, revisionId, reference, PRINCIPAL);
  if (saved?.manifest.outcome !== "pdf") throw new Error("The capture kept no PDF.");
  const { manifest, manifestDigest } = saved;
  const pin: PdfPagePinV1 = { projectId: PROJECT_ID, captureId, revisionId, rasterArtifactId: manifest.raster.artifactId,
    rasterDigest: manifest.raster.digest, manifestDigest, pdfArtifactId: manifest.pdf.artifactId, pdfDigest: manifest.pdf.digest };
  // A watch capture used the one admitted read, so Build may crop it only after its review.
  const { effectId } = await service.recordRevisionUseDecision({
    schemaVersion: "public-page-capture-api/v1", messageType: "record_revision_use_decision", projectId: PROJECT_ID,
    revisionId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(), context: reference, decision: "preview_acknowledged",
  }, PRINCIPAL);
  const crop = async (area: PageRect) => await materializePinnedPdfCrop({ projectRoot: await projectRoot(), service,
    saved: { pin, selectionReferenceDigest: reference.resourceVersionDigest, useDecisionId: effectId }, reference, principal: PRINCIPAL,
    crop: area, raster: output, sandbox: linuxSandbox() });
  return { control: PNG.sync.read(raster.bytes), manifest, words, crop };
}

type Sample = (x: number, y: number) => readonly number[];
const pixels = (png: PNG): Sample => (x, y) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 3)];

/** The registered PNG, enlarged bilinearly to the same crop, as Build shows it today. */
function enlarged(control: PNG, crop: PageRect): Sample {
  const scale = crop.width * 3 / output.width, at = pixels(control);
  return (column, row) => {
    const x = Math.max(0, crop.x * 3 + (column + 0.5) * scale - 0.5), y = Math.max(0, crop.y * 3 + (row + 0.5) * scale - 0.5);
    const x0 = Math.floor(x), y0 = Math.floor(y), fx = x - x0, fy = y - y0;
    const [a, b, c, d] = [at(x0, y0), at(x0 + 1, y0), at(x0, y0 + 1), at(x0 + 1, y0 + 1)];
    return a.map((_, i) => (1 - fy) * ((1 - fx) * a[i]! + fx * b[i]!) + fy * ((1 - fx) * c[i]! + fx * d[i]!));
  };
}

/** Bounds of the player's blue, found from a point in its top left corner, clear of the thumbnail. */
function playerBounds(at: Sample, column: number, row: number) {
  const blue = (x: number, y: number) => {
    if (x < 0 || y < 0 || x >= output.width || y >= output.height) return false;
    const [r, g, b] = at(x, y);
    return Math.abs(r! - 34) < 24 && Math.abs(g! - 77) < 24 && Math.abs(b! - 176) < 24;
  };
  let left = column, right = column, top = row, bottom = row;
  while (blue(left - 1, row)) left--;
  while (blue(right + 1, row)) right++;
  while (blue(column, top - 1)) top--;
  while (blue(column, bottom + 1)) bottom++;
  return { left, top, right: right + 1, bottom: bottom + 1 };
}

/** The first light-to-dark edge along a row: its midpoint and 10-90% width. */
function firstEdge(at: Sample, row: number) {
  const green = Array.from({ length: output.width }, (_, x) => at(x, row)[1]!);
  const light = green[0]!, dark = Math.min(...green), crosses = (part: number) =>
    green.findIndex(value => value < light - part * (light - dark));
  return { midpoint: crosses(0.5), width: crosses(0.9) - crosses(0.1) };
}

/** Bounds of the dark ink in part of a crop, or undefined when there is none. */
function inkBounds(at: Sample, area: PageRect) {
  const bounds = { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity };
  for (let y = Math.max(0, Math.floor(area.y)); y < Math.min(output.height, area.y + area.height); y++)
    for (let x = Math.max(0, Math.floor(area.x)); x < Math.min(output.width, area.x + area.width); x++)
      if (at(x, y)[1]! < 128) {
        bounds.left = Math.min(bounds.left, x); bounds.right = Math.max(bounds.right, x + 1);
        bounds.top = Math.min(bounds.top, y); bounds.bottom = Math.max(bounds.bottom, y + 1);
      }
  return bounds.right > bounds.left ? bounds : undefined;
}

const layouts = [
  { name: "one-line title", titleStart: "A", html: watchPage() },
  { name: "narrow player and wrapped title", titleStart: "Office", html: watchPage({ title: "Office affluence: a “quoted” title that wraps over several lines &amp; keeps going",
    css: "#player { left: 72px; width: 480px; height: 270px; } #title { width: 260px; line-height: 20px; }" }) },
];

describe.skipIf(!QUALIFY)("crops of a real captured watch page", () => {
  it.each(layouts)("keeps text and player registration in the 160-unit and wide crops: $name", async ({ name, titleStart, html }) => {
    const page = await capture(html);
    const player = page.manifest.pdf.playerRect;
    const comment = page.words.find(word => word.text.startsWith("Top"));
    if (!player || !comment) throw new Error("The fixture lost its player or its comment.");
    // 160 presentation units are 80 page pixels; the wide crop is the page's full width.
    const text = { x: Math.floor(comment.x) - 4, y: Math.floor(comment.y) - 8, width: 80, height: 45 };
    const corner = { x: player.x - 20, y: player.y - 8, width: 80, height: 45 };
    const wide = { x: 0, y: 96, width: 640, height: 360 };
    const evidence: Record<string, unknown> = { alignment: name };
    for (const [id, area] of Object.entries({ text, corner, wide })) {
      const scale = output.width / area.width;
      const first = await page.crop(area), again = await page.crop(area);
      expect(again.reused).toBe(false);
      const bytes = await readFile(first.path);
      expect(bytes.equals(await readFile(again.path))).toBe(true);
      expect(first.verified).toMatchObject({ ...output, alpha: "opaque" });
      const pdf = pixels(PNG.sync.read(bytes)), png = enlarged(page.control, area);
      await record({ usage: `${name}: ${id}`, crop: area, first: first.usage, replay: again.usage });
      if (id === "text") {
        // This row crosses the stem of the T, below its bar.
        const row = Math.round((comment.y + comment.height * 0.6 - area.y) * 24);
        const [sharp, soft] = [firstEdge(pdf, row), firstEdge(png, row)];
        evidence.text = { row, pdf: sharp, png: soft };
        expect(sharp.width).toBeLessThanOrEqual(2);
        expect(soft.width).toBeGreaterThan(sharp.width);
        // One pixel of the registered 3x PNG is eight pixels here.
        expect(Math.abs(sharp.midpoint - soft.midpoint)).toBeLessThanOrEqual(4);
      } else {
        const expected = { x: (player.x - area.x) * scale, y: (player.y - area.y) * scale, width: player.width * scale, height: player.height * scale };
        const start = [expected.x + 4 * scale, expected.y + 4 * scale] as const;
        const bounds = playerBounds(pdf, ...start);
        evidence[id] = { pdf: bounds, png: playerBounds(png, ...start) };
        expect(bounds).toEqual({ left: expected.x, top: expected.y,
          right: Math.min(output.width, expected.x + expected.width), bottom: Math.min(output.height, expected.y + expected.height) });
      }
      if (id === "wide") {
        // Every whole title word in the crop sits where the registered PNG has it.
        const title = page.words.filter(word => word.y >= player.y + player.height && word.y + word.height <= area.y + area.height);
        expect(title[0]?.text).toBe(titleStart);
        evidence.title = title.map(word => {
          const box = { x: (word.x - area.x) * scale, y: (word.y - area.y) * scale, width: word.width * scale, height: word.height * scale };
          const [drawn, registered] = [inkBounds(pdf, box), inkBounds(png, box)];
          if (!drawn || !registered) throw new Error(`The wide crop lost the title word "${word.text}".`);
          for (const side of ["left", "top", "right", "bottom"] as const)
            expect(Math.abs(drawn[side] - registered[side]), `${word.text}: ${side}`).toBeLessThanOrEqual(2);
          return { text: word.text, pdf: drawn, png: registered };
        });
      }
    }
    await record(evidence);
  }, 180_000);
});
