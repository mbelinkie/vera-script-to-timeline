import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicPageCaptureProvenanceV1 } from "@vera/contracts";
import type { CompilerDependenciesV2, LocalPageCaptureIdentityV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { PDF_PAGE_MANIFEST_SCHEMA, pdfPageManifestDigest } from "@vera/contracts/pdf-page-representation";
import provenanceFixture from "../../../tests/data/issue_39_public_page_capture/provenance-revision-observation.json" with { type: "json" };
import { canonicalJson, sha256, type JsonValue } from "../src/crypto.js";
import { buildOrdinaryPdfDeliveries, ORDINARY_PDF_BUILD_SCHEMA, sandboxPdfInspector, serveOrdinaryPdfBuild,
  type OrdinaryPdfBuildCall, type OrdinaryPdfBuildJob } from "../src/ordinary-pdf-build.js";
import type { PdfCropSandbox } from "../src/pdf-crop-sandbox.js";
import { CAPTURE_PROFILE_V2 } from "../src/profile.js";
import { paintingSandbox } from "./support/ordinary-pdf-build-host.js";

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

const word = { x: 600.13, y: 300.37, width: 40.21, height: 12.7 };
const pageWords = { width: 1440, height: 810, pages: 1, words: [word] };

/** One screen captured by #1872's guarded route, answered by a synthetic host. */
async function localJob() {
  const golden = JSON.parse(await readFile(new URL("../../../tests/data/authoring_v2/issue_173/compiler/visual-only-capture-still-25fps-default.input.golden.json", import.meta.url), "utf8")) as
    { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
  const { document, dependencies } = golden, projectId = document.projectId;
  const block = document.activeDraft.blocks[0]!;
  if (block.type !== "visual_only" || block.payload.source.kind !== "capture_revision") throw new Error("fixture");
  const { captureId, revisionId } = block.payload.source;
  const raster = PNG.sync.write(Object.assign(new PNG({ width: 3840, height: 2160 }), { data: Buffer.alloc(3840 * 2160 * 4, 255) }));
  const value = structuredClone(provenanceFixture) as unknown as PublicPageCaptureProvenanceV1;
  const output = value.output!, committedAt = output.committedAt;
  Object.assign(value.identity, { projectId, captureId, revisionId });
  Object.assign(value.request, { captureProfileDigest: CAPTURE_PROFILE_V2.profileDigest });
  Object.assign(output.raster, { digest: sha256(raster), byteLength: raster.length });
  const provenance = Buffer.from(canonicalJson(value as unknown as JsonValue));
  const artifact = { artifactId: output.raster.artifactId, projectId, kind: "capture_raster", accessClass: "project_visual",
    mimeType: "image/png", digest: sha256(raster), byteLength: raster.length, width: 3840, height: 2160 };
  const provenanceArtifact = { artifactId: "77777777-7777-4777-8777-777777777772", projectId, kind: "capture_provenance",
    accessClass: "restricted_provenance", mimeType: "application/json", digest: sha256(provenance), byteLength: provenance.length };
  const revision = { projectId, captureId, revisionId, jobId: value.identity.jobId, status: "ready", warningCodes: [], committedAt,
    profileDigest: CAPTURE_PROFILE_V2.profileDigest, settingsDigest: value.request.settingsDigest,
    artifact, provenance: provenanceArtifact };
  const identity: LocalPageCaptureIdentityV2 = { schema: "vera.local-page-capture.v1", projectId, captureId, revisionId,
    artifactId: artifact.artifactId, rasterDigest: artifact.digest, byteLength: artifact.byteLength,
    provenanceId: provenanceArtifact.artifactId, provenanceDigest: provenanceArtifact.digest,
    profileId: CAPTURE_PROFILE_V2.profileId, profileVersion: 2, profileDigest: CAPTURE_PROFILE_V2.profileDigest,
    settingsDigest: revision.settingsDigest, width: 3840, height: 2160, viewportWidth: 1920, viewportHeight: 1080,
    deviceScaleFactor: 2, region: { x: 0, y: 0, width: 3840, height: 2160 }, committedAt, warningCodes: [], status: "ready",
    selectionReferenceDigest: document.liveContentHash };
  block.payload.source = { kind: "capture_revision", captureId, revisionId, identity };
  block.payload.pageFraming = { startPercent: 0, endPercent: 100, target: { kind: "auto" } };
  // A neighbour that the older route would have captured from the web.
  document.activeDraft.blocks.push({ ...structuredClone(block), id: "00000000-0000-4000-8000-0000000000aa", orderKey: "a1",
    payload: { kind: "visual", payloadId: "00000000-0000-4000-8000-0000000000ab", pictureKind: "capture",
      source: { kind: "url", url: "https://example.org/never" }, audioPolicy: "mute", framingPolicy: "contain" } });

  const pdf = Buffer.from("%PDF-1.4\nsynthetic one-screen original\n");
  const affine = (scale: number) => ({ scaleX: scale, scaleY: scale, translateX: 0, translateY: 0 });
  const manifest = { schema: PDF_PAGE_MANIFEST_SCHEMA, sourceDigest: sha256("source"), projectId, captureId, revisionId,
    raster: { artifactId: artifact.artifactId, digest: artifact.digest, byteLength: raster.length, width: 3840, height: 2160 },
    profile: { id: CAPTURE_PROFILE_V2.profileId, version: 2, digest: CAPTURE_PROFILE_V2.profileDigest },
    logicalRegion: { x: 0, y: 0, width: 1920, height: 1080 }, viewport: { width: 1920, height: 1080 }, scrollOrigin: { x: 0, y: 0 },
    deviceScaleFactor: 2, outcome: "pdf", pdf: { version: 1, mimeType: "application/pdf", artifactId: "77777777-7777-4777-8777-777777777773",
      digest: sha256(pdf), byteLength: pdf.length, pageIndex: 1, pageBox: { x: 0, y: 0, width: 1440, height: 810 }, rotation: 0,
      userUnit: 1, logicalToRaster: affine(2), logicalToPdf: affine(0.75), playerRect: null } };
  const pin = { projectId, captureId, revisionId, rasterArtifactId: artifact.artifactId, rasterDigest: artifact.digest,
    manifestDigest: pdfPageManifestDigest(manifest), pdfArtifactId: manifest.pdf.artifactId, pdfDigest: manifest.pdf.digest };
  const state = { allowed: true };
  const call = vi.fn<OrdinaryPdfBuildCall>(method => {
    if (!state.allowed) return Promise.reject(new Error("revoked"));
    switch (method) {
      case "capture.getRevision": return Promise.resolve({ revision });
      case "capture.readRasterArtifact": return Promise.resolve({ descriptor: artifact, bytes: raster });
      case "capture.readRestrictedProvenance": return Promise.resolve({ descriptor: provenanceArtifact, bytes: provenance });
      case "capture.readPinnedPdfArtifact": return Promise.resolve({ manifest, bytes: pdf });
      default: return Promise.reject(new Error(`unexpected ${method}`));
    }
  });
  const descriptor = { ...dependencies.occurrenceResolutions[0]!, selectedPage: identity };
  descriptor.sourceSnapshot = { ...descriptor.sourceSnapshot, contentHash: artifact.digest };
  const at = (numerator: number) => ({ numerator, denominator: 25 });
  const canvas = { x: 0, y: 0, width: 1920, height: 1080 };
  const geometry = { source: { x: 1500.375, y: 750.0625, width: 320, height: 180 }, compositor: canvas, footprint: canvas };
  const projectRoot = await mkdtemp(join(tmpdir(), "vera-pdf-build-")); roots.push(projectRoot);
  const job: OrdinaryPdfBuildJob = { schema: ORDINARY_PDF_BUILD_SCHEMA, projectRoot, principal: { principalKind: "user", principalId: projectId },
    document, occurrenceResolutions: [descriptor], requests: [{ payloadId: block.payload.payloadId,
      source: { kind: "local", saved: { pin, selectionReferenceDigest: document.liveContentHash } },
      plan: { plannerInput: { clock: { in: at(0), out: at(2), fps: { numerator: 25, denominator: 1 } }, output: { width: 1920, height: 1080 },
        authorizedSource: { x: 0, y: 0, width: 3840, height: 2160 }, sampling: "nearest", boundaryFill: "black",
        intervals: [{ kind: "native", proof: "monotone-axis-aligned", start: at(0), end: at(2),
          knots: [{ at: at(0), geometry }, { at: at(2), geometry }] }] },
      cameraFrames: [0, 1].map(frame => ({ frame, geometry })),
      mattes: [{ firstFrame: 0, endFrame: 2, pdfDigest: pin.pdfDigest, pageIndex: 1, words: [{ id: "word", ...word }] }] } }] };
  return { job, call, state, identity };
}

function box(png: PNG, inside: (offset: number) => boolean) {
  let left = png.width, top = png.height, right = 0, bottom = 0;
  for (let y = 0; y < png.height; y++) for (let x = 0; x < png.width; x++) if (inside((y * png.width + x) * 4)) {
    left = Math.min(left, x); top = Math.min(top, y); right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
  }
  return [left, top, right, bottom];
}

describe("ordinary PDF Build process", () => {
  it("prepares one exact local capture, asks the host for every read and never touches its web neighbour", async () => {
    const h = await localJob();
    const { deliveries, mediaPaths } = await buildOrdinaryPdfDeliveries(h.job, paintingSandbox(pageWords), h.call);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]!.pin).toMatchObject({ selectedPage: h.identity, pageIndex: 1 });
    const segment = deliveries[0]!.segments[0]!;
    if (segment.kind !== "still") throw new Error("expected a still");
    const read = async (key: string) => PNG.sync.read(await readFile(mediaPaths[`ordinary-pdf:${h.job.requests[0]!.payloadId}:0:${key}`]!));
    const picture = await read("picture"), matte = await read("matte:0");
    const ink = box(picture, i => picture.data[i]! < 128), opening = box(matte, i => matte.data[i + 3] === 0);
    expect({ width: matte.width, height: matte.height }).toEqual({ width: picture.width, height: picture.height });
    opening.forEach((edge, i) => expect(Math.abs(edge - ink[i]!)).toBeLessThanOrEqual(1));
    expect(opening[0]!).toBeLessThanOrEqual(ink[0]!);
    expect(opening[3]!).toBeGreaterThanOrEqual(ink[3]!);
    expect(new Set(h.call.mock.calls.map(([method]) => method))).toEqual(new Set(["capture.getRevision",
      "capture.readRasterArtifact", "capture.readRestrictedProvenance", "capture.readPinnedPdfArtifact"]));
  }, 60_000);

  it("reports a fixed code over the pipe when access is withdrawn, never the host's reason", async () => {
    const h = await localJob();
    const input = new PassThrough(), output = new PassThrough();
    let text = "";
    output.on("data", (chunk: Buffer) => {
      text += chunk.toString();
      for (const line of chunk.toString().trim().split("\n")) {
        const message = JSON.parse(line) as { id?: number };
        if (message.id !== undefined) input.write(JSON.stringify({ id: message.id, refused: true }) + "\n");
      }
    });
    input.write(JSON.stringify(h.job) + "\n");
    expect(await serveOrdinaryPdfBuild(input, output, () => paintingSandbox(pageWords))).toBe(false);
    expect(JSON.parse(text.trim().split("\n").at(-1)!)).toEqual({ refused: "preparation_refused" });
  }, 30_000);

  it("measures the selected page once in the pinned parser and refuses anything it cannot read", async () => {
    const sandbox = paintingSandbox({ width: 612, height: 792, pages: 3, words: [] });
    const run = vi.spyOn(sandbox, "run");
    const inspect = sandboxPdfInspector(sandbox), bytes = Buffer.from("%PDF-1.4\nplain");
    const expected = { pageIndex: 2, pageCount: 3, encrypted: false, rotation: 0, userUnit: 1,
      mediaBox: { x: 0, y: 0, width: 612, height: 792 }, cropBox: { x: 0, y: 0, width: 612, height: 792 } };
    expect(await inspect(bytes, 2)).toEqual(expected);
    expect(await inspect(Buffer.from(bytes), 2)).toEqual(expected);
    expect(run).toHaveBeenCalledTimes(1);
    for (const hidden of ["%PDF-1.5\n/Type /ObjStm ", "%PDF-1.6\n/UserUnit 2 ", "not a pdf"])
      await expect(inspect(Buffer.from(hidden), 1)).rejects.toMatchObject({ code: "unsupported_pdf" });
    const silent: PdfCropSandbox = { runtimeDigest: sha256("runtime"), run: async operation => ({
      result: await operation({ execute: command => Promise.resolve({ stdout: Buffer.from("Pages: 1\n"), stderr:
        command.args[0] === "-v" ? Buffer.from("pdfinfo version 26.05.0\n") : Buffer.alloc(0) }) }),
      usage: { wallMs: 1, cpuMs: 1, peakBytes: 1 } }) };
    // The version line lands on stderr first, so only the missing boxes refuse here.
    await expect(sandboxPdfInspector(silent)(bytes, 1)).rejects.toMatchObject({ code: "unsupported_pdf_geometry" });
  });
});
