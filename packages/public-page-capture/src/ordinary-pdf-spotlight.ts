/** Ordinary Build-only adaptation. All camera samples and word selections come
 * from the trusted ordinary compiler/evidence host, never from URL acquisition
 * or the YouTube presentation evaluator. No Resolve/native write lives here. */
import { join } from "node:path";
import { PNG } from "pngjs";
import { isDeepStrictEqual } from "node:util";
import { PDF_RASTER_LIMITS, planPdfSpotlightRaster, rasterFrameSourceSeconds, type Rational, type RasterPlannerInput,
  type EvaluatedRasterGeometry } from "@vera/contracts/pdf-spotlight-raster-planner";
import { derivePdfSpotlightMatte, type PdfMatteInput, type PdfWordRect, type DerivationParameters } from "@vera/spotlight-matte";
import { inspectSpotlightSource, snapshotSpotlightAuthority, spotlightPin,
  type SpotlightAuthority, type SpotlightPin } from "./saved-page-spotlight.js";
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
/** One output-sized picture for every frame of a segment whose camera is still. */
export interface OrdinaryPdfHeldPicture {
  readonly path: string;
  readonly verified: { readonly digest: string; readonly width: number; readonly height: number };
  readonly reused: boolean;
}
export type OrdinaryPdfSegment = FrameSpan & (
  | { readonly kind: "fill"; readonly boundaryFill: RasterPlannerInput["boundaryFill"] }
  | { readonly kind: "still"; readonly picture: OrdinaryPdfHeldPicture; readonly cameraBaked: true;
      readonly mattes: readonly OrdinaryPdfMatte[] }
  | { readonly kind: "sequence"; readonly picture: MaterializedPdfSequence; readonly cameraBaked: true;
      readonly mattes: readonly OrdinaryPdfMatte[] }
);
export interface OrdinaryPdfSpotlightDelivery {
  readonly pin: SpotlightPin;
  readonly clock: RasterPlannerInput["clock"];
  readonly output: RasterPlannerInput["output"];
  readonly boundaryFill: RasterPlannerInput["boundaryFill"];
  readonly cameraFrames: readonly { readonly frame: number; readonly geometry: EvaluatedRasterGeometry }[];
  readonly segments: readonly OrdinaryPdfSegment[];
}

/** A shorter pause inside a move stays in the move, so it adds no extra clip. */
const HELD_FRAMES = 24;

/** Split drawn frames where the camera starts or stops, and at the cap for one
 * image sequence. Nothing downstream needs a camera of its own. */
function cameraRuns({ firstFrame, endFrame }: FrameSpan,
  cameraFrames: OrdinaryPdfSpotlightDelivery["cameraFrames"]): (FrameSpan & { readonly held: boolean })[] {
  const runs: { firstFrame: number; endFrame: number; held: boolean }[] = [];
  for (let first = firstFrame, end; first < endFrame; first = end) {
    const camera = cameraFrames[first]!.geometry;
    for (end = first + 1; end < endFrame && isDeepStrictEqual(cameraFrames[end]!.geometry, camera);) end++;
    const held = end - first >= HELD_FRAMES || (first === firstFrame && end === endFrame);
    const last = runs.at(-1);
    if (!held && last && !last.held) last.endFrame = end;
    else runs.push({ firstFrame: first, endFrame: end, held });
  }
  return runs.flatMap(run => run.held ? [run] : chunks(run).map(chunk => ({ ...chunk, held: false })));
}
function chunks({ firstFrame, endFrame }: FrameSpan): FrameSpan[] {
  const result: FrameSpan[] = [];
  for (let first = firstFrame; first < endFrame; first += PDF_RASTER_LIMITS.sequenceFrames)
    result.push({ firstFrame: first, endFrame: Math.min(endFrame, first + PDF_RASTER_LIMITS.sequenceFrames) });
  return result;
}
/** Lowest terms, as every rational in a frozen Build must be. */
function reduced(numerator: bigint, denominator: bigint): Rational {
  let a = numerator, b = denominator;
  while (b) [a, b] = [b, a % b];
  return { numerator: Number(numerator / a), denominator: Number(denominator / a) };
}
/** The exact source time of one output frame. */
const frameTime = ({ in: start, fps }: RasterPlannerInput["clock"], frame: number): Rational =>
  reduced(BigInt(start.numerator) * BigInt(fps.numerator) + BigInt(frame) * BigInt(fps.denominator) * BigInt(start.denominator),
    BigInt(start.denominator) * BigInt(fps.numerator));

export async function prepareOrdinaryPdfSpotlight(authorityInput: SpotlightAuthority, input: OrdinaryPdfSpotlightPlan,
  budget: PdfSequenceBuildBudget): Promise<OrdinaryPdfSpotlightDelivery> {
  const authority = snapshotSpotlightAuthority(authorityInput);
  const requested = structuredClone(input.plannerInput), selections = structuredClone(input.mattes);
  // Long moves are split below, then every drawn part meets the normal frame cap.
  const plan = planPdfSpotlightRaster(requested, Number.MAX_SAFE_INTEGER);
  if (!plan.ok) throw new Error(`Ordinary PDF Spotlight: ${plan.reason}`);
  const lowest = (value: Rational) => reduced(BigInt(value.numerator), BigInt(value.denominator));
  const { clock } = requested;
  const plannerInput: RasterPlannerInput = { ...requested,
    clock: { in: lowest(clock.in), out: lowest(clock.out), fps: lowest(clock.fps) } };
  // Bound the per-frame frozen compiler payload before allocating its sample list.
  if (plan.plan.frameCount > 6000) throw new Error("Ordinary PDF Spotlight exceeds the 6000-frame compiler delivery envelope; split the occurrence.");
  const manifest = await inspectSpotlightSource(authority);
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
  const pin = spotlightPin(authority);
  const identity = "savedPagePin" in pin ? { captureId: pin.savedPagePin.savedPageId, revisionId: pin.savedPagePin.digest } : "researchPin" in pin ? { captureId: pin.researchPin.source.captureId, revisionId: pin.researchPin.source.revisionHash } : { captureId: pin.captureId, revisionId: pin.revisionId };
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
      await inspectSpotlightSource(authority);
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
  const spans = plan.plan.intervals.flatMap(({ kind, firstFrame, endFrame }): (FrameSpan & { kind: OrdinaryPdfSegment["kind"] })[] =>
    kind === "fill" ? [{ firstFrame, endFrame, kind }] :
      cameraRuns({ firstFrame, endFrame }, cameraFrames).map(({ held, ...span }) => ({ ...span, kind: held ? "still" : "sequence" })));
  // Draw every picture at output size from the evaluated camera. A held span
  // draws its first frame only; the rest of the partition is never rendered.
  const drawn = spans.flatMap(({ kind, firstFrame, endFrame }) => kind === "still"
    ? [{ firstFrame, endFrame: firstFrame + 1 }, ...chunks({ firstFrame: firstFrame + 1, endFrame })]
    : chunks({ firstFrame, endFrame }));
  const at = (frame: number) => frame === 0 ? plannerInput.clock.in :
    frame === plan.plan.frameCount ? plannerInput.clock.out : frameTime(plannerInput.clock, frame);
  const drawInput: RasterPlannerInput = { ...plannerInput, intervals: drawn.map(({ firstFrame, endFrame }) => ({
    kind: "frames", start: at(firstFrame), end: at(endFrame), frames: cameraFrames.slice(firstFrame, endFrame) })) };
  const segments: OrdinaryPdfSegment[] = [];
  for (const { kind, ...frames } of spans) {
    authority.signal?.throwIfAborted();
    if (kind === "fill") {
      segments.push({ ...frames, kind, boundaryFill: plannerInput.boundaryFill });
      continue;
    }
    const picture = await materializePinnedPdfSequence({ ...authority, plannerInput: drawInput, firstFrame: frames.firstFrame,
      evaluateFrame: (_seconds, frame) => cameraFrames[frame]!.geometry, budget });
    const mattes: OrdinaryPdfMatte[] = [];
    if (kind === "still") {
      const frame = picture.manifest.frames[0]!;
      for (const s of selections) {
        const firstFrame = Math.max(s.firstFrame, frames.firstFrame), endFrame = Math.min(s.endFrame, frames.endFrame);
        if (firstFrame < endFrame) mattes.push(await matte(s, { firstFrame, endFrame },
          { hash: frame.digest, width: frame.width, height: frame.height },
          { kind: "sequence", ...frame.geometry, authorizedSource: plannerInput.authorizedSource }));
      }
      segments.push({ ...frames, kind, cameraBaked: true, mattes, picture: { path: join(picture.path, frame.name),
        verified: { digest: frame.digest, width: frame.width, height: frame.height }, reused: picture.reused } });
      continue;
    }
    for (const frame of picture.manifest.frames) {
      const selected = selections.find(s => s.firstFrame <= frame.frame && frame.frame < s.endFrame);
      if (selected) mattes.push(await matte(selected, { firstFrame: frame.frame, endFrame: frame.frame + 1 },
        { hash: frame.digest, width: frame.width, height: frame.height },
        { kind: "sequence", ...frame.geometry, authorizedSource: plannerInput.authorizedSource }));
    }
    segments.push({ ...frames, kind, picture, cameraBaked: true, mattes });
  }
  await inspectSpotlightSource(authority);
  return { pin, clock: plannerInput.clock, output: plannerInput.output, boundaryFill: plannerInput.boundaryFill, cameraFrames, segments };
}
