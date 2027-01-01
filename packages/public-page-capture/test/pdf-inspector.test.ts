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

const word = { x: 0, y: 4, width: 12, height: 12 };
/** A stem inside the word's own lines, so the rest of the edge is untouched. */
const letter = (at: number) => (x: number, y: number) => x === at && y >= word.y && y < word.y + word.height ? 155 : 255;

describe("registration along the outline", () => {
  it("does not read a word's antialiasing on the page's own edge as a moved page", () => {
    const result = compareRasters(image(letter(0)), image(letter(1)), 1, wholePage, [word]);
    expect(result.player).toBeLessThanOrEqual(EDGE_TOLERANCE);
    expect(result.page).toBeLessThanOrEqual(TILE_TOLERANCE);
  });

  it("stays strict on the page edge where no word is", () => {
    const words = [{ ...word, x: 20 }];
    expect(compareRasters(image(letter(0)), image(letter(1)), 1, wholePage, words).player).toBeGreaterThan(EDGE_TOLERANCE);
  });

  it.each([
    { name: "a one-pixel line on the left", mark: (x: number) => x === 0 ? 0 : 255 },
    { name: "a one-pixel line on the right", mark: (x: number) => x === width - 1 ? 0 : 255 },
    { name: "a one-pixel line on the top", mark: (_: number, y: number) => y === 0 ? 0 : 255 },
    { name: "a one-pixel line on the bottom", mark: (_: number, y: number) => y === height - 1 ? 0 : 255 },
    { name: "a faint line", mark: (x: number) => x === width - 1 ? 204 : 255 },
    { name: "a mark four pixels long", mark: (x: number, y: number) => x === width - 1 && y >= 8 && y < 12 ? 0 : 255 },
    { name: "a line beside a word", mark: (x: number) => x === 0 ? 0 : 255, words: [word] },
  ])("sees $name missing from the page edge", ({ mark, words }) => {
    const result = compareRasters(image(), image(mark), 1, wholePage, words);
    expect(result.page).toBeLessThanOrEqual(TILE_TOLERANCE);
    expect(result.player).toBeGreaterThan(EDGE_TOLERANCE);
  });

  it("still compares a player inside the page pixel by pixel, words or not", () => {
    const words = [{ ...player }];
    const result = compareRasters(image(stem(player.x)), image(stem(player.x + 1)), 1, player, words);
    expect(result.page).toBeLessThanOrEqual(TILE_TOLERANCE);
    expect(result.player).toBeGreaterThan(EDGE_TOLERANCE);
  });
});
