import { describe, expect, it } from "vitest";
import {
  DIM_OPACITY, FEATHER_PAGE_UNITS,
  evaluateYouTubeCamera as sample,
  evaluateYouTubePresentation as shot,
  type CameraEvaluationInput,
  type EvaluationInput,
  type HighlightBox,
  type ResolvedFrame,
  type ResolvedHighlight,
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
    { x: 0, y: 0, width: 159 }, { x: 0, y: 0, width: 2561 },
    { x: -160, y: 0, width: 160 }, { x: 0, y: -90, width: 160 },
    { x: 1280, y: 0, width: 160 }, { x: 0, y: 2880, width: 160 },
    { x: NaN, y: 0, width: 160 }, { x: 0, y: Infinity, width: 160 },
    { x: 0, y: 0, width: NaN },
  ])("rejects invalid camera geometry %j", (badCrop) => {
    const input = { use: range(0, 3), frames: [{ ...frame("A", 1, 2, 0, 0, 640, "cut"), crop: badCrop }] };
    expect(() => sample(input, 1)).toThrow(/invalid camera crop/);
  });

  it.each([
    { x: -579.05, y: 0, width: 2438.1 }, { x: 0, y: -89, width: 160 }, { x: 1279, y: 2879, width: 2560 },
  ])("samples a framing that reaches past the page %j", (crop) => {
    const input = { use: range(0, 3), frames: [{ ...frame("A", 1, 2, 0, 0, 640, "cut"), crop }] };
    expect(sample(input, 1).crop).toEqual(crop);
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

const box = (id: string): HighlightBox => ({ id, x: 100, y: 200, width: 80, height: 40 });
const group = (id: string, onSeconds: number, offSeconds?: number): ResolvedHighlight => ({
  id, onSeconds, ...(offSeconds === undefined ? {} : { offSeconds }),
  fadeInSeconds: 1, fadeOutSeconds: 1, boxes: [box(id + "-box")],
});

function presentation(): EvaluationInput {
  return {
    ...fixture(),
    groups: [
      group("G1", 2, 6),
      { ...group("G2", 4, 4.5), boxes: [box("G2-a"), box("G2-b")] },
      group("G3", 9),
    ],
  };
}

describe("YouTube independent source-clock highlights", () => {
  it("keeps legacy samples identical and changes only the single dim layer for explicit appearance", () => {
    const input = presentation();
    const appearance = Object.freeze({ dimPercent: 70, featherPageUnits: 12 });
    const snapshot = structuredClone(input);
    expect([DIM_OPACITY, FEATHER_PAGE_UNITS]).toEqual([.55, 5]);
    for (const use of [input.use, range(4.25, 6.5), range(6.5, 7)]) {
      for (const t of [use.startSeconds, (use.startSeconds + use.endSeconds) / 2, use.endSeconds]) {
        const trimmed = { ...input, use };
        const legacy = shot(trimmed, t);
        const strongest = Math.max(0, ...legacy.groups.map(g => g.opacity));
        expect(JSON.stringify(shot({ ...trimmed, appearance: { dimPercent: 55, featherPageUnits: 5 } }, t)))
          .toBe(JSON.stringify(legacy));
        expect(shot({ ...trimmed, appearance }, t)).toEqual({ ...legacy, dimOpacity: .7 * strongest });
        expect(shot({ ...trimmed, appearance: { dimPercent: 0, featherPageUnits: 0 } }, t))
          .toEqual({ ...legacy, dimOpacity: 0 });
      }
    }
    const overlap = { use: range(0, 5), frames: [], groups: [group("a", 1), group("b", 1.25)], appearance };
    expect(shot(overlap, 1.5)).toMatchObject({ dimOpacity: .35,
      groups: [{ opacity: .5, boxes: [{ strength: 1 }] }, { opacity: .25, boxes: [{ strength: .5 }] }] });
    expect(shot(overlap, 0)).toMatchObject({ dimOpacity: 0,
      groups: [{ boxes: [{ strength: 0 }] }, { boxes: [{ strength: 0 }] }] });
    expect(input).toEqual(snapshot);
    expect(appearance).toEqual({ dimPercent: 70, featherPageUnits: 12 });
    expect(() => shot({ ...input, appearance: { dimPercent: 101, featherPageUnits: 5 } }, 0)).toThrow(RangeError);
    expect(() => shot({ ...input, appearance: { dimPercent: 70, featherPageUnits: -1 } }, 0)).toThrow(RangeError);
  });

  it("uses exact named onsets, reached opacity, and one maximum dim with independent boxes", () => {
    const input = presentation();
    const opacities = (t: number) => shot(input, t).groups.map((g) => g.opacity);
    expect(opacities(2)).toEqual([0, 0, 0]);
    expect(opacities(2.25)).toEqual([.25, 0, 0]);
    expect(shot(input, 2.25).dimOpacity).toBeCloseTo(.1375);
    expect(shot(input, 2.25).groups[0]?.boxes[0]?.strength).toBe(1);
    expect(opacities(3)).toEqual([1, 0, 0]);
    expect(opacities(4)).toEqual([1, 0, 0]);
    const overlapping = shot(input, 4.25);
    expect(overlapping.dimOpacity).toBe(.55);
    expect(overlapping.groups.map((g) => g.opacity)).toEqual([1, .25, 0]);
    expect(overlapping.groups.map((g) => g.boxes.map((b) => b.strength)))
      .toEqual([[1], [.25, .25], [0]]);
    expect(opacities(4.5)).toEqual([1, .5, 0]);
    expect(opacities(4.75)).toEqual([1, .375, 0]);
    expect(opacities(5.5)).toEqual([1, 0, 0]);
    expect(opacities(6)).toEqual([1, 0, 0]);
    expect(opacities(6.5)).toEqual([.5, 0, 0]);
    expect(shot(input, 7).dimOpacity).toBe(0);
    expect(opacities(9)).toEqual([0, 0, 0]);
    expect(opacities(10)).toEqual([0, 0, 1]);
    expect(opacities(15)).toEqual([0, 0, 1]);
  });

  it("normalizes two unequal partial groups without summing dim or dividing by zero", () => {
    const input = { use: range(0, 5), frames: [], groups: [group("a", 1), group("b", 1.25)] };
    const at = shot(input, 1.5);
    expect(at.crop).toEqual(top);
    expect(at.dimOpacity).toBeCloseTo(.275);
    expect(at.groups.map((g) => g.opacity)).toEqual([.5, .25]);
    expect(at.groups.map((g) => g.boxes[0]?.strength)).toEqual([1, .5]);
    const dark = shot(input, 0);
    expect(dark.dimOpacity).toBe(0);
    expect(dark.groups.map((g) => g.boxes[0]?.strength)).toEqual([0, 0]);
  });

  it("uses default fades, accepts min/max and fractional durations, and hits exact decimal endpoints", () => {
    const base = { use: range(0, 10), frames: [] };
    const defaults = { ...base, groups: [{ id: "a", onSeconds: 1, offSeconds: 2, boxes: [box("a")] }] };
    const opacity = (input: EvaluationInput, t: number) => shot(input, t).groups[0]?.opacity;
    expect(opacity(defaults, 1)).toBe(0);
    expect(opacity(defaults, 1.15)).toBeCloseTo(.5);
    expect(opacity(defaults, 1 + .3)).toBe(1);
    expect(opacity(defaults, 2)).toBe(1);
    expect(opacity(defaults, 2.15)).toBeCloseTo(.5);
    expect(opacity(defaults, 2 + .3)).toBe(0);
    const bounds = { ...base, groups: [{ ...group("a", 1, 2), fadeInSeconds: .1, fadeOutSeconds: 2 }] };
    expect(opacity(bounds, 1.05)).toBeCloseTo(.5);
    expect(opacity(bounds, 1.1)).toBe(1);
    expect(opacity(bounds, 3)).toBe(.5);
    expect(opacity(bounds, 4)).toBe(0);
    const fractional = { ...base, groups: [{ ...group("a", 1), fadeInSeconds: .25 }] };
    expect(opacity(fractional, 1.125)).toBe(.5);
  });

  it("keeps zero-onset-span highlights inactive and retains their IDs", () => {
    const input = { use: range(0, 5), frames: [], groups: [group("a", 1, 1)] };
    expect(shot(input, 1.5).groups[0]).toEqual({
      id: "a", status: "inactive", visible: null, opacity: 0,
      boxes: [{ ...box("a-box"), strength: 0 }],
    });
  });

  it("classifies support independently of instantaneous opacity and preserves attained fade at In", () => {
    const input = presentation();
    const trimmed = shot({ ...input, use: range(4.25, 6.5) }, 4.25);
    expect(trimmed.frames.map((f) => [f.id, f.status])).toEqual([
      ["A", "inactive"], ["B", "clipped"], ["C", "inactive"], ["D", "inactive"], ["E", "inactive"],
    ]);
    expect(trimmed.frames[1]?.visible).toEqual(range(4.25, 5));
    expect(trimmed.groups.map((g) => [g.id, g.status, g.visible])).toEqual([
      ["G1", "clipped", range(4.25, 6.5)],
      ["G2", "clipped", range(4.25, 5.5)],
      ["G3", "inactive", null],
    ]);
    expect(trimmed.groups.map((g) => g.opacity)).toEqual([1, .25, 0]);
    expect(shot({ ...input, use: range(4.75, 5.25) }, 4.75).groups[1]?.opacity).toBe(.375);
    expect(shot({ ...input, use: range(6.5, 7) }, 6.5).groups[0]?.opacity).toBe(.5);
    expect(shot({ ...input, use: range(3.5, 4) }, 3.5).groups[0]?.opacity).toBe(1);
    expect(shot({ ...input, use: range(7, 9) }, 9).groups.map((g) => g.status))
      .toEqual(["inactive", "inactive", "inactive"]);
    expect(shot({ ...input, use: range(2, 7) }, 2).groups[0]).toMatchObject({
      status: "active", visible: range(2, 7), opacity: 0,
    });
    expect(shot({ ...input, use: range(8, 10) }, 10).groups[2]).toMatchObject({
      status: "active", visible: range(9, 10), opacity: 1,
    });
    expect(shot({ ...input, use: range(11, 12) }, 12).groups[2]).toMatchObject({
      status: "clipped", visible: range(11, 12), opacity: 1,
    });
  });

  it("restores five frames and three groups across repeated move, fade, hold and all-excluded trims", () => {
    const raw = presentation();
    const snapshot = structuredClone(raw);
    const input = Object.freeze({
      use: Object.freeze(raw.use),
      frames: Object.freeze(raw.frames.map((f) => Object.freeze({
        ...f, hold: Object.freeze(f.hold), crop: Object.freeze(f.crop),
      }))),
      groups: Object.freeze(raw.groups.map((g) => Object.freeze({
        ...g, boxes: Object.freeze(g.boxes.map((b) => Object.freeze(b))),
      }))),
    });
    const original = [3, 4.25, 6.5, 11, 15].map((t) => shot(input, t));
    for (const [use, t] of [
      [range(3, 4.5), 3], [range(1.5, 3), 3], [range(4.25, 6.5), 4.25],
      [range(6.5, 7), 6.5], [range(10.5, 11.5), 11], [range(0, .5), .25],
    ] as const) {
      shot({ ...input, use }, t);
      expect([3, 4.25, 6.5, 11, 15].map((time) => shot(input, time))).toEqual(original);
    }
    const absent = shot({ ...input, use: range(0, .5) }, .25);
    expect(absent.crop).toEqual(top);
    expect(absent.frames.every((f) => f.status === "inactive")).toBe(true);
    expect(absent.groups.every((g) => g.status === "inactive" && g.opacity === 0 &&
      g.boxes.every((b) => b.strength === 0))).toBe(true);
    expect(absent.dimOpacity).toBe(0);
    const at = shot(input, 4.25);
    expect(at.groups[0]?.boxes[0]).not.toBe(input.groups[0]?.boxes[0]);
    expect(at.groups[0]?.boxes).not.toBe(input.groups[0]?.boxes);
    expect(at.groups[0]?.visible).not.toBe(shot(input, 4.25).groups[0]?.visible);
    expect(raw).toEqual(snapshot);
    expect(input).toEqual(snapshot);
    expect(shot({ ...input, groups: [] }, 4.25)).toEqual({
      ...sample(input, 4.25), dimOpacity: 0, groups: [],
    });
    expect(shot({ use: range(0, 1), frames: [], groups: [] }, 0)).toEqual({
      crop: top, frames: [], dimOpacity: 0, groups: [],
    });
  });

  it.each([-1, NaN, Infinity])("rejects invalid highlight onset %s even outside trim", (onSeconds) => {
    expect(() => shot({ ...presentation(), groups: [{ ...group("a", 1), onSeconds }] }, 0))
      .toThrow(/invalid highlight start/);
  });

  it.each([0, NaN, Infinity])("rejects invalid fade-out onset %s", (offSeconds) => {
    expect(() => shot({ ...presentation(), groups: [group("a", 1, offSeconds)] }, 0))
      .toThrow(/invalid fade-out onset/);
  });

  it.each([0, .099, 2.001, NaN, Infinity])("rejects invalid fade duration %s in either direction", (duration) => {
    for (const fades of [{ fadeInSeconds: duration }, { fadeOutSeconds: duration }]) {
      expect(() => shot({ ...presentation(), groups: [{ ...group("a", 1), ...fades }] }, 0))
        .toThrow(/invalid fade/);
    }
  });

  it.each([
    { x: -1 }, { y: -1 }, { x: 1201 }, { y: 2841 }, { width: 0 }, { height: -1 },
    { width: NaN }, { height: Infinity },
  ])("rejects invalid box geometry %j", (geometry) => {
    expect(() => shot({ ...presentation(), groups: [{ ...group("a", 1), boxes: [{ ...box("b"), ...geometry }] }] }, 0))
      .toThrow(/invalid highlight box/);
  });

  it("validates stable group and placement-local box IDs, nonempty groups and page edges", () => {
    const input = presentation();
    const a = group("a", 1);
    const b = group("b", 2);
    expect(() => shot({ ...input, groups: [a, { ...b, id: "a" }] }, 0)).toThrow(/group ID/);
    expect(() => shot({ ...input, groups: [{ ...a, id: " " }] }, 0)).toThrow(/group ID/);
    expect(() => shot({ ...input, groups: [a, { ...b, boxes: a.boxes }] }, 0)).toThrow(/box ID/);
    expect(() => shot({ ...input, groups: [{ ...a, boxes: [box(" ")] }] }, 0)).toThrow(/box ID/);
    expect(() => shot({ ...input, groups: [{ ...a, boxes: [] }] }, 0)).toThrow(/empty highlight group/);
    const edge = { id: "edge", x: 1200, y: 2840, width: 80, height: 40 };
    expect(shot({ ...input, groups: [{ ...a, boxes: [edge] }] }, 2).groups[0]?.boxes)
      .toEqual([{ ...edge, strength: 1 }]);
  });
});
