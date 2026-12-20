import { describe, expect, it } from "vitest";
import {
  planPdfSpotlightRaster, rasterFrameSourceSeconds, PDF_RASTER_LIMITS,
  type EvaluatedRasterGeometry, type RasterClock, type RasterInterval,
  type RasterPlan, type RasterPlannerInput, type RasterRect, type Rational,
} from "../src/pdf-spotlight-raster-planner.js";
import {
  evaluateYouTubeCamera, type CameraEvaluationInput, type ResolvedFrame,
} from "../src/youtube-presentation-evaluator.js";

const q = (numerator: number, denominator = 1): Rational => ({ numerator, denominator });
const rect = (x: number, y: number, width: number, height: number): RasterRect => ({ x, y, width, height });
const hd = { width: 1920, height: 1080 };
const uhd = { width: 3840, height: 2160 };
const full = rect(0, 0, 1920, 1080);
const tight = rect(800, 450, 160, 90);
const clock: RasterClock = { in: q(0), out: q(2), fps: q(24) };

// Ordinary compositor fixture adapter: the planner sees original source units,
// compositor placement and the actual footprint, not authored zoom parameters.
function geometry(source: RasterRect, compositor = full, footprint = compositor): EvaluatedRasterGeometry {
  return { source, compositor, footprint };
}
function native(start: Rational, end: Rational, a: EvaluatedRasterGeometry,
  b = a): RasterInterval {
  return { kind: "native", proof: "monotone-axis-aligned", start, end,
    knots: [{ at: start, geometry: a }, { at: end, geometry: b }] };
}
function input(intervals: readonly RasterInterval[], overrides: Partial<RasterPlannerInput> = {}): RasterPlannerInput {
  return { clock, output: hd, authorizedSource: full, sampling: "nearest",
    boundaryFill: "black", intervals, ...overrides };
}
function plan(value: RasterPlannerInput): RasterPlan {
  const result = planPdfSpotlightRaster(value);
  if (!result.ok) throw new Error(result.reason);
  return result.plan;
}
function still(value: RasterPlannerInput) {
  const first = plan(value).intervals[0];
  if (first?.kind !== "still") throw new Error("Expected still");
  return first.raster;
}

describe("PDF Spotlight raster admission", () => {
  it("rejects the 299 MP union before allocating pixels; keeps one output frame per delivered frame", () => {
    const move = native(q(0), q(2), geometry(full), geometry(tight));
    expect(plan(input([move])).intervals).toEqual([{
      kind: "sequence", reason: "still-over-budget", firstFrame: 0, endFrame: 48,
      output: hd, rejectedStill: { width: 23040, height: 12960, pixels: 298_598_400 },
    }]);
    expect(298_598_400).toBeGreaterThan(PDF_RASTER_LIMITS.stillPixels);
    expect(plan(input([native(q(0), q(2), geometry(tight), geometry(full))])).intervals)
      .toEqual(plan(input([move])).intervals);
  });

  it("renders wide-only and tight-only coverage at their required density, at HD and UHD", () => {
    for (const output of [hd, uhd]) {
      const compositor = rect(0, 0, output.width, output.height);
      const wide = still(input([native(q(0), q(2), geometry(full, compositor))], { output }));
      const zoom = still(input([native(q(0), q(2), geometry(tight, compositor))], { output }));
      expect(wide).toEqual({ ...output, pixels: output.width * output.height,
        origin: { x: 0, y: 0 }, scale: output.width / full.width, sourceClip: full });
      expect(zoom).toEqual({ ...output, pixels: output.width * output.height,
        origin: { x: tight.x, y: tight.y }, scale: output.width / tight.width, sourceClip: tight });
    }
  });

  it("splits cuts exactly on the rational output grid, including subframe cuts and nonzero trim", () => {
    const nt: RasterClock = { in: q(5), out: q(6), fps: q(24000, 1001) };
    const cut = q(5 * 24000 + 3 * 1001, 24000);
    const a = native(nt.in, cut, geometry(full));
    const b = native(cut, q(513, 100), geometry(tight));
    const c = native(q(513, 100), nt.out, geometry(full));
    const result = plan(input([a, b, c], { clock: nt }));
    expect(result.frameCount).toBe(24);
    expect(result.intervals.map(({ firstFrame, endFrame, kind }) => ({ firstFrame, endFrame, kind })))
      .toEqual([{ firstFrame: 0, endFrame: 3, kind: "still" },
        { firstFrame: 3, endFrame: 4, kind: "still" }, { firstFrame: 4, endFrame: 24, kind: "still" }]);
    expect(rasterFrameSourceSeconds(nt, 3)).toBeCloseTo(5 + 3003 / 24000, 12);
    expect(rasterFrameSourceSeconds(nt, 23)).toBeLessThan(6);
    expect(() => rasterFrameSourceSeconds(nt, 24)).toThrow(/half-open/);
    // A subframe interval with no delivered sample must not introduce a still.
    const skipped = plan(input([native(nt.in, cut, geometry(full)),
      native(cut, q(5126, 1000), geometry(tight)),
      native(q(5126, 1000), q(5127, 1000), geometry(full)),
      native(q(5127, 1000), nt.out, geometry(tight))], { clock: nt }));
    expect(skipped.intervals.map(({ firstFrame, endFrame }) => [firstFrame, endFrame]))
      .toEqual([[0, 3], [3, 4], [4, 24]]);
  });

  it("refuses a clock whose last sample rounds onto Out or a cut", () => {
    const tooFine: RasterClock = { in: q(1), out: q(3, 2), fps: q(Number.MAX_SAFE_INTEGER) };
    expect(planPdfSpotlightRaster(input([native(tooFine.in, tooFine.out, geometry(full))],
      { clock: tooFine }))).toMatchObject({ ok: false, code: "invalid-clock", reason: "Source clock precision cannot distinguish a delivered frame from a cut or Out." });
    expect(() => rasterFrameSourceSeconds(tooFine, 0)).toThrow(/precision/);
    const withCut = { ...tooFine, out: q(2) };
    expect(planPdfSpotlightRaster(input([native(withCut.in, tooFine.out, geometry(full)),
      native(tooFine.out, withCut.out, geometry(tight))], { clock: withCut })))
      .toMatchObject({ ok: false, code: "invalid-clock", reason: "Source clock precision cannot distinguish a delivered frame from a cut or Out." });
  });

  it("inverse-projects compositor overscan, uses the larger axis ratio, snaps and clips filter support", () => {
    const source = rect(10.25, 20.25, 100, 50);
    const compositor = rect(20, 30, 200, 200); // x2, y4
    const footprint = rect(-2, 26, 230, 204);
    const value = input([native(q(0), q(2), geometry(source, compositor, footprint))], {
      authorizedSource: rect(0.25, 19.25, 120, 70), sampling: "bilinear", boundaryFill: "transparent",
    });
    // inverse footprint x=-0.75..114.25, y=19.25..70.25; then one raster pixel of padding.
    const raster = still(value);
    expect(raster).toEqual({
      width: 457, height: 205, pixels: 457 * 205,
      origin: { x: 0.25, y: 19.25 }, scale: 4,
      sourceClip: rect(0.25, 19.25, 114.25, 51.25),
    });
    expect(plan(value).boundaryFill).toBe("transparent");
    const fractional = still(input([native(q(0), q(2),
      geometry(rect(0.1, 0.1, 1, 1), rect(0, 0, 1, 1)))], {
      authorizedSource: rect(0, 0, 1.6, 1.6),
    }));
    expect(fractional).toEqual({ width: 2, height: 2, pixels: 4, origin: { x: 0, y: 0 },
      scale: 1, sourceClip: rect(0, 0, 1.6, 1.6) });
  });

  it("retains intentional fill-only margins without requesting source pixels", () => {
    expect(plan(input([native(q(0), q(2), geometry(rect(-4000, 0, 1920, 1080)))]))
      .intervals).toEqual([{ kind: "fill", firstFrame: 0, endFrame: 48 }]);
  });

  it("refuses unproven transforms, unsupported sampling and invalid geometry", () => {
    const interval = native(q(0), q(2), geometry(full));
    if (interval.kind !== "native") throw new Error("Expected native interval");
    expect(planPdfSpotlightRaster(input([{ ...interval, proof: "unproven" }]))).toMatchObject({
      ok: false, code: "unproven-transform",
    });
    expect(planPdfSpotlightRaster(input([interval], {
      sampling: "motion-blur" as RasterPlannerInput["sampling"],
    }))).toMatchObject({ ok: false, code: "unsupported-sampling" });
    for (const invalid of [rect(0, 0, 0, 1), rect(0, 0, Infinity, 1), rect(NaN, 0, 1, 1),
      rect(0, 0, -1, 1), rect(1e20, 0, 1, 1)]) {
      expect(planPdfSpotlightRaster(input([native(q(0), q(2), geometry(invalid))])))
        .toMatchObject({ ok: false, code: "invalid-geometry" });
    }
    expect(planPdfSpotlightRaster(input([interval], { clock: { ...clock, fps: q(24, 0) } })))
      .toMatchObject({ ok: false, code: "invalid-clock" });
    expect(planPdfSpotlightRaster(input([native(q(1), q(2), geometry(full))])))
      .toMatchObject({ ok: false, code: "invalid-intervals" });
    expect(planPdfSpotlightRaster(input([{ ...interval, knots: interval.knots.slice(0, 1) }])))
      .toMatchObject({ ok: false, code: "invalid-intervals" });
  });

  it("admits evaluated per-frame geometry only as a bounded sequence; checks frame count and ordering", () => {
    const shortClock = { ...clock, out: q(2, 24) };
    const interval: RasterInterval = { kind: "frames", start: shortClock.in, end: shortClock.out,
      frames: [{ frame: 0, geometry: geometry(full) }, { frame: 1, geometry: geometry(tight) }] };
    expect(plan(input([interval], { clock: shortClock })).intervals).toEqual([{
      kind: "sequence", reason: "evaluated-frames", firstFrame: 0, endFrame: 2, output: hd,
    }]);
    expect(planPdfSpotlightRaster(input([{ ...interval, frames: interval.frames.slice(1) }], { clock: shortClock })))
      .toMatchObject({ ok: false, code: "invalid-intervals" });
    expect(planPdfSpotlightRaster(input([{ ...interval, frames: [...interval.frames].reverse() }], { clock: shortClock })))
      .toMatchObject({ ok: false, code: "invalid-intervals" });
    expect(planPdfSpotlightRaster(input([native(q(0), q(26), geometry(full), geometry(tight))],
      { clock: { ...clock, out: q(26) } }))).toMatchObject({ ok: false, code: "sequence-over-budget" });
    expect(planPdfSpotlightRaster(input([native(q(0), q(2), geometry(full), geometry(tight))],
      { output: { width: 3841, height: 2160 } }))).toMatchObject({ ok: false, code: "sequence-over-budget" });
  });

  it("enforces side and area independently, admitting the exact caps", () => {
    const long = rect(0, 0, 8192, 10);
    const big = rect(0, 0, 6000, 4000);
    for (const area of [long, big]) {
      const value = input([native(q(0), q(2), geometry(area, area))], { authorizedSource: area });
      expect(still(value).pixels).toBe(area.width * area.height);
    }
    const overSide = rect(0, 0, 8193, 10);
    const overArea = rect(0, 0, 6001, 4000);
    for (const area of [overSide, overArea]) {
      expect(plan(input([native(q(0), q(2), geometry(area, area))], { authorizedSource: area }))
        .intervals[0]).toMatchObject({ kind: "sequence", reason: "still-over-budget" });
    }
  });
});

describe("legacy YouTube evaluator fixture adapter (no capture)", () => {
  const frame = (id: string, start: number, end: number, x: number, y: number,
    width: number, outgoing: ResolvedFrame["outgoing"]): ResolvedFrame =>
    ({ id, hold: { startSeconds: start, endSeconds: end }, crop: { x, y, width }, outgoing });

  it("samples a long rational trim and its exact cut consistently with the legacy evaluator", () => {
    const longClock: RasterClock = { in: q(7200000000003, 1000000000),
      out: q(7201000000003, 1000000000), fps: q(30000, 1001) };
    const cut = q(7200100100003, 1000000000); // exactly frame 3
    const seconds = (time: Rational) => time.numerator / time.denominator;
    const start = seconds(longClock.in), end = seconds(longClock.out), cutSeconds = seconds(cut);
    const evaluation: CameraEvaluationInput = { use: { startSeconds: start, endSeconds: end },
      frames: [frame("wide", start, cutSeconds - 0.01, 0, 0, 1280, "cut"),
        frame("tight", cutSeconds, end, 600, 300, 160, "linear")] };
    const at = (time: number) => evaluateYouTubeCamera(evaluation, time).crop.width;
    const result = plan(input([native(longClock.in, cut, geometry(full)),
      native(cut, longClock.out, geometry(tight))], { clock: longClock }));
    expect(result.frameCount).toBe(30);
    expect(result.intervals.map(({ firstFrame, endFrame }) => [firstFrame, endFrame]))
      .toEqual([[0, 3], [3, 30]]);
    expect(rasterFrameSourceSeconds(longClock, 0)).toBe(start);
    expect(at(rasterFrameSourceSeconds(longClock, 0))).toBe(1280);
    expect(at(rasterFrameSourceSeconds(longClock, 2))).toBe(1280);
    expect(rasterFrameSourceSeconds(longClock, 3)).toBe(cutSeconds);
    expect(at(rasterFrameSourceSeconds(longClock, 3))).toBe(160);
    const twice = (time: Rational) => q(time.numerator * 2, time.denominator * 2);
    const equivalent = { in: twice(longClock.in), out: twice(longClock.out), fps: twice(longClock.fps) };
    for (let i = 0; i < result.frameCount; i++) {
      const sample = rasterFrameSourceSeconds(longClock, i);
      expect(rasterFrameSourceSeconds(equivalent, i)).toBe(sample);
      expect(sample).toBeGreaterThanOrEqual(start);
      expect(sample).toBeLessThan(end);
      expect(at(sample)).toBe(i < 3 ? 1280 : 160);
    }
  });

  it("uses actual trimmed smoothstep evaluation and bounds every rendered frame in both motion directions", () => {
    const trimClock = { in: q(3, 2), out: q(9, 2), fps: q(30000, 1001) };
    for (const reverse of [false, true]) {
      const first = reverse ? [350, 240, 640] as const : [0, 0, 1280] as const;
      const last = reverse ? [0, 0, 1280] as const : [350, 240, 640] as const;
      const evaluation: CameraEvaluationInput = { use: { startSeconds: 1.5, endSeconds: 4.5 },
        frames: [frame("a", 1, 2, first[0], first[1], first[2], "ease"),
          frame("b", 4, 5, last[0], last[1], last[2], "linear")] };
      const at = (seconds: number) => {
        const crop = evaluateYouTubeCamera(evaluation, seconds).crop;
        return geometry(rect(crop.x, crop.y, crop.width, crop.width * 9 / 16));
      };
      const knots = [q(3, 2), q(2), q(4), q(9, 2)].map((time) =>
        ({ at: time, geometry: at(time.numerator / time.denominator) }));
      const value = input([{ kind: "native", proof: "monotone-axis-aligned", start: trimClock.in,
        end: trimClock.out, knots }], {
        clock: trimClock, authorizedSource: rect(0, 0, 1280, 2880), sampling: "bilinear",
      });
      const raster = still(value);
      expect(raster.scale).toBe(3);
      expect(plan(value).frameCount).toBe(90);
      for (let i = 0; i < plan(value).frameCount; i++) {
        const { source, compositor } = at(rasterFrameSourceSeconds(trimClock, i));
        expect(source.x).toBeGreaterThanOrEqual(raster.sourceClip.x);
        expect(source.y).toBeGreaterThanOrEqual(raster.sourceClip.y);
        expect(source.x + source.width).toBeLessThanOrEqual(raster.sourceClip.x + raster.sourceClip.width);
        expect(source.y + source.height).toBeLessThanOrEqual(raster.sourceClip.y + raster.sourceClip.height);
        expect(raster.scale).toBeGreaterThanOrEqual(compositor.width / source.width);
        expect(raster.scale).toBeGreaterThanOrEqual(compositor.height / source.height);
      }
      expect(at(2.5).source.width).toBe(reverse ? 740 : 1180);
    }
  });

  it("uses the evaluator's destination at a cut without mixing the preceding hold", () => {
    const cutClock = { in: q(0), out: q(3), fps: q(24) };
    const evaluation: CameraEvaluationInput = { use: { startSeconds: 0, endSeconds: 3 },
      frames: [frame("wide", 0, 1, 0, 0, 1280, "cut"), frame("tight", 2, 3, 600, 300, 160, "linear")] };
    const at = (seconds: number) => {
      const c = evaluateYouTubeCamera(evaluation, seconds).crop;
      return geometry(rect(c.x, c.y, c.width, c.width * 9 / 16));
    };
    expect(at(1.99).source.width).toBe(1280);
    expect(at(2).source.width).toBe(160);
    const result = plan(input([native(q(0), q(2), at(0), at(1.99)),
      native(q(2), q(3), at(2), at(3))], {
      clock: cutClock, authorizedSource: rect(0, 0, 1280, 2880),
    }));
    expect(result.intervals).toMatchObject([
      { kind: "still", firstFrame: 0, endFrame: 48, raster: { scale: 1.5, width: 1920, height: 1080 } },
      { kind: "still", firstFrame: 48, endFrame: 72, raster: { scale: 12, width: 1920, height: 1080 } },
    ]);
  });
});
