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
  /** Frame width divided by frame height, not pixel aspect ratio. */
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
    !validInsets(value.margins) || !validInsets(value.safeArea) || !positiveFinite(value.frameAspectRatio)) {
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
