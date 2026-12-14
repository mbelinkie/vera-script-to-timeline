import { describe, expect, it } from "vitest";

import {
  DEFAULT_HIGHLIGHT_APPEARANCE, resolveHighlightAppearance, type HighlightAppearance,
} from "../src/highlight-appearance.js";

describe("highlight appearance", () => {
  it("defaults only on absence and returns detached values including explicit zero", () => {
    const defaults = resolveHighlightAppearance();
    expect(defaults).toEqual({ dimPercent: 55, featherPageUnits: 5 });
    expect(defaults).not.toBe(DEFAULT_HIGHLIGHT_APPEARANCE);
    expect(Object.isFrozen(DEFAULT_HIGHLIGHT_APPEARANCE)).toBe(true);
    const zero = { dimPercent: 0, featherPageUnits: 0 };
    expect(resolveHighlightAppearance(zero)).toEqual(zero);
    expect(resolveHighlightAppearance(zero)).not.toBe(zero);
    expect(resolveHighlightAppearance({ dimPercent: 100, featherPageUnits: 40 }))
      .toEqual({ dimPercent: 100, featherPageUnits: 40 });
  });

  it("rejects malformed explicit values rather than silently defaulting or clamping", () => {
    for (const value of [
      null, [], 1, {}, { dimPercent: 55 }, { featherPageUnits: 5 },
      { dimPercent: 55, featherPageUnits: 5, extra: true },
      ...[-1, 101, 55.5, "55", null, NaN, Infinity].map(dimPercent => ({ dimPercent, featherPageUnits: 5 })),
      ...[-1, 41, 5.5, "5", null, NaN, Infinity].map(featherPageUnits => ({ dimPercent: 55, featherPageUnits })),
    ]) expect(() => resolveHighlightAppearance(value as HighlightAppearance)).toThrow(RangeError);
  });
});
