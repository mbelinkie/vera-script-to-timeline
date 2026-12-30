/** Allocation-free planning of PDF backgrounds, not camera evaluation or rendering. */
export type Rational = Readonly<{ numerator: number; denominator: number }>;
export type RasterRect = Readonly<{ x: number; y: number; width: number; height: number }>;
export type RasterClock = Readonly<{ in: Rational; out: Rational; fps: Rational }>;
export type RasterSize = Readonly<{ width: number; height: number }>;
export type BoundaryFill = "transparent" | "black";
export type Sampling = "nearest" | "bilinear";

/**
 * Axis-aligned, positive mapping from the original source rectangle to the
 * compositor rectangle in OUTPUT PIXELS (after pixel-aspect correction).
 * footprint is the compositor sampling footprint in those same output pixels,
 * including overscan, transition overlap and mattes, before raster filter padding.
 * Its inverse projection may extend outside the authorized source; those margins
 * use boundaryFill.
 */
export type EvaluatedRasterGeometry = Readonly<{
  source: RasterRect;
  compositor: RasterRect;
  footprint: RasterRect;
}>;
export type GeometryKnot = Readonly<{ at: Rational; geometry: EvaluatedRasterGeometry }>;
export type FrameGeometry = Readonly<{ frame: number; geometry: EvaluatedRasterGeometry }>;

/**
 * A native interval is uninterrupted (no cuts). The adapter must establish
 * that every support edge and both output/source scale ratios attain extrema
 * at adjacent knots, including the clipped interval boundaries. For YouTube
 * this follows from its common monotone linear/smoothstep parameter and fixed
 * compositor. It does NOT follow merely from two arbitrary transform samples.
 * The terminal knot is the left limit at a cut, not the next camera's onset.
 * Unproven native envelopes must be refused or supplied as exact frame geometry.
 */
export type RasterInterval = Readonly<{ start: Rational; end: Rational }> & (
  | Readonly<{ kind: "native"; proof: "monotone-axis-aligned" | "unproven"; knots: readonly GeometryKnot[] }>
  | Readonly<{ kind: "frames"; frames: readonly FrameGeometry[] }>
);
export type RasterPlannerInput = Readonly<{
  clock: RasterClock;
  output: RasterSize;
  authorizedSource: RasterRect;
  sampling: Sampling;
  boundaryFill: BoundaryFill;
  /** Contiguous half-open source-clock intervals; each boundary is a cut. */
  intervals: readonly RasterInterval[];
}>;

export const PDF_RASTER_LIMITS = Object.freeze({
  stillSide: 8192,
  stillPixels: 24_000_000,
  sequenceWidth: 3840,
  sequenceHeight: 2160,
  sequenceFrames: 600,
  sequenceEncodedBytes: 2 * 1024 ** 3,
});

export type StillRaster = Readonly<{
  width: number;
  height: number;
  pixels: number;
  /** Grid origin in original source units, before clipping edge pixels. */
  origin: Readonly<{ x: number; y: number }>;
  scale: number;
  /** Exact authorized rectangle the renderer may sample; remaining pixels are fill. */
  sourceClip: RasterRect;
}>;
type FrameSpan = Readonly<{ firstFrame: number; endFrame: number }>;
export type RasterIntervalPlan = FrameSpan & (
  | Readonly<{ kind: "still"; raster: StillRaster }>
  | Readonly<{ kind: "fill" }>
  | Readonly<{
    kind: "sequence"; reason: "still-over-budget" | "evaluated-frames";
    output: RasterSize;
    rejectedStill?: Readonly<{ width: number; height: number; pixels: number }>;
  }>
);
export type RasterPlan = Readonly<{
  clock: RasterClock;
  output: RasterSize;
  sampling: Sampling;
  boundaryFill: BoundaryFill;
  frameCount: number;
  intervals: readonly RasterIntervalPlan[];
}>;

type RefusalCode = "invalid-clock" | "invalid-geometry" | "unsupported-sampling" |
  "unproven-transform" | "invalid-intervals" | "sequence-over-budget";
export type RasterPlanResult = Readonly<{ ok: true; plan: RasterPlan }> |
  Readonly<{ ok: false; code: RefusalCode; reason: string }>;

class Refusal extends Error {
  constructor(readonly code: RefusalCode, message: string) { super(message); }
}
function requireValid(ok: boolean, code: RefusalCode, reason: string): asserts ok {
  if (!ok) throw new Refusal(code, reason);
}

function validRational(value: Rational): boolean {
  return Number.isSafeInteger(value.numerator) && value.numerator >= 0 &&
    Number.isSafeInteger(value.denominator) && value.denominator > 0;
}
const n = (value: Rational): bigint => BigInt(value.numerator);
const d = (value: Rational): bigint => BigInt(value.denominator);
const compare = (a: Rational, b: Rational): bigint => n(a) * d(b) - n(b) * d(a);
function validateClock(clock: RasterClock): void {
  requireValid([clock.in, clock.out, clock.fps].every(validRational) &&
    clock.fps.numerator > 0 && compare(clock.out, clock.in) > 0n,
  "invalid-clock", "Expected a positive rational frame rate and nonempty source trim.");
}

/** Exact ceiling of (at - In) * fps; a cut's first grid frame belongs to its destination. */
function frameAtOrAfter(clock: RasterClock, at: Rational): number {
  const numerator = compare(at, clock.in) * n(clock.fps);
  const denominator = d(at) * d(clock.in) * d(clock.fps);
  const frame = (numerator + denominator - 1n) / denominator;
  requireValid(frame >= 0n && frame <= BigInt(Number.MAX_SAFE_INTEGER),
    "invalid-clock", "Source trim exceeds the safe frame index range.");
  return Number(frame);
}

/**
 * Round the exact positive rational to binary64 once (nearest, ties to even).
 * Converting numerator and denominator separately can round an exact trim or
 * cut to the wrong side. Valid safe-integer clock components keep all nonzero
 * quotients in the normal binary64 range.
 */
function roundedSeconds(numerator: bigint, denominator: bigint): number {
  if (numerator === 0n) return 0;
  let exponent = numerator.toString(2).length - denominator.toString(2).length;
  if (exponent >= 0 ? numerator < (denominator << BigInt(exponent)) :
    (numerator << BigInt(-exponent)) < denominator) exponent--;
  const shift = 52 - exponent;
  const scaledNumerator = shift >= 0 ? numerator << BigInt(shift) : numerator;
  const scaledDenominator = shift < 0 ? denominator << BigInt(-shift) : denominator;
  let significand = scaledNumerator / scaledDenominator;
  const remainder = scaledNumerator % scaledDenominator;
  if (2n * remainder > scaledDenominator ||
    (2n * remainder === scaledDenominator && significand % 2n === 1n)) significand++;
  return Number(significand) * 2 ** (-shift);
}

function frameSeconds(clock: RasterClock, frame: number): number {
  return roundedSeconds(n(clock.in) * n(clock.fps) + BigInt(frame) * d(clock.fps) * d(clock.in),
    d(clock.in) * n(clock.fps));
}

/** A number-based evaluator must distinguish the previous sample from a cut or Out. */
function validateBoundary(clock: RasterClock, at: Rational, firstFrame: number): void {
  requireValid(firstFrame === 0 || frameSeconds(clock, firstFrame - 1) < at.numerator / at.denominator,
    "invalid-clock", "Source clock precision cannot distinguish a delivered frame from a cut or Out.");
}

/** Source seconds for an integer output frame; compute directly, never accumulate a float step. */
export function rasterFrameSourceSeconds(clock: RasterClock, frame: number): number {
  validateClock(clock);
  const frameCount = frameAtOrAfter(clock, clock.out);
  requireValid(Number.isSafeInteger(frame) && frame >= 0 && frame < frameCount,
    "invalid-clock", "Frame is outside the half-open source trim.");
  validateBoundary(clock, clock.out, frameCount);
  return frameSeconds(clock, frame);
}

function validRect(rect: RasterRect): boolean {
  const { x, y, width, height } = rect;
  return [x, y, width, height, x + width, y + height].every(Number.isFinite) &&
    width > 0 && height > 0 && x + width > x && y + height > y;
}
function validSize(size: RasterSize): boolean {
  return [size.width, size.height].every((v) => Number.isSafeInteger(v) && v > 0);
}
function projectGeometry(geometry: EvaluatedRasterGeometry): { scale: number; support: RasterRect } {
  requireValid([geometry.source, geometry.compositor, geometry.footprint].every(validRect),
    "invalid-geometry", "Expected finite positive axis-aligned source, compositor and support rectangles.");
  const x = geometry.compositor.width / geometry.source.width;
  const y = geometry.compositor.height / geometry.source.height;
  requireValid([x, y].every((v) => Number.isFinite(v) && v > 0),
    "invalid-geometry", "The source-to-output transform is not finite and invertible.");
  const { source, compositor, footprint } = geometry;
  const support = {
    x: source.x + (footprint.x - compositor.x) / x,
    y: source.y + (footprint.y - compositor.y) / y,
    width: footprint.width / x,
    height: footprint.height / y,
  };
  requireValid(validRect(support), "invalid-geometry", "Invalid inverse-projected compositor footprint.");
  return { scale: Math.max(x, y), support };
}

/** Snap the union outwards on one grid anchored to the authorized source origin. */
function stillFor(knots: readonly GeometryKnot[], source: RasterRect, sampling: Sampling): StillRaster | null {
  let scale = 0;
  let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
  for (const { geometry } of knots) {
    const { scale: requiredScale, support: rect } = projectGeometry(geometry);
    scale = Math.max(scale, requiredScale);
    left = Math.min(left, rect.x);
    top = Math.min(top, rect.y);
    right = Math.max(right, rect.x + rect.width);
    bottom = Math.max(bottom, rect.y + rect.height);
  }
  // Bilinear interpolation needs neighboring raster samples. Pad before clipping;
  // no source sampling outside the authorized rectangle, even on partial edge pixels.
  const pad = sampling === "bilinear" ? 1 : 0;
  const x0 = Math.max(0, Math.floor((left - source.x) * scale - pad));
  const y0 = Math.max(0, Math.floor((top - source.y) * scale - pad));
  const x1 = Math.min(Math.ceil(source.width * scale), Math.ceil((right - source.x) * scale + pad));
  const y1 = Math.min(Math.ceil(source.height * scale), Math.ceil((bottom - source.y) * scale + pad));
  requireValid([x0, y0, x1, y1].every(Number.isFinite),
    "invalid-geometry", "Raster grid exceeds finite numeric range.");
  if (x1 <= x0 || y1 <= y0) return null;
  const width = x1 - x0, height = y1 - y0;
  const pixels = width * height;
  requireValid([x0, y0, x1, y1, width, height, pixels].every(Number.isSafeInteger),
    "invalid-geometry", "Raster grid exceeds safe numeric precision; reduce the evaluated magnification.");
  const origin = { x: source.x + x0 / scale, y: source.y + y0 / scale };
  const sourceClip = {
    ...origin,
    width: Math.min(source.x + source.width, source.x + x1 / scale) - origin.x,
    height: Math.min(source.y + source.height, source.y + y1 / scale) - origin.y,
  };
  requireValid(validRect(sourceClip), "invalid-geometry", "Raster grid cannot represent the authorized source.");
  return { width, height, pixels, origin, scale, sourceClip };
}

function sequenceFor(span: FrameSpan, output: RasterSize, reason: "still-over-budget" | "evaluated-frames",
  maxFrames: number, rejectedStill?: StillRaster): RasterIntervalPlan {
  requireValid(output.width <= PDF_RASTER_LIMITS.sequenceWidth &&
    output.height <= PDF_RASTER_LIMITS.sequenceHeight &&
    span.endFrame - span.firstFrame <= maxFrames,
  "sequence-over-budget", "Output-sized sequence exceeds the launch dimensions or 600-frame segment cap; shorten the shot or reduce output size.");
  return { ...span, kind: "sequence", reason, output: { ...output },
    ...(rejectedStill ? { rejectedStill: {
      width: rejectedStill.width, height: rejectedStill.height, pixels: rejectedStill.pixels,
    } } : {}) };
}

/**
 * Pure admission only: no raster allocation, renderer, native capability check,
 * encoded-byte estimate or capture. Encoded bytes/wall time are streaming worker
 * limits; sequence plans still require a qualified downstream sequence renderer.
 * Original camera/overlay mappings remain in source coordinates; raster pixel
 * coordinates are (source - origin) * scale. Only background sampling is rebased.
 * A caller that splits long moves itself may raise the frame cap for this answer;
 * each drawn sequence is planned again under the standard one.
 */
export function planPdfSpotlightRaster(input: RasterPlannerInput,
  maxSequenceFrames: number = PDF_RASTER_LIMITS.sequenceFrames): RasterPlanResult {
  try {
    const { clock, output, authorizedSource, sampling, boundaryFill } = input;
    validateClock(clock);
    requireValid(validSize(output) && validRect(authorizedSource) &&
      (boundaryFill === "transparent" || boundaryFill === "black"),
    "invalid-geometry", "Invalid output size, authorized source or boundary fill.");
    requireValid(sampling === "nearest" || sampling === "bilinear",
      "unsupported-sampling", "Only nearest and bilinear spatial sampling are qualified.");
    const frameCount = frameAtOrAfter(clock, clock.out);
    validateBoundary(clock, clock.out, frameCount);
    let previous = clock.in;
    const intervals: RasterIntervalPlan[] = [];
    for (const interval of input.intervals) {
      requireValid(validRational(interval.start) && validRational(interval.end) &&
        compare(interval.start, previous) === 0n && compare(interval.end, interval.start) > 0n &&
        compare(interval.end, clock.out) <= 0n,
      "invalid-intervals", "Intervals must partition the source trim without gaps or overlap.");
      previous = interval.end;
      const span = { firstFrame: frameAtOrAfter(clock, interval.start), endFrame: frameAtOrAfter(clock, interval.end) };
      validateBoundary(clock, interval.start, span.firstFrame);
      const count = span.endFrame - span.firstFrame;
      if (interval.kind === "native") {
        requireValid(interval.proof === "monotone-axis-aligned",
          "unproven-transform", "Native envelope is unproven; supply qualified per-frame geometry or refuse the transform.");
        let at = interval.start;
        requireValid(interval.knots.length >= 2, "invalid-intervals", "Native envelope needs both clipped boundaries.");
        for (const [index, knot] of interval.knots.entries()) {
          requireValid(validRational(knot.at) && (index === 0 ? compare(knot.at, at) === 0n : compare(knot.at, at) > 0n),
            "invalid-intervals", "Native extrema knots must be strictly ordered from the clipped start.");
          at = knot.at;
        }
        requireValid(compare(at, interval.end) === 0n, "invalid-intervals", "Native envelope must end at the clipped boundary.");
        const raster = stillFor(interval.knots, authorizedSource, sampling);
        if (count === 0) continue;
        if (!raster) intervals.push({ ...span, kind: "fill" });
        else if (raster.width <= PDF_RASTER_LIMITS.stillSide && raster.height <= PDF_RASTER_LIMITS.stillSide &&
          raster.pixels <= PDF_RASTER_LIMITS.stillPixels) intervals.push({ ...span, kind: "still", raster });
        else intervals.push(sequenceFor(span, output, "still-over-budget", maxSequenceFrames, raster));
      } else {
        requireValid(interval.kind === "frames", "unproven-transform", "Unsupported interval transform.");
        requireValid(interval.frames.length === count, "invalid-intervals", "Sequence needs one evaluated geometry per delivered frame.");
        if (count === 0) continue;
        const sequence = sequenceFor(span, output, "evaluated-frames", maxSequenceFrames);
        for (const [index, sample] of interval.frames.entries()) {
          requireValid(sample.frame === span.firstFrame + index, "invalid-intervals", "Evaluated frame indices must be contiguous.");
          projectGeometry(sample.geometry);
        }
        intervals.push(sequence);
      }
    }
    requireValid(compare(previous, clock.out) === 0n, "invalid-intervals", "Intervals do not cover the source trim.");
    return { ok: true, plan: { clock, output: { ...output }, sampling, boundaryFill, frameCount, intervals } };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, code: error.code, reason: error.message };
    throw error;
  }
}
