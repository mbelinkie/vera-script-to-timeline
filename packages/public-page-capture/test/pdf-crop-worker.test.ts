import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PDF_PAGE_MANIFEST_SCHEMA, pdfPageManifestDigest, type PdfPageRepresentationManifestV1 } from "@vera/contracts/pdf-page-representation";
import { planPdfSpotlightRaster, rasterFrameSourceSeconds, type RasterPlannerInput,
  type EvaluatedRasterGeometry } from "@vera/contracts/pdf-spotlight-raster-planner";
import { sha256 } from "../src/crypto.js";
import { LinuxPdfCropSandbox, PDF_CROP_LIMITS, PdfCropRefusal, type PdfCropCommand,
  type PdfCropSandbox, type PdfCropSession, type PdfCropUsage } from "../src/pdf-crop-sandbox.js";
import { materializePinnedPdfCrop, planPdfCrop, type MaterializePdfCropOptions } from "../src/pdf-crop-worker.js";
import { materializePinnedPdfSequence, PdfSequenceBuildBudget, type MaterializePdfSequenceOptions } from "../src/pdf-spotlight-sequence.js";
import { sandboxPdfInspector } from "../src/ordinary-pdf-build.js";
import { prepareOrdinaryPdfSpotlight, type OrdinaryPdfSpotlightPlan } from "../src/ordinary-pdf-spotlight.js";
import { laneExists, laneProcesses, linuxSandbox, QUALIFY, record } from "./support/pdf-crop-qualification.js";

/* eslint-disable @typescript-eslint/require-await -- Asynchronous fakes mirror the real worker and authorization ports. */

const PROJECT = "00000000-0000-4000-8000-000000000001";
const CAPTURE = "00000000-0000-4000-8000-000000000002";
const REVISION = "00000000-0000-4000-8000-000000000003";
const RASTER = "00000000-0000-4000-8000-000000000004";
const PDF = "00000000-0000-4000-8000-000000000005";
const PROFILE = "00000000-0000-4000-8000-000000000006";
const VERSION = sha256("current draft");

/** Small genuine PDF: no browser, network, user data or third-party fonts. */
function fixturePdf(content = "1 1 1 rg 0 0 480 1080 re f\n0 0 1 rg 0 700 480 180 re f\n0 0 0 rg BT /F1 12 Tf 16 1040 Td (VERIFIED TEXT) Tj ET\n",
  forms: readonly string[] = [], pageEntries = "/MediaBox [0 0 480 1080] /CropBox [0 0 480 1080]"): Buffer {
  const names = forms.map((_, i) => `/X${i} ${i + 6} 0 R`).join(" ");
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R ${pageEntries} /Resources << /Font << /F1 4 0 R >> /XObject << ${names} >> >> /Contents 5 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`,
    ...forms.map(form => `<< /Type /XObject /Subtype /Form /BBox [0 0 480 1080] /Group << /S /Transparency /I true >> /Resources << /ExtGState << /G << /ca 0.5 >> >> /XObject << ${names} >> >> /Length ${Buffer.byteLength(form)} >>\nstream\n${form}\nendstream`)];
  let file = "%PDF-1.4\n";
  const offsets = ["0000000000 65535 f \n"];
  objects.forEach((object, i) => {
    offsets.push(`${String(Buffer.byteLength(file)).padStart(10, "0")} 00000 n \n`);
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(file);
  file += `xref\n0 ${offsets.length}\n${offsets.join("")}trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(file);
}

const pdf = fixturePdf();
const affine = (scale: number) => ({ scaleX: scale, scaleY: scale, translateX: 0, translateY: 0 });
function manifestFor(bytes = pdf): Extract<PdfPageRepresentationManifestV1, { outcome: "pdf" }> {
  return { schema: PDF_PAGE_MANIFEST_SCHEMA, sourceDigest: sha256("source"), projectId: PROJECT, captureId: CAPTURE,
    revisionId: REVISION, raster: { artifactId: RASTER, digest: sha256("registered PNG"), byteLength: 10, width: 1920, height: 4320 },
    profile: { id: PROFILE, version: 2, digest: sha256("profile") }, logicalRegion: { x: 0, y: 0, width: 640, height: 1440 },
    viewport: { width: 640, height: 1440 }, scrollOrigin: { x: 0, y: 0 }, deviceScaleFactor: 3, outcome: "pdf",
    pdf: { version: 1, mimeType: "application/pdf", artifactId: PDF, digest: sha256(bytes), byteLength: bytes.length,
      pageIndex: 1, pageBox: { x: 0, y: 0, width: 480, height: 1080 }, rotation: 0, userUnit: 1,
      logicalToRaster: affine(3), logicalToPdf: affine(0.75), playerRect: { x: 0, y: 260, width: 640, height: 240 } } };
}

const goodInfo = "Pages:           1\nEncrypted:       no\nPage rot:        0\nMediaBox: 0.00 0.00 480.00 1080.00\nCropBox: 0.00 0.00 480.00 1080.00\n";
const tight = { crop: { x: 16, y: 40, width: 80, height: 45 }, raster: { width: 1920, height: 1080 } };
const wide = { crop: { x: 0, y: 80, width: 640, height: 360 }, raster: { width: 1920, height: 1080 } };
const small = { crop: { x: 16, y: 40, width: 80, height: 45 }, raster: { width: 32, height: 18 } };
const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

class FixtureSandbox implements PdfCropSandbox {
  runtimeDigest = sha256("qualified runtime fixture only");
  version = "26.05.0";
  info = goodInfo;
  usage: PdfCropUsage = { wallMs: 300, cpuMs: 200, peakBytes: 300 * 1024 * 1024 };
  renderBytes: Buffer | undefined;
  onRender: (() => void) | undefined;
  commands: PdfCropCommand[] = [];
  failure: PdfCropRefusal | undefined;

  async run<T>(operation: (session: PdfCropSession) => Promise<T>, signal?: AbortSignal) {
    if (this.failure) throw this.failure;
    const result = await operation({ execute: async command => {
      this.commands.push(command);
      if (command.args[0] === "-v") return { stdout: Buffer.alloc(0), stderr: Buffer.from(`${command.tool} version ${this.version}\n`) };
      expect(command.input.equals(pdf)).toBe(true);
      if (command.tool === "pdfinfo") return { stdout: Buffer.from(this.info), stderr: Buffer.alloc(0) };
      this.onRender?.();
      if (signal?.aborted) throw new PdfCropRefusal("cancelled");
      const width = Number(command.args[command.args.indexOf("-W") + 1]);
      const height = Number(command.args[command.args.indexOf("-H") + 1]);
      const png = new PNG({ width, height });
      png.data.fill(255);
      return { stdout: this.renderBytes ?? PNG.sync.write(png), stderr: Buffer.alloc(0) };
    } });
    return { result, usage: this.usage };
  }
}

/** Left, top, right and bottom of the matching pixels, half-open. */
function bounds(png: PNG, matches: (offset: number) => boolean): [number, number, number, number] {
  let left = png.width, top = png.height, right = 0, bottom = 0;
  for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) if (matches((y * png.width + x) * 4)) {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  return [left, top, right, bottom];
}

const q = (numerator: number, denominator = 1) => ({ numerator, denominator });
const sequenceClock = { in: q(5), out: q(5 * 24000 + 3 * 1001, 24000), fps: q(24000, 1001) };
const sequenceExtent = { x: 0, y: 0, width: 1920, height: 4320 };
const sequenceOutput = { width: 1920, height: 1080 };
const fullOutput = { x: 0, y: 0, ...sequenceOutput };
const wideSource = { x: 0, y: 0, width: 1920, height: 1080 };
const tightSource = { x: 800, y: 450, width: 160, height: 90 };
const geometry = (source: typeof wideSource, compositor = fullOutput): EvaluatedRasterGeometry =>
  ({ source, compositor, footprint: compositor });

async function sequenceFixture(output = sequenceOutput) {
  const f = await setup();
  const compositor = { x: 0, y: 0, ...output };
  const evaluated = [geometry(wideSource, compositor),
    geometry({ x: 400.125, y: 225.0625, width: 1040, height: 585 }, compositor), geometry(tightSource, compositor)];
  const plannerInput: RasterPlannerInput = { clock: sequenceClock, output, authorizedSource: sequenceExtent,
    sampling: "nearest", boundaryFill: "black",
    intervals: output.width === 1920 ? [{ kind: "native", proof: "monotone-axis-aligned",
      start: sequenceClock.in, end: sequenceClock.out,
      knots: [{ at: sequenceClock.in, geometry: evaluated[0]! },
        { at: sequenceClock.out, geometry: evaluated[2]! }] }] :
      [{ kind: "frames", start: sequenceClock.in, end: sequenceClock.out,
        frames: evaluated.map((sample, frame) => ({ frame, geometry: sample })) }] };
  const evaluateFrame = vi.fn((seconds: number, frame: number) => {
    expect(seconds).toBe(rasterFrameSourceSeconds(sequenceClock, frame));
    return evaluated[frame]!;
  });
  const budget = new PdfSequenceBuildBudget();
  const options: MaterializePdfSequenceOptions = { ...f.options, plannerInput, firstFrame: 0, evaluateFrame, budget };
  const root = join(f.projectRoot, "Media", "Pinned PDF Sequences");
  const empty = async () => expect(await readdir(root).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  })).toEqual([]);
  return { ...f, options, root, empty, evaluated, evaluateFrame, budget };
}

/** Synthetic registered-page fiducial; this observes the real crop command's
 * density/offset, not the sequence's claimed geometry or expected pixels. */
function markCrop(sandbox: FixtureSandbox, mark = { x: 835, y: 465, width: 10, height: 10 }): void {
  const command = sandbox.commands.at(-1)!;
  const argument = (flag: string) => Number(command.args[command.args.indexOf(flag) + 1]);
  const density = argument("-r") / 96, left = argument("-x"), top = argument("-y");
  const png = new PNG({ width: argument("-W"), height: argument("-H") });
  png.data.fill(255);
  for (let y = Math.max(0, Math.floor(mark.y / 3 * density - top)); y < png.height; y++) {
    const sy = (top + y + 0.5) / density * 3;
    if (sy >= mark.y + mark.height) break;
    if (sy < mark.y) continue;
    for (let x = Math.max(0, Math.floor(mark.x / 3 * density - left)); x < png.width; x++) {
      const sx = (left + x + 0.5) / density * 3;
      if (sx >= mark.x + mark.width) break;
      if (sx < mark.x) continue;
      const i = (y * png.width + x) * 4;
      png.data[i] = 0; png.data[i + 1] = 0;
    }
  }
  sandbox.renderBytes = PNG.sync.write(png);
}

describe("bounded PDF Spotlight sequence producer", () => {
  it("renders and registers a qualified 4K sequence touching the right edge at density 48", async () => {
    const output = { width: 3840, height: 2160 };
    const f = await sequenceFixture(output);
    const clock = { ...sequenceClock, out: q(5 * 24000 + 1001, 24000) };
    const source = { x: 1679.875, y: 450, width: 240.125, height: 135.125 };
    const compositor = { x: 0, y: 0, ...output };
    const plannerInput: RasterPlannerInput = { ...f.options.plannerInput, clock,
      intervals: [{ kind: "frames", start: clock.in, end: clock.out,
        frames: [{ frame: 0, geometry: geometry(source, compositor) }] }] };
    expect(planPdfSpotlightRaster(plannerInput)).toMatchObject({ ok: true, plan: { intervals: [{ kind: "sequence" }] } });
    f.sandbox.onRender = () => markCrop(f.sandbox, { x: 1909, y: 510, width: 10, height: 10 });
    const result = await materializePinnedPdfSequence({ ...f.options, plannerInput });
    expect(result.manifest.frames).toHaveLength(1);
    const frame = result.manifest.frames[0]!;
    const bytes = await readFile(join(result.path, frame.name));
    expect(sha256(bytes)).toBe(frame.digest);
    const png = PNG.sync.read(bytes);
    expect({ width: png.width, height: png.height }).toEqual(output);
    expect(f.sandbox.commands.at(-1)?.args).toEqual(["-r", "4608", "-x", "26878", "-y", "7200", "-W", "3842", "-H", "2162", "-singlefile", "-png", "-"]);
    const pixel = (x: number, y: number) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4)];
    const y = Math.floor((515 - source.y) / source.height * png.height);
    expect(pixel(Math.floor((1914 - source.x) / source.width * png.width), y)).toEqual([0, 0, 255, 255]);
    expect(pixel(png.width - 1, y)).toEqual([255, 255, 255, 255]);
    expect(await readdir(f.root)).toEqual([result.manifest.key.slice(7)]);
  }, 30_000);

  it("rejects the 299 MP union, streams rational-clock frames in output space and keeps overlay registration", async () => {
    const f = await sequenceFixture();
    const plan = planPdfSpotlightRaster(f.options.plannerInput);
    expect(plan).toMatchObject({ ok: true, plan: { frameCount: 3, intervals: [{
      kind: "sequence", firstFrame: 0, endFrame: 3, rejectedStill: { pixels: 298_598_400 },
    }] } });
    let renders = 0;
    f.sandbox.onRender = () => {
      const names = readdirSync(f.root);
      expect(names).toHaveLength(1);
      expect(names[0]).toMatch(/^\.staging-/u);
      expect(readdirSync(join(f.root, names[0]!))).toHaveLength(renders++);
      markCrop(f.sandbox);
    };
    const result = await materializePinnedPdfSequence(f.options);
    expect(renders).toBe(3);
    expect(f.evaluateFrame.mock.calls.map(([seconds, frame]) => [frame, seconds])).toEqual(
      [0, 1, 2].map(frame => [frame, rasterFrameSourceSeconds(sequenceClock, frame)]));
    expect(result.manifest.identity).toMatchObject({ clock: sequenceClock, firstFrame: 0, frameCount: 3,
      output: sequenceOutput });
    expect(result.manifest.frames.map(frame => frame.name)).toEqual(["frame-000001.png", "frame-000002.png", "frame-000003.png"]);
    for (const [index, frame] of result.manifest.frames.entries()) {
      const bytes = await readFile(join(result.path, frame.name));
      expect(sha256(bytes)).toBe(frame.digest);
      expect(bytes.length).toBe(frame.byteLength);
      const png = PNG.sync.read(bytes);
      expect({ width: png.width, height: png.height }).toEqual(sequenceOutput);
      const expected = f.evaluated[index]!.source;
      expect(frame.geometry.source).toEqual(expected);
      // Independent overlay/inset projection of the same registered fiducial.
      const x = Math.floor((840 - expected.x) / expected.width * png.width);
      const y = Math.floor((470 - expected.y) / expected.height * png.height);
      const i = (y * png.width + x) * 4;
      expect([...png.data.subarray(i, i + 4)]).toEqual([0, 0, 255, 255]);
      expect([...png.data.subarray(0, 4)]).toEqual([255, 255, 255, 255]);
    }
    expect(sha256(await readFile(result.manifestPath))).toBe(result.manifestDigest);
    expect(f.budget.remaining).toBe(4 * 1024 ** 3 - result.usage.retainedBytes);
    expect(await readdir(f.root)).toEqual([result.manifest.key.slice(7)]);
    expect(existsSync(join(f.projectRoot, "Media", "Pinned PDF Crops"))).toBe(false);
    expect(result.usage.peakParserBytes).toBe(f.sandbox.usage.peakBytes);
  }, 30_000);

  it("uses locked exact frame samples, reauthorizes reuse and refuses a damaged frame", async () => {
    const f = await sequenceFixture({ width: 32, height: 18 });
    const result = await materializePinnedPdfSequence(f.options);
    expect(f.evaluateFrame).not.toHaveBeenCalled();
    const calls = f.sandbox.commands.length;
    const remaining = f.budget.remaining;
    const replay = await materializePinnedPdfSequence(f.options);
    expect(replay).toMatchObject({ reused: true, manifestDigest: result.manifestDigest, path: result.path });
    expect(f.sandbox.commands).toHaveLength(calls);
    expect(f.budget.remaining).toBe(remaining);
    f.read.mockRejectedValueOnce(new Error("revoked"));
    await expect(materializePinnedPdfSequence(f.options)).rejects.toMatchObject({ code: "pinned_pdf_unavailable" });
    await writeFile(join(result.path, result.manifest.frames[1]!.name), Buffer.from("damaged"));
    await expect(materializePinnedPdfSequence(f.options)).rejects.toMatchObject({ code: "sequence_corrupt" });
    expect(await readdir(f.root)).toEqual([result.manifest.key.slice(7)]);
  });

  it("refuses estimated and actual segment budgets, and restores the Build budget on failure", async () => {
    const f = await sequenceFixture({ width: 32, height: 18 });
    const initial = f.budget.remaining;
    await expect(materializePinnedPdfSequence({ ...f.options, estimatedEncodedBytes: 1000, maxSegmentBytes: 999 }))
      .rejects.toMatchObject({ code: "sequence_byte_budget" });
    expect(f.sandbox.commands).toHaveLength(0);
    await expect(materializePinnedPdfSequence({ ...f.options, maxSegmentBytes: 220 }))
      .rejects.toMatchObject({ code: "sequence_byte_budget" });
    expect(f.sandbox.commands.filter(c => c.tool === "pdftoppm" && c.args[0] !== "-v").length).toBeGreaterThan(1);
    expect(f.budget.remaining).toBe(initial);
    await f.empty();
    const budget = new PdfSequenceBuildBudget(0, 300);
    await expect(materializePinnedPdfSequence({ ...f.options, budget }))
      .rejects.toMatchObject({ code: "build_byte_budget" });
    expect(budget.remaining).toBe(300);
    await f.empty();
  });

  it("cleans only its staging directory on a cancelled second frame or final authority refusal", async () => {
    const f = await sequenceFixture({ width: 32, height: 18 });
    const initial = f.budget.remaining;
    const controller = new AbortController();
    let renders = 0;
    f.sandbox.onRender = () => { if (++renders === 2) controller.abort(); };
    await expect(materializePinnedPdfSequence({ ...f.options, signal: controller.signal }))
      .rejects.toMatchObject({ code: "cancelled" });
    expect(renders).toBe(2);
    expect(f.budget.remaining).toBe(initial);
    await f.empty();
    f.sandbox.onRender = undefined;
    let reads = 0;
    f.read.mockImplementation(async () => {
      if (++reads === 8) throw new Error("revoked before sequence publication");
      return { manifest: f.manifest, bytes: pdf };
    });
    await expect(materializePinnedPdfSequence(f.options)).rejects.toMatchObject({ code: "pinned_pdf_unavailable" });
    expect(reads).toBe(8);
    expect(f.budget.remaining).toBe(initial);
    await f.empty();
  });
});

async function setup(bytes = pdf) {
  const projectRoot = await mkdtemp(join(tmpdir(), "vera-pdf-crop-")); roots.push(projectRoot);
  const manifest = manifestFor(bytes);
  const pin = { projectId: PROJECT, captureId: CAPTURE, revisionId: REVISION, rasterArtifactId: RASTER,
    rasterDigest: manifest.raster.digest, manifestDigest: pdfPageManifestDigest(manifest), pdfArtifactId: PDF, pdfDigest: manifest.pdf.digest };
  const read = vi.fn(async () => ({ manifest, bytes }));
  const current = vi.fn(async () => undefined);
  const service = { getRevision: vi.fn(async () => ({ revision: { captureId: CAPTURE, status: "ready", artifact: { artifactId: RASTER, digest: pin.rasterDigest } } })),
    readPinnedPdfArtifact: read, validateAuthoringReference: current } as unknown as MaterializePdfCropOptions["service"];
  const sandbox = new FixtureSandbox();
  const options: MaterializePdfCropOptions = { ...small, projectRoot, service, saved: { pin, selectionReferenceDigest: sha256("original draft") },
    reference: { kind: "draft_occurrence", projectId: PROJECT, resourceId: CAPTURE, occurrenceId: REVISION, resourceVersionDigest: VERSION },
    principal: { principalKind: "user", principalId: PROJECT }, sandbox };
  const noPublication = async () => expect(await readdir(join(projectRoot, "Media", "Pinned PDF Crops")).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return [];
    throw error;
  })).toEqual([]);
  return { projectRoot, manifest, pin, read, current, sandbox, options, noPublication };
}

describe("ordinary PDF Spotlight delivery contract", () => {
  it.each([{ width: 1920, height: 1080 }, { width: 3840, height: 2160 }])(
    "binds static and extreme camera media and masks at $width x $height and retains prior media", async output => {
      const f = await setup();
      const clock = { in: q(5), out: q(127, 25), fps: q(25) };
      const compositor = { x: 0, y: 0, ...output };
      const wide = geometry(wideSource, compositor);
      const tightWidth = output.width === 1920 ? 160 : 240;
      const tightGeometry = geometry({ x: 800.125, y: 450.0625, width: tightWidth,
        height: tightWidth * 9 / 16 }, compositor);
      const build = (moving: boolean): OrdinaryPdfSpotlightPlan => ({
        plannerInput: { clock, output, authorizedSource: sequenceExtent, sampling: "nearest", boundaryFill: "black",
          intervals: [{ kind: "native", start: clock.in, end: clock.out, proof: "monotone-axis-aligned",
            knots: [{ at: clock.in, geometry: wide }, { at: clock.out, geometry: moving ? tightGeometry : wide }] }] },
        evaluateFrame: (_seconds, frame) => moving && frame === 1 ? tightGeometry : wide,
        mattes: [{ firstFrame: 0, endFrame: 2, pdfDigest: f.pin.pdfDigest, pageIndex: 1,
          words: [{ id: "confirmed-pdf-word", x: 208.75, y: 116.25, width: 2.5, height: 2.5 }] }],
      });
      const still = await prepareOrdinaryPdfSpotlight(f.options, build(false), new PdfSequenceBuildBudget());
      const segment = still.segments[0]!;
      expect(segment.kind).toBe("still");
      if (segment.kind !== "still") throw new Error("expected still");
      expect(segment.picture.verified).toMatchObject(output);
      // Output-sized like a moving frame: no later step needs a camera.
      expect(segment.cameraBaked).toBe(true);
      const stillMask = segment.mattes[0]!;
      expect(stillMask.receipt.picture.hash).toBe(segment.picture.verified.digest);
      const firstPng = await readFile(segment.picture.path);
      const firstMask = await readFile(stillMask.path);
      const moving = await prepareOrdinaryPdfSpotlight(f.options, build(true), new PdfSequenceBuildBudget());
      const motion = moving.segments[0]!;
      expect(motion.kind).toBe("sequence");
      if (motion.kind !== "sequence") throw new Error("expected sequence");
      expect(motion.cameraBaked).toBe(true);
      expect(motion.picture.manifest.frames).toHaveLength(2);
      expect(motion.mattes).toHaveLength(2);
      for (const [index, frame] of motion.picture.manifest.frames.entries()) {
        const mask = motion.mattes[index]!;
        expect(mask).toMatchObject({ ...output, firstFrame: index, endFrame: index + 1,
          receipt: { picture: { hash: frame.digest }, mapping: { kind: "sequence", ...frame.geometry } } });
        const png = PNG.sync.read(await readFile(mask.path));
        const geometry = frame.geometry;
        const x = Math.floor((840 - geometry.source.x) * output.width / geometry.source.width);
        const y = Math.floor((470 - geometry.source.y) * output.height / geometry.source.height);
        expect(png.data[(y * png.width + x) * 4 + 3]).toBe(0);
        expect(png.data[3]).toBe(191);
      }
      expect(motion.mattes[0]!.digest).not.toBe(motion.mattes[1]!.digest);
      expect(await readFile(segment.picture.path)).toEqual(firstPng);
      expect(await readFile(stillMask.path)).toEqual(firstMask);
      const replay = await prepareOrdinaryPdfSpotlight(f.options, build(false), new PdfSequenceBuildBudget());
      expect(replay.segments[0]).toMatchObject({ kind: "still", picture: { path: segment.picture.path, reused: true },
        mattes: [{ path: stillMask.path, digest: stillMask.digest }] });
    }, 30_000);
});

describe("ordinary PDF Spotlight camera runs", () => {
  it("draws one picture while the camera rests, one per moving frame, and splits a move at the sequence cap", async () => {
    const f = await setup();
    const output = { width: 32, height: 18 }, compositor = { x: 0, y: 0, ...output };
    const clock = { in: q(1001, 3000), out: q(1001 * 1360, 24000), fps: q(24000, 1001) }; // 1352 frames
    const camera = (x: number) => geometry({ x, y: 0, width: 1600, height: 900 }, compositor);
    // Rest 30, move 640 with a 5-frame pause, rest 682.
    const x = (frame: number) => frame < 30 ? 0 : frame < 670 ? (frame >= 100 && frame < 105 ? 10 : (frame - 29) / 10) : 320;
    const native = { kind: "native", start: clock.in, end: clock.out, proof: "monotone-axis-aligned",
      knots: [{ at: clock.in, geometry: camera(0) }, { at: clock.out, geometry: camera(320) }] } as const;
    const prepare = (interval: OrdinaryPdfSpotlightPlan["plannerInput"]["intervals"][number]) => prepareOrdinaryPdfSpotlight(f.options, {
      plannerInput: { clock, output, authorizedSource: sequenceExtent, sampling: "nearest", boundaryFill: "black", intervals: [interval] },
      evaluateFrame: (_seconds, frame) => camera(x(frame)),
      mattes: [10, 700].map((firstFrame, index) => ({ firstFrame, endFrame: firstFrame + 5, pdfDigest: f.pin.pdfDigest, pageIndex: 1,
        words: [{ id: `word-${index}`, x: 208.75, y: 116.25, width: 40, height: 40 }] })),
    }, new PdfSequenceBuildBudget());
    const delivery = await prepare(native);
    expect(delivery.cameraFrames).toHaveLength(1352);
    expect(delivery.clock.out).toEqual(q(17_017, 300)); // Every frozen rational is in lowest terms.
    expect(delivery.segments.map(s => [s.kind, s.firstFrame, s.endFrame])).toEqual([
      ["still", 0, 30], ["sequence", 30, 630], ["sequence", 630, 670], ["still", 670, 1352]]);
    const renders = f.sandbox.commands.filter(c => c.tool === "pdftoppm" && c.args[0] !== "-v");
    expect(renders).toHaveLength(642);
    expect(delivery.segments.map(s => s.kind === "fill" ? [] : s.mattes.map(m => [m.firstFrame, m.endFrame])))
      .toEqual([[[10, 15]], [], [], [[700, 705]]]);
    // The host may supply every camera frame itself. The same shot gives the same files.
    const exact = await prepare({ kind: "frames", start: clock.in, end: clock.out,
      frames: Array.from({ length: 1352 }, (_, frame) => ({ frame, geometry: camera(x(frame)) })) });
    expect(exact.segments.map(s => s.kind === "fill" ? null : s.picture.path)).toEqual(
      delivery.segments.map(s => s.kind === "fill" ? null : s.picture.path));
    expect(f.sandbox.commands.filter(c => c.tool === "pdftoppm" && c.args[0] !== "-v")).toHaveLength(642);
  }, 60_000);
});

describe("bounded PDF crop Build entry point", () => {
  it("normalizes only density-cap roundoff and still refuses genuine excess", async () => {
    const f = await setup();
    const x = 26878 / 48;
    const raster = { width: 3842, height: 2162 };
    const crop = { x, y: 150, width: 640 - x, height: raster.height / 48 };
    expect(planPdfCrop(f.manifest, { crop, raster })).toMatchObject({ dpi: 4608, pixelX: 26878, pixelY: 7200 });
    const density = 48.000001;
    expect(() => planPdfCrop(f.manifest, { raster, crop: { ...crop, width: raster.width / density,
      height: raster.height / density } })).toThrow(expect.objectContaining({ code: "unsupported_crop_density_or_aspect" }));
  });

  it("uses the pinned logical mapping at output density for 160-unit and wide crops", async () => {
    const f = await setup();
    expect(planPdfCrop(f.manifest, tight)).toMatchObject({ dpi: 2304, pixelX: 384, pixelY: 960, effectiveCrop: tight.crop });
    const one = await materializePinnedPdfCrop({ ...f.options, ...tight });
    const two = await materializePinnedPdfCrop({ ...f.options, ...wide });
    expect(one.verified).toMatchObject({ width: 1920, height: 1080, alpha: "opaque" });
    expect(two.verified).toMatchObject({ width: 1920, height: 1080 });
    expect(one.key).not.toBe(two.key);
    expect(f.sandbox.commands.filter(c => c.tool === "pdftoppm" && c.args[0] !== "-v").map(c => c.args)).toEqual([
      ["-r", "2304", "-x", "384", "-y", "960", "-W", "1920", "-H", "1080", "-singlefile", "-png", "-"],
      ["-r", "288", "-x", "0", "-y", "240", "-W", "1920", "-H", "1080", "-singlefile", "-png", "-"],
    ]);
  });

  it("accepts a crop that touches the page's right and bottom edges, moved by less than a pixel", async () => {
    const f = await setup();
    const edge = { crop: { x: 290, y: 1440 - 196.875, width: 350, height: 196.875 }, raster: { width: 1920, height: 1080 } };
    const plan = planPdfCrop(f.manifest, edge), density = 1920 / 350;
    expect(plan).toMatchObject({ pixelX: 1590, pixelY: 6819, crop: edge.crop });
    expect(Math.abs(plan.effectiveCrop.x - edge.crop.x) * density).toBeLessThan(1);
    expect(Math.abs(plan.effectiveCrop.y - edge.crop.y) * density).toBeLessThan(1);
    expect(plan.effectiveCrop.x + plan.effectiveCrop.width).toBeLessThanOrEqual(640);
    expect(plan.effectiveCrop.y + plan.effectiveCrop.height).toBeLessThanOrEqual(1440);
    const still = await materializePinnedPdfCrop({ ...f.options, ...edge });
    expect(still.verified).toMatchObject({ width: 1920, height: 1080 });
    for (const crop of [{ ...edge.crop, x: 290.01 }, { ...edge.crop, y: edge.crop.y + 0.01 }])
      expect(() => planPdfCrop(f.manifest, { ...edge, crop })).toThrow(expect.objectContaining({ code: "invalid_crop" }));
  });

  it("reauthorizes on cache hit, refuses revocation and corruption, and keys renderer identity", async () => {
    const f = await setup();
    const first = await materializePinnedPdfCrop(f.options);
    const reopened = await materializePinnedPdfCrop(f.options);
    expect(reopened).toMatchObject({ reused: true, key: first.key, path: first.path, usage: null });
    expect(reopened.verified.digest).toBe(first.verified.digest);
    expect(f.read).toHaveBeenCalledTimes(3);
    expect(f.current).toHaveBeenCalledTimes(3);
    expect(f.sandbox.commands).toHaveLength(4);
    f.read.mockRejectedValueOnce(new Error("revoked"));
    await expect(materializePinnedPdfCrop(f.options)).rejects.toMatchObject({ code: "pinned_pdf_unavailable" });
    expect(f.sandbox.commands).toHaveLength(4);
    const next = new FixtureSandbox(); next.runtimeDigest = sha256("new runtime");
    const different = await materializePinnedPdfCrop({ ...f.options, sandbox: next });
    expect(different.key).not.toBe(first.key);
    await writeFile(first.path, Buffer.from("damaged"));
    await expect(materializePinnedPdfCrop(f.options)).rejects.toMatchObject({ code: "crop_cache_corrupt" });
    expect((await readFile(first.path)).toString()).toBe("damaged");
  });

  it("compare-publishes duplicate deterministic requests without staging debris", async () => {
    const f = await setup();
    const [one, two] = await Promise.all([materializePinnedPdfCrop(f.options),
      materializePinnedPdfCrop({ ...f.options, sandbox: new FixtureSandbox() })]);
    expect(one.path).toBe(two.path);
    expect(one.verified.digest).toBe(two.verified.digest);
    expect(await readdir(join(f.projectRoot, "Media", "Pinned PDF Crops"))).toEqual([one.key.slice(7)]);
  });

  it("refuses absent renderer, mismatched bytes, invalid geometry and excessive density before parsing", async () => {
    const f = await setup();
    const { sandbox: omitted, ...noSandbox } = f.options; void omitted;
    await expect(materializePinnedPdfCrop(noSandbox)).rejects.toMatchObject({ code: "renderer_unavailable" });
    f.read.mockResolvedValueOnce({ manifest: f.manifest, bytes: Buffer.from("%PDF-mismatch") });
    await expect(materializePinnedPdfCrop(f.options)).rejects.toMatchObject({ code: "pinned_pdf_unavailable" });
    for (const crop of [{ ...small.crop, x: -1 }, { ...small.crop, width: 641 }, { ...small.crop, x: NaN }])
      await expect(materializePinnedPdfCrop({ ...f.options, crop })).rejects.toMatchObject({ code: "invalid_crop" });
    await expect(materializePinnedPdfCrop({ ...f.options, ...tight, raster: { width: 8192, height: 8192 } })).rejects.toMatchObject({ code: "resource_limit" });
    await expect(materializePinnedPdfCrop({ ...f.options, ...tight, crop: { x: 0, y: 0, width: 1, height: 0.5625 } })).rejects.toMatchObject({ code: "unsupported_crop_density_or_aspect" });
    expect(f.sandbox.commands).toHaveLength(0);
    await f.noPublication();
  });

  it.each(["/UserUnit 2", "/#55serUnit 2", "/ObjStm"])("refuses unsupported PDF feature %s before parsing", async feature => {
    const f = await setup(Buffer.concat([pdf, Buffer.from(feature)]));
    await expect(materializePinnedPdfCrop(f.options)).rejects.toMatchObject({ code: "unsupported_pdf" });
    expect(f.sandbox.commands).toHaveLength(0);
    await f.noPublication();
  });

  it.each([goodInfo.replace("Pages:           1", "Pages:           2"), goodInfo.replace("Page rot:        0", "Page rot:        90"),
    goodInfo.replace("Encrypted:       no", "Encrypted:       yes"), goodInfo.replace("CropBox: 0.00", "CropBox: 1.00")])("refuses independently inspected unsupported page structure", async info => {
    const f = await setup(); f.sandbox.info = info;
    await expect(materializePinnedPdfCrop(f.options)).rejects.toMatchObject({ code: "unsupported_pdf_geometry" });
    expect(f.sandbox.commands).toHaveLength(3);
    await f.noPublication();
  });

  it("refuses changed binary version and invalid rendered bytes", async () => {
    const f = await setup(); f.sandbox.version = "26.04.0";
    await expect(materializePinnedPdfCrop(f.options)).rejects.toMatchObject({ code: "renderer_version_mismatch" });
    f.sandbox.version = "26.05.0"; f.sandbox.renderBytes = Buffer.from("not a PNG");
    await expect(materializePinnedPdfCrop(f.options)).rejects.toMatchObject({ code: "invalid_rendered_png" });
    await f.noPublication();
  });

  it.each([{ wallMs: PDF_CROP_LIMITS.wallMs + 1 }, { cpuMs: PDF_CROP_LIMITS.cpuMs + 1 },
    { peakBytes: PDF_CROP_LIMITS.peakBytes + 1 }, { peakBytes: NaN }])("refuses out-of-envelope tree accounting", async override => {
    const f = await setup(); f.sandbox.usage = { ...f.sandbox.usage, ...override };
    await expect(materializePinnedPdfCrop(f.options)).rejects.toMatchObject({ code: "resource_limit" });
    await f.noPublication();
  });

  it("refuses timeout, unavailable isolation, cancellation and revocation during rendering", async () => {
    const f = await setup();
    for (const code of ["timeout", "sandbox_unavailable", "sandbox_cleanup_failed"]) {
      f.sandbox.failure = new PdfCropRefusal(code);
      await expect(materializePinnedPdfCrop(f.options)).rejects.toMatchObject({ code });
    }
    f.sandbox.failure = undefined;
    const abort = new AbortController(); f.sandbox.onRender = () => abort.abort();
    await expect(materializePinnedPdfCrop({ ...f.options, signal: abort.signal })).rejects.toMatchObject({ code: "cancelled" });
    f.sandbox.onRender = () => { f.read.mockRejectedValueOnce(new Error("revoked during crop")); };
    await expect(materializePinnedPdfCrop(f.options)).rejects.toMatchObject({ code: "pinned_pdf_unavailable" });
    await f.noPublication();
  });

  it("never treats an unconfigured Linux sandbox as a host parser fallback", async () => {
    expect(() => new LinuxPdfCropSandbox({ runtimeRoot: "/", runtimeDigest: sha256("runtime"),
      bubblewrapPath: "/usr/bin/bwrap", delegatedCgroup: "/sys/fs/cgroup/vera" })).toThrow(PdfCropRefusal);
    const unavailable = new LinuxPdfCropSandbox({ runtimeRoot: "/nonexistent-vera-runtime", runtimeDigest: sha256("runtime"),
      bubblewrapPath: "/nonexistent-vera-bwrap", delegatedCgroup: "/sys/fs/cgroup/nonexistent-vera-lane" });
    const operation = vi.fn(async () => "must not execute");
    await expect(unavailable.run(operation)).rejects.toMatchObject({ code: "sandbox_unavailable" });
    expect(operation).not.toHaveBeenCalled();
  });
});

/** Ten uses of the form below, nine deep: 10^9 fills and little memory. */
const slowPdf = () => fixturePdf("/X0 Do\n", Array.from({ length: 10 }, (_, i) =>
  i === 9 ? "/G gs 0 0 1 rg 0 0 480 1080 re f" : `/X${i + 1} Do\n`.repeat(10)));
/** Each open transparency group holds its own full-size bitmap. */
const largePdf = () => fixturePdf("/X0 Do\n", Array.from({ length: 90 }, (_, i) =>
  `/G gs 0 0 1 rg 0 0 480 1080 re f${i === 89 ? "" : `\n/X${i + 1} Do`}`));

// Explicit deployment qualification only: the ordinary suite does not install
// Poppler or provision cgroups, and must not count these skips as acceptance.
describe.skipIf(!QUALIFY)("the qualified Linux renderer", () => {
  it.each([{ width: 1920, height: 1080 }, { width: 3840, height: 2160 }])(
    "draws words where the ordinary Spotlight masks open, still and moving, at $width x $height", async output => {
      // Fractional points, top-left as VERA selects them; PDF content is bottom-up.
      const word = { id: "word", x: 208.63, y: 118.37, width: 6.21, height: 2.7 };
      const bytes = fixturePdf(`1 1 1 rg 0 0 480 1080 re f\n0 0 0 rg ${word.x} ${1080 - word.y - word.height} ${word.width} ${word.height} re f\n`);
      const f = await setup(bytes), sandbox = linuxSandbox();
      expect(await sandboxPdfInspector(sandbox)(bytes, 1)).toMatchObject({ pageCount: 1, encrypted: false, rotation: 0,
        mediaBox: { x: 0, y: 0, width: 480, height: 1080 }, cropBox: { x: 0, y: 0, width: 480, height: 1080 } });
      const compositor = { x: 0, y: 0, ...output }, tightWidth = output.width === 1920 ? 160 : 240;
      const shots = [wideSource, { x: 780.375, y: 430.0625, width: 320, height: 180 },
        // The left edge cuts the word between two page pixels.
        { x: 838.29, y: 440.0625, width: tightWidth, height: tightWidth * 9 / 16 }].map(source => geometry(source, compositor));
      const at = (frame: number) => q(frame, 25), clock = { in: at(0), out: at(3), fps: q(25) };
      for (const moving of [false, true]) {
        const delivery = await prepareOrdinaryPdfSpotlight({ ...f.options, sandbox }, {
          plannerInput: { clock, output, authorizedSource: sequenceExtent, sampling: "nearest", boundaryFill: "black",
            intervals: moving ? [{ kind: "frames", start: at(0), end: at(3), frames: shots.map((sample, frame) => ({ frame, geometry: sample })) }] :
              shots.map((sample, frame) => ({ kind: "native", proof: "monotone-axis-aligned", start: at(frame), end: at(frame + 1),
                knots: [{ at: at(frame), geometry: sample }, { at: at(frame + 1), geometry: sample }] })) },
          evaluateFrame: (_seconds, frame) => shots[frame]!,
          mattes: [{ firstFrame: 0, endFrame: 3, pdfDigest: f.pin.pdfDigest, pageIndex: 1, words: [word] }],
        }, new PdfSequenceBuildBudget());
        const pairs = delivery.segments.flatMap(segment => segment.kind === "fill" ? [] : segment.mattes.map((matte, index) =>
          [segment.kind === "still" ? segment.picture.path : join(segment.picture.path, segment.picture.manifest.frames[index]!.name), matte.path] as const));
        expect(pairs).toHaveLength(3);
        for (const [index, [picturePath, mattePath]] of pairs.entries()) {
          const picture = PNG.sync.read(await readFile(picturePath)), matte = PNG.sync.read(await readFile(mattePath));
          expect({ width: matte.width, height: matte.height }).toEqual({ width: picture.width, height: picture.height });
          const ink = bounds(picture, i => picture.data[i]! < 128), opening = bounds(matte, i => matte.data[i + 3] === 0);
          await record({ registration: moving ? "moving" : "still", output: output.width, shot: index, ink, opening });
          opening.forEach((edge, side) => expect(Math.abs(edge - ink[side]!)).toBeLessThanOrEqual(1));
        }
      }
    }, 120_000);

  it("renders actual Poppler tight/wide crops and replays in fresh sandboxes", async () => {
    const f = await setup(), reopened = await setup();
    for (const request of [tight, wide]) {
      const first = await materializePinnedPdfCrop({ ...f.options, ...request, sandbox: linuxSandbox() });
      const replay = await materializePinnedPdfCrop({ ...reopened.options, ...request, sandbox: linuxSandbox() });
      expect((await readFile(first.path)).equals(await readFile(replay.path))).toBe(true);
      expect(first.reused).toBe(false); expect(replay.reused).toBe(false);
      const png = PNG.sync.read(await readFile(first.path));
      const pixel = (x: number, y: number) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4)];
      if (request === wide) {
        expect(pixel(500, 500)).toEqual([255, 255, 255, 255]);
        expect(pixel(500, 600)).toEqual([0, 0, 255, 255]);
      } else expect(png.data.some((value, i) => i % 4 !== 3 && value < 64)).toBe(true);
      const cached = await materializePinnedPdfCrop({ ...f.options, ...request, sandbox: linuxSandbox() });
      expect(cached).toMatchObject({ reused: true, usage: null, verified: { digest: first.verified.digest } });
      await record({ replay: "synthetic", crop: request.crop, digest: first.verified.digest });
      await record({ usage: "synthetic", crop: request.crop, first: first.usage, replay: replay.usage });
    }
  }, 60_000);

  const blank = "1 1 1 rg 0 0 480 1080 re f\n";
  it.each<{ name: string; bytes: () => Buffer; code: string; abortAfter?: number }>([
    { name: "a malformed file", bytes: () => Buffer.from("%PDF-1.7\ninvalid"), code: "renderer_failed" },
    { name: "a rotated page", bytes: () => fixturePdf(blank, [], "/MediaBox [0 0 480 1080] /Rotate 90"), code: "unsupported_pdf_geometry" },
    { name: "a page of another size", bytes: () => fixturePdf(blank, [], "/MediaBox [0 0 612 792]"), code: "unsupported_pdf_geometry" },
    { name: "a smaller crop box", bytes: () => fixturePdf(blank, [], "/MediaBox [0 0 480 1080] /CropBox [0 0 480 1000]"), code: "unsupported_pdf_geometry" },
    { name: "a page that never finishes", bytes: slowPdf, code: "timeout" },
    { name: "a page that needs too much memory", bytes: largePdf, code: "resource_limit" },
    { name: "a cancelled render", bytes: slowPdf, code: "cancelled", abortAfter: 2_000 },
  ])("refuses $name, publishes nothing and leaves nothing running", async ({ name, bytes, code, abortAfter }) => {
    const f = await setup(bytes());
    const sandbox = linuxSandbox();
    const abort = new AbortController();
    let running: string[] = [];
    const timer = abortAfter === undefined ? undefined : setTimeout(() => { running = laneProcesses(); abort.abort(); }, abortAfter);
    const start = performance.now();
    try {
      await expect(materializePinnedPdfCrop({ ...f.options, ...wide, sandbox, signal: abort.signal })).rejects.toMatchObject({ code });
    } finally { clearTimeout(timer); }
    const refusedMs = Math.round(performance.now() - start);
    if (abortAfter !== undefined) expect(running.length).toBeGreaterThan(1);
    for (const pid of running) expect(existsSync(`/proc/${pid}`)).toBe(false);
    expect(laneExists()).toBe(false);
    await f.noPublication();
    // The same worker is ready for the next crop.
    const next = await setup();
    await expect(materializePinnedPdfCrop({ ...next.options, sandbox })).resolves.toMatchObject({ reused: false });
    await record({ refusal: name, code, refusedMs });
  }, 60_000);

  it("runs one crop at a time and bounds renderer output", async () => {
    const f = await setup(slowPdf());
    const abort = new AbortController();
    const slow = materializePinnedPdfCrop({ ...f.options, ...wide, sandbox: linuxSandbox(), signal: abort.signal });
    const settled = expect(slow).rejects.toMatchObject({ code: "cancelled" });
    await vi.waitFor(() => { expect(laneProcesses().length).toBeGreaterThan(1); }, { timeout: 5_000 });
    const other = await setup();
    await expect(materializePinnedPdfCrop({ ...other.options, sandbox: linuxSandbox() })).rejects.toMatchObject({ code: "renderer_busy" });
    abort.abort();
    await settled;
    await expect(linuxSandbox().run(session => session.execute({ tool: "pdftoppm", input: pdf, outputLimit: 1000,
      args: ["-r", "288", "-singlefile", "-png", "-"] }))).rejects.toMatchObject({ code: "resource_limit" });
    expect(laneExists()).toBe(false);
  }, 60_000);

  it("leaves no process behind across repeated short runs", async () => {
    const sandbox = linuxSandbox();
    for (let run = 0; run < 25; run++)
      await sandbox.run(async session => {
        for (let call = 0; call < 4; call++) await session.execute({ tool: "pdfinfo", args: ["-box", "-"], input: pdf, outputLimit: 8192 });
      });
    expect(laneExists()).toBe(false);
  }, 120_000);

  // The probe tree has a shell where Poppler would be, to show what a
  // compromised parser could reach and whether its children survive it.
  const probe = (script: string, sandbox: LinuxPdfCropSandbox, signal?: AbortSignal) => sandbox.run(session => session.execute({
    tool: "pdfinfo", args: ["sh", "-c", script], input: Buffer.alloc(0), outputLimit: 65_536 }), signal);
  const probeSandbox = () => linuxSandbox({ runtimeRoot: process.env.VERA_PDF_CROP_PROBE_ROOT! });

  it("gives a compromised parser no host files, network, environment or privileges", async () => {
    const { result } = await probe(`
      echo "root: $(ls / | tr '\n' ' ')"; echo "env: $(env | sort | tr '\n' ' ')"
      echo "interfaces: $(tail -n +3 /proc/net/dev | cut -d: -f1 | tr -d ' ' | tr '\n' ' ')"
      grep -E '^(CapEff|CapBnd|NoNewPrivs):' /proc/self/status | tr '\t' ' '
      echo "processes: $(ls /proc | grep -c '^[0-9]')"
      touch /usr/written 2>/dev/null && echo "root is writable"
      unshare -U true 2>/dev/null && echo "nested namespace allowed"
      ls /sys /home /etc 2>/dev/null; true`, probeSandbox());
    const seen = result.stdout.toString("utf8");
    await record({ isolation: seen.split("\n") });
    expect(seen).toContain("root: dev proc tmp usr \n");
// The shell adds its own defaults; nothing else may appear.
    const names = /^env: (.*)$/mu.exec(seen)?.[1]?.trim().split(" ").map(entry => entry.split("=")[0]);
    expect(names).toEqual(["HOME", "LANG", "PATH", "PWD", "SHLVL"]);
    expect(seen).toMatch(/^interfaces: lo $/mu);
    expect(seen).toMatch(/^CapEff: 0+$/mu);
    expect(seen).toMatch(/^CapBnd: 0+$/mu);
    expect(seen).toMatch(/^NoNewPrivs: 1$/mu);
    expect(Number(/^processes: (\d+)$/mu.exec(seen)?.[1])).toBeLessThan(10);
    expect(seen).not.toMatch(/writable|allowed/u);
  }, 30_000);

  it.each([{ name: "exits", wait: "true", code: null }, { name: "is cancelled", wait: "sleep 86311", code: "cancelled" }])(
    "ends detached children that ignore signals when the parser $name", async ({ wait, code }) => {
      const abort = new AbortController();
      const sandbox = probeSandbox();
      const started = probe(`for i in 1 2 3; do setsid sh -c 'trap "" HUP INT TERM; sleep 86311; sleep 86311' >/dev/null 2>&1 </dev/null & done; sleep 0.3; ${wait}`,
        sandbox, abort.signal);
      const settled = code ? expect(started).rejects.toMatchObject({ code }) : expect(started).resolves.toBeDefined();
      let running: string[] = [];
      // timeout, bubblewrap's two processes, the shell and three children.
      await vi.waitFor(() => { running = laneProcesses(); expect(running.length).toBeGreaterThan(6); }, { timeout: 5_000, interval: 10 });
      if (code) abort.abort();
      await settled;
      for (const pid of running) expect(existsSync(`/proc/${pid}`)).toBe(false);
      expect(laneExists()).toBe(false);
    }, 30_000);

  it("holds a parser that forks without end inside its process limit", async () => {
    await expect(probe("f() { f | f & }; f; sleep 1; false", probeSandbox())).rejects.toBeInstanceOf(PdfCropRefusal);
    expect(laneExists()).toBe(false);
  }, 30_000);
});
