import { describe, expect, it } from "vitest";
import { QUOTE_SIZES, isBuiltInQuote, quoteProgress, quoteWords } from "../browser/next/script-preview-quote.js";
import { graphicBackgroundAt } from "../../contracts/browser/graphic-background-effect.js";

const item = { kind: "quote_box", startFrame: 10, endFrame: 70, quote: '"The bell rang."', speaker: " Ada ", speakerTitle: " Keeper ",
  citation: "The Log", italicSpan: { start: 4, end: 7 } };

describe("built-in EV24 preview quote", () => {
  it("matches native wording and preserves the saved citation span", () => {
    expect(quoteWords(item)).toEqual({ quote: "“The bell rang.”", speaker: "Ada, Keeper", citation: { before: "The ", italic: "Log", after: "" } });
    expect(quoteWords({ ...item, speaker: "", speakerTitle: "" }).quote).toBe(item.quote);
    expect(quoteWords({ ...item, speaker: "" }).speaker).toBe("Keeper");
    expect(quoteWords({ ...item, speakerTitle: "", quote: "“A ‘bell’ rang.”" }).quote).toBe("“A ‘bell’ rang.”");
  });
  it("does not replace custom templates or empty cards, and tries the native sizes in order", () => {
    expect(isBuiltInQuote(item)).toBe(true);
    expect(isBuiltInQuote({ ...item, templateProjectRevisionId: "custom" })).toBe(false);
    expect(isBuiltInQuote({ ...item, card: "Quote box: no quote yet" })).toBe(false);
    expect(QUOTE_SIZES).toEqual([70, 58, 50]);
  });
  it("uses the correct cubic entrance and exit for every part and shares the panel with the blur", () => {
    const zero = { border: 0, panel: 0, quote: 0, rule: 0, name: 0, citation: 0 };
    expect(quoteProgress(10, item)).toEqual(zero);
    expect(quoteProgress(69, item)).toEqual(zero);
    expect(quoteProgress(28, item)).toEqual({ border: 1, panel: 1, quote: 1, rule: 1, name: 1, citation: 1 });
    expect(quoteProgress(16, item).border).toBeCloseTo(.875);
    expect(quoteProgress(18, item).rule).toBe(0);
    expect(quoteProgress(19, item).name).toBe(0);
    expect(quoteProgress(20, item).citation).toBe(0);
    expect(quoteProgress(64, item).citation).toBe(0);
    expect(quoteProgress(65, item).name).toBe(0);
    expect(quoteProgress(66, item).quote).toBe(0);
    for (let frame = 9; frame <= 70; frame++) {
      const progress = quoteProgress(frame, item);
      expect(progress.panel).toBe(graphicBackgroundAt(frame, [{ ...item, backgroundEffect: { enabled: true, blur: 1, darken: 1 } }], { numerator: 24, denominator: 1 }).darken);
      for (const value of Object.values(progress)) { expect(value).toBeGreaterThanOrEqual(0); expect(value).toBeLessThanOrEqual(1); }
    }
  });
});
