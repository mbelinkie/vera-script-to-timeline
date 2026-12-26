import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { describe, expect, it } from "vitest";
import {
  PDF_PAGE_MANIFEST_SCHEMA, pdfPageManifestDigest, readPdfPageManifest, verifyPdfPagePin,
  type PdfPageRepresentationManifestV1, type PdfPagePinV1,
  RESEARCH_PDF_PAGE_MANIFEST_SCHEMA, readResearchPdfPageManifest, researchPdfPageManifestDigest,
  verifyResearchPdfPageBytes, verifyResearchPdfPageManifest, type ResearchPdfPageManifestV1, type ResearchPdfPagePinV1,
} from "../src/pdf-page-representation.js";

const bytes = Buffer.from("%PDF-1.4 synthetic descriptor bytes");
const digest = "sha256:" + createHash("sha256").update(bytes).digest("hex");
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const fixture = (): Extract<PdfPageRepresentationManifestV1, { outcome: "pdf" }> => ({
  schema: PDF_PAGE_MANIFEST_SCHEMA, sourceDigest: digest,
  projectId: id(1), captureId: id(2), revisionId: id(3),
  raster: { artifactId: id(4), digest, byteLength: 120, width: 1920, height: 4320 },
  profile: { id: id(5), version: 4, digest },
  logicalRegion: { x: 0, y: 0, width: 640, height: 1440 },
  viewport: { width: 640, height: 1440 }, scrollOrigin: { x: 0, y: 0 }, deviceScaleFactor: 3,
  outcome: "pdf",
  pdf: { version: 1, mimeType: "application/pdf", artifactId: id(6), digest, byteLength: bytes.length,
    pageIndex: 1, rotation: 0, userUnit: 1, pageBox: { x: 0, y: 0, width: 480, height: 1080 },
    logicalToRaster: { scaleX: 3, scaleY: 3, translateX: 0, translateY: 0 },
    logicalToPdf: { scaleX: 0.75, scaleY: 0.75, translateX: 0, translateY: 0 },
    playerRect: { x: 40, y: 100, width: 560, height: 315 } },
});
function pin(m: ReturnType<typeof fixture>): PdfPagePinV1 {
  return { projectId: m.projectId, captureId: m.captureId, revisionId: m.revisionId,
    rasterArtifactId: m.raster.artifactId, rasterDigest: m.raster.digest,
    manifestDigest: pdfPageManifestDigest(m), pdfArtifactId: m.pdf.artifactId, pdfDigest: m.pdf.digest };
}
const wire = new Ajv2020({ strict: true }).compile(JSON.parse(readFileSync(new URL(
  "../../../contracts/pdf-page-representation-manifest-v1.schema.json", import.meta.url), "utf8")) as object);
const researchWire = new Ajv2020({ strict: true }).compile(JSON.parse(readFileSync(new URL(
  "../../../contracts/research-pdf-page-manifest-v1.schema.json", import.meta.url), "utf8")) as object);

describe("exact Research page PDF wire contract", () => {
  const rasterBytes = Buffer.from("registered raster bytes");
  const rasterDigest = "sha256:" + createHash("sha256").update(rasterBytes).digest("hex");
  function researchFixture(): ResearchPdfPageManifestV1 {
    const m = fixture();
    return { schema: RESEARCH_PDF_PAGE_MANIFEST_SCHEMA,
      source: { kind: "research_page_revision", researchProjectId: id(11), sourceId: id(12), pageId: id(13),
        revision: 4, revisionHash: digest, captureId: id(14), rasterDigest, width: m.raster.width, height: m.raster.height },
      raster: { ...m.raster, digest: rasterDigest, byteLength: rasterBytes.length }, profile: m.profile,
      logicalRegion: m.logicalRegion, viewport: m.viewport, scrollOrigin: m.scrollOrigin, deviceScaleFactor: m.deviceScaleFactor,
      pdf: { ...m.pdf, pageIndex: 2 } };
  }
  function researchPin(m: ResearchPdfPageManifestV1): ResearchPdfPagePinV1 {
    return { source: m.source, manifestDigest: researchPdfPageManifestDigest(m), rasterArtifactId: m.raster.artifactId,
      pdfArtifactId: m.pdf.artifactId, pdfDigest: m.pdf.digest, pageIndex: m.pdf.pageIndex };
  }
  it("accepts a multi-page original pin without changing the local HTML manifest", () => {
    const m = researchFixture();
    expect(researchWire(m)).toBe(true);
    expect(readResearchPdfPageManifest(m)).toEqual(m);
    expect(verifyResearchPdfPageBytes(m, researchPin(m), rasterBytes, bytes)).toEqual(m);
    expect(researchPdfPageManifestDigest(Object.fromEntries(Object.entries(m).reverse()))).toBe(researchPdfPageManifestDigest(m));
    expect(researchWire({ ...m, objectUrl: "https://example.test" })).toBe(false);
    expect(() => readResearchPdfPageManifest({ ...m, objectUrl: "https://example.test" })).toThrow();
    expect(() => readPdfPageManifest(m)).toThrow();
  });
  it("binds separately pinned identity and registered PNG, not producer-selected artifacts", () => {
    const m = researchFixture(), p = researchPin(m);
    const other = { ...m, source: { ...m.source, researchProjectId: id(20) } };
    expect(researchWire(other)).toBe(true);
    expect(() => verifyResearchPdfPageManifest(other, { ...p, manifestDigest: researchPdfPageManifestDigest(other) })).toThrow();
    expect(() => verifyResearchPdfPageManifest(m, { ...p, rasterArtifactId: id(20) })).toThrow();
    expect(() => verifyResearchPdfPageManifest(m, { ...p, pageIndex: 1 })).toThrow();
    expect(() => verifyResearchPdfPageBytes(m, p, Buffer.from(rasterBytes).fill(0), bytes)).toThrow();
    expect(() => verifyResearchPdfPageBytes(m, p, rasterBytes, Buffer.from(bytes).fill(0))).toThrow();
    const tampered = Buffer.from(bytes);
    tampered[tampered.length - 1] = 0;
    expect(() => verifyResearchPdfPageBytes(m, p, rasterBytes, tampered)).toThrow();
  });
  it("rejects unqualified registration and unsupported pages even if the wire shape fits", () => {
    const m = researchFixture();
    const shifted = { ...m, pdf: { ...m.pdf, logicalToPdf: { ...m.pdf.logicalToPdf, translateX: 1 } } };
    expect(researchWire(shifted)).toBe(true);
    expect(() => readResearchPdfPageManifest(shifted)).toThrow();
    for (const pdf of [{ ...m.pdf, pageIndex: 0 }, { ...m.pdf, pageIndex: 101 }, { ...m.pdf, rotation: 90 },
      { ...m.pdf, userUnit: 2 }]) {
      expect(researchWire({ ...m, pdf })).toBe(false);
      expect(() => readResearchPdfPageManifest({ ...m, pdf })).toThrow();
    }
    expect(() => readResearchPdfPageManifest({ ...m, raster: { ...m.raster, width: m.raster.width + 1 } })).toThrow();
  });
});

describe("immutable PDF representation", () => {
  it("accepts strict separate wire metadata and verifies exact pinned bytes", () => {
    const m = fixture();
    expect(wire(m)).toBe(true);
    expect(readPdfPageManifest(m)).toEqual(m);
    expect(verifyPdfPagePin(m, pin(m), bytes)).toEqual(m.pdf);
    expect(pdfPageManifestDigest(Object.fromEntries(Object.entries(m).reverse()))).toBe(pdfPageManifestDigest(m));
    expect(wire({ ...m, url: "https://example.test" })).toBe(false);
    expect(() => readPdfPageManifest({ ...m, url: "https://example.test" })).toThrow();
  });
  it("refuses a changed pin, length, bytes, or identity rather than switching formats", () => {
    const m = fixture(), p = pin(m);
    for (const [key, changed] of Object.entries(p)) {
      expect(() => verifyPdfPagePin(m, { ...p, [key]: changed + "0" }, bytes)).toThrow();
    }
    expect(() => verifyPdfPagePin(m, p, Buffer.from(bytes).fill(0))).toThrow();
    expect(() => verifyPdfPagePin(m, p, bytes.subarray(1))).toThrow();
    const { pdf, ...base } = m;
    void pdf;
    const fallback = { ...base, outcome: "raster_only", reason: "scope_unproven" };
    expect(wire(fallback)).toBe(true);
    expect(readPdfPageManifest(fallback)).toEqual(fallback);
    expect(() => verifyPdfPagePin(fallback, p, bytes)).toThrow();
  });
  it("refuses unqualified geometry and inconsistent registration", () => {
    const m = fixture();
    const edits = [
      { ...m, scrollOrigin: { x: 0, y: 1 } },
      { ...m, raster: { ...m.raster, width: 1921 } },
      { ...m, viewport: { width: 641, height: 1440 } },
      { ...m, pdf: { ...m.pdf, pageBox: { ...m.pdf.pageBox, width: 479 } } },
      { ...m, pdf: { ...m.pdf, pageBox: { ...m.pdf.pageBox, x: 1 } } },
      { ...m, pdf: { ...m.pdf, rotation: 90 } },
      { ...m, pdf: { ...m.pdf, userUnit: 2 } },
      { ...m, pdf: { ...m.pdf, pageIndex: 2 } },
      { ...m, pdf: { ...m.pdf, byteLength: 16 * 1024 * 1024 + 1 } },
      { ...m, pdf: { ...m.pdf, artifactId: m.raster.artifactId } },
      { ...m, pdf: { ...m.pdf, playerRect: { x: 40, y: 100, width: 601, height: 315 } } },
      { ...m, pdf: { ...m.pdf, logicalToRaster: { ...m.pdf.logicalToRaster, scaleX: 0 } } },
      { ...m, pdf: { ...m.pdf, logicalToPdf: { ...m.pdf.logicalToPdf, translateY: 1 } } },
      { ...m, pdf: { ...m.pdf, logicalToPdf: { ...m.pdf.logicalToPdf, scaleX: Infinity } } },
    ];
    for (const edit of edits) expect(() => readPdfPageManifest(edit)).toThrow();
  });
});
