import { describe, expect, it } from "vitest";
import { indexSavedPage, moveWord, selectedBoxes, selectedText, wordAt, wordMiddle, wordRange,
  type MoveKey, type SavedPageIndex } from "../browser/next/saved-page-selection.js";
import { savedPageSoftness } from "../browser/next/saved-page-viewer.js";

type Place = [text: string, x: number, y: number, rtl?: boolean];
/** Paragraphs of 40 by 12 point words. */
function page(...paragraphs: { rtl?: boolean; words: Place[] }[]) {
  return indexSavedPage({ paragraphs: paragraphs.map(({ rtl = false }) => ({ rtl })),
    words: paragraphs.flatMap(({ words }, paragraph) => words.map(([text, x, y, rtl = false], k) =>
      ({ text, x, y, width: 40, height: 12, before: k ? " " : paragraph ? "\n" : "", paragraph, rtl }))) });
}
const at = (index: SavedPageIndex, x: number, y: number) => {
  const word = wordAt(index, x, y);
  return word === undefined ? undefined : index.words[word]!.text;
};
const press = (index: SavedPageIndex, from: number, ...keys: MoveKey[]) => {
  let focus = from;
  for (const key of keys) focus = moveWord(index, focus, key, wordMiddle(index.words[from]!), from);
  return selectedText(index, wordRange({ anchor: from, focus }));
};
// Two columns of one paragraph, side by side, then a paragraph across both.
const columns = page({ words: [["a1", 0, 0], ["a2", 50, 0], ["a3", 0, 20], ["a4", 50, 20], ["a5", 0, 40],
  ["b1", 200, 0], ["b2", 250, 0], ["b3", 200, 20], ["b4", 250, 20]] }, { words: [["c1", 0, 80], ["c2", 50, 80]] });

describe("selecting words on a saved page, by Research's rules", () => {
  it("takes the word under the pointer, and the nearest elsewhere", () => {
    expect([at(columns, 10, 5), at(columns, 220, 25), at(columns, 60, 17), at(columns, 95, 45), at(columns, 900, 25), at(columns, -50, 85)])
      .toEqual(["a1", "b3", "a4", "a5", "b4", "c1"]);
    expect(at(page(), 5, 5)).toBeUndefined();
  });
  it("moves by word, by line and within a column", () => {
    expect(press(columns, 0, "ArrowRight")).toBe("a1 a2");
    expect(press(columns, 1, "ArrowDown")).toBe("a2 a3 a4");
    expect(press(columns, 6, "ArrowUp")).toBe("a5 b1 b2");
    expect(press(columns, 2, "End")).toBe("a3 a4");
    expect(press(columns, 9, "ArrowDown")).toBe("c1 c2");
  });
  it("follows a right-to-left paragraph and gives one box for its line", () => {
    const hebrew = page({ rtl: true, words: [["אחת", 200, 0, true], ["שתיים", 150, 0, true], ["שלוש", 100, 0, true]] });
    expect(press(hebrew, 0, "ArrowLeft", "ArrowLeft")).toBe("אחת שתיים שלוש");
    expect(press(hebrew, 1, "ArrowRight")).toBe("אחת שתיים");
    expect(selectedBoxes(hebrew, { start: 0, end: 2 })).toEqual([{ x: 100, y: 0, width: 140, height: 12 }]);
  });
  it("covers only selected words where a line mixes directions", () => {
    // Read as: see, first, second. On the page "second" sits between them.
    const mixed = page({ words: [["see", 0, 0], ["ראשון", 100, 0, true], ["שני", 50, 0, true]] });
    expect(selectedBoxes(mixed, { start: 0, end: 1 })).toEqual([
      { x: 0, y: 0, width: 40, height: 12 }, { x: 100, y: 0, width: 40, height: 12 }]);
  });
  it("gives one box for each line", () => {
    expect(selectedBoxes(columns, { start: 1, end: 4 })).toEqual([{ x: 50, y: 0, width: 40, height: 12 },
      { x: 0, y: 20, width: 90, height: 12 }, { x: 0, y: 40, width: 40, height: 12 }]);
  });
});

describe("the softness warning", () => {
  // A 1,440-point window on a Retina screen.
  const retina = { raster: { width: 2880, height: 16_000 }, captured: { width: 1440, height: 8000 } };
  const output = { width: 1920, height: 1080 };
  it("starts exactly where a saved pixel must cover more than one output pixel", () => {
    expect(savedPageSoftness(retina, { width: 960, height: 540 }, output)).toBe("");
    const warning = savedPageSoftness(retina, { width: 959, height: 540 }, output);
    expect(warning).toContain("This crop may look soft at 1920 × 1080 output. The capture provides 1918 × 1080 pixels");
    expect(warning).toContain("add a PDF of this page");
  });
  it("uses the saved pixels, so an ordinary screen warns sooner", () => {
    const ordinary = { ...retina, raster: { width: 1440, height: 8000 } };
    expect(savedPageSoftness(ordinary, { width: 1440, height: 810 }, output)).toContain("may look soft");
  });
  it("never calls a shot it cannot check sharp", () => {
    expect(savedPageSoftness(retina, { width: 0, height: 540 }, output)).not.toBe("");
  });
});
