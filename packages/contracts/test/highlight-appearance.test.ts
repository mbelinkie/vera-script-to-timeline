import { describe, expect, it } from "vitest";

import {
  DEFAULT_HIGHLIGHT_APPEARANCE, highlightRasterAppearance, resolveHighlightAppearance, type HighlightAppearance,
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

  it("maps the same logical feather to preview and output content, not viewport or device scale", () => {
    const appearance = { dimPercent: 70, featherPageUnits: 12 };
    // YouTube: the same 640-unit camera crop at two preview widths and output.
    expect(highlightRasterAppearance(appearance, 480, 640)).toEqual({ dimOpacity: .7, featherSigmaPx: 9 });
    expect(highlightRasterAppearance(appearance, 800, 640)).toEqual({ dimOpacity: .7, featherSigmaPx: 15 });
    expect(highlightRasterAppearance(appearance, 1920, 640)).toEqual({ dimOpacity: .7, featherSigmaPx: 36 });
    // Article: equivalent normalized full-page capture and fractional sigma.
    expect(highlightRasterAppearance(appearance, 960, 1280)).toEqual({ dimOpacity: .7, featherSigmaPx: 9 });
    expect(highlightRasterAppearance(appearance, 3840, 1280)).toEqual({ dimOpacity: .7, featherSigmaPx: 36 });
    expect(highlightRasterAppearance(undefined, 1920, 1280)).toEqual({ dimOpacity: .55, featherSigmaPx: 7.5 });
    expect(highlightRasterAppearance(appearance, 1920, 1280).featherSigmaPx).toBe(18);
  });

  it("preserves zero dim and zero sigma independently and rejects invalid scale", () => {
    expect(highlightRasterAppearance({ dimPercent: 0, featherPageUnits: 12 }, 640, 1280))
      .toEqual({ dimOpacity: 0, featherSigmaPx: 6 });
    expect(highlightRasterAppearance({ dimPercent: 100, featherPageUnits: 0 }, 640, 1280))
      .toEqual({ dimOpacity: 1, featherSigmaPx: 0 });
    expect(highlightRasterAppearance({ dimPercent: 0, featherPageUnits: 0 }, 640, 1280))
      .toEqual({ dimOpacity: 0, featherSigmaPx: 0 });
    for (const width of [0, -1, NaN, Infinity]) {
      expect(() => highlightRasterAppearance(undefined, width, 1280)).toThrow(RangeError);
      expect(() => highlightRasterAppearance(undefined, 1920, width)).toThrow(RangeError);
    }
    expect(() => highlightRasterAppearance(undefined, Number.MAX_VALUE, Number.MIN_VALUE)).toThrow(RangeError);
    expect(() => highlightRasterAppearance(undefined, Number.MIN_VALUE, Number.MAX_VALUE)).toThrow(RangeError);
    expect(() => highlightRasterAppearance(undefined, Number.MAX_VALUE, 1)).toThrow(RangeError);
  });
});
