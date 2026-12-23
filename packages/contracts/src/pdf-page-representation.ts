/** Versioned, separately negotiated representation of one immutable HTML observation.
 * Coordinates are continuous, top-left and half-open; no changes to raster identities.
 * Imported PDF rotations/crops are deliberately not admitted by this HTML contract.
 */
import { createHash } from "node:crypto";

export const PDF_PAGE_MAX_BYTES = 16 * 1024 * 1024;
export const PDF_PAGE_MANIFEST_SCHEMA = "vera.pdf-page-representation-manifest.v1" as const;
export type PageSize = Readonly<{ width: number; height: number }>;
export type PagePoint = Readonly<{ x: number; y: number }>;
export type PageRect = PageSize & PagePoint;
export type PageAffine = Readonly<{ scaleX: number; scaleY: number; translateX: number; translateY: number }>;
export type PdfPageRepresentationV1 = Readonly<{
  version: 1;
  mimeType: "application/pdf";
  artifactId: string;
  digest: string;
  byteLength: number;
  pageIndex: 1;
  pageBox: PageRect;
  rotation: 0;
  userUnit: 1;
  logicalToRaster: PageAffine;
  logicalToPdf: PageAffine;
  playerRect: PageRect | null;
}>;
export type PdfPageRepresentationManifestV1 = Readonly<{
  schema: typeof PDF_PAGE_MANIFEST_SCHEMA;
  sourceDigest: string;
  projectId: string;
  captureId: string;
  revisionId: string;
  raster: Readonly<{ artifactId: string; digest: string; byteLength: number }> & PageSize;
  profile: Readonly<{ id: string; version: number; digest: string }>;
  logicalRegion: PageRect;
  viewport: PageSize;
  scrollOrigin: PagePoint;
  deviceScaleFactor: number;
}> & (
  | Readonly<{ outcome: "pdf"; pdf: PdfPageRepresentationV1 }>
  | Readonly<{ outcome: "raster_only"; reason: PdfFallbackReason }>
);
export type PdfFallbackReason =
  "not_qualified" | "scope_unproven" | "layout_changed" | "unsupported_geometry" |
  "print_failed" | "resource_limit" | "verification_unavailable" | "storage_failed";

const digestPattern = /^sha256:[0-9a-f]{64}$/u;
const uuidPattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const reasons: readonly PdfFallbackReason[] = [
  "not_qualified", "scope_unproven", "layout_changed", "unsupported_geometry",
  "print_failed", "resource_limit", "verification_unavailable", "storage_failed",
];

function requireValid(valid: boolean): asserts valid {
  if (!valid) throw new Error("Invalid PDF page representation manifest.");
}
function exact(value: unknown, keys: readonly string[]): asserts value is Record<string, unknown> {
  requireValid(value !== null && typeof value === "object" && !Array.isArray(value) &&
    Object.getPrototypeOf(value) === Object.prototype &&
    Object.keys(value).length === keys.length &&
    keys.every(key => Object.hasOwn(value, key)));
}
function identifier(value: unknown): asserts value is string {
  requireValid(typeof value === "string" && uuidPattern.test(value));
}
function digest(value: unknown): asserts value is string {
  requireValid(typeof value === "string" && digestPattern.test(value));
}
function finite(value: unknown): asserts value is number {
  requireValid(typeof value === "number" && Number.isFinite(value));
}
function positive(value: unknown): asserts value is number {
  finite(value); requireValid(value > 0);
}
function positiveInteger(value: unknown): asserts value is number {
  positive(value); requireValid(Number.isSafeInteger(value));
}
function point(value: unknown): asserts value is PagePoint {
  exact(value, ["x", "y"]); finite(value.x); finite(value.y);
}
function size(value: unknown): asserts value is PageSize {
  exact(value, ["width", "height"]); positive(value.width); positive(value.height);
}
function rect(value: unknown): asserts value is PageRect {
  exact(value, ["x", "y", "width", "height"]);
  finite(value.x); finite(value.y); positive(value.width); positive(value.height);
}
function affine(value: unknown): asserts value is PageAffine {
  exact(value, ["scaleX", "scaleY", "translateX", "translateY"]);
  positive(value.scaleX); positive(value.scaleY);
  finite(value.translateX); finite(value.translateY);
}
function within(inner: PageRect, outer: PageRect): boolean {
  return inner.x >= outer.x && inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height;
}
function close(a: number, b: number): boolean {
  return Number.isFinite(a) && Math.abs(a - b) <= 1e-7;
}
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  const object = value as Record<string, unknown>;
  return "{" + Object.keys(object).sort().map(key =>
    JSON.stringify(key) + ":" + canonical(object[key])).join(",") + "}";
}

/** Strict shape, exact identity, and qualified full-viewport HTML geometry.
 * Box dimensions must be independently verified against bytes by the capture/reader.
 */
export function readPdfPageManifest(value: unknown): PdfPageRepresentationManifestV1 {
  const outcome = (value as { outcome?: unknown } | null | undefined)?.outcome;
  requireValid(outcome === "pdf" || outcome === "raster_only");
  exact(value, ["schema", "sourceDigest", "projectId", "captureId", "revisionId", "raster",
    "profile", "logicalRegion", "viewport", "scrollOrigin", "deviceScaleFactor", "outcome",
    outcome === "pdf" ? "pdf" : "reason"]);
  requireValid(value.schema === PDF_PAGE_MANIFEST_SCHEMA);
  digest(value.sourceDigest);
  identifier(value.projectId); identifier(value.captureId); identifier(value.revisionId);
  exact(value.raster, ["artifactId", "digest", "byteLength", "width", "height"]);
  identifier(value.raster.artifactId); digest(value.raster.digest);
  positiveInteger(value.raster.byteLength);
  positiveInteger(value.raster.width); positiveInteger(value.raster.height);
  exact(value.profile, ["id", "version", "digest"]);
  identifier(value.profile.id); positiveInteger(value.profile.version); digest(value.profile.digest);
  rect(value.logicalRegion); size(value.viewport); point(value.scrollOrigin);
  positive(value.deviceScaleFactor);
  const region = value.logicalRegion;
  requireValid(within(region, { x: 0, y: 0, ...value.viewport }) &&
    close(region.width * value.deviceScaleFactor, value.raster.width) &&
    close(region.height * value.deviceScaleFactor, value.raster.height));
  if (outcome === "raster_only") {
    requireValid(reasons.includes(value.reason as PdfFallbackReason));
  } else {
    exact(value.pdf, ["version", "mimeType", "artifactId", "digest", "byteLength", "pageIndex",
      "pageBox", "rotation", "userUnit", "logicalToRaster", "logicalToPdf", "playerRect"]);
    const pdf = value.pdf;
    requireValid(pdf.version === 1 && pdf.mimeType === "application/pdf" &&
      pdf.pageIndex === 1 && pdf.rotation === 0 && pdf.userUnit === 1);
    identifier(pdf.artifactId); digest(pdf.digest); positiveInteger(pdf.byteLength);
    requireValid(pdf.artifactId !== value.raster.artifactId && pdf.byteLength <= PDF_PAGE_MAX_BYTES);
    rect(pdf.pageBox); affine(pdf.logicalToRaster); affine(pdf.logicalToPdf);
    const box = pdf.pageBox;
    // Only zero-origin, unrotated, full-viewport HTML prints are qualified.
    requireValid(region.x === 0 && region.y === 0 &&
      region.width === value.viewport.width && region.height === value.viewport.height &&
      value.scrollOrigin.x === 0 && value.scrollOrigin.y === 0 &&
      box.x === 0 && box.y === 0 &&
      close(box.width, region.width * 0.75) && close(box.height, region.height * 0.75));
    const rasterMap = pdf.logicalToRaster, pdfMap = pdf.logicalToPdf;
    requireValid(close(rasterMap.scaleX, value.deviceScaleFactor) &&
      close(rasterMap.scaleY, value.deviceScaleFactor) &&
      rasterMap.translateX === 0 && rasterMap.translateY === 0 &&
      close(pdfMap.scaleX, 0.75) && close(pdfMap.scaleY, 0.75) &&
      pdfMap.translateX === 0 && pdfMap.translateY === 0);
    if (pdf.playerRect !== null) {
      rect(pdf.playerRect);
      requireValid(within(pdf.playerRect, region));
    }
  }
  return structuredClone(value) as unknown as PdfPageRepresentationManifestV1;
}

/** Same sorted-key UTF-8 SHA-256 convention used by capture provenance. */
export function pdfPageManifestDigest(value: unknown): string {
  return "sha256:" + createHash("sha256").update(canonical(readPdfPageManifest(value)), "utf8").digest("hex");
}

export type PdfPagePinV1 = Readonly<{
  projectId: string; captureId: string; revisionId: string; rasterArtifactId: string;
  rasterDigest: string; manifestDigest: string; pdfArtifactId: string; pdfDigest: string;
}>;

/** Never substitute current/latest or registered PNG for a failed PDF pin. */
export function verifyPdfPagePin(manifest: unknown, pin: PdfPagePinV1, bytes: Uint8Array): PdfPageRepresentationV1 {
  const value = readPdfPageManifest(manifest);
  requireValid(value.outcome === "pdf" && value.projectId === pin.projectId &&
    value.captureId === pin.captureId && value.revisionId === pin.revisionId &&
    value.raster.artifactId === pin.rasterArtifactId && value.raster.digest === pin.rasterDigest &&
    pdfPageManifestDigest(value) === pin.manifestDigest && value.pdf.artifactId === pin.pdfArtifactId &&
    value.pdf.digest === pin.pdfDigest && bytes.byteLength === value.pdf.byteLength &&
    "sha256:" + createHash("sha256").update(bytes).digest("hex") === value.pdf.digest);
  return value.pdf;
}
