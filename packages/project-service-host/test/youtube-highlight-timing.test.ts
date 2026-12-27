import { describe, expect, it } from "vitest";
import { fadeSeconds, proposeEnd, proposeStart, step } from "../browser/next/youtube-highlight-timing.js";
import type { HighlightTiming } from "../browser/next/youtube-highlight-timing.js";

const group = Object.freeze({ id: "highlight-a", start: 1, end: 3, fadeIn: 0.3, fadeOut: 0.7 });

describe("source word anchors", () => {
  it("snaps by position, even when source words repeat", () => {
    const words = Object.freeze(["the", "same", "the", "same", "the"]);
    expect(proposeStart(group, words.length, 0)).toEqual({ ...group, start: 0 });
    expect(proposeStart(group, words.length, 2)).toEqual({ ...group, start: 2 });
    expect(proposeEnd(group, words.length, 4)).toEqual({ ...group, end: 4 });
    expect(proposeStart(group, words.length, 1)).toBeNull();
    expect(proposeEnd(group, words.length, 3)).toBeNull();
  });

  it("clamps both handles without crossing or collapsing the interval", () => {
    expect(proposeStart(group, 5, -100)).toEqual({ ...group, start: 0 });
    expect(proposeStart(group, 5, 100)).toEqual({ ...group, start: 2 });
    expect(proposeEnd(group, 5, -100)).toEqual({ ...group, end: 2 });
    expect(proposeEnd(group, 5, 100)).toEqual({ ...group, end: 4 });
    expect(proposeStart({ ...group, start: 2 }, 5, 3)).toBeNull();
    expect(proposeEnd({ ...group, end: 2 }, 5, 1)).toBeNull();
  });

  it("distinguishes a finite final word from beyond and can restore a finite end", () => {
    const last = Object.freeze({ ...group, end: 4 });
    expect(proposeEnd(last, 5, 4)).toBeNull();
    const open = proposeEnd(last, 5, "beyond")!;
    expect(open).toEqual({ ...last, end: null });
    expect(proposeEnd(open, 5, "beyond")).toBeNull();
    expect(proposeEnd(open, 5, 4)).toEqual(last);
    expect(proposeEnd(open, 5, 2)).toEqual({ ...last, end: 2 });
    expect(proposeStart(open, 5, 100)).toEqual({ ...open, start: 4 });
  });

  it("allows an open start on the final word but never invents a later word", () => {
    const single = Object.freeze({ start: 0, end: null });
    for (const target of [-1, 0, 1, 100]) {
      expect(proposeStart(single, 1, target)).toBeNull();
      expect(proposeEnd(single, 1, target)).toBeNull();
    }
    expect(proposeEnd(single, 1, "beyond")).toBeNull();
    const last = Object.freeze({ ...group, start: 4, end: null });
    expect(proposeEnd(last, 5, 4)).toBeNull();
    expect(proposeEnd(last, 5, 5)).toBeNull();
    const moved = proposeStart(last, 5, 3)!;
    expect(proposeEnd(moved, 5, 4)).toEqual({ ...moved, end: 4 });
  });

  it("keeps independent overlapping groups and their metadata untouched", () => {
    const other = Object.freeze({ ...group, id: "highlight-b", start: 2, end: 4 });
    const groups = Object.freeze([group, other]);
    const result = proposeEnd(groups[0]!, 5, "beyond");
    expect(result?.id).toBe("highlight-a");
    expect(result).not.toBe(group);
    expect(groups).toEqual([{ id: "highlight-a", start: 1, end: 3, fadeIn: 0.3, fadeOut: 0.7 },
      { id: "highlight-b", start: 2, end: 4, fadeIn: 0.3, fadeOut: 0.7 }]);
  });

  it("rejects invalid tracks, stale anchors and non-position targets", () => {
    for (const count of [0, -1, 1.5, NaN, Infinity, 3]) {
      expect(proposeStart(group, count, 0)).toBeNull();
      expect(proposeEnd(group, count, "beyond")).toBeNull();
    }
    for (const invalid of [{ ...group, start: -1 }, { ...group, end: 1 }, { ...group, start: 1.5 }]) {
      expect(proposeStart(invalid, 5, 0)).toBeNull();
      expect(proposeEnd(invalid, 5, 4)).toBeNull();
    }
    for (const target of [NaN, Infinity, 1.5]) {
      expect(proposeStart(group, 5, target)).toBeNull();
      expect(proposeEnd(group, 5, target)).toBeNull();
    }
  });
});

describe("fade durations", () => {
  it("defaults independently to 0.3 and changes only the selected duration", () => {
    const unset = Object.freeze({ start: 0, end: 1 });
    expect(fadeSeconds(unset, "fadeIn")).toBe(0.3);
    expect(fadeSeconds(unset, "fadeOut")).toBe(0.3);
    expect(step(unset, "fadeIn", 1)).toEqual({ ...unset, fadeIn: 0.4 });
    expect(step(unset, "fadeOut", -1)).toEqual({ ...unset, fadeOut: 0.2 });
    expect(step(group, "fadeIn", -1)).toEqual({ ...group, fadeIn: 0.2 });
    expect(step(group, "fadeOut", 1)).toEqual({ ...group, fadeOut: 0.8 });
  });

  it("steps both ways in exact tenths, with no-op limits", () => {
    for (const field of ["fadeIn", "fadeOut"] as const) {
      const other = field === "fadeIn" ? "fadeOut" : "fadeIn";
      let current: HighlightTiming = Object.freeze({ ...group, [field]: 0.1 });
      expect(step(current, field, -1)).toBeNull();
      for (let tenth = 2; tenth <= 20; tenth++) {
        current = Object.freeze(step(current, field, 1)!);
        expect(current[field]).toBe(tenth / 10);
        expect(current[other]).toBe(group[other]);
        expect(current.start).toBe(group.start);
        expect(current.end).toBe(group.end);
      }
      expect(step(current, field, 1)).toBeNull();
      for (let tenth = 19; tenth >= 1; tenth--) {
        current = Object.freeze(step(current, field, -1)!);
        expect(current[field]).toBe(tenth / 10);
      }
      expect(step(current, field, -1)).toBeNull();
    }
  });

  it("disables fade-out for open ends and preserves its duration when restored", () => {
    const open = Object.freeze(proposeEnd(group, 5, "beyond")!);
    expect(step(open, "fadeOut", -1)).toBeNull();
    expect(step(open, "fadeOut", 1)).toBeNull();
    const adjusted = step(open, "fadeIn", 1)!;
    expect(adjusted).toEqual({ ...open, fadeIn: 0.4 });
    const restored = proposeEnd(adjusted, 5, 3)!;
    expect(restored).toEqual({ ...group, fadeIn: 0.4 });
    expect(step(restored, "fadeOut", -1)).toEqual({ ...restored, fadeOut: 0.6 });
  });

  it("rejects malformed duration and anchor inputs", () => {
    for (const fadeIn of [NaN, Infinity, 0, 2.1]) {
      expect(step({ ...group, fadeIn }, "fadeIn", 1)).toBeNull();
    }
    expect(step({ ...group, end: group.start }, "fadeIn", 1)).toBeNull();
  });
});
