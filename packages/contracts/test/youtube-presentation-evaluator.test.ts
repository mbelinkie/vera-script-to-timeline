import { describe, expect, it } from "vitest";
import {
  evaluateYouTubeCamera as sample,
  type CameraEvaluationInput,
  type ResolvedFrame,
} from "../src/youtube-presentation-evaluator.js";

const range = (startSeconds: number, endSeconds: number) => ({ startSeconds, endSeconds });
const frame = (id: string, start: number, end: number, x: number, y: number,
  width: number, outgoing: ResolvedFrame["outgoing"]): ResolvedFrame =>
  ({ id, hold: range(start, end), crop: { x, y, width }, outgoing });

function fixture(): CameraEvaluationInput {
  return {
    use: range(0, 15),
    frames: [
      frame("A", 1, 2, 0, 0, 1280, "linear"),
      frame("B", 4, 5, 100, 800, 640, "ease"),
      frame("C", 7, 8, 200, 1200, 320, "cut"),
      frame("D", 10, 11, 300, 1800, 320, "ease"),
      frame("E", 11, 12, 0, 2100, 640, "linear"),
    ],
  };
}

const crop = (input: CameraEvaluationInput, t: number) => sample(input, t).crop;
const top = { x: 0, y: 0, width: 1280 };

describe("YouTube source-clock camera evaluation", () => {
  it("holds endpoints, interpolates all dimensions and cuts at destination/touching boundaries", () => {
    const input = fixture();
    expect(crop(input, 0)).toEqual(top);
    expect(crop(input, 1.5)).toEqual(top);
    expect(crop(input, 2)).toEqual(top);
    expect(crop(input, 3)).toEqual({ x: 50, y: 400, width: 960 });
    expect(crop(input, 4)).toEqual({ x: 100, y: 800, width: 640 });
    expect(crop(input, 5)).toEqual(crop(input, 4));
    expect(crop(input, 5.5)).toEqual({ x: 115.625, y: 862.5, width: 590 });
    expect(crop(input, 6)).toEqual({ x: 150, y: 1000, width: 480 });
    expect(crop(input, 7)).toEqual({ x: 200, y: 1200, width: 320 });
    expect(crop(input, 9.99)).toEqual(crop(input, 7));
    expect(crop(input, 10)).toEqual({ x: 300, y: 1800, width: 320 });
    expect(crop(input, 10.99)).toEqual(crop(input, 10));
    expect(crop(input, 11)).toEqual({ x: 0, y: 2100, width: 640 });
    expect(crop(input, 15)).toEqual(crop(input, 11));
  });

  it("skips moves with an inactive endpoint and restores the original source-clock move", () => {
    const input = fixture();
    expect(crop({ ...input, use: range(3, 4.5) }, 3)).toEqual(crop(input, 4));
    expect(crop({ ...input, use: range(1.5, 3) }, 3)).toEqual(crop(input, 1.5));
    expect(crop({ ...input, use: range(2, 4) }, 3)).toEqual(top);
    expect(crop({ ...input, use: range(1.5, 4.5) }, 3)).toEqual(crop(input, 3));
    expect(crop(input, 3)).toEqual({ x: 50, y: 400, width: 960 });
  });

  it("projects positive intersections only, preserving all frame IDs and exact trim restoration", () => {
    const input = fixture();
    const snapshot = structuredClone(input);
    const original = sample(input, 4.25);
    expect(sample({ ...input, use: range(2, 4) }, 3).frames).toEqual(
      input.frames.map(({ id }) => ({ id, status: "inactive", visible: null })),
    );
    expect(sample({ ...input, use: range(1.5, 4.5) }, 3).frames).toEqual([
      { id: "A", status: "clipped", visible: range(1.5, 2) },
      { id: "B", status: "clipped", visible: range(4, 4.5) },
      ...["C", "D", "E"].map((id) => ({ id, status: "inactive", visible: null })),
    ]);
    expect(sample({ ...input, use: range(4, 5) }, 5).frames[1]).toEqual(
      { id: "B", status: "active", visible: range(4, 5) },
    );
    expect(sample({ ...input, use: range(10, 11) }, 11).crop).toEqual(crop(input, 10));
    expect(sample({ ...input, use: range(4.25, 4.75) }, 4.5).frames[1]).toEqual(
      { id: "B", status: "clipped", visible: range(4.25, 4.75) },
    );
    expect(sample(input, 4.25)).toEqual(original);
    expect(input).toEqual(snapshot);
  });

  it("returns a detached top crop for empty and all-excluded frames", () => {
    const empty = { use: range(0, 1), frames: [] };
    expect(sample(empty, 0)).toEqual({ crop: top, frames: [] });
    expect(sample(empty, 1).crop).not.toBe(sample(empty, 1).crop);
    const input = fixture();
    expect(crop({ ...input, use: range(12, 15) }, 12)).toEqual(top);
  });

  it("sorts a copy of frozen input and returns detached crop and visible range", () => {
    const input = fixture();
    const reversed = Object.freeze([...input.frames].reverse().map((f) => Object.freeze({
      ...f, hold: Object.freeze(f.hold), crop: Object.freeze(f.crop),
    })));
    const frozen = Object.freeze({ use: Object.freeze(input.use), frames: reversed });
    const at = sample(frozen, 4.5);
    expect(at).toEqual(sample(input, 4.5));
    expect(at.crop).not.toBe(input.frames[1]?.crop);
    expect(at.frames[1]?.visible).not.toBe(input.frames[1]?.hold);
    expect(reversed.map((f) => f.id)).toEqual(["E", "D", "C", "B", "A"]);
    expect(sample(frozen, 3)).toEqual(sample(input, 3));
    expect(sample(frozen, 4.5)).toEqual(at);
  });

  it("accepts inclusive page edges and valid extreme 16:9 widths", () => {
    const frames = [
      frame("min", 0, 1, 1120, 2790, 160, "linear"),
      frame("max", 2, 3, 0, 2160, 1280, "cut"),
    ];
    const input = { use: range(0, 3), frames };
    expect(crop(input, 0)).toEqual({ x: 1120, y: 2790, width: 160 });
    expect(crop(input, 1.5)).toEqual({ x: 560, y: 2475, width: 720 });
    expect(crop(input, 3)).toEqual({ x: 0, y: 2160, width: 1280 });
  });

  it.each([
    range(-1, 2), range(2, 1), range(2, 2), range(NaN, 2), range(0, Infinity),
  ])("rejects malformed use range %j", (use) => {
    expect(() => sample({ ...fixture(), use }, 1)).toThrow(/invalid use range/);
  });

  it.each([-1, 15.01, NaN, Infinity])("rejects out-of-use/nonfinite sample %s", (t) => {
    expect(() => sample(fixture(), t)).toThrow(/sample outside use/);
  });

  it.each([
    range(-1, 2), range(2, 1), range(2, 2), range(NaN, 2), range(0, Infinity),
  ])("rejects malformed hold even if trimmed out %j", (hold) => {
    const input = { use: range(4, 5), frames: [{ ...frame("A", 1, 2, 0, 0, 640, "cut"), hold }] };
    expect(() => sample(input, 4)).toThrow(/invalid hold/);
  });

  it.each([
    { x: 0, y: 0, width: 159 }, { x: 0, y: 0, width: 1281 },
    { x: -1, y: 0, width: 160 }, { x: 0, y: -1, width: 160 },
    { x: 1121, y: 0, width: 160 }, { x: 0, y: 2791, width: 160 },
    { x: NaN, y: 0, width: 160 }, { x: 0, y: Infinity, width: 160 },
    { x: 0, y: 0, width: NaN },
  ])("rejects invalid camera geometry %j", (badCrop) => {
    const input = { use: range(0, 3), frames: [{ ...frame("A", 1, 2, 0, 0, 640, "cut"), crop: badCrop }] };
    expect(() => sample(input, 1)).toThrow(/invalid camera crop/);
  });

  it("rejects overlapping holds, duplicate/blank IDs and unknown outgoing type", () => {
    const a = frame("A", 1, 2, 0, 0, 640, "cut");
    const b = frame("B", 1.5, 3, 0, 0, 640, "ease");
    const use = range(4, 5);
    expect(() => sample({ use, frames: [b, a] }, 4)).toThrow(/overlapping holds/);
    expect(() => sample({ use, frames: [a, { ...b, id: "A", hold: range(2, 3) }] }, 4))
      .toThrow(/duplicate\/empty frame ID/);
    expect(() => sample({ use, frames: [{ ...a, id: " " }] }, 4)).toThrow(/duplicate\/empty frame ID/);
    expect(() => sample({ use, frames: [{ ...a, outgoing: "unknown" as ResolvedFrame["outgoing"] }] }, 4))
      .toThrow(/invalid outgoing type/);
  });
});
