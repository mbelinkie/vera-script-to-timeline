import { createHash } from "node:crypto";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { pdfPageManifestDigest, verifyPdfPagePin, type PdfPagePinV1,
  type PdfPageRepresentationManifestV1 } from "@vera/contracts/pdf-page-representation";
import { vi } from "vitest";
import type { PresentationCaptureSelection, PresentationCaptureSelectionPort,
  readSelectedPresentationPdf } from "../src/youtube-presentation-projection.js";
import { researchId } from "../../contracts/test/issue-367-fixture.js";
import type { captureFixture } from "./youtube-presentation-capture-fixture.js";

/** Synthetic capture-service ports; callers may supply real Chromium PDF bytes.
 * The default bytes exercise the host transport, not parser qualification. */
export function presentationPdfFixture(document: ScriptDocumentV2, payloadId: string,
  raster: ReturnType<typeof captureFixture>,
  bytes: Buffer = Buffer.from("%PDF-1.7\nsynthetic selected PDF byte-port fixture\n%%EOF")) {
  const sha = "sha256:" + createHash("sha256").update(bytes).digest("hex");
  const selection: PresentationCaptureSelection = {
    reference: { kind: "draft_occurrence", projectId: document.projectId, resourceId: document.id,
      resourceVersionDigest: "sha256:" + "7".repeat(64), occurrenceId: payloadId },
    rasterArtifactId: researchId(999901),
  };
  const map = (scale: number) => ({ scaleX: scale, scaleY: scale, translateX: 0, translateY: 0 });
  const manifest = {
    schema: "vera.pdf-page-representation-manifest.v1", sourceDigest: sha,
    projectId: document.projectId, captureId: raster.pin.captureId, revisionId: raster.pin.revisionId,
    raster: { artifactId: selection.rasterArtifactId, digest: raster.pin.rasterDigest,
      byteLength: raster.png.byteLength, width: 1280, height: 2880 },
    profile: { id: researchId(999902), version: 1, digest: sha },
    logicalRegion: { x: 0, y: 0, width: 640, height: 1440 },
    viewport: { width: 640, height: 1440 }, scrollOrigin: { x: 0, y: 0 }, deviceScaleFactor: 2,
    outcome: "pdf", pdf: { version: 1, mimeType: "application/pdf", artifactId: researchId(999903),
      digest: sha, byteLength: bytes.length, pageIndex: 1, rotation: 0, userUnit: 1,
      pageBox: { x: 0, y: 0, width: 480, height: 1080 },
      logicalToRaster: map(2), logicalToPdf: map(.75), playerRect: null },
  } as const satisfies PdfPageRepresentationManifestV1;
  const pin: PdfPagePinV1 = { projectId: document.projectId, captureId: raster.pin.captureId,
    revisionId: raster.pin.revisionId, rasterArtifactId: selection.rasterArtifactId,
    rasterDigest: raster.pin.rasterDigest, manifestDigest: pdfPageManifestDigest(manifest),
    pdfArtifactId: manifest.pdf.artifactId, pdfDigest: sha };
  type Service = Parameters<typeof readSelectedPresentationPdf>[0];
  const revision = { projectId: document.projectId, revisionId: raster.pin.revisionId,
    captureId: raster.pin.captureId, status: "ready", artifact: manifest.raster };
  const service = {
    getRevision: vi.fn<Service["getRevision"]>().mockResolvedValue(
      { revision } as Awaited<ReturnType<Service["getRevision"]>>),
    readRasterArtifact: vi.fn<Service["readRasterArtifact"]>(),
    readRestrictedProvenance: vi.fn<Service["readRestrictedProvenance"]>(),
    verifyAuthoringUseDecision: vi.fn<Service["verifyAuthoringUseDecision"]>().mockResolvedValue(undefined),
    validateAuthoringReference: vi.fn<Service["validateAuthoringReference"]>().mockResolvedValue(undefined),
    readPageRepresentationManifest: vi.fn<Service["readPageRepresentationManifest"]>().mockResolvedValue({
      manifest, manifestDigest: pin.manifestDigest, resources: { rasterByteLength: raster.png.length,
        pdfByteLength: bytes.length, printMilliseconds: 1, failureCode: null },
    }),
    readPinnedPdfArtifact: vi.fn<Service["readPinnedPdfArtifact"]>().mockImplementation((expected) => Promise.resolve().then(() => {
      verifyPdfPagePin(manifest, expected, bytes);
      return { manifest, bytes };
    })),
  } satisfies Service;
  const select = vi.fn<PresentationCaptureSelectionPort>().mockResolvedValue(selection);
  return { bytes, manifest, pin, selection, service, select };
}
