import { describe, expect, it } from "vitest";
import { articlePage, articleCameraPresets, initialArticleHolds, matchArticleFraming } from "../src/article-presentation-framing.js";
import { evaluateYouTubePresentation } from "../src/youtube-presentation-evaluator.js";

describe("saved article framing", () => {
  const page = articlePage({ width: 1280, height: 4800 });
  it("preserves aspect and supplies only the two article presets", () => {
    expect(page.height).toBe(4800);
    const presets = articleCameraPresets(page);
    expect(presets.map(p => p.name)).toEqual(["Wide", "Top center"]);
    expect(presets[0]!.crop.width).toBeCloseTo(1625.6);
    expect(presets[1]!.crop.width).toBeCloseTo(1117.44);
  });
  it("starts wide and moves to top center without overlapping holds on short rows", () => {
    expect(initialArticleHolds(8)).toEqual([{ first: 0, last: 1, preset: "wide" },
      { first: 5, last: 5, preset: "top_center" }]);
    for (const n of [3, 4, 5]) {
      const [first, second] = initialArticleHolds(n);
      expect(first!.last).toBeLessThan(second!.first);
      expect(second!.first - first!.last).toBeGreaterThan(1);
      expect(second!.last).toBeLessThan(n);
    }
    // Two words leave no room to move, so the shot holds instead of cutting.
    expect(initialArticleHolds(2)).toEqual([{ first: 0, last: 1, preset: "wide" }]);
    expect(initialArticleHolds(1)).toEqual([{ first: 0, last: 0, preset: "wide" }]);
    expect(initialArticleHolds(0)).toEqual([]);
  });
  it("fits all boxes even when they span the tall saved article", () => {
    const boxes = [{ x: 20, y: 100, width: 100, height: 40 }, { x: 920, y: 4400, width: 100, height: 50 }];
    const crop = matchArticleFraming(page, 1280, 1920, boxes)!;
    for (const b of boxes) {
      expect(crop.x).toBeLessThanOrEqual(b.x);
      expect(crop.x + crop.width).toBeGreaterThanOrEqual(b.x + b.width);
      expect(crop.y).toBeLessThanOrEqual(b.y);
      expect(crop.y + crop.width * 9 / 16).toBeGreaterThanOrEqual(b.y + b.height);
    }
    expect(matchArticleFraming(page, 1280, 1920, [{ x: 10, y: 4200, width: 30, height: 30 }])?.width).toBe(960);
    expect(matchArticleFraming(page, 1280, 1920, [{ x: 10, y: 4800, width: 30, height: 30 }])).toBeNull();
  });
  it("uses the same evaluator and fades on tall pages, without changing YouTube bounds", () => {
    const input = { use: { startSeconds: 0, endSeconds: 10 }, frames: [],
      groups: [{ id: "group", onSeconds: 1, boxes: [{ id: "box", x: 20, y: 4200, width: 40, height: 50 }] }] };
    expect(evaluateYouTubePresentation({ ...input, page }, 2).groups[0]!.opacity).toBe(1);
    expect(() => evaluateYouTubePresentation(input, 2)).toThrow("invalid highlight box");
  });
});
