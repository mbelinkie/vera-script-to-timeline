import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PNG } from "pngjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PDF_PAGE_MANIFEST_SCHEMA, pdfPageManifestDigest, type PdfPageRepresentationManifestV1 } from "@vera/contracts/pdf-page-representation";
import { sha256 } from "../src/crypto.js";
import { LinuxPdfCropSandbox, PDF_CROP_LIMITS, PdfCropRefusal, type PdfCropCommand,
  type PdfCropSandbox, type PdfCropSession, type PdfCropUsage } from "../src/pdf-crop-sandbox.js";
import { materializePinnedPdfCrop, planPdfCrop, type MaterializePdfCropOptions } from "../src/pdf-crop-worker.js";

/* eslint-disable @typescript-eslint/require-await -- Asynchronous fakes mirror the real worker and authorization ports. */

const PROJECT = "00000000-0000-4000-8000-000000000001";
const CAPTURE = "00000000-0000-4000-8000-000000000002";
const REVISION = "00000000-0000-4000-8000-000000000003";
const RASTER = "00000000-0000-4000-8000-000000000004";
const PDF = "00000000-0000-4000-8000-000000000005";
const PROFILE = "00000000-0000-4000-8000-000000000006";
const VERSION = sha256("current draft");

/** Small genuine PDF: no browser, network, user data or third-party fonts. */
function fixturePdf(): Buffer {
  const content = "1 1 1 rg 0 0 480 1080 re f\n0 0 1 rg 0 700 480 180 re f\n0 0 0 rg BT /F1 12 Tf 16 1040 Td (VERIFIED TEXT) Tj ET\n";
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 1080] /CropBox [0 0 480 1080] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>", `<< /Length ${Buffer.byteLength(content)} >>\nstream\n${content}endstream`];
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

describe("bounded PDF crop Build entry point", () => {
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

  // Explicit deployment qualification only: the ordinary suite does not
  // install Poppler, provision cgroups, or count this skip as acceptance.
  it.skipIf(process.env.VERA_PDF_CROP_QUALIFY !== "1")("renders actual Poppler tight/wide crops and replays in fresh sandboxes", async () => {
    const required = (name: string) => {
      const value = process.env[name];
      if (!value) throw new Error(`Missing qualification setting ${name}`);
      return value;
    };
    const settings = { runtimeRoot: required("VERA_PDF_CROP_RUNTIME_ROOT"), runtimeDigest: required("VERA_PDF_CROP_RUNTIME_DIGEST"),
      bubblewrapPath: required("VERA_PDF_CROP_BWRAP"), delegatedCgroup: required("VERA_PDF_CROP_CGROUP") };
    const f = await setup(), reopened = await setup();
    for (const request of [tight, wide]) {
      const first = await materializePinnedPdfCrop({ ...f.options, ...request, sandbox: new LinuxPdfCropSandbox(settings) });
      const replay = await materializePinnedPdfCrop({ ...reopened.options, ...request, sandbox: new LinuxPdfCropSandbox(settings) });
      expect(first.verified.digest).toBe(replay.verified.digest);
      expect(first.reused).toBe(false); expect(replay.reused).toBe(false);
      const png = PNG.sync.read(await readFile(first.path));
      const pixel = (x: number, y: number) => [...png.data.subarray((y * png.width + x) * 4, (y * png.width + x) * 4 + 4)];
      if (request === wide) {
        expect(pixel(500, 500)).toEqual([255, 255, 255, 255]);
        expect(pixel(500, 600)).toEqual([0, 0, 255, 255]);
      } else expect(png.data.some((value, i) => i % 4 !== 3 && value < 64)).toBe(true);
      process.stdout.write(`${JSON.stringify({ crop: request.crop, digest: first.verified.digest, usage: first.usage, replay: replay.usage })}\n`);
    }
  }, 60_000);
});
