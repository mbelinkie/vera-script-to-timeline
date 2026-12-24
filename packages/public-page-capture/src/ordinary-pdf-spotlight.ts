/** Ordinary Build-only adaptation. All camera samples and word selections come
 * from the trusted ordinary compiler/evidence host, never from URL acquisition
 * or the YouTube presentation evaluator. No Resolve/native write lives here. */
import { join } from "node:path";
import { PNG } from "pngjs";
import { isDeepStrictEqual } from "node:util";
import { planPdfSpotlightRaster, rasterFrameSourceSeconds, type RasterPlannerInput, type EvaluatedRasterGeometry,
  type StillRaster, type RasterRect } from "@vera/contracts/pdf-spotlight-raster-planner";
import type { PageAffine } from "@vera/contracts/pdf-page-representation";
import { derivePdfSpotlightMatte, type PdfMatteInput, type PdfWordRect, type DerivationParameters } from "@vera/spotlight-matte";
import { cropSourcePin, inspectPinnedPdfCropSource, materializePinnedPdfCrop, snapshotCropAuthority,
  type AnyPdfCropAuthority, type CropSourcePin, type MaterializedPdfCrop, type QualifiedPdfCropManifest } from "./pdf-crop-worker.js";
import { materializePinnedPdfSequence, type MaterializedPdfSequence, type PdfSequenceBuildBudget } from "./pdf-spotlight-sequence.js";
import { PDF_CROP_LIMITS } from "./pdf-crop-sandbox.js";
import { ProjectWebpageStillStore } from "./prep-media.js";
import { canonicalJson, sha256, type JsonValue } from "./crypto.js";

export interface OrdinaryPdfMatteSpan {
  readonly firstFrame: number;
  readonly endFrame: number;
  /** Exact confirmed PDF-point geometry; never a registered PNG's OCR boxes. */
  readonly pdfDigest: string;
  readonly pageIndex: number;
  readonly words: readonly PdfWordRect[];
  readonly parameters?: DerivationParameters;
}
export interface OrdinaryPdfSpotlightPlan {
  readonly plannerInput: RasterPlannerInput;
  readonly evaluateFrame: (seconds: number, frame: number) => EvaluatedRasterGeometry;
  readonly mattes: readonly OrdinaryPdfMatteSpan[];
}
type FrameSpan = { readonly firstFrame: number; readonly endFrame: number };
export type OrdinaryPdfMatte = FrameSpan & {
  readonly path: string; readonly digest: string; readonly width: number; readonly height: number;
  readonly receipt: ReturnType<typeof derivePdfSpotlightMatte>["receipt"];
};
export type OrdinaryPdfSegment = FrameSpan & (
  | { readonly kind: "fill"; readonly boundaryFill: RasterPlannerInput["boundaryFill"] }
  | { readonly kind: "still"; readonly picture: MaterializedPdfCrop; readonly sourceToDerived: PageAffine;
      readonly sourceCoverage: RasterRect; readonly mattes: readonly OrdinaryPdfMatte[] }
  | { readonly kind: "sequence"; readonly picture: MaterializedPdfSequence; readonly cameraBaked: true;
      readonly mattes: readonly OrdinaryPdfMatte[] }
);
export interface OrdinaryPdfSpotlightDelivery {
  readonly pin: CropSourcePin;
  readonly clock: RasterPlannerInput["clock"];
  readonly output: RasterPlannerInput["output"];
  readonly boundaryFill: RasterPlannerInput["boundaryFill"];
  readonly cameraFrames: readonly { readonly frame: number; readonly geometry: EvaluatedRasterGeometry }[];
  readonly segments: readonly OrdinaryPdfSegment[];
}

/** Snap OUT on one integer logical-pixel grid; never request a less sharp crop.
 * The renderer may refuse a rounded request beyond its qualified caps. */
function stillRequest(manifest: QualifiedPdfCropManifest, raster: StillRaster) {
  const map = manifest.pdf.logicalToRaster;
  const density = Math.ceil(raster.scale * Math.max(map.scaleX, map.scaleY));
  const width = manifest.logicalRegion.width * density, height = manifest.logicalRegion.height * density;
  if (!Number.isSafeInteger(density) || density <= 0 || density > 48 ||
      !Number.isSafeInteger(width) || !Number.isSafeInteger(height))
    throw new Error("Ordinary PDF still exceeds the qualified crop grid; reduce magnification.");
  const clip = raster.sourceClip;
  const x0 = Math.max(0, Math.floor((clip.x - map.translateX) / map.scaleX * density));
  const y0 = Math.max(0, Math.floor((clip.y - map.translateY) / map.scaleY * density));
  const x1 = Math.min(width, Math.ceil((clip.x + clip.width - map.translateX) / map.scaleX * density));
  const y1 = Math.min(height, Math.ceil((clip.y + clip.height - map.translateY) / map.scaleY * density));
  const x = x0 / density, y = y0 / density;
  return { crop: { x, y, width: Math.min((x1 - x0) / density, manifest.logicalRegion.width - x),
    height: Math.min((y1 - y0) / density, manifest.logicalRegion.height - y) },
    raster: { width: x1 - x0, height: y1 - y0 } };
}

export async function prepareOrdinaryPdfSpotlight(authorityInput: AnyPdfCropAuthority, input: OrdinaryPdfSpotlightPlan,
  budget: PdfSequenceBuildBudget): Promise<OrdinaryPdfSpotlightDelivery> {
  const authority = snapshotCropAuthority(authorityInput);
  const plannerInput = structuredClone(input.plannerInput), selections = structuredClone(input.mattes);
  const plan = planPdfSpotlightRaster(plannerInput);
  if (!plan.ok) throw new Error(`Ordinary PDF Spotlight: ${plan.reason}`);
  // Bound the per-frame frozen compiler payload before allocating its sample list.
  if (plan.plan.frameCount > 6000) throw new Error("Ordinary PDF Spotlight exceeds the 6000-frame compiler delivery envelope; split the occurrence.");
  const manifest = await inspectPinnedPdfCropSource(authority);
  if (!isDeepStrictEqual(plannerInput.authorizedSource, { x: 0, y: 0, width: manifest.raster.width, height: manifest.raster.height }))
    throw new Error("Ordinary PDF Spotlight source extent differs from the registered page.");
  const pdf = manifest.pdf;
  let previousEnd = 0;
  for (const selection of selections) {
    if (!Number.isSafeInteger(selection.firstFrame) || !Number.isSafeInteger(selection.endFrame) ||
        selection.firstFrame < previousEnd || selection.endFrame <= selection.firstFrame ||
        selection.endFrame > plan.plan.frameCount || selection.pdfDigest !== pdf.digest || selection.pageIndex !== pdf.pageIndex)
      throw new Error("Ordinary PDF Spotlight selection does not match its frozen page or frame range.");
    previousEnd = selection.endFrame;
  }
  const pin = cropSourcePin(authority);
  const identity = "researchPin" in pin ? { captureId: pin.researchPin.source.captureId, revisionId: pin.researchPin.source.revisionHash } : { captureId: pin.captureId, revisionId: pin.revisionId };
  const store = new ProjectWebpageStillStore(join(authority.projectRoot, "Media"), "Pinned PDF Mattes");
  const matte = async (span: OrdinaryPdfMatteSpan, frames: FrameSpan, picture: PdfMatteInput["picture"],
    mapping: PdfMatteInput["mapping"]): Promise<OrdinaryPdfMatte> => {
    authority.signal?.throwIfAborted();
    const derived = derivePdfSpotlightMatte({ picture, mapping, words: span.words, pdfDigest: pdf.digest,
      pageIndex: pdf.pageIndex, pageBox: pdf.pageBox, logicalToPdf: pdf.logicalToPdf, logicalToRaster: pdf.logicalToRaster,
      ...(span.parameters ? { parameters: span.parameters } : {}) });
    // Identical page and picture bytes may belong to different immutable
    // observations; retained store receipts must not alias across pins.
    const key = sha256(canonicalJson([pin, derived.receiptJson] as unknown as JsonValue));
    const png = new PNG({ width: picture.width, height: picture.height });
    png.data.fill(0);
    for (let i = 0; i < derived.matte.alpha.length; i++) png.data[i * 4 + 3] = derived.matte.alpha[i]!;
    const bytes = PNG.sync.write(png);
    const digest = sha256(bytes);
    const record = { schemaVersion: "webpage-capture-still/v1" as const, projectId: pin.projectId,
      canonicalUrlDigest: key, ...identity, artifactId: key, digest, byteLength: bytes.length };
    // The store verifies the exact digest and bytes even on retained replay.
    const retained = await store.readBounded(pin.projectId, key, PDF_CROP_LIMITS.outputBytes);
    if (!retained) budget.reserve(bytes.length);
    try {
      await inspectPinnedPdfCropSource(authority);
      const path = await store.publish(record, bytes, { maxBytes: PDF_CROP_LIMITS.outputBytes,
        ...(authority.signal ? { signal: authority.signal } : {}) });
      return { ...frames, path, digest, width: picture.width, height: picture.height, receipt: derived.receipt };
    } catch (error) {
      if (!retained) budget.release(bytes.length);
      throw error;
    }
  };
  // Lock the exact evaluator samples once. In particular a reused sequence
  // must not be evaluated differently from the original background and overlays.
  const explicit = new Map(plannerInput.intervals.flatMap(interval => interval.kind === "frames"
    ? interval.frames.map(sample => [sample.frame, sample.geometry] as const) : []));
  const cameraFrames = Array.from({ length: plan.plan.frameCount }, (_, frame) => ({
    frame, geometry: structuredClone(explicit.get(frame) ?? input.evaluateFrame(rasterFrameSourceSeconds(plannerInput.clock, frame), frame)),
  }));
  const segments: OrdinaryPdfSegment[] = [];
  for (const segment of plan.plan.intervals) {
    authority.signal?.throwIfAborted();
    const frames = { firstFrame: segment.firstFrame, endFrame: segment.endFrame };
    if (segment.kind === "fill") {
      segments.push({ ...frames, kind: "fill", boundaryFill: plannerInput.boundaryFill });
    } else if (segment.kind === "still") {
      const picture = await materializePinnedPdfCrop({ ...authority, ...stillRequest(manifest, segment.raster), budget });
      const { effectiveCrop: crop } = picture.geometry, map = pdf.logicalToRaster;
      const dx = picture.verified.width / crop.width, dy = picture.verified.height / crop.height;
      const sourceToDerived = { scaleX: dx / map.scaleX, scaleY: dy / map.scaleY,
        translateX: -dx * (crop.x + map.translateX / map.scaleX), translateY: -dy * (crop.y + map.translateY / map.scaleY) };
      const sourceCoverage = { x: crop.x * map.scaleX + map.translateX, y: crop.y * map.scaleY + map.translateY,
        width: crop.width * map.scaleX, height: crop.height * map.scaleY };
      const mattes: OrdinaryPdfMatte[] = [];
      for (const s of selections) {
        const firstFrame = Math.max(s.firstFrame, frames.firstFrame), endFrame = Math.min(s.endFrame, frames.endFrame);
        if (firstFrame < endFrame) mattes.push(await matte(s, { firstFrame, endFrame },
          { hash: picture.verified.digest, width: picture.verified.width, height: picture.verified.height },
          { kind: "still", effectiveCrop: crop }));
      }
      segments.push({ ...frames, kind: "still", picture, sourceToDerived, sourceCoverage, mattes });
    } else {
      const picture = await materializePinnedPdfSequence({ ...authority, plannerInput, firstFrame: segment.firstFrame,
        evaluateFrame: (_seconds, frame) => cameraFrames[frame]!.geometry, budget });
      const mattes: OrdinaryPdfMatte[] = [];
      for (const frame of picture.manifest.frames) {
        const selected = selections.find(s => s.firstFrame <= frame.frame && frame.frame < s.endFrame);
        if (selected) mattes.push(await matte(selected, { firstFrame: frame.frame, endFrame: frame.frame + 1 },
          { hash: frame.digest, width: frame.width, height: frame.height },
          { kind: "sequence", ...frame.geometry, authorizedSource: plannerInput.authorizedSource }));
      }
      segments.push({ ...frames, kind: "sequence", picture, cameraBaked: true, mattes });
    }
  }
  await inspectPinnedPdfCropSource(authority);
  return { pin, clock: plannerInput.clock, output: plannerInput.output, boundaryFill: plannerInput.boundaryFill, cameraFrames, segments };
}
