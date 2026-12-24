import { describe, expect, it } from "vitest";
import {
  anchorAt, center, clampView, clientPoint, fitHorizontal, fitRects, panBy, project, overlayAppearance,
  rectCenter, rectOnPage, rectUnion, revealRect, resizeView, safeBounds, unproject,
  validPage, validRect, validTransform, zoomAt, wheelPixels, pinchMetrics, textPageScale, stackedHighlightLabels,
} from "../browser/next/youtube-viewport-model.js";
import type { Bounds, Point, Rect, Transform } from "../browser/next/youtube-viewport-model.js";

const page = Object.freeze({ width: 1280, height: 2880 });
const bounds = Object.freeze(safeBounds(950, 620)!);
const nearPoint = (actual: Point, expected: Point) => {
  expect(actual.x).toBeCloseTo(expected.x, 9);
  expect(actual.y).toBeCloseTo(expected.y, 9);
};
const expectInside = (t: Transform, rect: Rect, b: Bounds, padding = 20) => {
  const tl = project(t, rect)!;
  const br = project(t, { x: rect.x + rect.width, y: rect.y + rect.height })!;
  expect(tl.x).toBeGreaterThanOrEqual(b.left + padding - 1e-8);
  expect(tl.y).toBeGreaterThanOrEqual(b.top + padding - 1e-8);
  expect(br.x).toBeLessThanOrEqual(b.right - padding + 1e-8);
  expect(br.y).toBeLessThanOrEqual(b.bottom - padding + 1e-8);
};

describe("YouTube source viewport coordinates", () => {
  it("uses the identical page transform for registered PDF logical units at fit and 400%", () => {
    const logical = { width: 640, height: 1440 };
    expect(textPageScale(logical, page)).toBe(2);
    expect(textPageScale({ ...logical, height: 1439 }, page)).toBeNull();
    expect(textPageScale({ width: 0, height: 1 }, page)).toBeNull();
    for (const scale of [0.55, 4]) {
      const t = { tx: -38, ty: 15, scale };
      const point = { x: 84, y: 120 };
      const saved = project(t, { x: point.x * 2, y: point.y * 2 });
      expect(saved).toEqual({ x: t.tx + point.x * scale * 2, y: t.ty + point.y * scale * 2 });
    }
  });

  it("suppresses only stacked horizontally overlapping labels within one group in visual order", () => {
    const boxes = [
      { id: "second", x: 10, y: 23, width: 20, height: 10 },
      { id: "first", x: 8, y: 10, width: 30, height: 10 },
      { id: "other-column", x: 70, y: 23, width: 20, height: 10 },
      { id: "far", x: 10, y: 90, width: 20, height: 10 },
    ];
    expect([...stackedHighlightLabels(boxes)]).toEqual(["second"]);
    expect(boxes[0]!.id).toBe("second");
  });

  it("keeps exact trim status independent of selection and hide inactive", () => {
    const inactive = { trimStatus: "inactive" } as const;
    expect(overlayAppearance(inactive, false, false)).toEqual({ state: "inactive", trimStatus: "inactive", visible: true });
    expect(overlayAppearance(inactive, false, true).visible).toBe(false);
    expect(overlayAppearance(inactive, true, true)).toEqual({ state: "selected", trimStatus: "inactive", visible: true });
    expect(overlayAppearance({ trimStatus: "clipped" }, false, true)).toEqual({ state: "active", trimStatus: "clipped", visible: true });
    expect(overlayAppearance({ trimStatus: "active" }, true, true)).toEqual({ state: "selected", trimStatus: "active", visible: true });
    expect(overlayAppearance({}, true, true)).toEqual({ state: "selected", trimStatus: "unknown", visible: true });
    expect(overlayAppearance({ inactive: true }, false, false).trimStatus).toBe("inactive");
  });
  it.each([3, 4])("inverts logical coordinates at %sx after diagonal pan and resize", scale => {
    const logical = Object.freeze({ x: 641.25, y: 1928.5 });
    const t = Object.freeze(anchorAt(logical, { x: 400, y: 270 }, scale, page, bounds)!);
    const pan = panBy(t, { x: -117, y: 91 }, page, bounds)!;
    expect(pan).toEqual({ scale, tx: t.tx - 117, ty: t.ty + 91 });
    const smaller = safeBounds(700, 510)!;
    const resized = resizeView(pan, bounds, smaller, page)!;
    expect(resized.scale).toBe(scale);
    nearPoint(unproject(resized, center(smaller))!, unproject(pan, center(bounds))!);
    const expected = {
      x: 400 - 117 + center(smaller)!.x - center(bounds)!.x,
      y: 270 + 91 + center(smaller)!.y - center(bounds)!.y,
    };
    nearPoint(project(resized, logical)!, expected);
    const local = clientPoint({ x: expected.x + 123, y: expected.y + 47 }, { left: 123, top: 47 })!;
    nearPoint(unproject(resized, local)!, logical);
    expect(project(resized, { x: logical.x + 100, y: logical.y })!.x - expected.x).toBeCloseTo(100 * scale, 9);
    // The capture's 1920x4320 sampling grid is 1.5x denser, not the logical coordinate grid.
    expect(project(resized, { x: logical.x, y: logical.y + 100 })!.y - expected.y).toBeCloseTo(100 * scale, 9);
    expect(t).toEqual({ scale, tx: 400 - logical.x * scale, ty: 270 - logical.y * scale });
  });

  it("anchors pointer zoom and supports independent absolute zoom and moving pinch centroid", () => {
    const at = { x: 350, y: 240 }, p = { x: 500, y: 900 };
    const t = anchorAt(p, at, 1, page, bounds)!;
    const z = zoomAt(t, at, 99, page, bounds)!;
    expect(z.scale).toBe(4);
    nearPoint(unproject(z, at)!, p);
    expect(zoomAt(z, at, .01, page, bounds)!.scale).toBe(.15);
    const moved = anchorAt(p, { x: 410, y: 180 }, 3, page, bounds)!;
    nearPoint(project(moved, p)!, { x: 410, y: 180 });
    const selection = { x: 720, y: 1300, width: 120, height: 80 };
    const centered = anchorAt(rectCenter(selection), center(bounds), 4, page, bounds)!;
    nearPoint(project(centered, rectCenter(selection))!, center(bounds)!);
    const horizontal = fitHorizontal(page, bounds)!;
    expect(horizontal.scale).toBe((bounds.right - bounds.left) / page.width);
    nearPoint(project(horizontal, { x: 0, y: 0 })!, { x: bounds.left, y: bounds.top });
  });

  it("keeps 80px reachable in both directions at 400% without mutating state", () => {
    const t = Object.freeze({ scale: 4, tx: 1e9, ty: -1e9 });
    expect(clampView(t, page, bounds)).toEqual({
      scale: 4, tx: bounds.right - 80, ty: bounds.top + 80 - page.height * 4,
    });
    expect(panBy(t, { x: -2e9, y: 2e9 }, page, bounds)).toEqual({
      scale: 4, tx: bounds.left + 80 - page.width * 4, ty: bounds.bottom - 80,
    });
    expect(t.tx).toBe(1e9);
    expect(t.ty).toBe(-1e9);
  });

  it("retains the entire small page or safe viewport when either is under 80px", () => {
    const tiny = safeBounds(76, 106)!;
    const small = { width: 10, height: 300 };
    const t = { scale: 1, tx: -1000, ty: 1000 };
    expect(clampView(t, small, tiny)).toEqual({ scale: 1, tx: tiny.left, ty: tiny.top });
    expect(clampView({ ...t, tx: 1000, ty: -1000 }, small, tiny)).toEqual({
      scale: 1, tx: tiny.right - small.width, ty: tiny.bottom - small.height,
    });
    const resized = resizeView({ scale: 4, tx: -4000, ty: -8000 }, bounds, tiny, page)!;
    expect(resized.scale).toBe(4);
    expect(resized.tx).toBeLessThanOrEqual(tiny.left);
    expect(resized.tx + page.width * 4).toBeGreaterThanOrEqual(tiny.right);
  });

  it("reserves controls and handles collapsed, invalid or overflowing geometry without NaN", () => {
    expect(bounds).toEqual({ left: 32, right: 936, top: 8, bottom: 562 });
    for (const invalid of [safeBounds(0, 0), safeBounds(46, 100), safeBounds(100, 66),
      safeBounds(Infinity, 800), safeBounds(100, 100, -1)]) expect(invalid).toBeNull();
    for (const invalid of [{ width: 0, height: 2 }, { width: 1, height: -1 },
      { width: NaN, height: 1 }, { width: Number.MAX_VALUE, height: 2 },
      { width: Number.MIN_VALUE, height: 2 }]) {
      expect(validPage(invalid)).toBe(false);
      expect(fitHorizontal(invalid, bounds)).toBeNull();
      expect(clampView({ scale: 1, tx: 0, ty: 0 }, invalid, bounds)).toBeNull();
    }
    for (const scale of [0, .14, 4.01, Infinity, NaN]) {
      const t = { scale, tx: 0, ty: 0 };
      expect(validTransform(t)).toBe(false);
      expect(project(t, { x: 1, y: 1 })).toBeNull();
      expect(unproject(t, { x: 1, y: 1 })).toBeNull();
      expect(clampView(t, page, bounds)).toBeNull();
    }
    expect(validTransform({ scale: 1, tx: Infinity, ty: 0 })).toBe(false);
    const t = fitHorizontal(page, bounds)!;
    expect(project(t, { x: NaN, y: 1 })).toBeNull();
    expect(unproject(t, null)).toBeNull();
    expect(unproject(t, { x: "1" as unknown as number, y: 2 })).toBeNull();
    expect(project({ scale: 4, tx: 0, ty: 0 }, { x: Number.MAX_VALUE, y: 0 })).toBeNull();
    expect(clientPoint({ x: 1, y: 2 }, { left: Infinity, top: 0 })).toBeNull();
    // Runtime callers must not coerce malformed client-rect values into coordinates.
    expect(clientPoint({ x: 1, y: 2 }, { left: "0" as unknown as number, top: 0 })).toBeNull();
    expect(anchorAt(null, { x: 1, y: 1 }, 1, page, bounds)).toBeNull();
    expect(zoomAt(t, { x: 1, y: 1 }, -1, page, bounds)).toBeNull();
    expect(panBy(t, { x: Infinity, y: 0 }, page, bounds)).toBeNull();
    expect(resizeView(t, bounds, null, page)).toBeNull();
    expect(fitHorizontal(page, { ...bounds, right: bounds.left })).toBeNull();
  });
});

describe("YouTube source viewport framing", () => {
  const first = Object.freeze({ x: 50, y: 900, width: 320, height: 180 });
  const second = Object.freeze({ x: 650, y: 1950, width: 260, height: 146 });
  const frames = Object.freeze([first, second]);
  it("fits frame union with constant CSS padding and ignores invalid rectangles", () => {
    expect(rectUnion(frames)).toEqual({ x: 50, y: 900, width: 860, height: 1196 });
    const t = fitRects(frames, page, bounds, 32)!;
    expectInside(t, first, bounds, 32);
    expectInside(t, second, bounds, 32);
    const invalid = { x: 0, y: 3000, width: 20, height: 10 };
    expect(rectOnPage(invalid, page)).toBe(false);
    expect(fitRects([...frames, invalid], page, bounds, 32)).toEqual(t);
    expect(fitRects([], page, bounds)).toEqual(fitRects([invalid], page, bounds));
    expectInside(fitRects([], page, bounds)!, { x: 0, y: 0, ...page }, bounds);
    expect(frames).toEqual([first, second]);
    expect(validRect({ ...first, width: 0 })).toBe(false);
    expect(validRect({ ...first, x: Infinity })).toBe(false);
    expect(validRect({ ...first, x: Number.MAX_VALUE, width: 1 })).toBe(false);
    expect(rectUnion([])).toBeNull();
    expect(fitRects(frames, page, bounds, NaN)).toBeNull();
  });

  it("reveals by minimum translation when possible and zooms out only when necessary", () => {
    const before = Object.freeze(fitHorizontal(page, bounds)!);
    const after = revealRect(before, second, page, bounds)!;
    expectInside(after, second, bounds);
    expect(after.scale).toBe(before.scale);
    expect(after.tx).toBe(before.tx);
    expect(project(after, { x: second.x, y: second.y + second.height })!.y).toBeCloseTo(bounds.bottom - 20, 9);
    expect(revealRect(after, second, page, bounds)).toEqual(after);
    expect(before.ty).toBe(bounds.top);
    const high = anchorAt(rectCenter(second), center(bounds), 4, page, bounds)!;
    const lower = revealRect(high, second, page, bounds)!;
    expect(lower.scale).toBeLessThan(4);
    expectInside(lower, second, bounds);
    // A frame past the page edge is revealed whole; one wholly off the page is not a frame.
    const past = { x: -300, y: -100, width: 1880, height: 1057.5 };
    expectInside(revealRect(high, past, page, bounds)!, past, bounds);
    expectInside(fitRects([past], page, bounds)!, past, bounds);
    expect(revealRect(high, { ...second, x: -second.width }, page, bounds)).toBeNull();
  });

  it("centers an oversized frame at minimum scale and remains reachable even in a tiny viewport", () => {
    const small = safeBounds(200, 180)!;
    const full = { x: 0, y: 0, ...page };
    const t = fitRects([full], page, small)!;
    expect(t.scale).toBe(.15);
    nearPoint(project(t, rectCenter(full))!, center(small)!);
    expect(revealRect({ scale: 4, tx: 0, ty: 0 }, full, page, small)).toEqual(t);
    const collapsed = safeBounds(46.5, 66.5)!;
    const narrow = fitRects(frames, page, collapsed)!;
    expect(narrow.scale).toBe(.15);
    expect(clampView(narrow, page, collapsed)).toEqual(narrow);
  });
});

describe("YouTube source viewport gesture helpers", () => {
  it("converts pixel, line, page, diagonal and shifted wheel input", () => {
    expect(wheelPixels(12, -30, 0, false, 500)).toEqual({ x: 12, y: -30 });
    expect(wheelPixels(0, 3, 1, true, 500)).toEqual({ x: 48, y: 0 });
    expect(wheelPixels(2, -1, 2, false, 500)).toEqual({ x: 1000, y: -500 });
    expect(wheelPixels(5, 0, 0, true, 500)).toEqual({ x: 5, y: 0 });
    expect(wheelPixels(0, 1, 3, false, 500)).toBeNull();
    expect(wheelPixels(0, NaN, 0, false, 500)).toBeNull();
    expect(wheelPixels(0, 1, 0, false, 0)).toBeNull();
    expect(wheelPixels(0, Number.MAX_VALUE, 2, false, 500)).toBeNull();
  });

  it("anchors moving two-touch centroid and rejects degenerate touch pairs", () => {
    const a = Object.freeze({ x: 300, y: 200 });
    const b = Object.freeze({ x: 380, y: 260 });
    const start = pinchMetrics(a, b)!;
    expect(start).toEqual({ midpoint: { x: 340, y: 230 }, distance: 100 });
    const t = anchorAt({ x: 600, y: 1700 }, start.midpoint, 2, page, bounds)!;
    const next = pinchMetrics({ x: 320, y: 160 }, { x: 480, y: 280 })!;
    const anchor = unproject(t, start.midpoint)!;
    const z = anchorAt(anchor, next.midpoint, t.scale * next.distance / start.distance, page, bounds)!;
    expect(z.scale).toBe(4);
    nearPoint(project(z, anchor)!, next.midpoint);
    expect(pinchMetrics(a, a)).toBeNull();
    expect(pinchMetrics(a, null)).toBeNull();
    expect(pinchMetrics(a, { x: Infinity, y: 0 })).toBeNull();
  });
});
