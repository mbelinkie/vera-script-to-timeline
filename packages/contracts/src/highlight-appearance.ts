import type { AuthoringProjectSettingsV2 } from "./generated/contracts-v2.js";

export type HighlightAppearance = Readonly<NonNullable<
  AuthoringProjectSettingsV2["highlightAppearance"]
>>;

export const DEFAULT_HIGHLIGHT_APPEARANCE = Object.freeze({
  dimPercent: 55,
  featherPageUnits: 5,
} satisfies HighlightAppearance);

/** Absence uses r11 defaults. Reject malformed explicit values; return a detached pair. */
export function resolveHighlightAppearance(value?: HighlightAppearance): HighlightAppearance {
  if (value === undefined) return { ...DEFAULT_HIGHLIGHT_APPEARANCE };
  if (value === null || typeof value !== "object" || Array.isArray(value) ||
      Reflect.ownKeys(value).length !== 2 ||
      !Object.hasOwn(value, "dimPercent") || !Object.hasOwn(value, "featherPageUnits") ||
      !Number.isInteger(value.dimPercent) || value.dimPercent < 0 || value.dimPercent > 100 ||
      !Number.isInteger(value.featherPageUnits) || value.featherPageUnits < 0 || value.featherPageUnits > 40) {
    throw new RangeError("Invalid highlight appearance.");
  }
  return { dimPercent: value.dimPercent, featherPageUnits: value.featherPageUnits };
}

/**
 * Explicit appearance for new raster consumers, not the historical article
 * alpha8.v1 matte. Use the actual image content width (not container width)
 * and the logical width represented by it: YouTube camera crop width, or
 * article capture width in normalized page units (full page = 1280).
 * Apply this transform exactly once; sigma is not padding or blur radius.
 * dimOpacity is the maximum layer opacity, before any cue/group fade.
 */
export function highlightRasterAppearance(
  appearance: HighlightAppearance | undefined,
  rasterWidth: number,
  representedPageWidth: number,
): Readonly<{ dimOpacity: number; featherSigmaPx: number }> {
  if (!Number.isFinite(rasterWidth) || rasterWidth <= 0 ||
      !Number.isFinite(representedPageWidth) || representedPageWidth <= 0) {
    throw new RangeError("Invalid highlight raster scale.");
  }
  const resolved = resolveHighlightAppearance(appearance);
  const scale = rasterWidth / representedPageWidth;
  const featherSigmaPx = resolved.featherPageUnits * scale;
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(featherSigmaPx) ||
      (resolved.featherPageUnits > 0 && featherSigmaPx === 0)) {
    throw new RangeError("Invalid highlight raster scale.");
  }
  return { dimOpacity: resolved.dimPercent / 100, featherSigmaPx };
}
