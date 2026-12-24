import { describe, expect, it } from "vitest";
import { bounds, layout, snap, type CameraHold } from "../browser/next/youtube-camera-holds.js";

const hold = (id: string, start: number, end: number, outgoing: CameraHold["outgoing"] = "ease") =>
  Object.freeze({ id, start, end, outgoing });
const a = hold("a", 0, 2, "linear");
const b = hold("b", 4, 5, "ease");
const c = hold("c", 7, 7, "cut");
const frames = Object.freeze([c, a, b]);

describe("camera hold layout", () => {
  it("orders full source holds without mutating scrambled input, independent of trim", () => {
    // A and C can lie outside the visible trim [4, 5]; they still count.
    const expected = {
      ranks: [{ id: "a", rank: 1 }, { id: "b", rank: 2 }, { id: "c", rank: 3 }],
      pairs: [
        { from: "a", to: "b", gap: 1, canMove: true, effective: "linear" },
        { from: "b", to: "c", gap: 1, canMove: true, effective: "ease" },
      ],
    };
    expect(layout(frames)).toEqual(expected);
    expect(layout([a, b, c])).toEqual(expected);
    expect(frames).toEqual([c, a, b]);
    expect(layout([])).toEqual({ ranks: [], pairs: [] });
    expect(layout([c])).toEqual({ ranks: [{ id: "c", rank: 1 }], pairs: [] });
  });

  it("forces cut only while touching and restores either authored move on reopening", () => {
    for (const outgoing of ["ease", "linear", "cut"] as const) {
      const earlier = hold("earlier", 0, 2, outgoing);
      const later = hold("later", 4, 5);
      const touching = snap([later, earlier], "later", "start", 3, 8)!;
      expect(layout([touching, earlier]).pairs).toEqual([
        { from: "earlier", to: "later", gap: 0, canMove: false, effective: "cut" },
      ]);
      expect(earlier.outgoing).toBe(outgoing);
      const reopened = snap([touching, earlier], "later", "start", 4, 8)!;
      expect(layout([reopened, earlier]).pairs).toEqual([
        { from: "earlier", to: "later", gap: 1, canMove: true, effective: outgoing },
      ]);
    }
  });

  it("recomputes pairs on deletion and ranks when authored positions reorder", () => {
    expect(layout([c, a])).toEqual({
      ranks: [{ id: "a", rank: 1 }, { id: "c", rank: 2 }],
      pairs: [{ from: "a", to: "c", gap: 4, canMove: true, effective: "linear" }],
    });
    expect(layout([hold("a", 7, 7, "linear"), b, hold("c", 0, 2, "cut")])).toEqual({
      ranks: [{ id: "c", rank: 1 }, { id: "b", rank: 2 }, { id: "a", rank: 3 }],
      pairs: [
        { from: "c", to: "b", gap: 1, canMove: true, effective: "cut" },
        { from: "b", to: "a", gap: 1, canMove: true, effective: "ease" },
      ],
    });
  });
});

describe("camera hold handles", () => {
  it("uses neighboring full-source holds and inclusive source extremes", () => {
    expect(bounds(a, b, c, 10)).toEqual({ start: [3, 5], end: [4, 6] });
    expect(bounds(null, a, b, 10)).toEqual({ start: [0, 2], end: [0, 3] });
    expect(bounds(b, c, null, 10)).toEqual({ start: [6, 7], end: [7, 9] });
    expect(bounds(null, c, null, 10)).toEqual({ start: [0, 7], end: [7, 9] });
    expect(snap(frames, "b", "start", -5, 10)).toEqual(hold("b", 3, 5));
    expect(snap(frames, "b", "end", 99, 10)).toEqual(hold("b", 4, 6));
    expect(snap(frames, "c", "end", 99, 10)).toEqual(hold("c", 7, 9, "cut"));
    expect(snap([hold("first", 2, 3)], "first", "start", -5, 10)).toEqual(hold("first", 0, 3));
  });

  it("keeps at least one word, preserves stable IDs at repeated word positions", () => {
    const words = ["same", "same", "same", "same", "same"];
    const repeated = Object.freeze([hold("right", 3, 3), hold("left", 0, 1, "linear")]);
    expect(snap(repeated, "left", "start", 4, words.length)).toEqual(hold("left", 1, 1, "linear"));
    expect(snap(repeated, "left", "end", -1, words.length)).toEqual(hold("left", 0, 0, "linear"));
    expect(snap(repeated, "right", "start", 0, words.length)).toEqual(hold("right", 2, 3));
    expect(snap(repeated, "right", "end", 0, words.length)).toBeNull();
  });

  it("extends only an explicit last-start proposal past its saved end", () => {
    const options = { extendLastStart: true };
    expect(snap(frames, "c", "start", 99, 10, options)).toEqual(hold("c", 9, 9, "cut"));
    expect(snap(frames, "c", "start", 7, 10, options)).toBeNull();
    expect(snap(frames, "c", "start", -99, 10, options)).toEqual(hold("c", 6, 7, "cut"));
    expect(snap(frames, "c", "start", 99, 10)).toBeNull();
    expect(snap(frames, "b", "start", 99, 10, options)).toEqual(hold("b", 5, 5));
    expect(snap([c], "c", "start", 99, 10, options)).toBeNull();
    expect(frames).toEqual([c, a, b]);
  });

  it("returns null for ineffective, already clamped, or stale edits", () => {
    expect(snap(frames, "b", "start", 4, 10)).toBeNull();
    expect(snap(frames, "a", "start", -10, 10)).toBeNull();
    expect(snap(frames, "missing", "end", 9, 10)).toBeNull();
    expect(snap([], "missing", "end", 0, 0)).toBeNull();
    expect(snap([hold("only", 0, 0)], "only", "end", 10, 1)).toBeNull();
  });

  it("rejects invalid positions, duplicate IDs, overlap, bounds and proposals", () => {
    for (const invalid of [
      [a, hold("overlap", 2, 3)],
      [a, hold("a", 4, 5)],
      [hold("", 0, 0)],
      [hold("  ", 0, 0)],
      [{ ...a, id: 42 } as unknown as CameraHold],
      [hold("backwards", 2, 1)],
      [hold("negative", -1, 0)],
      [hold("fraction-start", 0.5, 1)],
      [hold("fraction", 0, 1.5)],
      [hold("unsafe", Number.MAX_SAFE_INTEGER + 1, Number.MAX_SAFE_INTEGER + 1)],
      [{ ...a, outgoing: "unknown" } as unknown as CameraHold],
    ]) {
      expect(() => layout(invalid)).toThrow(RangeError);
      expect(() => snap(invalid, "a", "end", 4, 10)).toThrow(RangeError);
    }
    expect(() => bounds(c, b, null, 10)).toThrow(RangeError);
    expect(() => bounds(a, b, c, 7)).toThrow(RangeError);
    expect(() => snap(frames, "b", "start", 3, 7)).toThrow(RangeError);
    expect(() => snap(frames, "b", "start", NaN, 10)).toThrow(RangeError);
    expect(() => snap(frames, "b", "end", 4.5, 10)).toThrow(RangeError);
    expect(() => snap(frames, "b", "end", 4, -1)).toThrow(RangeError);
    expect(() => snap([], "missing", "end", 0, 0.5)).toThrow(RangeError);
    expect(() => snap([], "missing", "end", 0, -1)).toThrow(RangeError);
    expect(() => snap([], "missing", "middle" as "start", 0, 10)).toThrow(RangeError);
  });
});
