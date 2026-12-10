import { describe, expect, it } from "vitest";
import {
  assertValidSubtitleBrandPreset,
  copySubtitleBrandPresetV1,
  compileSubtitleCaptionsV1,
  type SubtitleCompileContextV1,
  type SubtitleTimingOverrideV1,
  defaultSubtitleBrandPresetV1,
} from "../src/subtitle-captions.js";

import { snapshotResearchCandidateV2 } from "../src/authoring-v2-research-snapshot.js";
import { approveSubtitleCopyV1, deriveSubtitleCopyV1, reviseSubtitleCopyV1 } from "../src/subtitle-copy.js";
import { researchCandidate, researchId } from "./issue-367-fixture.js";

describe("subtitle brand preset", () => {
  it("provides the provisional neutral version 1 and exact reading limits", () => {
    const preset = defaultSubtitleBrandPresetV1();
    expect(preset).toEqual({
      id: "offline-neutral-subtitle", version: 1, font: "sans-serif",
      weight: 400, size: 0.045, fill: "#FFFFFF",
      outlineOrBackground: { kind: "outline", color: "#000000", width: 0.002 },
      position: "bottom-center",
      margins: { left: 0.1, right: 0.1, top: 0.1, bottom: 0.1 },
      safeArea: { left: 0.1, right: 0.1, top: 0.1, bottom: 0.1 },
      frameAspectRatio: 16 / 9,
      maxLines: 2, maxCharsPerLine: 42, maxReadingCharsPerSecond: 17,
      speakerTreatment: "none",
    });
    expect(() => assertValidSubtitleBrandPreset(preset)).not.toThrow();
    expect(preset.margins).not.toBe(preset.safeArea);
    const second = defaultSubtitleBrandPresetV1();
    preset.margins.left = 0.2;
    preset.safeArea.top = 0.3;
    preset.outlineOrBackground.color = "#123456";
    expect(second).toEqual(defaultSubtitleBrandPresetV1());
    expect(second.margins.left).toBe(0.1);
    expect(second.safeArea.top).toBe(0.1);
    expect(second.outlineOrBackground.color).toBe("#000000");
  });

  it("accepts a distinct version, background, and placement that may warn later", () => {
    const preset = {
      ...defaultSubtitleBrandPresetV1(),
      version: 2, font: "Example Sans", weight: 900, size: 0.06,
      position: "top-center",
      outlineOrBackground: { kind: "background", color: "#abcdef", padding: 0.01 },
      margins: { left: 0, right: 0, top: 0.01, bottom: 0 },
      frameAspectRatio: 4 / 3,
      maxReadingCharsPerSecond: 16.5,
    };
    expect(() => assertValidSubtitleBrandPreset(preset)).not.toThrow();
    expect(copySubtitleBrandPresetV1(preset)).toEqual(preset);
  });

  it("canonicalizes nested property order and owns every nested record", () => {
    const preset = defaultSubtitleBrandPresetV1();
    const reordered = Object.fromEntries(Object.entries({
      ...preset,
      margins: { bottom: 0.1, top: 0.1, right: 0.1, left: 0.1 },
      safeArea: { right: 0.1, left: 0.1, bottom: 0.1, top: 0.1 },
      outlineOrBackground: { width: 0.002, color: "#000000", kind: "outline" },
    }).reverse());
    const a = copySubtitleBrandPresetV1(preset);
    const b = copySubtitleBrandPresetV1(reordered);
    const bytes = JSON.stringify(a);
    expect(JSON.stringify(b)).toBe(bytes);
    expect(a).toEqual(preset);
    expect(a).not.toBe(preset);
    expect(a.margins).not.toBe(preset.margins);
    expect(a.safeArea).not.toBe(preset.safeArea);
    expect(a.outlineOrBackground).not.toBe(preset.outlineOrBackground);
    preset.margins.left = 0.25;
    preset.safeArea.right = 0.25;
    preset.outlineOrBackground.color = "#123456";
    expect(JSON.stringify(a)).toBe(bytes);
    a.margins.right = 0.3;
    expect(preset.margins.right).toBe(0.1);
    expect(JSON.stringify(b)).toBe(bytes);
  });

  const invalidFields: [string, unknown][] = [
    ["id", ""], ["id", "  "], ["id", 1],
    ["font", ""], ["font", "  "], ["font", null],
    ["version", 0], ["version", -1], ["version", 1.5],
    ["version", Number.MAX_SAFE_INTEGER + 1], ["version", NaN], ["version", "1"],
    ["weight", 99], ["weight", 901], ["weight", 400.5], ["weight", "400"],
    ["size", 0], ["size", -0.1], ["size", 1.01], ["size", Infinity], ["size", NaN],
    ["fill", "white"], ["fill", "#fff"], ["fill", "#12345678"], ["fill", "#ZZZZZZ"],
    ["position", "middle"], ["speakerTreatment", "label"],
    ["frameAspectRatio", 0], ["frameAspectRatio", -1], ["frameAspectRatio", Infinity],
    ["frameAspectRatio", Number.MIN_VALUE], ["frameAspectRatio", 10.01], ["frameAspectRatio", NaN], ["frameAspectRatio", "16:9"],
    ["maxLines", 0], ["maxLines", 2.5], ["maxLines", Number.MAX_SAFE_INTEGER + 1],
    ["maxCharsPerLine", 0], ["maxCharsPerLine", NaN], ["maxCharsPerLine", 42.5],
    ["maxReadingCharsPerSecond", 0], ["maxReadingCharsPerSecond", -1],
    ["maxReadingCharsPerSecond", Infinity], ["maxReadingCharsPerSecond", NaN],
    ["maxReadingCharsPerSecond", "17"],
    ["margins", null], ["margins", []],
    ["margins", { left: 0, right: 0, top: 0 }],
    ["margins", { left: 0.5, right: 0.5, top: 0, bottom: 0 }],
    ["margins", { left: 0, right: 0, top: 0.75, bottom: 0.3 }],
    ["margins", { left: -0.1, right: 0, top: 0, bottom: 0 }],
    ["margins", { left: NaN, right: 0, top: 0, bottom: 0 }],
    ["margins", { left: 0, right: Infinity, top: 0, bottom: 0 }],
    ["margins", { left: 0, right: 0, top: 0, bottom: 0, extra: 0 }],
    ["safeArea", { left: 0, right: 0, top: 0.6, bottom: 0.4 }],
    ["safeArea", { left: 0, right: 0, top: 0, bottom: -1 }],
    ["safeArea", { left: "0", right: 0, top: 0, bottom: 0 }],
    ["outlineOrBackground", null],
    ["outlineOrBackground", { kind: "shadow", color: "#000000", width: 0 }],
    ["outlineOrBackground", { kind: "outline", color: "#000000" }],
    ["outlineOrBackground", { kind: "outline", color: "#000000", width: -0.01 }],
    ["outlineOrBackground", { kind: "outline", color: "#000000", width: NaN }],
    ["outlineOrBackground", { kind: "outline", color: "#000000", width: 1.1 }],
    ["outlineOrBackground", { kind: "outline", color: "#000000", width: 0, padding: 0 }],
    ["outlineOrBackground", { kind: "background", color: "black", padding: 0 }],
    ["outlineOrBackground", { kind: "background", color: "#000000", padding: Infinity }],
    ["outlineOrBackground", { kind: "background", color: "#000000", padding: -0.1 }],
  ];
  it.each(invalidFields)("rejects invalid %s (%j)", (key, value) => {
    const preset = { ...defaultSubtitleBrandPresetV1(), [key]: value };
    expect(() => assertValidSubtitleBrandPreset(preset)).toThrow(RangeError);
    expect(() => copySubtitleBrandPresetV1(preset)).toThrow(RangeError);
  });

  it("rejects missing, unknown and non-JSON properties without calling accessors", () => {
    const preset = defaultSubtitleBrandPresetV1();
    const { version, ...missing } = preset;
    expect(version).toBe(1);
    const accessor = Object.defineProperty({ ...preset }, "font", {
      enumerable: true,
      get() { throw new Error("Accessor must not run"); },
    });
    const hidden = Object.defineProperty({ ...preset }, "hidden", { value: 1 });
    const symbol = { ...preset, [Symbol("extra")]: 1 };
    const inherited: unknown = Object.create({ inherited: true }, Object.getOwnPropertyDescriptors(preset));
    for (const value of [
      null, undefined, [], 1, "{}", missing, { ...preset, extra: undefined },
      accessor, hidden, symbol, inherited,
      { ...preset, margins: Object.defineProperty({ ...preset.margins }, "hidden", { value: 1 }) },
    ]) {
      expect(() => assertValidSubtitleBrandPreset(value)).toThrow(RangeError);
    }
    expect(() => assertValidSubtitleBrandPreset(JSON.parse(JSON.stringify(preset)))).not.toThrow();
  });
});

const trackId = researchId(900001);
const occurrenceId = researchId(900002);
const segmentId = researchId(900003);
const reviewerId = researchId(900004);

function sample(englishText?: string) {
  const candidate = researchCandidate();
  const pin = snapshotResearchCandidateV2({
    ...candidate, video: { ...candidate.video, sourceLanguage: "es" },
  });
  const initial = deriveSubtitleCopyV1(trackId, occurrenceId, segmentId, pin);
  const approved = englishText === undefined
    ? approveSubtitleCopyV1(initial, pin, 1, reviewerId)
    : reviseSubtitleCopyV1(initial, pin, 1, englishText, reviewerId);
  const context: SubtitleCompileContextV1 = {
    occurrenceId, trackId, trackVersion: approved.version, currentPin: pin,
  };
  const override: SubtitleTimingOverrideV1 = {
    trackId, trackVersion: approved.version, segmentId, startMs: 500, endMs: 4500, reason: "Use logged handles",
  };
  return { pin, initial, approved, context, override };
}

function reversedKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(reversedKeys);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, reversedKeys(item)]));
  }
  return value;
}

describe("reviewed offline caption compilation", () => {
  it("preserves exact approved source timing, identity, precision, copy and selected preset", () => {
    const { approved, context, pin } = sample();
    const preset = defaultSubtitleBrandPresetV1();
    expect(compileSubtitleCaptionsV1(approved, preset, context)).toEqual({
      schemaVersion: "subtitle-captions/v1", preset,
      events: [{
        id: segmentId, occurrenceId, trackId, trackVersion: 2, segmentId, segmentVersion: 1,
        sourceFirstSegmentId: pin.loggedSelection.firstSegmentId,
        sourceLastSegmentId: pin.loggedSelection.lastSegmentId,
        timingPrecision: "cue", sourceStartMs: 1000, sourceEndMs: 4000,
        startMs: 1000, endMs: 4000, timingOverride: null,
        englishText: "Frozen English text", lines: ["Frozen English text"],
        presetId: preset.id, presetVersion: 1,
      }],
      warnings: [],
    });
  });

  it("retains every word and reports exact overflow metrics in stable order without retiming", () => {
    const englishText = "x".repeat(50) + " " + Array(40).fill("word").join(" ");
    const { approved, context } = sample(englishText);
    const result = compileSubtitleCaptionsV1(approved, defaultSubtitleBrandPresetV1(), context);
    const event = result.events[0]!;
    expect(event.englishText).toBe(englishText);
    expect(event.lines).toEqual(["x".repeat(50), ...Array(5).fill(Array(8).fill("word").join(" "))]);
    expect(event.lines.join(" ")).toBe(englishText);
    expect([event.startMs, event.endMs, event.segmentVersion]).toEqual([1000, 4000, 2]);
    expect(result.warnings.slice(0, 3)).toEqual([
      { eventId: segmentId, segmentId, code: "reading_speed", actual: 250 / 3, limit: 17 },
      { eventId: segmentId, segmentId, code: "line_length", actual: 50, limit: 42 },
      { eventId: segmentId, segmentId, code: "line_count", actual: 6, limit: 2 },
    ]);
    expect(result.warnings.map(w => w.code)).toEqual(["reading_speed", "line_length", "line_count"]);
  });

  it("normalizes presentation whitespace only, preserves punctuation and counts Unicode code points", () => {
    const englishText = "  Hello,\r\n🌍!\t  Again.  ";
    const { approved, context } = sample(englishText);
    const preset = { ...defaultSubtitleBrandPresetV1(), maxCharsPerLine: 8, maxReadingCharsPerSecond: 5 };
    const result = compileSubtitleCaptionsV1(approved, preset, context);
    expect(result.events[0]!.englishText).toBe(englishText);
    expect(result.events[0]!.lines).toEqual(["Hello,", "🌍!", "Again."]);
    expect(result.warnings).toEqual([
      { eventId: segmentId, segmentId, code: "reading_speed", actual: 16 / 3, limit: 5 },
      { eventId: segmentId, segmentId, code: "line_count", actual: 3, limit: 2 },
    ]);
    const unicode = sample("🌍".repeat(42));
    const boundary = compileSubtitleCaptionsV1(unicode.approved, defaultSubtitleBrandPresetV1(), unicode.context);
    expect(boundary.events[0]!.lines).toEqual(["🌍".repeat(42)]);
    expect(boundary.warnings).toEqual([]);
  });

  it("warns strictly above CPS, line length and line count limits, not at equality", () => {
    const preset = defaultSubtitleBrandPresetV1();
    const exactSpeed = sample("x".repeat(25) + " " + "y".repeat(25));
    expect(compileSubtitleCaptionsV1(exactSpeed.approved, preset, exactSpeed.context).warnings).toEqual([]);
    const overSpeed = sample("x".repeat(26) + " " + "y".repeat(25));
    expect(compileSubtitleCaptionsV1(overSpeed.approved, preset, overSpeed.context).warnings).toEqual([
      { eventId: segmentId, segmentId, code: "reading_speed", actual: 52 / 3, limit: 17 },
    ]);
    const exactLines = sample("x".repeat(42) + " " + "y".repeat(42));
    const generous = { ...preset, maxReadingCharsPerSecond: 100 };
    expect(compileSubtitleCaptionsV1(exactLines.approved, generous, exactLines.context).warnings).toEqual([]);
    const overLength = sample("x".repeat(43));
    expect(compileSubtitleCaptionsV1(overLength.approved, generous, overLength.context).warnings).toEqual([
      { eventId: segmentId, segmentId, code: "line_length", actual: 43, limit: 42 },
    ]);
    const overCount = sample("x".repeat(42) + " " + "y".repeat(42) + " z");
    expect(compileSubtitleCaptionsV1(overCount.approved, generous, overCount.context).warnings).toEqual([
      { eventId: segmentId, segmentId, code: "line_count", actual: 3, limit: 2 },
    ]);
  });

  it("estimates safe-area and margin overflow independently of readability for both positions", () => {
    const { approved, context } = sample("Short");
    const preset = defaultSubtitleBrandPresetV1();
    for (const position of ["top-center", "bottom-center"] as const) {
      const safe = compileSubtitleCaptionsV1(approved, { ...preset, position }, context);
      expect(safe.warnings).toEqual([]);
      const margins = { ...preset.margins, top: 0.05, bottom: 0.05 };
      const result = compileSubtitleCaptionsV1(approved, { ...preset, position, margins }, context);
      expect(result.warnings).toHaveLength(1);
      const warning = result.warnings[0]!;
      expect(warning).toMatchObject({
        code: "safe_area", eventId: segmentId, segmentId,
        outsideSafeArea: true, outsideMargins: false, safeArea: preset.safeArea, margins,
      });
      if (warning.code !== "safe_area") throw new Error("Expected layout warning");
      expect(warning.estimatedBounds.width).toBeCloseTo((5 * 0.045 * 0.6 + 0.004) / (16 / 9));
      expect(warning.estimatedBounds.height).toBeCloseTo(0.058);
      if (position === "top-center") expect(warning.estimatedBounds.top).toBeCloseTo(0.05);
      else expect(warning.estimatedBounds.bottom).toBeCloseTo(0.95);
    }
    const wide = compileSubtitleCaptionsV1(approved, {
      ...preset, frameAspectRatio: 0.5, size: 0.2,
      outlineOrBackground: { kind: "background", color: "#000000", padding: 0.02 },
    }, context);
    expect(wide.warnings).toEqual([expect.objectContaining({
      code: "safe_area", outsideSafeArea: true, outsideMargins: true,
      estimatedBounds: expect.objectContaining({ width: 1.28 }),
    })]);
    const asymmetry = compileSubtitleCaptionsV1(approved, {
      ...preset, margins: { left: 0, right: 0.8, top: 0.1, bottom: 0.1 },
    }, context);
    expect(asymmetry.warnings).toEqual([expect.objectContaining({
      code: "safe_area", outsideSafeArea: true, outsideMargins: false,
    })]);
  });

  it("rejects missing, orphan, stale and mismatched current head/source including same-version drift", () => {
    const { initial, approved, context, pin } = sample();
    const preset = defaultSubtitleBrandPresetV1();
    expect(() => compileSubtitleCaptionsV1(initial, preset, { ...context, trackVersion: 1 })).toThrow(/not reviewed/i);
    const invalidContexts: unknown[] = [
      undefined, null, {}, { ...context, currentPin: null },
      { ...context, currentPin: undefined }, { ...context, trackVersion: 3 },
      { ...context, trackId: researchId(910001) }, { ...context, occurrenceId: researchId(910002) },
      { ...context, currentPin: { ...pin, clipVersion: pin.clipVersion + 1 } },
      { ...context, currentPin: { ...pin, englishText: "Changed translation" } },
      { ...context, currentPin: { ...pin, loggedSelection: { ...pin.loggedSelection, text: "Changed evidence" } } },
      { ...context, currentPin: { ...pin, loggedSelection: { ...pin.loggedSelection, exportEndMs: 4600 } } },
      { ...context, currentPin: { ...pin, video: { ...pin.video, title: "Changed source" } } },
      { ...context, extra: true },
    ];
    for (const invalid of invalidContexts) {
      expect(() => compileSubtitleCaptionsV1(approved, preset, invalid as SubtitleCompileContextV1)).toThrow(/binding/i);
    }
    expect(() => compileSubtitleCaptionsV1(approved, { ...preset, version: 0 }, context)).toThrow(/preset/i);
    const revised = reviseSubtitleCopyV1(approved, pin, approved.version, "Changed reviewed copy", reviewerId);
    expect(() => compileSubtitleCaptionsV1(approved, preset, { ...context, trackVersion: revised.version })).toThrow(/binding/i);
  });

  it("uses the unchanged #393 validator to reject forged review, segment and source data", () => {
    const { initial, approved, context } = sample();
    const preset = defaultSubtitleBrandPresetV1();
    const segment = approved.segments[0]!;
    const invalidCopies = [
      { ...initial, reviewState: "reviewed", reviewerId },
      { ...approved, reviewerId: null },
      { ...approved, segments: [{ ...segment, sourceStartMs: 999 }] },
      { ...approved, segments: [{ ...segment, sourceEndMs: 4001 }] },
      { ...approved, segments: [{ ...segment, sourceFirstSegmentId: researchId(910000) }] },
      { ...approved, segments: [{ ...segment, timingOverride: { startMs: 500, endMs: 4500 } }] },
      { ...approved, segments: [{ ...segment, englishText: "Forged revision one" }] },
      { ...approved, segments: [segment, segment] },
    ];
    for (const invalid of invalidCopies) {
      expect(() => compileSubtitleCaptionsV1(invalid, preset, context)).toThrow(RangeError);
    }
  });

  it("accepts explicit export-bounded timing only, preserving source evidence and recalculating CPS", () => {
    const { approved, context, override } = sample("x".repeat(26) + " " + "y".repeat(25));
    const preset = defaultSubtitleBrandPresetV1();
    const result = compileSubtitleCaptionsV1(approved, preset, context, override);
    expect(result.events[0]).toMatchObject({
      startMs: 500, endMs: 4500, sourceStartMs: 1000, sourceEndMs: 4000, timingOverride: override,
    });
    expect(result.warnings).toEqual([]);
    expect(approved.segments[0]!.timingOverride).toBeNull();
    const tiny = compileSubtitleCaptionsV1(approved, preset, context, { ...override, startMs: 1000, endMs: 1001 });
    expect(tiny.warnings).toEqual([
      { eventId: segmentId, segmentId, code: "reading_speed", actual: 52000, limit: 17 },
    ]);
    const invalidOverrides: unknown[] = [
      null, {}, { ...override, trackId: researchId(910000) }, { ...override, trackVersion: 1 },
      { ...override, segmentId: researchId(910003) }, { ...override, reason: " " },
      { ...override, reason: null }, { ...override, reason: "x".repeat(1001) },
      { ...override, startMs: 499 }, { ...override, endMs: 4501 },
      { ...override, startMs: 4500 }, { ...override, startMs: 4501 },
      { ...override, startMs: 500.5 }, { ...override, endMs: NaN },
      { ...override, endMs: Infinity }, { ...override, endMs: "4500" }, { ...override, extra: true },
    ];
    for (const invalid of invalidOverrides) {
      expect(() => compileSubtitleCaptionsV1(approved, preset, context, invalid as SubtitleTimingOverrideV1)).toThrow(/override/i);
    }
  });

  it("is byte-stable across key order and versions, detached from every input in both directions", () => {
    const { approved, context, override } = sample("x".repeat(50) + " " + "y".repeat(45));
    const preset = defaultSubtitleBrandPresetV1();
    preset.margins.bottom = 0.05;
    const before = structuredClone({ approved, context, override, preset });
    const result = compileSubtitleCaptionsV1(approved, preset, context, override);
    const bytes = JSON.stringify(result);
    expect(JSON.stringify(compileSubtitleCaptionsV1(approved, preset, context, override))).toBe(bytes);
    expect(JSON.stringify(compileSubtitleCaptionsV1(
      reversedKeys(approved), reversedKeys(preset), reversedKeys(context) as SubtitleCompileContextV1,
      reversedKeys(override) as SubtitleTimingOverrideV1,
    ))).toBe(bytes);
    const v2 = { ...preset, version: 2, maxCharsPerLine: 10 };
    expect(compileSubtitleCaptionsV1(approved, v2, context).events[0]!.presetVersion).toBe(2);
    expect(JSON.stringify(compileSubtitleCaptionsV1(approved, preset, context, override))).toBe(bytes);
    expect({ approved, context, override, preset }).toEqual(before);
    const detached = compileSubtitleCaptionsV1(approved, preset, context, override);
    detached.preset.margins.bottom = 0.9;
    detached.events[0]!.lines.push("not saved");
    detached.events[0]!.timingOverride!.reason = "not saved";
    const warning = detached.warnings.find(w => w.code === "safe_area");
    if (warning?.code !== "safe_area") throw new Error("Expected layout warning");
    warning.safeArea.top = 0.99;
    expect({ approved, context, override, preset }).toEqual(before);
    expect(detached.preset.safeArea.top).toBe(0.1);
    preset.margins.bottom = 0.3;
    preset.safeArea.left = 0.2;
    preset.outlineOrBackground.color = "#123456";
    override.reason = "Changed";
    approved.segments[0]!.englishText = "Changed";
    context.currentPin!.video.title = "Changed";
    expect(JSON.stringify(result)).toBe(bytes);
  });
});
