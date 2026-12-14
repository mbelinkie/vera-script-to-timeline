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
