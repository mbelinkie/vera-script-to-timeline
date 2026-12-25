import { lstat, mkdir } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import type { DraftOccurrenceReference, PrincipalRef } from "@vera/contracts";
import { PDF_PAGE_MAX_BYTES, readPdfPageManifest, verifyPdfPagePin, type PageRect,
  type PageSize, type PdfPagePinV1, type PdfPageRepresentationManifestV1,
  type ResearchPdfPageManifestV1, type ResearchPdfPagePinV1 } from "@vera/contracts/pdf-page-representation";
import { readPinnedLocalPdfCapture } from "./authoring-capture.js";
import { sha256 } from "./crypto.js";
import { checkCropCancellation, checkCropUsage, PDF_CROP_LIMITS, PdfCropRefusal,
  type PdfCropSandbox, type PdfCropUsage } from "./pdf-crop-sandbox.js";
import { ProjectWebpageStillStore } from "./prep-media.js";
import { attachPinnedResearchPdf, type ResearchPdfAttachmentOptions } from "./research-pdf-attachment.js";
import { verifyPng, type VerifiedRaster } from "./raster.js";

export const PDF_CROP_RENDERER_VERSION = "26.05.0";
export const PDF_CROP_PROFILE = "poppler-region-rgb/v1";
const MAX_SIDE = 8192;
const MAX_PIXELS = 24_000_000;
// The qualified 160-unit prototype is 80 logical CSS px at 1080p. Permit
// at most double that pixel density for 4K; smaller crops fail explicitly.
const MAX_DENSITY = 48;

type LocalManifest = Extract<PdfPageRepresentationManifestV1, { outcome: "pdf" }>;
export type QualifiedPdfCropManifest = LocalManifest | ResearchPdfPageManifestV1;
type QualifiedManifest = QualifiedPdfCropManifest;
export interface PdfCropRequest {
  readonly crop: PageRect;
  readonly raster: PageSize;
}

export interface PdfCropGeometry {
  readonly crop: PageRect;
  readonly effectiveCrop: PageRect;
  readonly raster: PageSize;
  readonly dpi: number;
  readonly pixelX: number;
  readonly pixelY: number;
}

/** The manifest uses top-left logical CSS coordinates. Poppler accepts integer
 * output-density offsets; expose the exact effective crop to the eventual
 * player/composition consumer instead of hiding subpixel rounding. */
export function planPdfCrop(manifest: QualifiedManifest, request: PdfCropRequest): PdfCropGeometry {
  const { crop, raster } = request;
  const { width, height } = raster;
  if (manifest.raster.width > MAX_SIDE || manifest.raster.height > MAX_SIDE ||
      manifest.raster.width * manifest.raster.height > MAX_PIXELS) throw new PdfCropRefusal("resource_limit");
  if (![crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) || crop.x < 0 || crop.y < 0 ||
      crop.width <= 0 || crop.height <= 0 || crop.x + crop.width > manifest.logicalRegion.width ||
      crop.y + crop.height > manifest.logicalRegion.height) throw new PdfCropRefusal("invalid_crop");
  if (![width, height].every(v => Number.isSafeInteger(v) && v > 0 && v <= MAX_SIDE) ||
      width * height > MAX_PIXELS) throw new PdfCropRefusal("resource_limit");
  const rawDensity = width / crop.width;
  // Logical coordinates clipped at a page edge can differ from the exact
  // pixel-grid extent by a few floating-point ULPs. Use the actual cap for
  // rendering in that case; never send a density above the qualified limit.
  const density = rawDensity > MAX_DENSITY && rawDensity - MAX_DENSITY <= 4 * Number.EPSILON * MAX_DENSITY
    ? MAX_DENSITY : rawDensity;
  if (!Number.isFinite(density) || density > MAX_DENSITY || Math.abs(crop.height * density - height) > 1e-7)
    throw new PdfCropRefusal("unsupported_crop_density_or_aspect");
  // Rounding the start up can push a crop that touches the page's far edge one
  // pixel past the page's whole pixels. Start it on the last pixel that fits.
  const start = (offset: number, size: number, page: number) =>
    Math.min(Math.round(offset * density), Math.floor(page * density + 1e-7) - size);
  const pixelX = start(crop.x, width, manifest.logicalRegion.width), pixelY = start(crop.y, height, manifest.logicalRegion.height);
  if (!Number.isSafeInteger(pixelX) || !Number.isSafeInteger(pixelY) || pixelX < 0 || pixelY < 0)
    throw new PdfCropRefusal("invalid_crop");
  // Research's original PDF may use a different logical-to-point scale.
  const dpi = "source" in manifest ? 72 * density / manifest.pdf.logicalToPdf.scaleX : 96 * density;
  if (!Number.isFinite(dpi) || dpi <= 0 || dpi > 96 * MAX_DENSITY) throw new PdfCropRefusal("unsupported_crop_density_or_aspect");
  return { crop: { ...crop }, effectiveCrop: { x: pixelX / density, y: pixelY / density,
    width: width / density, height: height / density }, raster: { width, height }, dpi, pixelX, pixelY };
}

/** The lowest whole density, at or above the one a shot needs, that puts the page
 * on whole pixels. A4 is 793.33 logical pixels wide, so only multiples of three
 * fit it. The result is never less sharp than requested, and never above the cap. */
export function wholePageGrid(region: PageSize, needed: number): { density: number; width: number; height: number } {
  if (!Number.isSafeInteger(needed) || needed <= 0 || needed > MAX_DENSITY) throw new PdfCropRefusal("crop_density");
  for (let density = needed; density <= MAX_DENSITY; density++) {
    const width = Math.round(region.width * density), height = Math.round(region.height * density);
    if (Math.abs(region.width * density - width) <= 1e-7 && Math.abs(region.height * density - height) <= 1e-7)
      return { density, width, height };
  }
  throw new PdfCropRefusal("unsupported_page_grid");
}

function validatePdfInfo(info: string, manifest: QualifiedManifest): void {
  const field = (name: string) => new RegExp(`^${name}:[ \\t]*(.*?)[ \\t]*$`, "mu").exec(info)?.[1];
  const research = "source" in manifest;
  const prefix = research ? `Page[ \\t]+${manifest.pdf.pageIndex}[ \\t]+` : "";
  const expected = [0, 0, manifest.pdf.pageBox.width, manifest.pdf.pageBox.height];
  const matches = (name: string) => {
    const raw = field(prefix + name);
    if (!raw || !/^[-+\d.\s]+$/u.test(raw)) return false;
    const values = raw.trim().split(/\s+/u).map(Number);
    return values.length === 4 && values.every((value, i) => Number.isFinite(value) && Math.abs(value - expected[i]!) <= 0.0051);
  };
  const pages = field("Pages");
  const count = Number(pages);
  if ((!research && pages !== "1") || (research && (!pages || !/^\d+$/u.test(pages) || !Number.isSafeInteger(count) || count < manifest.pdf.pageIndex || count > 100)) ||
      field(research ? prefix + "rot" : "Page rot") !== "0" || field("Encrypted") !== "no" ||
      !matches("MediaBox") || !matches("CropBox")) throw new PdfCropRefusal("unsupported_pdf_geometry");
}

/** Shared by the isolated page inspector, so both apply one feature boundary. */
export function validatePdfBytes(bytes: Buffer): void {
  if (bytes.length === 0 || bytes.length > PDF_PAGE_MAX_BYTES || bytes.subarray(0, 5).toString("ascii") !== "%PDF-")
    throw new PdfCropRefusal("unsupported_pdf");
  // Same conservative feature boundary as #1809, including escaped PDF names.
  // Object streams can conceal page geometry from this explicit check.
  const names = bytes.toString("latin1").replace(/#([0-9a-f]{2})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  if (/\/(?:UserUnit|ObjStm)(?=[\s/<>[\]()%]|$)/u.test(names)) throw new PdfCropRefusal("unsupported_pdf");
}

function verifyCropPng(bytes: Buffer, raster: PageSize): VerifiedRaster {
  try {
    const verified = verifyPng(bytes, { expectedWidth: raster.width, expectedHeight: raster.height,
      maxBytes: PDF_CROP_LIMITS.outputBytes, maxPixels: MAX_PIXELS });
    if (verified.alpha !== "opaque") throw new Error("non-opaque crop");
    return verified;
  } catch { throw new PdfCropRefusal("invalid_rendered_png"); }
}

async function render(sandbox: PdfCropSandbox, bytes: Buffer, manifest: QualifiedManifest,
  geometry: PdfCropGeometry, signal?: AbortSignal): Promise<{ bytes: Buffer; usage: PdfCropUsage }> {
  const { result, usage } = await sandbox.run(async session => {
    for (const tool of ["pdfinfo", "pdftoppm"] as const) {
      checkCropCancellation(signal);
      const version = await session.execute({ tool, args: ["-v"], input: Buffer.alloc(0), outputLimit: 8192 });
      const first = Buffer.concat([version.stderr, version.stdout]).toString("utf8").split(/\r?\n/u)[0];
      if (first !== `${tool} version ${PDF_CROP_RENDERER_VERSION}`) throw new PdfCropRefusal("renderer_version_mismatch");
    }
    const pageArgs = "source" in manifest ? ["-f", String(manifest.pdf.pageIndex), "-l", String(manifest.pdf.pageIndex)] : [];
    const info = await session.execute({ tool: "pdfinfo", args: [...pageArgs, "-box", "-"], input: bytes, outputLimit: 64 * 1024 });
    if (info.stderr.length !== 0) throw new PdfCropRefusal("unsupported_pdf");
    validatePdfInfo(info.stdout.toString("utf8"), manifest);
    checkCropCancellation(signal);
    const output = await session.execute({ tool: "pdftoppm", input: bytes, outputLimit: PDF_CROP_LIMITS.outputBytes,
      args: [...pageArgs, "-r", String(geometry.dpi), "-x", String(geometry.pixelX), "-y", String(geometry.pixelY),
        "-W", String(geometry.raster.width), "-H", String(geometry.raster.height), "-singlefile", "-png", "-"] });
    if (output.stderr.length !== 0) throw new PdfCropRefusal("renderer_failed");
    return output.stdout;
  }, signal);
  checkCropCancellation(signal);
  checkCropUsage(usage);
  return { bytes: result, usage };
}

export interface MaterializePdfCropOptions extends PdfCropRequest {
  readonly projectRoot: string;
  readonly service: Parameters<typeof readPinnedLocalPdfCapture>[0];
  readonly saved: Parameters<typeof readPinnedLocalPdfCapture>[1];
  readonly reference: DraftOccurrenceReference;
  readonly principal: PrincipalRef;
  /** Provided only by a qualified worker host. No default parser or PNG fallback. */
  readonly sandbox?: PdfCropSandbox;
  readonly signal?: AbortSignal;
}

export interface MaterializedPdfCrop {
  readonly path: string;
  readonly key: string;
  readonly reused: boolean;
  readonly geometry: PdfCropGeometry;
  readonly verified: VerifiedRaster;
  readonly usage: PdfCropUsage | null;
}

export type PdfCropAuthority = Omit<MaterializePdfCropOptions, keyof PdfCropRequest>;

export interface ResearchPdfCropAuthority {
  readonly projectRoot: string;
  readonly reference: DraftOccurrenceReference;
  readonly principal: PrincipalRef;
  readonly research: Omit<ResearchPdfAttachmentOptions, "projectRoot" | "reference" | "principal" | "signal">;
  readonly sandbox?: PdfCropSandbox;
  readonly signal?: AbortSignal;
}
export type AnyPdfCropAuthority = PdfCropAuthority | ResearchPdfCropAuthority;
export type CropSourcePin = PdfPagePinV1 | { readonly projectId: string; readonly researchPin: ResearchPdfPagePinV1 };

export function cropSourcePin(options: AnyPdfCropAuthority): CropSourcePin {
  return "research" in options ? { projectId: options.research.projectId, researchPin: options.research.pin } : options.saved.pin;
}

export function snapshotCropAuthority(options: AnyPdfCropAuthority): AnyPdfCropAuthority {
  const reference = structuredClone(options.reference), principal = structuredClone(options.principal);
  return "research" in options ? { ...options, reference, principal,
    research: { ...options.research, pin: structuredClone(options.research.pin) } } :
    { ...options, reference, principal, saved: structuredClone(options.saved) };
}

async function authorizedPdf(options: AnyPdfCropAuthority): Promise<{ manifest: QualifiedManifest; bytes: Buffer }> {
  checkCropCancellation(options.signal);
  try {
    if ("research" in options) {
      const result = await attachPinnedResearchPdf({ ...options.research, projectRoot: options.projectRoot,
        reference: options.reference, principal: options.principal, ...(options.signal ? { signal: options.signal } : {}) });
      const bytes = Buffer.from(result.pdfBytes);
      validatePdfBytes(bytes);
      checkCropCancellation(options.signal);
      return { manifest: result.manifest, bytes };
    }
    const pin = options.saved.pin;
    const result = await readPinnedLocalPdfCapture(options.service, { ...options.saved, pin }, options.reference, options.principal);
    const manifest = readPdfPageManifest(result.manifest);
    if (manifest.outcome !== "pdf" || !Buffer.isBuffer(result.bytes) || result.bytes.length > PDF_PAGE_MAX_BYTES) throw new Error("invalid PDF representation");
    const bytes = Buffer.from(result.bytes);
    verifyPdfPagePin(manifest, pin, bytes);
    validatePdfBytes(bytes);
    checkCropCancellation(options.signal);
    return { manifest, bytes };
  } catch (error) {
    if (error instanceof PdfCropRefusal) throw error;
    checkCropCancellation(options.signal);
    throw new PdfCropRefusal("pinned_pdf_unavailable");
  }
}

/** A sequence owns publication; it must not populate the persistent still cache
 * for every frame. Keep admission and the qualified parser in this worker. */
export async function inspectPinnedPdfCropSource(options: AnyPdfCropAuthority): Promise<QualifiedManifest> {
  return (await authorizedPdf(snapshotCropAuthority(options))).manifest;
}

export async function renderPinnedPdfCrop(options: AnyPdfCropAuthority & PdfCropRequest): Promise<{
  bytes: Buffer; geometry: PdfCropGeometry; verified: VerifiedRaster; usage: PdfCropUsage;
}> {
  const { sandbox, signal } = options;
  checkCropCancellation(signal);
  if (!sandbox || !/^sha256:[a-f0-9]{64}$/u.test(sandbox.runtimeDigest)) throw new PdfCropRefusal("renderer_unavailable");
  const authority = snapshotCropAuthority(options);
  const request = { crop: { ...options.crop }, raster: { ...options.raster } };
  const { manifest, bytes } = await authorizedPdf(authority);
  const geometry = planPdfCrop(manifest, request);
  const rendered = await render(sandbox, bytes, manifest, geometry, signal);
  const verified = verifyCropPng(rendered.bytes, geometry.raster);
  await authorizedPdf(authority);
  checkCropCancellation(signal);
  return { ...rendered, geometry, verified };
}

/** Build-owned, exact-pin admission and publication. No consumer or sequence
 * adapter, no navigation, no authorization inferred from a cached path. */
export async function materializePinnedPdfCrop(options: AnyPdfCropAuthority & PdfCropRequest & { readonly budget?: { reserve(bytes: number): void; release(bytes: number): void } }): Promise<MaterializedPdfCrop> {
  const { sandbox, signal } = options;
  checkCropCancellation(signal);
  if (!sandbox || !/^sha256:[a-f0-9]{64}$/u.test(sandbox.runtimeDigest)) throw new PdfCropRefusal("renderer_unavailable");
  if (!isAbsolute(options.projectRoot)) throw new PdfCropRefusal("invalid_project_root");
  const authorizedOptions = snapshotCropAuthority(options);
  const pin = cropSourcePin(authorizedOptions);
  const request = { crop: { ...options.crop }, raster: { ...options.raster } };
  const { manifest, bytes } = await authorizedPdf(authorizedOptions);
  const geometry = planPdfCrop(manifest, request);
  const identity = "researchPin" in pin ? { captureId: pin.researchPin.source.captureId,
    revisionId: pin.researchPin.source.revisionHash, manifestDigest: pin.researchPin.manifestDigest,
    pdfDigest: pin.researchPin.pdfDigest } : pin;
  const key = sha256({ profile: PDF_CROP_PROFILE, version: PDF_CROP_RENDERER_VERSION,
    runtime: sandbox.runtimeDigest, projectId: pin.projectId, manifest: identity.manifestDigest, pdf: identity.pdfDigest,
    page: manifest.pdf.pageIndex, crop: [geometry.crop.x, geometry.crop.y, geometry.crop.width, geometry.crop.height],
    output: [geometry.raster.width, geometry.raster.height], offsets: [geometry.pixelX, geometry.pixelY, geometry.dpi] });
  const media = join(options.projectRoot, "Media");
  try {
    await mkdir(media, { mode: 0o700 }).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
    if (!(await lstat(media)).isDirectory()) throw new Error("unsafe Media root");
  } catch { throw new PdfCropRefusal("crop_store_unavailable"); }
  const store = new ProjectWebpageStillStore(media, "Pinned PDF Crops");
  const read = async () => {
    try {
      const cached = await store.readBounded(pin.projectId, key, PDF_CROP_LIMITS.outputBytes);
      if (!cached) return null;
      if (cached.record.captureId !== identity.captureId || cached.record.revisionId !== identity.revisionId || cached.record.artifactId !== key)
        throw new Error("cache identity mismatch");
      const verified = verifyCropPng(cached.bytes, geometry.raster);
      if (verified.digest !== cached.record.digest) throw new Error("cache digest mismatch");
      return { path: cached.path, verified };
    } catch { throw new PdfCropRefusal("crop_cache_corrupt"); }
  };
  const cached = await read();
  checkCropCancellation(signal);
  if (cached) return { ...cached, key, geometry, reused: true, usage: null };
  const rendered = await render(sandbox, bytes, manifest, geometry, signal);
  const verified = verifyCropPng(rendered.bytes, geometry.raster);
  // Rendering takes time. Revocation while the parser ran must prevent commit.
  await authorizedPdf(authorizedOptions);
  checkCropCancellation(signal);
  const record = { schemaVersion: "webpage-capture-still/v1" as const, projectId: pin.projectId,
    canonicalUrlDigest: key, captureId: identity.captureId, revisionId: identity.revisionId,
    artifactId: key, digest: verified.digest, byteLength: verified.byteLength };
  options.budget?.reserve(verified.byteLength);
  try {
    const path = await store.publish(record, rendered.bytes, { maxBytes: PDF_CROP_LIMITS.outputBytes, ...(signal ? { signal } : {}) });
    return { path, key, geometry, verified, reused: false, usage: rendered.usage };
  } catch {
    options.budget?.release(verified.byteLength);
    checkCropCancellation(signal);
    throw new PdfCropRefusal("crop_publication_failed");
  }
}
