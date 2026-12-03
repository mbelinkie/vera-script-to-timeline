import { describe, expect, it } from "vitest";

import { countdownPlacementV2 } from "../src/wall-countdown-v2.js";

describe("#968 wall countdown placement", () => {
  it("uses the full asset over the last frames of a longer clip", () => {
    expect(countdownPlacementV2({ startFrame: 10, endFrame: 130 }, 130, 72)).toEqual({
      recordRange: { startFrame: 58, endFrame: 130 },
      sourceRange: { startFrame: 0, endFrame: 72 },
    });
  });

  it("uses the whole clip and asset when their lengths match", () => {
    expect(countdownPlacementV2({ startFrame: 0, endFrame: 72 }, 72, 72)).toEqual({
      recordRange: { startFrame: 0, endFrame: 72 },
      sourceRange: { startFrame: 0, endFrame: 72 },
    });
  });

  it("trims the start of the asset for a short clip or one-frame clip", () => {
    expect(countdownPlacementV2({ startFrame: 120, endFrame: 130 }, 130, 72)).toEqual({
      recordRange: { startFrame: 120, endFrame: 130 },
      sourceRange: { startFrame: 62, endFrame: 72 },
    });
    expect(countdownPlacementV2({ startFrame: 129, endFrame: 130 }, 130, 72)).toEqual({
      recordRange: { startFrame: 129, endFrame: 130 },
      sourceRange: { startFrame: 71, endFrame: 72 },
    });
    expect(countdownPlacementV2({ startFrame: 0, endFrame: 1 }, 1, 1)).toEqual({
      recordRange: { startFrame: 0, endFrame: 1 },
      sourceRange: { startFrame: 0, endFrame: 1 },
    });
  });

  it("omits absent, gapped and overlapping predecessors", () => {
    expect(countdownPlacementV2(null, 0, 72)).toBeNull();
    expect(countdownPlacementV2(null, 130, 72)).toBeNull();
    expect(countdownPlacementV2({ startFrame: 10, endFrame: 20 }, 21, 72)).toBeNull();
    expect(countdownPlacementV2({ startFrame: 10, endFrame: 20 }, 19, 72)).toBeNull();
  });

  it("rejects invalid wall frames and asset lengths even with no predecessor", () => {
    const invalid = [-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1];
    for (const frame of invalid) {
      expect(() => countdownPlacementV2(null, frame, 72)).toThrow(RangeError);
      expect(() => countdownPlacementV2(null, 0, frame)).toThrow(RangeError);
    }
    expect(() => countdownPlacementV2(null, 0, 0)).toThrow(RangeError);
  });

  it("rejects invalid clip ranges before testing adjacency", () => {
    for (const clip of [
      { startFrame: -1, endFrame: 20 },
      { startFrame: 0, endFrame: -1 },
      { startFrame: 0.5, endFrame: 20 },
      { startFrame: 0, endFrame: 20.5 },
      { startFrame: NaN, endFrame: 20 },
      { startFrame: 0, endFrame: NaN },
      { startFrame: Infinity, endFrame: 20 },
      { startFrame: 0, endFrame: Infinity },
      { startFrame: 0, endFrame: Number.MAX_SAFE_INTEGER + 1 },
      { startFrame: Number.MAX_SAFE_INTEGER + 1, endFrame: 20 },
      { startFrame: 20, endFrame: 20 },
      { startFrame: 21, endFrame: 20 },
    ]) {
      expect(() => countdownPlacementV2(clip, 30, 72)).toThrow(RangeError);
    }
  });

  it("preserves safe integer endpoints near the numeric boundary without mutation", () => {
    const end = Number.MAX_SAFE_INTEGER;
    const clip = Object.freeze({ startFrame: end - 2, endFrame: end });
    expect(countdownPlacementV2(clip, end, end)).toEqual({
      recordRange: { startFrame: end - 2, endFrame: end },
      sourceRange: { startFrame: end - 2, endFrame: end },
    });
    expect(clip).toEqual({ startFrame: end - 2, endFrame: end });
  });
});
