import { describe, expect, it } from "vitest";
import {
  assertValidSubtitleBrandPreset,
  copySubtitleBrandPresetV1,
  defaultSubtitleBrandPresetV1,
} from "../src/subtitle-captions.js";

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
    ["frameAspectRatio", NaN], ["frameAspectRatio", "16:9"],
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
