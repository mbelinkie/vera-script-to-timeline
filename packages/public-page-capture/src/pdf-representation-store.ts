import type { CaptureProfileV1 } from "@vera/contracts";
import {
  PDF_PAGE_MANIFEST_SCHEMA, PDF_PAGE_MAX_BYTES, pdfPageManifestDigest, readPdfPageManifest,
  type PdfFallbackReason, type PdfPageRepresentationManifestV1,
} from "@vera/contracts/pdf-page-representation";
import type { OrdinaryPageGeometry } from "./ordinary-page-engine.js";
import { sha256 } from "./crypto.js";
import type { SqlClient } from "./database.js";
import { ObjectStoreError, type ImmutableObjectStorePort } from "./object-store.js";
import { pdfInspectionRefusal, type PdfObservation, type PdfObservationQualification } from "./pdf-observation.js";

type PdfCandidate = Extract<PdfObservation, { outcome: "pdf" }>;
type RasterOnly = Extract<PdfObservation, { outcome: "raster_only" }>;
function fallback(reason: PdfFallbackReason): RasterOnly {
  return { outcome: "raster_only", reason };
}

/** What one optional PDF attempt used, kept beside the manifest. */
export type PdfResourceEnvelope = Readonly<{
  rasterByteLength: number;
  /** The printed PDF's size, also when it was refused or could not be stored. */
  pdfByteLength: number | null;
  printMilliseconds: number | null;
  /** Why no PDF was kept. A safe code, never a message, path or URL. */
  failureCode: string | null;
}>;

function storageFailureCode(error: unknown): string {
  return error instanceof ObjectStoreError && /^[a-z][a-z0-9_]{0,63}$/u.test(error.code)
    ? error.code : "object_store_unavailable";
}

/** Independently recheck a worker's optional PDF against its actual staged PNG.
 * The worker's claimed boxes and digests never substitute for verified bytes.
 */
export async function verifyOptionalPdf(
  observation: PdfObservation, raster: Buffer, profile: CaptureProfileV1,
  inspect: PdfObservationQualification["inspect"], geometry?: OrdinaryPageGeometry,
): Promise<PdfObservation> {
  if (observation.outcome === "raster_only") return observation;
  const refuse = (reason: PdfFallbackReason): RasterOnly => ({ ...fallback(reason), printed: {
    byteLength: observation.bytes.length, printMilliseconds: observation.printMilliseconds } });
  const viewport = geometry?.viewport ?? { width: profile.render.viewportWidth, height: profile.render.viewportHeight };
  const { width, height } = viewport;
  const deviceScaleFactor = geometry?.deviceScaleFactor ?? profile.render.deviceScaleFactor;
  const playerRect = observation.playerRect;
  if (!Buffer.isBuffer(observation.bytes)) return fallback("resource_limit");
  if (observation.bytes.length <= 0 || observation.bytes.length > PDF_PAGE_MAX_BYTES) return refuse("resource_limit");
  const bytes = Buffer.from(observation.bytes);
  if (observation.digest !== sha256(bytes) || observation.byteLength !== bytes.length ||
      observation.rasterDigest !== sha256(raster) ||
      !bytes.subarray(0, 5).equals(Buffer.from("%PDF-")) ||
      observation.viewport.width !== width || observation.viewport.height !== height ||
      observation.deviceScaleFactor !== deviceScaleFactor ||
      ![playerRect.x, playerRect.y, playerRect.width, playerRect.height].every(Number.isFinite) ||
      playerRect.x < 0 || playerRect.y < 0 || playerRect.width <= 0 || playerRect.height <= 0 ||
      playerRect.x + playerRect.width > width || playerRect.y + playerRect.height > height ||
      (geometry !== undefined && (playerRect.x !== 0 || playerRect.y !== 0 || playerRect.width !== width || playerRect.height !== height)))
    return refuse("unsupported_geometry");
  try {
    const verified = await inspect({ bytes: Buffer.from(bytes), raster: Buffer.from(raster),
      viewport, deviceScaleFactor, playerRect, words: observation.words });
    const refusal = pdfInspectionRefusal(verified, viewport);
    if (refusal) return refuse(refusal);
    return { ...observation, bytes, pageBox: { ...verified.cropBox }, viewport, playerRect: { ...playerRect } };
  } catch {
    return refuse("verification_unavailable");
  }
}

export type PdfRepresentationScope = Readonly<{
  projectId: string; captureId: string; revisionId: string; jobId: string; attemptId: string;
  leaseEpoch: number; sourceDigest: string; profile: CaptureProfileV1;
  raster: PdfPageRepresentationManifestV1["raster"]; geometry?: OrdinaryPageGeometry;
}>;

function manifestFor(scope: PdfRepresentationScope, outcome: RasterOnly | PdfCandidate,
  pdfArtifactId?: string): PdfPageRepresentationManifestV1 {
  const { width, height } = scope.geometry?.viewport ?? { width: scope.profile.render.viewportWidth, height: scope.profile.render.viewportHeight };
  const deviceScaleFactor = scope.geometry?.deviceScaleFactor ?? scope.profile.render.deviceScaleFactor;
  const base = {
    schema: PDF_PAGE_MANIFEST_SCHEMA, sourceDigest: scope.sourceDigest,
    projectId: scope.projectId, captureId: scope.captureId, revisionId: scope.revisionId,
    raster: scope.raster,
    profile: { id: scope.profile.profileId, version: scope.profile.profileVersion, digest: scope.profile.profileDigest },
    logicalRegion: { x: 0, y: 0, width, height }, viewport: { width, height },
    scrollOrigin: { x: 0, y: 0 }, deviceScaleFactor,
  };
  return readPdfPageManifest(outcome.outcome === "raster_only"
    ? { ...base, outcome: "raster_only", reason: outcome.reason } : {
    ...base, outcome: "pdf",
    pdf: { version: 1, mimeType: "application/pdf", artifactId: pdfArtifactId,
      digest: outcome.digest, byteLength: outcome.byteLength, pageIndex: 1,
      pageBox: outcome.pageBox, rotation: 0, userUnit: 1, playerRect: scope.geometry ? null : outcome.playerRect,
      logicalToRaster: { scaleX: deviceScaleFactor, scaleY: deviceScaleFactor, translateX: 0, translateY: 0 },
      logicalToPdf: { scaleX: 0.75, scaleY: 0.75, translateX: 0, translateY: 0 },
    },
  });
}

/** Called only inside the existing commit transaction, immediately before its
 * immutable revision insert. Object failures are optional, DB failures are not.
 */
export async function insertPdfRepresentation(
  client: SqlClient, objects: ImmutableObjectStorePort, scope: PdfRepresentationScope,
  observation: PdfObservation, now: Date, id: () => string,
): Promise<void> {
  let manifest: PdfPageRepresentationManifestV1;
  let objectStoreId: string | null = null;
  let failureCode = observation.outcome === "pdf" ? null : observation.failureCode ?? observation.reason;
  if (observation.outcome === "pdf") {
    let qualified: PdfPageRepresentationManifestV1 | null = null;
    try {
      qualified = manifestFor(scope, observation, id());
      const staged = await objects.stage({
        grantId: id(), projectId: scope.projectId, jobId: scope.jobId, attemptId: scope.attemptId,
        leaseEpoch: scope.leaseEpoch, purpose: "pdf", mimeType: "application/pdf", maxBytes: PDF_PAGE_MAX_BYTES,
        expiresAt: new Date(now.getTime() + 60_000).toISOString(),
      }, observation.bytes, now);
      const promoted = await objects.promote(staged.stagingObjectId, scope.projectId, "capture_pdf");
      if (promoted.projectId !== scope.projectId || promoted.kind !== "capture_pdf" ||
          promoted.mimeType !== "application/pdf" || promoted.digest !== observation.digest ||
          promoted.byteLength !== observation.byteLength ||
          !await objects.bytesEqual(promoted.objectStoreId, observation.bytes))
        throw new ObjectStoreError("promotion_mismatch");
      objectStoreId = promoted.objectStoreId;
    } catch (error) {
      // Without a manifest nothing was stored: the verified PDF did not fit the contract.
      failureCode = qualified ? storageFailureCode(error) : "manifest_invalid";
      qualified = null;
    }
    manifest = qualified ?? manifestFor(scope,
      fallback(failureCode === "manifest_invalid" ? "verification_unavailable" : "storage_failed"));
  } else {
    manifest = manifestFor(scope, observation);
  }
  const digest = pdfPageManifestDigest(manifest);
  const printed = observation.outcome === "pdf" ? observation : observation.printed;
  const resources: PdfResourceEnvelope = {
    rasterByteLength: scope.raster.byteLength,
    pdfByteLength: printed?.byteLength ?? null,
    printMilliseconds: printed?.printMilliseconds ?? null,
    failureCode,
  };
  await client.query(
    `INSERT INTO capture_revision_pdf_representations
      (project_id, revision_id, capture_id, raster_artifact_id, manifest, manifest_digest, pdf_object_store_id, resource_envelope)
      VALUES ($1,$2,$3,$4,$5::jsonb,decode($6,'hex'),$7,$8::jsonb)`,
    [scope.projectId, scope.revisionId, scope.captureId, scope.raster.artifactId,
      JSON.stringify(manifest), digest.slice("sha256:".length), objectStoreId, JSON.stringify(resources)],
  );
}
