import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { PDF_PAGE_MAX_BYTES, type PdfPagePinV1 } from "@vera/contracts/pdf-page-representation";
import { PNG } from "pngjs";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { readPinnedLocalPdfCapture } from "../src/authoring-capture.js";
import { validateCaptureObservationProvenance } from "../src/contracts.js";
import { sha256 } from "../src/crypto.js";
import { MemoryImmutableObjectStore, ObjectStoreError } from "../src/object-store.js";
import { popplerPdfInspector } from "../src/pdf-inspector.js";
import { youTubeWatchAdapter } from "../src/youtube-watch.js";
import { pdfInspectionRefusal, type PdfInspection, type PdfObservationQualification } from "../src/pdf-observation.js";
import type { CaptureService } from "../src/service.js";
import {
  colorTile, pinRevision, PRINCIPAL, PROJECT_ID, requestWatchCapture, watchPage, watchService, watchTransport,
  watchUrl, watchWorker, type WatchServiceOptions,
} from "./support/watch-service.js";

/*
 * Real Chromium prints, read back by real Poppler, through the leased worker,
 * the capture service and its database. The pages and transport are synthetic.
 */
type InspectInput = Parameters<PdfObservationQualification["inspect"]>[0];
const databases: PGlite[] = [];
async function harness(options: WatchServiceOptions = {}) {
  const made = await watchService(options);
  databases.push(made.db);
  return made;
}
let shared: Awaited<ReturnType<typeof harness>>;
beforeAll(async () => { shared = await harness({ inspect: popplerPdfInspector }); }, 60_000);
afterAll(async () => { await Promise.all(databases.map(db => db.close())); });

async function captureWatch(html: string, options: {
  service?: CaptureService; prepare?: PdfObservationQualification["authorizeScope"];
  inspect?: PdfObservationQualification["inspect"]; qualified?: boolean; settle?: () => Promise<void>;
} = {}) {
  const service = options.service ?? shared.service;
  const inspected: { input: InspectInput; result: PdfInspection }[] = [];
  const captureId = await requestWatchCapture(service);
  const transport = watchTransport(html);
  const result = await watchWorker(service, transport, options.qualified === false ? undefined : {
    authorizeScope: async page => page.url() === watchUrl && (!options.prepare || await options.prepare(page)),
    inspect: options.inspect ?? (async (input) => {
      const verdict = await popplerPdfInspector(input);
      inspected.push({ input, result: verdict });
      return verdict;
    }),
  }, options.settle).runOnce();
  if (result.kind !== "committed") throw new Error(`The capture failed: ${result.denial.code}`);
  const { revision } = result.response;
  const reference = await pinRevision(service, revision.revisionId);
  const raster = await service.readRasterArtifact(PROJECT_ID, revision.revisionId, reference, PRINCIPAL);
  const saved = await service.readPageRepresentationManifest(PROJECT_ID, revision.revisionId, reference, PRINCIPAL);
  if (!saved) throw new Error("The revision has no representation record.");
  return { captureId, revision, reference, raster: raster.bytes, saved, inspected, transport };
}

function pinFor(captured: Awaited<ReturnType<typeof captureWatch>>): PdfPagePinV1 {
  const { manifest, manifestDigest } = captured.saved;
  if (manifest.outcome !== "pdf") throw new Error(`Expected a PDF, got ${manifest.reason}.`);
  return { projectId: PROJECT_ID, captureId: captured.captureId, revisionId: captured.revision.revisionId,
    rasterArtifactId: manifest.raster.artifactId, rasterDigest: manifest.raster.digest, manifestDigest,
    pdfArtifactId: manifest.pdf.artifactId, pdfDigest: manifest.pdf.digest };
}

it("keeps framing measurements on the exact saved PNG without a PDF", async () => {
  const { captureId, revision, reference, saved } = await captureWatch(
    watchPage({ css: "#player { left: 72px; width: 480px; height: 360px; }" }), { qualified: false });
  const pin = { captureId, revisionId: revision.revisionId, rasterDigest: revision.artifact.digest };
  expect(saved.manifest.outcome).toBe("raster_only");
  const measurements = await shared.service.readYouTubeWatchMeasurements(pin, reference, PRINCIPAL);
  expect(measurements).toMatchObject({
    measuredPlayer: { revisionId: pin.revisionId, x: 144, y: 200, width: 960, height: 720 },
    measuredComment: { revisionId: pin.revisionId, x: 32, y: 2400 },
  });
  expect(measurements?.measuredComment?.textRight).toBeGreaterThan(32);
  expect(measurements?.measuredComment?.textRight).toBeLessThan(400);
}, 60_000);

const paragraph = "Comment text that runs on for long enough to wrap onto another line of the page. ";
const layouts = [
  { name: "one-line title", html: watchPage(), player: { x: 40, y: 100, width: 560, height: 315 },
    text: ["A longer title on a second line", "1,234 views", "Top public comment."], absent: ["Suggested video"] },
  { name: "wrapped title, narrow player and content below the fold",
    html: watchPage({
      title: "Office affluence: a “quoted” title that wraps over several lines &amp; keeps going",
      css: `#player { left: 72px; width: 480px; height: 270px; } #title { width: 260px; line-height: 20px; }
        .more { font: 14px/20px Arial; }`,
      below: Array.from({ length: 12 }, (_, n) => `<p class="more">Reader ${n}. ${paragraph}</p>`).join(""),
    }), player: { x: 72, y: 100, width: 480, height: 270 },
    text: ["Office affluence: a “quoted” title", "Reader 0."], absent: ["Reader 11."] },
  { name: "sticky header, ellipsis, line clamp, serif text and picture player",
    html: watchPage({
      title: "Serif title with accents: café, naïve, Zoë",
      player: `<img src="${colorTile([180, 60, 40], 64)}" style="position:absolute;left:0;top:0;width:560px;height:315px;z-index:-1">`,
      css: `#title { font-family: "Times New Roman", serif; }
        #player { isolation: isolate; border-radius: 12px; overflow: hidden; }
        #masthead { position: fixed; inset: 0 0 auto 0; height: 56px; background: linear-gradient(#fff, #ddd); font: 18px/56px Arial; }
        #channel { position: absolute; left: 16px; top: 470px; width: 150px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; font: 14px/20px Arial; }
        #blurb { position: absolute; left: 16px; top: 900px; width: 300px; overflow: hidden; display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; font: 14px/20px Arial; }
        #meta::before { content: "•"; } #meta { position: absolute; left: 300px; top: 470px; font: 14px/20px Arial; }`,
    }).replace("<ytd-watch-metadata>", `<div id="masthead">Masthead</div>
      <div id="channel">A channel with a very long display name</div><div id="meta"> 2 years ago</div>
      <div id="blurb">${paragraph.repeat(3)}</div><ytd-watch-metadata>`),
    player: { x: 40, y: 100, width: 560, height: 315 },
    text: ["Serif title with accents: café, naïve, Zoë", "Masthead", "2 years ago"], absent: ["display name"] },
];

function bodyText(input: InspectInput): string { return input.words.map(word => word.text).join(" "); }

describe("a watch page printed in real Chromium", () => {
  it.each(layouts)("keeps one registered, selectable page: $name", async ({ html, player, text, absent }) => {
    const captured = await captureWatch(html);
    const { manifest, resources } = captured.saved;
    expect(captured.inspected[0]?.result).toMatchObject({ pageCount: 1, encrypted: false, rotation: 0, userUnit: 1,
      mediaBox: { x: 0, y: 0, width: 480, height: 1080 }, cropBox: { x: 0, y: 0, width: 480, height: 1080 },
      scopeVerified: true, registrationVerified: true, textLayerVerified: true });
    expect(manifest).toMatchObject({ outcome: "pdf", pdf: { playerRect: player } });
    const drawn = bodyText(captured.inspected[0]!.input);
    for (const expected of text) expect(drawn).toContain(expected);
    for (const hidden of absent) expect(drawn).not.toContain(hidden);
    // The saved player rectangle, read against the paired PNG's own pixels.
    const png = PNG.sync.read(captured.raster);
    const pixel = (x: number, y: number) => [...png.data.subarray((y * 3 * png.width + x * 3) * 4).subarray(0, 3)];
    const middle = player.y + Math.floor(player.height / 2);
    expect(pixel(player.x - 1, middle)).toEqual([255, 255, 255]);
    expect(pixel(player.x + player.width, middle)).toEqual([255, 255, 255]);
    expect(pixel(player.x, middle)).not.toEqual([255, 255, 255]);
    expect(pixel(player.x + player.width - 1, middle)).not.toEqual([255, 255, 255]);
    expect(resources).toMatchObject({ rasterByteLength: captured.raster.length, failureCode: null });
    expect(resources.pdfByteLength).toBe(manifest.outcome === "pdf" ? manifest.pdf.byteLength : 0);
    expect(resources.printMilliseconds).toBeGreaterThanOrEqual(0);
  }, 60_000);

  // Each page changes only while it prints and changes back, so the live page
  // never looks different. Only reading the PDF can show it.
  it.each([
    { name: "a wrapped title", during: "title.style.width = '180px'", after: "title.style.width = ''" },
    { name: "a clipped title", during: "title.style.cssText = 'width:150px;overflow:hidden;white-space:nowrap'", after: "title.style.cssText = ''" },
    { name: "another font", during: "title.style.fontFamily = 'Times New Roman'", after: "title.style.fontFamily = ''" },
    { name: "a missing picture", during: "thumbnail.style.visibility = 'hidden'", after: "thumbnail.style.visibility = ''" },
    { name: "a player moved by one pixel", during: "player.style.left = '41px'", after: "player.style.left = ''" },
    { name: "missing text", during: "title.style.visibility = 'hidden'", after: "title.style.visibility = ''" },
    { name: "text the page never showed", during: "title.after(Object.assign(document.createElement('p'), { id: 'leak', textContent: 'Unseen words', style: 'position:absolute;top:1000px;left:300px' }))",
      after: "document.querySelector('#leak').remove()", reason: "scope_unproven" },
  ])("keeps only the PNG when the PDF has $name", async ({ during, after, reason }) => {
    const captured = await captureWatch(watchPage({ script: `
      const [title, player, thumbnail] = ["#title", "#player", "#thumbnail"].map(id => document.querySelector(id));
      addEventListener("beforeprint", () => { ${during}; }); addEventListener("afterprint", () => { ${after}; });` }));
    expect(captured.inspected).toHaveLength(1);
    expect(captured.saved.manifest).toMatchObject({ outcome: "raster_only", reason: reason ?? "layout_changed" });
    expect(captured.saved.resources).toMatchObject({ pdfByteLength: captured.inspected[0]!.input.bytes.length,
      printMilliseconds: expect.any(Number) as number });
    expect(captured.revision.artifact.digest).toBe(sha256(captured.raster));
  }, 60_000);
});

/** A blank PDF with the given page dictionaries. */
function blankPdf(...pages: string[]): Buffer {
  const objects = ["<</Type /Catalog /Pages 2 0 R>>",
    `<</Type /Pages /Count ${pages.length} /Kids [${pages.map((_, n) => `${n + 3} 0 R`).join(" ")}]>>`,
    ...pages.map(entries => `<</Type /Page /Parent 2 0 R ${entries}>>`)];
  let file = "%PDF-1.6\n";
  const offsets = objects.map((body, n) => { const at = file.length; file += `${n + 1} 0 obj\n${body}\nendobj\n`; return at; });
  const start = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(at => `${String(at).padStart(10, "0")} 00000 n \n`).join("")}`;
  return Buffer.from(`${file}trailer\n<</Size ${objects.length + 1} /Root 1 0 R>>\nstartxref\n${start}\n%%EOF\n`);
}

const screen = "/MediaBox [0 0 480 1080]";
it.each([
  { name: "the expected page", pages: [screen], refusal: null },
  { name: "a second page", pages: [screen, screen], refusal: "unsupported_geometry" },
  { name: "a rotated page", pages: [`${screen} /Rotate 90`], refusal: "unsupported_geometry" },
  { name: "a scaled user unit", pages: [`${screen} /UserUnit 2`], refusal: "unsupported_geometry" },
  { name: "a smaller crop", pages: [`${screen} /CropBox [0 0 480 1000]`], refusal: "unsupported_geometry" },
  { name: "another page size", pages: ["/MediaBox [0 0 612 792]"], refusal: "unsupported_geometry" },
])("reads the page structure from the PDF itself: $name", async ({ pages, refusal }) => {
  const viewport = { width: 640, height: 1440 };
  const blank = new PNG({ width: 1920, height: 4320 });
  blank.data.fill(255);
  const verdict = await popplerPdfInspector({ bytes: blankPdf(...pages), raster: PNG.sync.write(blank), viewport,
    playerRect: { x: 40, y: 100, width: 560, height: 315 }, deviceScaleFactor: 3, words: [] });
  expect(pdfInspectionRefusal(verdict, viewport)).toBe(refusal);
}, 30_000);

describe("a PDF attempt that fails inside the worker", () => {
  let png: string;
  beforeAll(async () => {
    const plain = await captureWatch(watchPage(), { qualified: false });
    expect(plain.saved.manifest).toMatchObject({ outcome: "raster_only", reason: "not_qualified" });
    png = plain.revision.artifact.digest;
  }, 60_000);

  const tooLarge = Buffer.alloc(PDF_PAGE_MAX_BYTES + 1, "%PDF-");
  // `printed` is the size of a PDF that was made and then not kept.
  it.each<{ name: string; reason: string; failureCode: string; printed?: unknown; script?: string; requested?: string;
    prepare?: PdfObservationQualification["authorizeScope"]; inspect?: PdfObservationQualification["inspect"] }>([
    { name: "the page makes a request while printing", reason: "layout_changed", failureCode: "network_changed", printed: expect.any(Number),
      script: "addEventListener('beforeprint', () => { fetch('/late.json'); });", requested: "/late.json" },
    { name: "the print fails", reason: "print_failed", failureCode: "print_failed",
      prepare: (page) => { page.pdf = () => Promise.reject(new Error("Printing failed.")); return Promise.resolve(true); } },
    { name: "the layout changes and stays changed", reason: "layout_changed", failureCode: "layout_changed", printed: expect.any(Number),
      script: "addEventListener('beforeprint', () => { document.querySelector('#title').style.width = '180px'; });" },
    { name: "the PDF is too large", reason: "resource_limit", failureCode: "resource_limit", printed: tooLarge.length,
      prepare: (page) => { page.pdf = () => Promise.resolve(tooLarge); return Promise.resolve(true); } },
    { name: "the scope is not proven", reason: "scope_unproven", failureCode: "scope_unproven", prepare: () => Promise.resolve(false) },
    { name: "the inspector is missing", reason: "verification_unavailable", failureCode: "verification_unavailable", printed: expect.any(Number),
      inspect: () => Promise.reject(new Error("No parser.")) },
    { name: "the inspector never answers", reason: "resource_limit", failureCode: "pdf_time_limit", inspect: () => new Promise(() => {}) },
  ])("keeps the same PNG when $name", async ({ reason, failureCode, printed, script, requested, prepare, inspect }) => {
    const captured = await captureWatch(watchPage(script ? { script } : {}), { ...(prepare && { prepare }), ...(inspect && { inspect }) });
    expect(captured.saved.manifest).toMatchObject({ outcome: "raster_only", reason });
    expect(captured.saved.resources).toMatchObject({ pdfByteLength: printed ?? null,
      printMilliseconds: printed ? expect.any(Number) as number : null, failureCode });
    expect(captured.revision.artifact.digest).toBe(png);
    if (requested) expect(captured.transport.requested).toContain(requested);
  }, 60_000);
});

describe("a PDF step that starts late in the attempt", () => {
  // Measured from the end of the watch attempt, which is longer than an article's.
  const attempt = youTubeWatchAdapter("fixture0123", () => {}).attemptMilliseconds!;
  /** The attempt clock jumps while the page settles, leaving at most this much of the attempt. */
  function slowPage(remaining: number): () => Promise<void> {
    const milliseconds = attempt - remaining;
    const clock = performance.now.bind(performance);
    return () => {
      vi.spyOn(performance, "now").mockImplementation(() => clock() + milliseconds);
      return Promise.resolve();
    };
  }
  afterEach(() => { vi.restoreAllMocks(); });

  it("keeps the finished PNG when the PDF step hangs near the attempt deadline", async () => {
    const inspect = vi.fn(() => new Promise<PdfInspection>(() => {}));
    const captured = await captureWatch(watchPage(), { settle: slowPage(8_000), inspect });
    expect(inspect).toHaveBeenCalledOnce();
    expect(captured.saved.manifest).toMatchObject({ outcome: "raster_only", reason: "resource_limit" });
    expect(captured.saved.resources).toMatchObject({ failureCode: "pdf_time_limit" });
    expect(captured.revision.artifact.digest).toBe(sha256(captured.raster));
  }, 60_000);

  it("does not start the PDF step when no time is left for it", async () => {
    const prepare = vi.fn(() => Promise.resolve(true));
    const captured = await captureWatch(watchPage(), { settle: slowPage(2_000), prepare });
    expect(prepare).not.toHaveBeenCalled();
    expect(captured.saved.resources).toMatchObject({ failureCode: "pdf_time_limit" });
    expect(captured.revision.artifact.digest).toBe(sha256(captured.raster));
  }, 60_000);

  it("keeps the finished PNG when printing blocks the page itself", async () => {
    const captured = await captureWatch(watchPage({ script: "addEventListener('beforeprint', () => { for (;;); });" }),
      { settle: slowPage(8_000) });
    expect(captured.saved.resources).toMatchObject({ failureCode: "pdf_time_limit" });
    expect(captured.revision.artifact.digest).toBe(sha256(captured.raster));
  }, 60_000);
});

describe("a watch capture that fails", () => {
  it.each([
    { name: "a consent wall covers the page", code: "youtube_consent_required",
      html: watchPage({ below: "<ytd-consent-bump-v2-lightbox>Consent required</ytd-consent-bump-v2-lightbox>" }) },
    { name: "the page has no comments section", code: "youtube_top_comment_unavailable",
      html: watchPage().replace('<ytd-comments id="comments"></ytd-comments>', "") },
    { name: "the first comment never loads", code: "youtube_top_comment_unavailable",
      html: watchPage().replace("addEventListener(\"scroll\"", "addEventListener(\"never\"") },
  ])("saves the v2 failure record and no picture when $name", async ({ html, code }) => {
    const { db, objects, service } = await harness({ inspect: popplerPdfInspector });
    const captureId = await requestWatchCapture(service);
    const result = await watchWorker(service, watchTransport(html), {
      authorizeScope: () => Promise.resolve(true), inspect: popplerPdfInspector }).runOnce();
    if (result.kind !== "failed") throw new Error("The capture should have failed.");
    expect(result.denial).toMatchObject({ code, navigationStarted: true });
    const { jobId, attemptId } = result.response;
    expect((await service.getJob(PROJECT_ID, jobId, PRINCIPAL)).job).toMatchObject({
      state: "failed", outputRevisionId: null, failureRecovery: "none" });
    const saved = await db.query<{ object_store_id: string }>(
      `SELECT p.schema_version, p.evidence_type, t.state, t.terminal_code, a.object_store_id
         FROM capture_provenance_manifests p
         JOIN capture_attempts t ON t.project_id = p.project_id AND t.attempt_id = p.attempt_id
         JOIN capture_artifacts a ON a.project_id = p.project_id AND a.artifact_id = p.provenance_artifact_id
        WHERE p.attempt_id = $1`, [attemptId]);
    expect(saved.rows).toMatchObject([{ schema_version: "public-page-capture-provenance/v2",
      evidence_type: "terminal_attempt_evidence", state: "failed", terminal_code: code }]);
    const record: unknown = JSON.parse((await objects.read(saved.rows[0]!.object_store_id)).toString("utf8"));
    validateCaptureObservationProvenance(record);
    expect(record).toMatchObject({ schemaVersion: "public-page-capture-provenance/v2",
      recordType: "terminal_attempt_evidence", identity: { captureId, jobId, attemptId, revisionId: null },
      request: { captureProfileId: "vera-public-page-capture-v4" },
      output: null, terminal: { code, navigationStarted: true, retryable: false } });
    expect((await db.query("SELECT 1 FROM capture_revisions")).rows).toEqual([]);
    expect((await db.query("SELECT 1 FROM capture_revision_pdf_representations")).rows).toEqual([]);
  }, 60_000);
});

describe("saving a printed watch page", () => {
  it("returns the exact PDF after the database reopens, and refuses anything else", async () => {
    const directory = await mkdtemp(join(tmpdir(), "vera-watch-pdf-"));
    try {
      const objects = new MemoryImmutableObjectStore();
      const first = await watchService({ db: new PGlite(directory), objects, inspect: popplerPdfInspector });
      const captured = await captureWatch(watchPage(), { service: first.service });
      const printed = captured.inspected[0]!.input.bytes;
      await first.db.close();

      const allowed = { value: true };
      // No inspector here: reading a saved PDF must not need a PDF parser.
      const { service } = await harness({ db: new PGlite(directory), reopened: true, objects, authorization: {
        authorize: (projectId, principal, action) => allowed.value ? Promise.resolve({
          decisionId: "22222222-2222-4222-8222-222222222222", action, principal, projectId, role: "producer",
          membershipVersion: 1, decidedAt: new Date().toISOString(), recheckMode: "every_request",
        }) : Promise.reject(new Error("Access was removed.")) } });
      const pin = pinFor(captured);
      const review: { useDecisionId?: string } = {};
      const read = (saved: PdfPagePinV1, reference = captured.reference) => readPinnedLocalPdfCapture(
        service, { pin: saved, selectionReferenceDigest: reference.resourceVersionDigest,
          ...review }, reference, PRINCIPAL);
      // A watch capture used the one admitted read, so it needs its review first.
      await expect(read(pin)).rejects.toThrow("requires review");
      const { effectId } = await service.recordRevisionUseDecision({
        schemaVersion: "public-page-capture-api/v1", messageType: "record_revision_use_decision", projectId: PROJECT_ID,
        revisionId: pin.revisionId, clientRequestId: randomUUID(), idempotencyKey: randomUUID(),
        context: captured.reference, decision: "preview_acknowledged",
      }, PRINCIPAL);
      review.useDecisionId = effectId;
      const reopened = await read(pin);
      expect(reopened.bytes.equals(printed)).toBe(true);
      expect(sha256(reopened.bytes)).toBe(pin.pdfDigest);
      await expect(read({ ...pin, pdfDigest: sha256("changed") })).rejects.toMatchObject({ code: "object_verification_unavailable" });
      await expect(read(pin, { ...captured.reference, occurrenceId: captured.captureId })).rejects.toThrow();

      const stored = objects.read.bind(objects);
      objects.read = async (id) => {
        const bytes = await stored(id);
        if (bytes.subarray(0, 5).toString() === "%PDF-") bytes[bytes.length - 1]! ^= 1;
        return bytes;
      };
      await expect(read(pin)).rejects.toMatchObject({ code: "object_verification_unavailable" });
      objects.read = async (id) => {
        const bytes = await stored(id);
        if (bytes.subarray(0, 5).toString() === "%PDF-") throw new ObjectStoreError("object_not_found");
        return bytes;
      };
      await expect(read(pin)).rejects.toMatchObject({ code: "object_verification_unavailable" });
      objects.read = stored;
      allowed.value = false;
      await expect(read(pin)).rejects.toThrow("Access was removed.");
    } finally {
      await Promise.all(databases.splice(1).map(db => db.close()));
      await rm(directory, { recursive: true, force: true });
    }
  }, 90_000);

  it("keeps the PNG and the reason when the PDF cannot be stored", async () => {
    const objects = new MemoryImmutableObjectStore();
    const stage = objects.stage.bind(objects);
    objects.stage = (grant, bytes, now) => grant.purpose === "pdf"
      ? Promise.reject(new ObjectStoreError("staging_limit_exceeded")) : stage(grant, bytes, now);
    const { service } = await harness({ objects, inspect: popplerPdfInspector });
    const captured = await captureWatch(watchPage(), { service });
    expect(captured.saved.manifest).toMatchObject({ outcome: "raster_only", reason: "storage_failed" });
    expect(captured.saved.resources).toMatchObject({ failureCode: "staging_limit_exceeded",
      pdfByteLength: captured.inspected[0]!.input.bytes.length });
    expect(captured.revision.artifact.digest).toBe(sha256(captured.raster));
  }, 60_000);

  it("captures a watch page as a PNG when no PDF inspector is installed", async () => {
    const { service } = await harness();
    for (const qualified of [false, true]) {
      const captured = await captureWatch(watchPage(), { service, qualified });
      expect(captured.revision.artifact).toMatchObject({ width: 1920, height: 4320 });
      expect(captured.saved.manifest).toMatchObject({ outcome: "raster_only", reason: "not_qualified" });
    }
  }, 60_000);

  it("refuses the watch profile up front where its records have no tables", async () => {
    const { service } = await harness({ representation: false, inspect: popplerPdfInspector });
    await expect(requestWatchCapture(service)).rejects.toMatchObject({ code: "request_invalid" });
  }, 60_000);
});
