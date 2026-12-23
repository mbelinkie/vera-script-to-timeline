import { describe, expect, it } from "vitest";
import { compareRasters, EDGE_TOLERANCE, TILE_TOLERANCE } from "../src/pdf-inspector.js";

const width = 64, height = 32;
/** A white page with some gray pixels, as Poppler or the PNG decoder returns it. */
function image(gray: (x: number, y: number) => number = () => 255) {
  const data = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) data.fill(gray(x, y), (y * width + x) * 3, (y * width + x) * 3 + 3);
  return { width, height, channels: 3 as const, data };
}
const wholePage = { x: 0, y: 0, width, height };
const player = { x: 16, y: 8, width: 32, height: 16 };
/** Ink that the two renderers put one pixel apart, as hinted and unhinted glyph stems are. */
const stem = (at: number) => (x: number) => x === at ? 155 : 255;

describe("registration along the outline", () => {
  it("does not read antialiasing on the page's own edge as a moved page", () => {
    const result = compareRasters(image(stem(0)), image(stem(1)), 1, wholePage);
    expect(result.player).toBeLessThanOrEqual(EDGE_TOLERANCE);
    expect(result.page).toBeLessThanOrEqual(TILE_TOLERANCE);
  });

  it.each([
    { edge: "left", line: (x: number) => x === 0 }, { edge: "right", line: (x: number) => x === width - 1 },
    { edge: "top", line: (_: number, y: number) => y === 0 }, { edge: "bottom", line: (_: number, y: number) => y === height - 1 },
  ])("sees a one-pixel line missing from the $edge page edge", ({ line }) => {
    const result = compareRasters(image(), image((x, y) => line(x, y) ? 0 : 255), 1, wholePage);
    expect(result.page).toBeLessThanOrEqual(TILE_TOLERANCE);
    expect(result.player).toBeGreaterThan(EDGE_TOLERANCE);
  });

  it("still compares a player inside the page pixel by pixel", () => {
    const result = compareRasters(image(stem(player.x)), image(stem(player.x + 1)), 1, player);
    expect(result.page).toBeLessThanOrEqual(TILE_TOLERANCE);
    expect(result.player).toBeGreaterThan(EDGE_TOLERANCE);
  });
});
