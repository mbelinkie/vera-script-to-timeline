import { describe, expect, it } from "vitest";
import { drawBox, moveBox, resizeBox } from "../browser/next/youtube-highlight-box.js";
import type { Corner, DrawDrag, MoveDrag, Point, Rect, ResizeDrag } from "../browser/next/youtube-highlight-box.js";

const point = (x: number, y: number): Point => Object.freeze({ x, y });
const box: Rect = Object.freeze({ x: 100, y: 200, width: 80, height: 120 });
const sibling = Object.freeze({ x: 185, y: 200, width: 15, height: 15 });
const boxes = Object.freeze([box, sibling]);
const start = point(110, 210);
const move = (dx: number, dy: number, original = box): MoveDrag =>
  Object.freeze({ phase: "end", box: original, start, point: point(start.x + dx, start.y + dy) });
const resize = (corner: Corner, dx: number, dy: number, scale = 1, original = box): ResizeDrag =>
  Object.freeze({ ...move(dx, dy, original), corner, scale });
const draw = (dx: number, dy: number, scale: number): DrawDrag =>
  Object.freeze({ phase: "end", start: point(100, 200),
    point: point(100 + dx / scale, 200 + dy / scale),
    startScreen: point(0, 0), screenPoint: point(dx, dy) });

describe("draw highlight boxes", () => {
  it.each([0.15, 1, 4])("normalizes all directions and uses independent strict CSS thresholds at scale %s", (scale) => {
    for (const sx of [-1, 1]) {
      for (const sy of [-1, 1]) {
        expect(drawBox(draw(sx * 6, sy * 7, scale))).toBeNull();
        expect(drawBox(draw(sx * 7, sy * 6, scale))).toBeNull();
        const drag = draw(sx * 6.001, sy * 6.001, scale);
        const result = drawBox(drag)!;
        expect(result.x).toBeCloseTo(Math.min(drag.start.x, drag.point.x), 10);
        expect(result.y).toBeCloseTo(Math.min(drag.start.y, drag.point.y), 10);
        expect(result.width).toBeCloseTo(6.001 / scale, 10);
        expect(result.height).toBeCloseTo(6.001 / scale, 10);
      }
    }
  });

  it("preserves tiny fractional draws at 400% without a resize minimum", () => {
    const result = drawBox(draw(-7, -8, 4));
    expect(result).toEqual({ x: 98.25, y: 198, width: 1.75, height: 2 });
  });

  it("clips to page edges and discards empty or canceled draws", () => {
    const drag = draw(10, 10, 1);
    expect(drawBox({ ...drag, start: point(-5, -7), point: point(1290, 2890) }))
      .toEqual({ x: 0, y: 0, width: 1280, height: 2880 });
    expect(drawBox({ ...drag, start: point(-10, 0), point: point(-1, 20) })).toBeNull();
    expect(drawBox({ ...drag, point: point(100, 210) })).toBeNull();
    expect(drawBox({ ...drag, phase: "cancel" })).toBeNull();
    expect(drawBox(draw(0, 10, 1))).toBeNull();
    expect(drawBox({ ...drag, screenPoint: point(Infinity, 8) })).toBeNull();
    expect(drawBox({ ...drag, point: point(NaN, 5) })).toBeNull();
  });
});

describe("move highlight boxes", () => {
  it("retains size, clamps both axes, and never mutates neighboring boxes", () => {
    expect(moveBox(move(10.25, -20.5))).toEqual({ ...box, x: 110.25, y: 179.5 });
    expect(moveBox(move(-500, -500))).toEqual({ ...box, x: 0, y: 0 });
    expect(moveBox(move(2000, 4000))).toEqual({ ...box, x: 1200, y: 2760 });
    expect(boxes).toEqual([{ x: 100, y: 200, width: 80, height: 120 },
      { x: 185, y: 200, width: 15, height: 15 }]);
    expect(boxes[1]).toBe(sibling);
  });

  it("returns no proposal for canceled, invalid or ineffective moves", () => {
    expect(moveBox(move(0, 0))).toBeNull();
    expect(moveBox({ ...move(20, 10), phase: "cancel" })).toBeNull();
    expect(moveBox(move(-100, -100, { ...box, x: 0, y: 0 }))).toBeNull();
    expect(moveBox(move(2, 2, { ...box, width: -1 }))).toBeNull();
    expect(moveBox(move(Infinity, 0))).toBeNull();
  });
});

describe("resize highlight boxes", () => {
  it.each([
    ["nw", { x: 110, y: 220, width: 70, height: 100 }],
    ["ne", { x: 100, y: 220, width: 90, height: 100 }],
    ["sw", { x: 110, y: 200, width: 70, height: 140 }],
    ["se", { x: 100, y: 200, width: 90, height: 140 }],
  ] as const)("resizes %s independently about its opposite corner", (corner, expected) => {
    expect(resizeBox(resize(corner, 10, 20))).toEqual(expected);
  });

  it.each([0.15, 1, 4])("uses the scale-specific resize minimum at %s", (scale) => {
    const minimum = Math.max(4, 8 / scale);
    for (const corner of ["nw", "ne", "sw", "se"] as const) {
      const west = corner.endsWith("w");
      const north = corner.startsWith("n");
      const result = resizeBox(resize(corner, west ? 1000 : -1000, north ? 1000 : -1000, scale))!;
      expect(result.width).toBe(minimum);
      expect(result.height).toBe(minimum);
      expect(west ? result.x + result.width : result.x).toBeCloseTo(west ? 180 : 100, 10);
      expect(north ? result.y + result.height : result.y).toBeCloseTo(north ? 320 : 200, 10);
    }
  });

  it("allows an exact minimum fit at the right and bottom edges at 15% zoom", () => {
    const scale = 0.15;
    const minimum = 8 / scale;
    const x = 1280 - minimum;
    const y = 2880 - minimum;
    const right = { ...box, x, width: 1280 - x };
    const bottom = { ...box, y, height: minimum };
    expect(resizeBox(resize("se", 0, 10, scale, right))).toEqual({ ...right, width: minimum, height: 130 });
    expect(resizeBox(resize("se", 10, 0, scale, bottom))).toEqual({ ...bottom, width: 90, height: minimum });
  });

  it("clamps every corner at the page edge", () => {
    expect(resizeBox(resize("nw", -1000, -1000))).toEqual({ x: 0, y: 0, width: 180, height: 320 });
    expect(resizeBox(resize("ne", 2000, -1000))).toEqual({ x: 100, y: 0, width: 1180, height: 320 });
    expect(resizeBox(resize("sw", -1000, 4000))).toEqual({ x: 0, y: 200, width: 180, height: 2680 });
    expect(resizeBox(resize("se", 2000, 4000))).toEqual({ x: 100, y: 200, width: 1180, height: 2680 });
  });

  it("leaves the original intact if either resize interval is impossible", () => {
    const nearLeft = Object.freeze({ x: 1, y: 200, width: 2, height: 120 });
    const nearBottom = Object.freeze({ x: 100, y: 2878, width: 80, height: 1 });
    expect(resizeBox(resize("nw", -20, -20, 4, nearLeft))).toBeNull();
    expect(resizeBox(resize("se", 20, 20, 4, nearBottom))).toBeNull();
  });

  it("does not expand a tiny box on a zero-displacement resize", () => {
    const tiny = drawBox(draw(7, 7, 4))!;
    expect(resizeBox(resize("se", 0, 0, 4, tiny))).toBeNull();
    expect(resizeBox(resize("se", 1, 1, 4, tiny))).toEqual({ ...tiny, width: 4, height: 4 });
  });

  it("returns no proposal on cancellation, invalid scales and clamped no-ops", () => {
    expect(resizeBox({ ...resize("nw", 10, 10), phase: "cancel" })).toBeNull();
    for (const scale of [0, -1, Infinity, NaN, Number.MIN_VALUE]) {
      expect(resizeBox(resize("nw", 10, 10, scale))).toBeNull();
    }
    expect(resizeBox(resize("nw", -20, -20, 1, { ...box, x: 0, y: 0 }))).toBeNull();
  });

  it("uses original gesture geometry for every preview, with no drift or sibling change", () => {
    const preview = resize("nw", 2.5, -7.25, 4);
    expect(resizeBox({ ...preview, phase: "move" })).toEqual(resizeBox(preview));
    for (let i = 0; i < 20; i++) {
      expect(resizeBox(resize("nw", -1000, -1000, 4))).not.toBeNull();
      expect(resizeBox(preview)).toEqual({ x: 102.5, y: 192.75, width: 77.5, height: 127.25 });
      expect(resizeBox(resize("nw", 0, 0, 4))).toBeNull();
      expect(moveBox(move(2.5, -7.25))).toEqual({ ...box, x: 102.5, y: 192.75 });
    }
    const after = resizeBox(preview)!;
    expect(resizeBox(resize("nw", -2.5, 7.25, 4, after))).toEqual(box);
    expect(boxes[0]).toBe(box);
    expect(boxes[1]).toBe(sibling);
    expect(sibling).toEqual({ x: 185, y: 200, width: 15, height: 15 });
  });
});

it("draws and edits highlights below the YouTube canvas on tall articles", () => {
  const page = { pageWidth: 1280, pageHeight: 4800 };
  const articleBox = { x: 100, y: 4200, width: 80, height: 120 };
  expect(drawBox({ ...draw(80, 120, 1), ...page, start: point(100, 4200), point: point(180, 4320) }))
    .toEqual(articleBox);
  expect(moveBox({ ...move(0, 1000, articleBox), ...page })).toEqual({ ...articleBox, y: 4680 });
  expect(resizeBox({ ...resize("se", 10, 1000, 1, articleBox), ...page }))
    .toEqual({ ...articleBox, width: 90, height: 600 });
  expect(moveBox(move(0, 1000, articleBox))).toBeNull();
});
