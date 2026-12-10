import type { ResearchClipSnapshotV2 } from "./generated/contracts-v2.js";
import { assertValidSubtitleCopyV1, type SubtitleCopySegmentV1, type SubtitleCopyTrackV1 } from "./subtitle-copy.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";

/** Offline semantic subtitle style. Units are normalized, not pixels or Resolve units. */
export interface SubtitleInsets {
  /** Fractions of frame width, measured inward from the corresponding edge. */
  left: number;
  right: number;
  /** Fractions of frame height, measured inward from the corresponding edge. */
  top: number;
  bottom: number;
}

export interface SubtitleBrandPreset {
  id: string;
  /** Positive immutable revision identifier; storage must enforce uniqueness. */
  version: number;
  font: string;
  weight: number;
  /** Font size as a fraction of frame height. */
  size: number;
  /** All colors use six-digit sRGB hex (#RRGGBB). */
  fill: string;
  outlineOrBackground:
    | { kind: "outline"; color: string; width: number } // width as fraction of frame height
    | { kind: "background"; color: string; padding: number }; // padding as fraction of frame height
  position: "top-center" | "bottom-center";
  margins: SubtitleInsets;
  safeArea: SubtitleInsets;
  /** Frame width divided by frame height, not pixel aspect ratio; supported range 0.1–10. */
  frameAspectRatio: number;
  maxLines: number;
  /** Unicode code points per presentation line. */
  maxCharsPerLine: number;
  /** Unicode code points per second of effective caption duration. */
  maxReadingCharsPerSecond: number;
  speakerTreatment: "none";
}

const presetKeys = [
  "id", "version", "font", "weight", "size", "fill", "outlineOrBackground",
  "position", "margins", "safeArea", "frameAspectRatio", "maxLines",
  "maxCharsPerLine", "maxReadingCharsPerSecond", "speakerTreatment",
] as const;

/** Accept only plain JSON records with exactly the declared own enumerable data fields. */
function exactRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return Reflect.ownKeys(value).length === keys.length && keys.every(key => {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    return descriptor !== undefined && descriptor.enumerable && "value" in descriptor;
  });
}

function nonblank(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 &&
    Array.from(value).every(character => {
      const code = character.charCodeAt(0);
      return code >= 32 && code !== 127;
    });
}

const positiveInteger = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0;
const positiveFinite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value > 0;
const fraction = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
const color = (value: unknown): value is string =>
  typeof value === "string" && /^#[0-9a-f]{6}$/iu.test(value) && value.length === 7;

function validInsets(value: unknown): value is SubtitleInsets {
  return exactRecord(value, ["left", "right", "top", "bottom"]) &&
    fraction(value.left) && fraction(value.right) && fraction(value.top) && fraction(value.bottom) &&
    value.left + value.right < 1 && value.top + value.bottom < 1;
}

function validDecoration(value: unknown): value is SubtitleBrandPreset["outlineOrBackground"] {
  if (exactRecord(value, ["kind", "color", "width"])) {
    return value.kind === "outline" && color(value.color) && fraction(value.width);
  }
  return exactRecord(value, ["kind", "color", "padding"]) &&
    value.kind === "background" && color(value.color) && fraction(value.padding);
}

/** Validate shape and units, not rendered fit. Valid but unsafe placement is a compile warning. */
export function assertValidSubtitleBrandPreset(value: unknown): asserts value is SubtitleBrandPreset {
  if (!exactRecord(value, presetKeys)) throw new RangeError("Invalid subtitle preset shape");
  if (!nonblank(value.id) || !positiveInteger(value.version)) {
    throw new RangeError("Invalid subtitle preset identity or version");
  }
  if (!nonblank(value.font) || !positiveInteger(value.weight) || value.weight < 100 || value.weight > 900 ||
    !fraction(value.size) || value.size === 0 || !color(value.fill) || !validDecoration(value.outlineOrBackground)) {
    throw new RangeError("Invalid subtitle preset typography or decoration");
  }
  if ((value.position !== "top-center" && value.position !== "bottom-center") ||
    !validInsets(value.margins) || !validInsets(value.safeArea) || !positiveFinite(value.frameAspectRatio) ||
    value.frameAspectRatio < 0.1 || value.frameAspectRatio > 10) {
    throw new RangeError("Invalid subtitle preset geometry");
  }
  if (!positiveInteger(value.maxLines) || !positiveInteger(value.maxCharsPerLine) ||
    !positiveFinite(value.maxReadingCharsPerSecond) || value.speakerTreatment !== "none") {
    throw new RangeError("Invalid subtitle preset limits or speaker treatment");
  }
}

function copyInsets(value: SubtitleInsets): SubtitleInsets {
  return { left: value.left, right: value.right, top: value.top, bottom: value.bottom };
}

/** Validate and copy in fixed property order; no output aliases any caller-owned object. */
export function copySubtitleBrandPresetV1(value: unknown): SubtitleBrandPreset {
  assertValidSubtitleBrandPreset(value);
  const decoration = value.outlineOrBackground;
  return {
    id: value.id,
    version: value.version,
    font: value.font,
    weight: value.weight,
    size: value.size,
    fill: value.fill,
    outlineOrBackground: decoration.kind === "outline"
      ? { kind: "outline", color: decoration.color, width: decoration.width }
      : { kind: "background", color: decoration.color, padding: decoration.padding },
    position: value.position,
    margins: copyInsets(value.margins),
    safeArea: copyInsets(value.safeArea),
    frameAspectRatio: value.frameAspectRatio,
    maxLines: value.maxLines,
    maxCharsPerLine: value.maxCharsPerLine,
    maxReadingCharsPerSecond: value.maxReadingCharsPerSecond,
    speakerTreatment: value.speakerTreatment,
  };
}

/** Provisional neutral offline style, not a channel-approved or renderer-verified brand. */
export function defaultSubtitleBrandPresetV1(): SubtitleBrandPreset {
  return {
    id: "offline-neutral-subtitle", version: 1, font: "sans-serif",
    weight: 400, size: 0.045, fill: "#FFFFFF",
    outlineOrBackground: { kind: "outline", color: "#000000", width: 0.002 },
    position: "bottom-center",
    margins: { left: 0.1, right: 0.1, top: 0.1, bottom: 0.1 },
    safeArea: { left: 0.1, right: 0.1, top: 0.1, bottom: 0.1 },
    frameAspectRatio: 16 / 9,
    maxLines: 2, maxCharsPerLine: 42, maxReadingCharsPerSecond: 17,
    speakerTreatment: "none",
  };
}

/** Independently verified current saved head and pin, from the same document snapshot.
 * The offline compiler cannot authenticate a caller or discover the current head.
 */
export interface SubtitleCompileContextV1 {
  occurrenceId: string;
  trackId: string;
  trackVersion: number;
  currentPin: ResearchClipSnapshotV2 | null;
}

/** Explicit compile-only timing request on the source clock (ms, end exclusive). */
export interface SubtitleTimingOverrideV1 {
  trackId: string;
  trackVersion: number;
  segmentId: string;
  startMs: number;
  endMs: number;
  reason: string;
}

export interface SubtitleCaptionEventV1 {
  /** Segment identity is stable within the occurrence and track. */
  id: string;
  occurrenceId: string;
  trackId: string;
  trackVersion: number;
  segmentId: string;
  segmentVersion: number;
  sourceFirstSegmentId: string;
  sourceLastSegmentId: string;
  timingPrecision: SubtitleCopySegmentV1["timingPrecision"];
  sourceStartMs: number;
  sourceEndMs: number;
  startMs: number;
  endMs: number;
  timingOverride: SubtitleTimingOverrideV1 | null;
  englishText: string;
  lines: string[];
  presetId: string;
  presetVersion: number;
}

interface SubtitleEstimatedBounds {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

export type SubtitleCaptionWarningV1 = {
  eventId: string;
  segmentId: string;
} & (
  | { code: "reading_speed" | "line_length" | "line_count"; actual: number; limit: number }
  | { code: "safe_area"; estimatedBounds: SubtitleEstimatedBounds; safeArea: SubtitleInsets;
      margins: SubtitleInsets; outsideSafeArea: boolean; outsideMargins: boolean }
);

export interface SubtitleCaptionCompilationV1 {
  schemaVersion: "subtitle-captions/v1";
  /** Detached canonical snapshot, not a lookup of the latest version. */
  preset: SubtitleBrandPreset;
  events: SubtitleCaptionEventV1[];
  warnings: SubtitleCaptionWarningV1[];
}

const codePointCount = (value: string): number => Array.from(value).length;

function currentReviewedCopy(value: unknown, current: unknown): SubtitleCopyTrackV1 {
  assertValidSubtitleCopyV1(value);
  if (value.reviewState !== "reviewed") throw new RangeError("Subtitle copy is not reviewed");
  if (!exactRecord(current, ["occurrenceId", "trackId", "trackVersion", "currentPin"]) ||
    current.currentPin == null ||
    current.occurrenceId !== value.occurrenceId || current.trackId !== value.id ||
    current.trackVersion !== value.version || !sameAuthoringJsonV2(value.source, current.currentPin)) {
    throw new RangeError("Stale or missing subtitle copy binding");
  }
  return value;
}

/** Reflow only presentation whitespace. Keep indivisible tokens and every overflow line. */
function reflow(text: string, limit: number): string[] {
  const lines: string[] = [];
  let line = "";
  let count = 0;
  for (const word of text.split(" ")) {
    const length = codePointCount(word);
    if (line && count + 1 + length > limit) {
      lines.push(line);
      line = word;
      count = length;
    } else {
      count += (line ? 1 : 0) + length;
      line = line ? line + " " + word : word;
    }
  }
  if (line) lines.push(line);
  return lines;
}

function effectiveTiming(track: SubtitleCopyTrackV1, segment: SubtitleCopySegmentV1, override: unknown) {
  if (override === undefined) {
    return { startMs: segment.sourceStartMs, endMs: segment.sourceEndMs, timingOverride: null };
  }
  const selection = track.source.loggedSelection;
  if (!exactRecord(override, ["trackId", "trackVersion", "segmentId", "startMs", "endMs", "reason"]) ||
    override.trackId !== track.id || override.trackVersion !== track.version || override.segmentId !== segment.id ||
    typeof override.startMs !== "number" || !Number.isSafeInteger(override.startMs) ||
    typeof override.endMs !== "number" || !Number.isSafeInteger(override.endMs) ||
    override.startMs < selection.exportStartMs || override.endMs > selection.exportEndMs ||
    override.startMs >= override.endMs || !nonblank(override.reason) || override.reason.length > 1000) {
    throw new RangeError("Invalid explicit subtitle timing override");
  }
  return {
    startMs: override.startMs,
    endMs: override.endMs,
    timingOverride: {
      trackId: track.id, trackVersion: track.version, segmentId: segment.id,
      startMs: override.startMs, endMs: override.endMs, reason: override.reason,
    },
  };
}

/** Estimate with a fixed 0.6em advance, 1.2em line height and decoration on both sides.
 * Normalized frame coordinates, no font measurement or renderer-fit guarantee.
 */
function layoutWarning(maxLine: number, lineCount: number, preset: SubtitleBrandPreset,
  segmentId: string): SubtitleCaptionWarningV1 | null {
  const pad = preset.outlineOrBackground.kind === "outline"
    ? preset.outlineOrBackground.width : preset.outlineOrBackground.padding;
  const width = (maxLine * preset.size * 0.6 + 2 * pad) / preset.frameAspectRatio;
  const height = lineCount * preset.size * 1.2 + 2 * pad;
  const center = (preset.margins.left + (1 - preset.margins.right)) / 2;
  const left = center - width / 2;
  const right = center + width / 2;
  const top = preset.position === "top-center" ? preset.margins.top : 1 - preset.margins.bottom - height;
  const bottom = top + height;
  // Tolerate only floating-point roundoff at the boundary.
  const epsilon = 1e-12;
  const outside = (insets: SubtitleInsets) =>
    left < insets.left - epsilon || right > 1 - insets.right + epsilon ||
    top < insets.top - epsilon || bottom > 1 - insets.bottom + epsilon;
  const outsideSafeArea = outside(preset.safeArea);
  const outsideMargins = outside(preset.margins);
  if (!outsideSafeArea && !outsideMargins) return null;
  return {
    eventId: segmentId, segmentId, code: "safe_area",
    estimatedBounds: { left, right, top, bottom, width, height },
    safeArea: copyInsets(preset.safeArea), margins: copyInsets(preset.margins),
    outsideSafeArea, outsideMargins,
  };
}

/** Compile reviewed copy only, with explicit preset version and trusted current binding.
 * #393 currently validates exactly one source-spanning segment; no fabricated alignment.
 */
export function compileSubtitleCaptionsV1(
  copy: unknown, preset: unknown, current: SubtitleCompileContextV1, override?: SubtitleTimingOverrideV1,
): SubtitleCaptionCompilationV1 {
  const track = currentReviewedCopy(copy, current);
  const style = copySubtitleBrandPresetV1(preset);
  const warnings: SubtitleCaptionWarningV1[] = [];
  const events = track.segments.map(segment => {
    const timing = effectiveTiming(track, segment, override);
    const presentation = segment.englishText.trim().replace(/\s+/gu, " ");
    const lines = reflow(presentation, style.maxCharsPerLine);
    const maxLine = lines.reduce((max, line) => Math.max(max, codePointCount(line)), 0);
    const cps = codePointCount(presentation) * 1000 / (timing.endMs - timing.startMs);
    const numericWarnings = [
      ["reading_speed", cps, style.maxReadingCharsPerSecond],
      ["line_length", maxLine, style.maxCharsPerLine],
      ["line_count", lines.length, style.maxLines],
    ] as const;
    for (const [code, actual, limit] of numericWarnings) {
      if (actual > limit) warnings.push({ eventId: segment.id, segmentId: segment.id, code, actual, limit });
    }
    const layout = layoutWarning(maxLine, lines.length, style, segment.id);
    if (layout) warnings.push(layout);
    return {
      id: segment.id, occurrenceId: track.occurrenceId, trackId: track.id, trackVersion: track.version,
      segmentId: segment.id, segmentVersion: segment.version,
      sourceFirstSegmentId: segment.sourceFirstSegmentId, sourceLastSegmentId: segment.sourceLastSegmentId,
      timingPrecision: segment.timingPrecision, sourceStartMs: segment.sourceStartMs, sourceEndMs: segment.sourceEndMs,
      startMs: timing.startMs, endMs: timing.endMs, timingOverride: timing.timingOverride,
      englishText: segment.englishText, lines, presetId: style.id, presetVersion: style.version,
    };
  });
  return { schemaVersion: "subtitle-captions/v1", preset: style, events, warnings };
}
