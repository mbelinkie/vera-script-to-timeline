import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readdir, rename, rm, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { PNG } from "pngjs";
import {
  PDF_RASTER_LIMITS, planPdfSpotlightRaster, rasterFrameSourceSeconds,
  type EvaluatedRasterGeometry, type RasterPlannerInput, type RasterRect, type RasterSize,
} from "@vera/contracts/pdf-spotlight-raster-planner";
import { canonicalJson, sha256, type JsonValue } from "./crypto.js";
import { PDF_CROP_LIMITS, PdfCropRefusal, type PdfCropSandbox } from "./pdf-crop-sandbox.js";
import { PDF_CROP_PROFILE, PDF_CROP_RENDERER_VERSION, planPdfCrop, renderPinnedPdfCrop, wholePageGrid,
  type PdfCropAuthority, type PdfCropRequest } from "./pdf-crop-worker.js";
import { SAVED_PAGE_DECODER, SAVED_PAGE_PROFILE, type SavedPageCrop } from "./saved-page-picture.js";
import { SAVED_PAGE_LIMITS } from "@vera/contracts/saved-page";
import { inspectSpotlightSource, isSavedPageAuthority, openSavedPagePicture, snapshotSpotlightAuthority, spotlightPin,
  type SpotlightAuthority, type SpotlightManifest, type SpotlightPin } from "./saved-page-spotlight.js";
import { verifyPng } from "./raster.js";

const PROFILE = "pdf-spotlight-output-sequence/v1";
const BUILD_BYTES = 4 * 1024 ** 3;
const WALL_MS = 300_000;
const MANIFEST_BYTES = 1024 * 1024;
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const activeLanes = new WeakSet<PdfCropSandbox | PdfSequenceBuildBudget>();

export class PdfSequenceRefusal extends Error {
  override readonly name = "PdfSequenceRefusal";
  constructor(readonly code: string, message: string) { super(message); }
}

function requireSequence(ok: boolean, code: string, message: string): asserts ok {
  if (!ok) throw new PdfSequenceRefusal(code, message);
}

/** Shared by all sequence segments of one Build, including bytes already
 * staged/retained by other derived media producers. Never reset per shot. */
export class PdfSequenceBuildBudget {
  private used: number;
  constructor(alreadyDerivedBytes = 0, private readonly limit = BUILD_BYTES) {
    requireSequence(Number.isSafeInteger(limit) && limit > 0 && limit <= BUILD_BYTES &&
      Number.isSafeInteger(alreadyDerivedBytes) && alreadyDerivedBytes >= 0 && alreadyDerivedBytes <= limit,
    "invalid_budget", "Invalid PDF sequence Build budget.");
    this.used = alreadyDerivedBytes;
  }
  get remaining(): number { return this.limit - this.used; }
  reserve(bytes: number): void {
    requireSequence(Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= this.remaining,
      "build_byte_budget", "PDF sequences exceed the remaining derived-media Build budget; shorten the move.");
    this.used += bytes;
  }
  release(bytes: number): void {
    requireSequence(Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= this.used,
      "invalid_budget", "Invalid PDF sequence budget release.");
    this.used -= bytes;
  }
}

interface PdfSequencePlanOptions {
  readonly plannerInput: RasterPlannerInput;
  readonly firstFrame: number;
  /** Same trusted evaluator used by the overlay/inset, never interpolation of
   * planner extrema. Exact frame intervals use their already evaluated samples. */
  readonly evaluateFrame: (sourceSeconds: number, frame: number) => EvaluatedRasterGeometry;
  readonly budget: PdfSequenceBuildBudget;
  /** A qualified host may reduce caps, never raise them. */
  readonly maxSegmentBytes?: number;
  readonly maxWallMs?: number;
  /** Optional host encoding estimate; actual bytes are always enforced. */
  readonly estimatedEncodedBytes?: number;
}

export type MaterializePdfSequenceOptions = PdfCropAuthority & PdfSequencePlanOptions;
export type AnyMaterializePdfSequenceOptions = SpotlightAuthority & PdfSequencePlanOptions;
type QualifiedManifest = SpotlightManifest;
type FrameRequest = PdfCropRequest | SavedPageCrop;
type FrameSample = Readonly<{ frame: number; sourceSeconds: number; geometry: EvaluatedRasterGeometry }>;
type FrameReceipt = FrameSample & Readonly<{
  name: string; digest: string; byteLength: number; width: number; height: number;
}>;
type SequenceIdentity = Readonly<{
  profile: typeof PROFILE; renderer: string; rendererVersion: string; runtime: string;
  pin: SpotlightPin; page: number;
  clock: RasterPlannerInput["clock"]; output: RasterSize;
  authorizedSource: RasterRect; sampling: RasterPlannerInput["sampling"];
  boundaryFill: RasterPlannerInput["boundaryFill"]; firstFrame: number; frameCount: number;
  motionDigest: string;
}>;
export type PdfSequenceManifest = Readonly<{
  key: string; identity: SequenceIdentity; frames: readonly FrameReceipt[]; encodedBytes: number;
}>;
export interface MaterializedPdfSequence {
  readonly path: string;
  readonly manifestPath: string;
  readonly manifest: PdfSequenceManifest;
  readonly manifestDigest: string;
  readonly reused: boolean;
  readonly usage: Readonly<{ elapsedMs: number; peakParserBytes: number; observedWorkerRssBytes: number; retainedBytes: number }>;
}

const json = (value: unknown): string => canonicalJson(value as JsonValue);
const frameName = (index: number): string => `frame-${String(index + 1).padStart(6, "0")}.png`;
const validRect = (r: RasterRect): boolean => [r.x, r.y, r.width, r.height, r.x + r.width, r.y + r.height]
  .every(Number.isFinite) && r.width > 0 && r.height > 0 && r.x + r.width > r.x && r.y + r.height > r.y;
const contains = (r: RasterRect, x: number, y: number): boolean =>
  x >= r.x && y >= r.y && x < r.x + r.width && y < r.y + r.height;

function lockedSamples(options: AnyMaterializePdfSequenceOptions): { identityInput: Omit<SequenceIdentity,
  "profile" | "renderer" | "rendererVersion" | "runtime" | "pin" | "page">; samples: FrameSample[] } {
  const input = structuredClone(options.plannerInput);
  const planned = planPdfSpotlightRaster(input);
  requireSequence(planned.ok, "planner_refused", planned.ok ? "" : planned.reason);
  const segment = planned.plan.intervals.find(s => s.firstFrame === options.firstFrame);
  requireSequence(segment?.kind === "sequence", "not_sequence", "The locked interval is not a bounded PDF sequence.");
  const count = segment.endFrame - segment.firstFrame;
  const exact = input.intervals.find(i => i.kind === "frames" && i.frames[0]?.frame === segment.firstFrame);
  const samples: FrameSample[] = [];
  for (let frame = segment.firstFrame; frame < segment.endFrame; frame++) {
    const sourceSeconds = rasterFrameSourceSeconds(input.clock, frame);
    const geometry = structuredClone(exact?.kind === "frames" ?
      exact.frames[frame - segment.firstFrame]!.geometry : options.evaluateFrame(sourceSeconds, frame));
    requireSequence([geometry.source, geometry.compositor, geometry.footprint].every(validRect),
      "invalid_geometry", "Invalid evaluated PDF sequence geometry.");
    const { source, compositor } = geometry;
    requireSequence([compositor.width / source.width, compositor.height / source.height]
      .every(v => Number.isFinite(v) && v > 0), "invalid_geometry", "Invalid evaluated PDF sequence scale.");
    samples.push({ frame, sourceSeconds, geometry });
  }
  return { samples, identityInput: { clock: input.clock, output: segment.output,
    authorizedSource: input.authorizedSource, sampling: input.sampling, boundaryFill: input.boundaryFill,
    firstFrame: segment.firstFrame, frameCount: count, motionDigest: sha256(json(samples)) } };
}

/** The qualified local HTML renderer uses logical CSS coordinates; the planner
 * and overlay/inset use the registered raster coordinates. Use a common integer
 * logical-pixel grid (round density UP, profile v1) and reproject its actual
 * effective crop, not a rounded camera. Unsupported partial source extents
 * are refused rather than sampling beyond the qualified full-page pin. */
function frameCrop(sample: FrameSample, identity: SequenceIdentity, manifest: QualifiedManifest): FrameRequest | null {
  const { source, compositor, footprint } = sample.geometry;
  const { output, authorizedSource } = identity;
  const map = manifest.pdf.logicalToRaster;
  const sx = compositor.width / source.width, sy = compositor.height / source.height;
  const left = Math.max(0, footprint.x), top = Math.max(0, footprint.y);
  const right = Math.min(output.width, footprint.x + footprint.width);
  const bottom = Math.min(output.height, footprint.y + footprint.height);
  if (right <= left || bottom <= top) return null;
  const x0 = Math.max(authorizedSource.x, source.x + (left - compositor.x) / sx);
  const y0 = Math.max(authorizedSource.y, source.y + (top - compositor.y) / sy);
  const x1 = Math.min(authorizedSource.x + authorizedSource.width, source.x + (right - compositor.x) / sx);
  const y1 = Math.min(authorizedSource.y + authorizedSource.height, source.y + (bottom - compositor.y) / sy);
  if (x1 <= x0 || y1 <= y0) return null;
  const pad = identity.sampling === "bilinear" ? 1 : 0;
  if ("savedPage" in manifest) {
    // Its pixels exist already. A wide shot averages whole groups of them, so
    // small text doesn't sparkle; a close one takes them as they are.
    const crop = (step: number) => {
      const cells = (from: number, to: number, size: number) => {
        const first = Math.max(0, Math.floor(from / step) - pad);
        return { at: first * step, count: Math.min(Math.ceil(size / step), Math.ceil(to / step) + pad) - first };
      };
      const across = cells(x0, x1, manifest.raster.width), down = cells(y0, y1, manifest.raster.height);
      return { x: across.at, y: down.at, width: across.count, height: down.count, step };
    };
    // A 4K shot at just under half size can need more pixels than one picture
    // may hold. Average the next larger group rather than refuse it.
    let request = crop(Math.max(1, Math.floor(Math.min(1 / sx, 1 / sy) + 1e-9)));
    while (request.width * request.height > SAVED_PAGE_LIMITS.stripPixels) request = crop(request.step + 1);
    return request;
  }
  const needed = Math.ceil(Math.max(sx * map.scaleX, sy * map.scaleY));
  requireSequence(Number.isSafeInteger(needed) && needed > 0 && needed <= 48,
    "crop_density", "PDF sequence crop density exceeds the qualified renderer; reduce magnification.");
  const { density, width: pageWidth, height: pageHeight } = wholePageGrid(manifest.logicalRegion, needed);
  const gx0 = Math.max(0, Math.floor(x0 / map.scaleX * density) - pad);
  const gy0 = Math.max(0, Math.floor(y0 / map.scaleY * density) - pad);
  const gx1 = Math.min(pageWidth, Math.ceil(x1 / map.scaleX * density) + pad);
  const gy1 = Math.min(pageHeight, Math.ceil(y1 / map.scaleY * density) + pad);
  const raster = { width: gx1 - gx0, height: gy1 - gy0 };
  const x = gx0 / density, y = gy0 / density;
  // Keep the integer grid extent, not a subtraction of nearly equal logical
  // coordinates. Only clip if conversion itself rounds past the page edge.
  const width = raster.width / density, height = raster.height / density;
  const crop = { x, y,
    width: x + width > manifest.logicalRegion.width ? manifest.logicalRegion.width - x : width,
    height: y + height > manifest.logicalRegion.height ? manifest.logicalRegion.height - y : height };
  const request = { crop, raster };
  planPdfCrop(manifest, request); // preflight the same worker geometry and caps before any render
  return request;
}

/** The pixels for one frame, and the exact part of the page they cover. */
type DrawCrop = (request: FrameRequest) => Promise<{ crop: { width: number; height: number; data: Uint8Array };
  effective: RasterRect; peakParserBytes: number }>;
async function openSource(authority: SpotlightAuthority): Promise<DrawCrop> {
  if (isSavedPageAuthority(authority)) {
    const draw = await openSavedPagePicture(authority);
    return async request => {
      if (!("step" in request)) throw new Error("A saved page has no PDF crop.");
      return { ...await draw(request), peakParserBytes: 0 };
    };
  }
  return async request => {
    if ("step" in request) throw new Error("A PDF has no saved picture.");
    const rendered = await renderPinnedPdfCrop({ ...authority, ...request });
    return { crop: PNG.sync.read(rendered.bytes), effective: rendered.geometry.effectiveCrop, peakParserBytes: rendered.usage.peakBytes };
  };
}

/** Background pixels only. Sample the original camera at each output pixel
 * centre. The crop's effective mapping accounts for Poppler's grid rounding.
 * Opaque source with transparent margins is filtered in premultiplied space. */
async function renderFrame(draw: DrawCrop, manifest: QualifiedManifest, identity: SequenceIdentity,
  sample: FrameSample, request: FrameRequest | null, check: () => void):
  Promise<{ bytes: Buffer; peakParserBytes: number }> {
  const { output, boundaryFill, authorizedSource, sampling } = identity;
  const { source, compositor, footprint } = sample.geometry;
  const map = manifest.pdf.logicalToRaster;
  // pngjs adds encoder defaults to its options object. Never pass the locked
  // manifest geometry itself: that would mutate the sequence identity.
  const outputPng = new PNG({ width: output.width, height: output.height });
  outputPng.data.fill(0);
  const fillAlpha = boundaryFill === "black" ? 255 : 0;
  for (let i = 3; i < outputPng.data.length; i += 4) outputPng.data[i] = fillAlpha;
  if (!request) return { bytes: PNG.sync.write(outputPng), peakParserBytes: 0 };
  const { crop, effective, peakParserBytes } = await draw(request);
  check();
  const sx = compositor.width / source.width, sy = compositor.height / source.height;
  const dx = crop.width / effective.width, dy = crop.height / effective.height;
  const saved = "savedPage" in manifest;
  function offset(x: number, y: number): number | null {
    if (saved) {
      // Half a pixel in from the page's edge there is no next pixel to blend
      // with, and the last averaged group may be narrower. Repeat the edge.
      requireSequence(x >= -1 && y >= -1 && x <= crop.width && y <= crop.height,
        "crop_coverage", "The saved picture does not cover this frame.");
      return (Math.min(Math.max(y, 0), crop.height - 1) * crop.width + Math.min(Math.max(x, 0), crop.width - 1)) * 4;
    }
    const lx = effective.x + (x + 0.5) / dx, ly = effective.y + (y + 0.5) / dy;
    if (!contains(authorizedSource, lx * map.scaleX, ly * map.scaleY)) return null;
    requireSequence(x >= 0 && y >= 0 && x < crop.width && y < crop.height,
      "crop_coverage", "PDF crop does not cover the evaluated sampling footprint.");
    return (y * crop.width + x) * 4;
  }
  for (let y = 0; y < output.height; y++) {
    check();
    for (let x = 0; x < output.width; x++) {
      if (!contains(footprint, x + 0.5, y + 0.5)) continue;
      const ox = source.x + (x + 0.5 - compositor.x) / sx;
      const oy = source.y + (y + 0.5 - compositor.y) / sy;
      if (!contains(authorizedSource, ox, oy)) continue;
      const px = (ox / map.scaleX - effective.x) * dx - 0.5;
      const py = (oy / map.scaleY - effective.y) * dy - 0.5;
      const out = (y * output.width + x) * 4;
      if (sampling === "nearest") {
        const index = offset(Math.floor(px + 0.5), Math.floor(py + 0.5));
        if (index !== null) {
          outputPng.data[out] = crop.data[index]!;
          outputPng.data[out + 1] = crop.data[index + 1]!;
          outputPng.data[out + 2] = crop.data[index + 2]!;
          outputPng.data[out + 3] = 255;
        }
      } else {
        const ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy;
        let r = 0, g = 0, b = 0, alpha = 0;
        for (let j = 0; j < 2; j++) for (let i = 0; i < 2; i++) {
          const weight = (i ? fx : 1 - fx) * (j ? fy : 1 - fy);
          if (weight === 0) continue;
          const index = offset(ix + i, iy + j);
          if (index === null) { alpha += weight * fillAlpha; continue; }
          alpha += weight * 255;
          r += weight * crop.data[index]!; g += weight * crop.data[index + 1]!; b += weight * crop.data[index + 2]!;
        }
        const unpremultiply = alpha > 0 ? 255 / alpha : 0;
        outputPng.data[out] = Math.round(r * unpremultiply);
        outputPng.data[out + 1] = Math.round(g * unpremultiply);
        outputPng.data[out + 2] = Math.round(b * unpremultiply);
        outputPng.data[out + 3] = Math.round(alpha);
      }
    }
  }
  return { bytes: PNG.sync.write(outputPng), peakParserBytes };
}

async function ensureDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
  requireSequence((await lstat(path)).isDirectory(), "sequence_store", "Unsafe PDF sequence directory.");
}
async function boundedRead(path: string, maxBytes: number): Promise<Buffer> {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    requireSequence(stat.isFile() && stat.size > 0 && stat.size <= maxBytes,
      "sequence_corrupt", "PDF sequence file is invalid or exceeds its byte cap.");
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const result = await file.read(bytes, offset, bytes.length - offset, offset);
      if (result.bytesRead === 0) break;
      offset += result.bytesRead;
    }
    requireSequence(offset === stat.size, "sequence_corrupt", "PDF sequence file changed while reading.");
    return bytes.subarray(0, offset);
  } finally { await file.close(); }
}
function receipt(sample: FrameSample, index: number, bytes: Buffer, identity: SequenceIdentity): FrameReceipt {
  let verified;
  try {
    verified = verifyPng(bytes, { expectedWidth: identity.output.width, expectedHeight: identity.output.height,
      maxBytes: PDF_CROP_LIMITS.outputBytes, maxPixels: identity.output.width * identity.output.height });
  } catch { throw new PdfSequenceRefusal("sequence_corrupt", "PDF sequence frame failed PNG verification."); }
  requireSequence(identity.boundaryFill !== "black" || verified.alpha === "opaque",
    "sequence_corrupt", "Black-boundary PDF sequence has unexpected alpha.");
  return { ...sample, name: frameName(index), digest: verified.digest, byteLength: verified.byteLength,
    width: verified.width, height: verified.height };
}

async function readSequence(directory: string, key: string, identity: SequenceIdentity, samples: readonly FrameSample[],
  cap: number, check: () => void): Promise<{ manifest: PdfSequenceManifest; manifestDigest: string; retainedBytes: number }> {
  requireSequence((await lstat(directory)).isDirectory(), "sequence_corrupt", "Unsafe PDF sequence directory.");
  const names = await readdir(directory);
  requireSequence(names.length === samples.length + 1 && names.includes("manifest.json"),
    "sequence_corrupt", "PDF sequence has missing or unexpected files.");
  const raw = await boundedRead(join(directory, "manifest.json"), MANIFEST_BYTES);
  const recorded = JSON.parse(raw.toString("utf8")) as unknown;
  const frames: FrameReceipt[] = [];
  let encodedBytes = 0;
  for (const [index, sample] of samples.entries()) {
    check();
    const bytes = await boundedRead(join(directory, frameName(index)), Math.min(PDF_CROP_LIMITS.outputBytes, cap - encodedBytes));
    encodedBytes += bytes.length;
    frames.push(receipt(sample, index, bytes, identity));
  }
  const manifest = { key, identity, frames, encodedBytes };
  requireSequence(isDeepStrictEqual(recorded, manifest) && raw.equals(Buffer.from(json(manifest))),
    "sequence_corrupt", "PDF sequence manifest does not match its ordered verified frames.");
  return { manifest, manifestDigest: sha256(raw), retainedBytes: encodedBytes + raw.length };
}

/** The sequence directory is the atomic commit point. No still cache per
 * frame, no Resolve write, and no path returned before the whole bundle verifies.
 * The caller must pin the returned manifest digest through its Build lifecycle. */
export async function materializePinnedPdfSequence(options: AnyMaterializePdfSequenceOptions): Promise<MaterializedPdfSequence> {
  const start = performance.now();
  const { sandbox, budget } = options;
  const saved = isSavedPageAuthority(options);
  const runtime = saved ? sha256(SAVED_PAGE_DECODER) : sandbox?.runtimeDigest;
  requireSequence(runtime !== undefined && digestPattern.test(runtime), "renderer_unavailable",
    "Qualified PDF sequence renderer unavailable.");
  const lane = (saved ? undefined : sandbox) ?? budget;
  requireSequence(!activeLanes.has(lane), "renderer_busy", "PDF sequence renderer lane is busy.");
  requireSequence(isAbsolute(options.projectRoot), "sequence_store", "Trusted absolute project root required.");
  const cap = options.maxSegmentBytes ?? PDF_RASTER_LIMITS.sequenceEncodedBytes;
  const wall = options.maxWallMs ?? WALL_MS;
  requireSequence(Number.isSafeInteger(cap) && cap > 0 && cap <= PDF_RASTER_LIMITS.sequenceEncodedBytes &&
    Number.isSafeInteger(wall) && wall > 0 && wall <= WALL_MS, "invalid_budget", "Invalid PDF sequence limits.");
  const deadline = AbortSignal.timeout(wall);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  const check = () => {
    requireSequence(!options.signal?.aborted, "cancelled", "PDF sequence cancelled.");
    requireSequence(!deadline.aborted && performance.now() - start < wall, "sequence_timeout", "PDF sequence exceeded its wall budget; shorten the move.");
  };
  const authority = snapshotSpotlightAuthority({ ...options, signal });
  const { identityInput, samples } = lockedSamples(options);
  const estimate = options.estimatedEncodedBytes ?? samples.length * 67;
  requireSequence(Number.isSafeInteger(estimate) && estimate >= samples.length * 67 && estimate <= cap,
    "sequence_byte_budget", "Estimated PDF sequence exceeds the segment byte budget; shorten the move.");
  activeLanes.add(lane);
  let stage: string | undefined, charged = 0, published = false, peakParserBytes = 0;
  let observedWorkerRssBytes = process.memoryUsage().rss;
  try {
    check();
    const source = await inspectSpotlightSource(authority);
    requireSequence(isDeepStrictEqual(identityInput.authorizedSource, { x: 0, y: 0, width: source.raster.width, height: source.raster.height }),
      "source_extent_mismatch", "PDF sequence requires the qualified full registered page extent.");
    const identity: SequenceIdentity = { profile: PROFILE, renderer: saved ? SAVED_PAGE_PROFILE : PDF_CROP_PROFILE,
      rendererVersion: saved ? SAVED_PAGE_DECODER : PDF_CROP_RENDERER_VERSION, runtime, pin: spotlightPin(authority),
      page: source.pdf.pageIndex, ...identityInput };
    const key = sha256(json(identity));
    const requests = samples.map(sample => frameCrop(sample, identity, source));
    check();
    const media = join(options.projectRoot, "Media"), root = join(media, "Pinned PDF Sequences");
    await ensureDirectory(media); await ensureDirectory(root);
    const path = join(root, key.slice(7));
    const result = (verified: Awaited<ReturnType<typeof readSequence>>, reused: boolean): MaterializedPdfSequence =>
      ({ path, manifestPath: join(path, "manifest.json"), manifest: verified.manifest, manifestDigest: verified.manifestDigest,
        reused, usage: { elapsedMs: performance.now() - start, peakParserBytes, observedWorkerRssBytes,
          retainedBytes: verified.retainedBytes } });
    const existing = await lstat(path).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (existing) {
      const verified = await readSequence(path, key, identity, samples, cap, check);
      await inspectSpotlightSource(authority);
      check();
      return result(verified, true);
    }
    requireSequence(estimate <= budget.remaining, "build_byte_budget", "Estimated PDF sequence exceeds the remaining Build budget.");
    stage = await mkdtemp(join(root, ".staging-"));
    const draw = await openSource(authority);
    const frames: FrameReceipt[] = [];
    let encodedBytes = 0;
    for (const [index, sample] of samples.entries()) {
      check();
      const rendered = await renderFrame(draw, source, identity, sample, requests[index]!, check);
      peakParserBytes = Math.max(peakParserBytes, rendered.peakParserBytes);
      observedWorkerRssBytes = Math.max(observedWorkerRssBytes, process.memoryUsage().rss);
      check();
      requireSequence(rendered.bytes.length <= cap - encodedBytes, "sequence_byte_budget",
        "PDF sequence exceeded its encoded byte budget; shorten the move.");
      budget.reserve(rendered.bytes.length); charged += rendered.bytes.length;
      const frame = receipt(sample, index, rendered.bytes, identity);
      await writeFile(join(stage, frame.name), rendered.bytes, { flag: "wx", mode: 0o600 });
      frames.push(frame); encodedBytes += rendered.bytes.length;
    }
    const manifest = { key, identity, frames, encodedBytes };
    const bytes = Buffer.from(json(manifest));
    requireSequence(bytes.length <= MANIFEST_BYTES, "sequence_byte_budget", "PDF sequence manifest exceeds its byte cap.");
    budget.reserve(bytes.length); charged += bytes.length;
    await writeFile(join(stage, "manifest.json"), bytes, { flag: "wx", mode: 0o600 });
    const verified = await readSequence(stage, key, identity, samples, cap, check);
    requireSequence(verified.manifestDigest === sha256(bytes), "sequence_corrupt", "Staged PDF sequence changed before publication.");
    await inspectSpotlightSource(authority);
    check();
    try {
      await rename(stage, path);
      published = true;
      return result(verified, false);
    } catch (error) {
      if (!["EEXIST", "ENOTEMPTY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
      const winner = await readSequence(path, key, identity, samples, cap, check);
      requireSequence(winner.manifestDigest === verified.manifestDigest, "sequence_conflict", "Concurrent PDF sequence bytes differ.");
      await inspectSpotlightSource(authority);
      check();
      return result(winner, true);
    }
  } catch (error) {
    check();
    if (error instanceof PdfSequenceRefusal || error instanceof PdfCropRefusal) throw error;
    throw new PdfSequenceRefusal("sequence_store", "PDF sequence verification or publication failed.");
  } finally {
    try {
      if (stage && !published) await rm(stage, { recursive: true, force: true });
      if (!published) budget.release(charged);
    } finally {
      activeLanes.delete(lane);
    }
  }
}
