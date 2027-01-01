import { describe, expect, it } from "vitest";
import { DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE, graphicBackgroundAt } from "../browser/graphic-background-effect.js";
const rate = { numerator: 24, denominator: 1 };
const amounts = DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE;
const box = (startFrame: number, endFrame: number, effect = amounts) => ({
  startFrame, endFrame, backgroundEffect: { enabled: true, ...effect },
});
const at = (frame: number, ...graphics: Parameters<typeof graphicBackgroundAt>[1]) => graphicBackgroundAt(frame, graphics, rate);
const clear = { blur: 0, darken: 0 };

describe("graphic background timing", () => {
  it("follows the panel delay, cubic ease, hold and clear without state", () => {
    const g = box(10, 70);
    for (const frame of [0, 9, 10, 12, 69, 70]) expect(at(frame, g)).toEqual(clear);
    expect(at(18, g).darken).toBeCloseTo(0.35);
    expect(at(24, g)).toEqual(amounts);
    expect(at(60, g)).toEqual(amounts);
    expect(at(65, g).darken).toBeGreaterThan(0);
    expect(at(65, g).darken).toBeLessThan(amounts.darken);
    expect(at(18, g)).toEqual(at(18, g));
  });
  it("handles very short boxes without overshoot or a division by zero", () => {
    for (let frame = 0; frame < 10; frame++) {
      const value = at(frame, box(2, 7));
      expect(value.blur).toBeGreaterThanOrEqual(0);
      expect(value.darken).toBeLessThanOrEqual(amounts.darken);
    }
    expect(at(5, box(2, 7)).blur).toBeGreaterThan(0);
  });
  it("keeps touching and overlapping graphics joined, never adds amounts", () => {
    const a = box(0, 40), b = box(40, 80);
    expect(at(39, a, b)).toEqual(amounts);
    expect(at(40, a, b)).toEqual(amounts);
    const c = box(30, 90, { blur: 0.02, darken: 0.2 });
    expect(at(35, c, a)).toEqual({ blur: 0.02, darken: 0.4 });
    expect(at(50, a, c)).toEqual({ blur: 0.02, darken: 0.2 });
    expect(at(40, a, box(41, 80))).toEqual(clear);
  });
  it("does nothing for absent or disabled settings", () => {
    expect(at(25, { startFrame: 0, endFrame: 90 })).toEqual(clear);
    expect(at(25, { ...box(0, 90), backgroundEffect: { enabled: false, ...amounts } })).toEqual(clear);
  });
});
