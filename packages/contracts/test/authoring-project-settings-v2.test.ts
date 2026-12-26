import { describe, expect, it } from "vitest";
import { validateProjectSettingsV2 } from "../src/authoring-v2-structure.js";
import type { AuthoringProjectSettingsV2 } from "../src/generated/contracts-v2.js";

const id = "00000000-0000-4000-8000-000000000001";
const hash = `sha256:${"a".repeat(64)}`;
const minimal: AuthoringProjectSettingsV2 = {
  schemaVersion: "authoring-project-settings/v2",
  id,
  projectId: id,
  version: 1,
  settingsHash: hash,
};
const measured = { sampleMediaReferenceId: id, spokenWords: 150, durationMs: 60000, wordsPerMinute: 150 };
const pace = { source: "measured", manualWordsPerMinute: 150, measured } as const;
const still = {
  mediaReferenceId: id, artifactId: id, artifactVersion: 1, contentHash: hash,
  projectRelativeLocator: "media/presenter.png", width: 1920, height: 1080,
  provenance: { origin: "local_import", originalFilename: "presenter.png" } as const,
};
const crop = { zoomPercent: 100, centerX: 0.5, centerY: 0.5 };
const profile = { stillContentHash: hash, wide: crop, tight: { zoomPercent: 240, centerX: 0.48, centerY: 0.27 } };
const format = { frameRate: "23.976", resolution: "1920x1080", audioSampleRateHz: 48000 } as const;
function valid(fields: Record<string, unknown> = {}) {
  expect(validateProjectSettingsV2({ ...minimal, ...fields }), JSON.stringify(validateProjectSettingsV2.errors)).toBe(true);
}
function invalid(fields: Record<string, unknown>) {
  expect(validateProjectSettingsV2({ ...minimal, ...fields }), JSON.stringify(fields)).toBe(false);
}
describe("authoring project settings v2 schema", () => {
  it("accepts missing optional settings and preserves all legacy settings and still provenance variants", () => {
    valid();
    valid({
      presenterStill: still, visualOnlyStillDurationMs: 1500, hideEncodedBars: false,
      imageMotionDefault: { mode: "none" },
    });
    valid({
      presenterStill: { ...still, provenance: { origin: "captured_frame", sourceMediaReferenceId: id, sourceFrame: 0 } },
      imageMotionDefault: { mode: "native_dynamic_zoom", start: { focusX: 0, focusY: 1, scale: 1 }, end: { focusX: 1, focusY: 0, scale: 2 }, easing: "linear" },
    });
    invalid({ schemaVersion: "authoring-project-settings/v1" });
    invalid({ presenterStill: { ...still, projectRelativeLocator: "../presenter.png" } });
    invalid({ visualOnlyStillDurationMs: 0 });
    invalid({ hideEncodedBars: 0 });
    for (const allowJumpCuts of [true, false]) valid({ allowJumpCuts });
    for (const allowJumpCuts of [0, "true", {}]) invalid({ allowJumpCuts });
    invalid({ imageMotionDefault: { mode: "none", scale: 1 } });
  });
  it("accepts both narration pace sources with inclusive bounds", () => {
    valid({ narrationPace: { source: "manual", manualWordsPerMinute: 60 } });
    valid({ narrationPace: { source: "manual", manualWordsPerMinute: 260, measured } });
    valid({ narrationPace: pace });
    for (const candidate of [
      { source: "measured", manualWordsPerMinute: 150 },
      { source: "manual" },
      { ...pace, source: "automatic" },
      { ...pace, manualWordsPerMinute: 59 },
      { ...pace, manualWordsPerMinute: 261 },
      { ...pace, manualWordsPerMinute: 150.5 },
      { ...pace, measured: null },
      { ...pace, measured: { ...measured, sampleMediaReferenceId: "bad" } },
      { ...pace, measured: { ...measured, spokenWords: 0 } },
      { ...pace, measured: { ...measured, durationMs: Number.MAX_SAFE_INTEGER + 1 } },
      { ...pace, measured: { ...measured, durationMs: 0 } },
      { ...pace, measured: { ...measured, wordsPerMinute: 261 } },
      { ...pace, measured: { ...measured, wordsPerMinute: 59 } },
      { ...pace, measured: { ...measured, extra: true } },
      { ...pace, extra: true },
    ]) invalid({ narrationPace: candidate });
  });
  it("accepts the design's format combinations and nonempty voice IDs, leaving qualification to the service", () => {
    for (const frameRate of ["23.976", "25", "29.97", "30"]) {
      for (const resolution of ["1920x1080", "3840x2160"]) valid({ videoFormat: { ...format, frameRate, resolution } });
    }
    valid({ narratorVoice: { profileId: "inworld-arthur-tts-2-en-us-v1" } });
    valid({ narratorVoice: { profileId: "future-host-voice" } });
    for (const candidate of [{ profileId: "" }, { profileId: 1 }, {}, { profileId: "voice", extra: true }]) invalid({ narratorVoice: candidate });
    for (const candidate of [
      { ...format, frameRate: "24" }, { ...format, frameRate: 25 }, { ...format, resolution: "1280x720" },
      { ...format, audioSampleRateHz: 44100 }, { frameRate: "25", resolution: "1920x1080" }, { ...format, extra: true },
    ]) invalid({ videoFormat: candidate });
  });
  it("enforces the closed image-background variants", () => {
    for (const candidate of [{ mode: "black" }, { mode: "blurred_copy" }, { mode: "solid", color: "#00aaff" }]) valid({ imageBackground: candidate });
    for (const candidate of [
      { mode: "solid" }, { mode: "solid", color: "#ABCDEF" }, { mode: "solid", color: "#abc" },
      { mode: "solid", color: "#abcdeg" }, { mode: "black", color: "#abcdef" },
      { mode: "blurred_copy", color: "#abcdef" }, { mode: "other" }, { mode: "black", extra: true },
    ]) invalid({ imageBackground: candidate });
  });
  it("requires the still for framing and validates both crop shapes and bounds", () => {
    valid({ presenterStill: still, framingProfile: profile });
    valid({ presenterStill: still, framingProfile: { ...profile, wide: { zoomPercent: 300, centerX: 0, centerY: 1 } } });
    invalid({ framingProfile: profile });
    for (const candidate of [
      { ...profile, stillContentHash: "not-a-hash" },
      { stillContentHash: hash, wide: crop },
      { ...profile, wide: { ...crop, zoomPercent: 99 } },
      { ...profile, wide: { ...crop, zoomPercent: 301 } },
      { ...profile, wide: { ...crop, zoomPercent: 100.5 } },
      { ...profile, tight: { ...crop, centerX: -0.01 } },
      { ...profile, tight: { ...crop, centerY: 1.01 } },
      { ...profile, tight: { ...crop, extra: true } },
      { ...profile, extra: true },
    ]) invalid({ presenterStill: still, framingProfile: candidate });
  });
  it("accepts only a complete, closed integer highlight appearance pair", () => {
    for (const appearance of [
      { dimPercent: 55, featherPageUnits: 5 },
      { dimPercent: 0, featherPageUnits: 0 },
      { dimPercent: 100, featherPageUnits: 40 },
    ]) valid({ highlightAppearance: appearance });
    for (const appearance of [
      null, [], {}, { dimPercent: 55 }, { featherPageUnits: 5 },
      { dimPercent: 55, featherPageUnits: 5, extra: true },
      ...[-1, 101, 55.5, "55", null, NaN, Infinity].map(dimPercent => ({ dimPercent, featherPageUnits: 5 })),
      ...[-1, 41, 5.5, "5", null, NaN, Infinity].map(featherPageUnits => ({ dimPercent: 55, featherPageUnits })),
    ]) invalid({ highlightAppearance: appearance });
  });
  it("accepts only a closed immutable countdown reference with optional one-based thumbnail", () => {
    const sequence = {
      assetId: id, contentHash: hash, folderName: "countdown v3",
      projectRelativeLocator: "countdowns/" + id, frameCount: 120, width: 3840, height: 2160,
    };
    valid({ wallOfTextCountdown: sequence });
    valid({ wallOfTextCountdown: { ...sequence, thumbnailFrame: 1 } });
    valid({ wallOfTextCountdown: { ...sequence, thumbnailFrame: 120 } });
    for (const key of Object.keys(sequence)) {
      invalid({ wallOfTextCountdown: Object.fromEntries(Object.entries(sequence).filter(([k]) => k !== key)) });
    }
    for (const candidate of [
      null, [], { ...sequence, duration: 5 }, { ...sequence, assetId: "not-a-uuid" },
      { ...sequence, contentHash: "bad" },
      ...["", ".", "..", "a/b", "a\\b", "a\n"].map(folderName => ({ ...sequence, folderName })),
      ...["", "/absolute", "../outside", "a/../b", "a/./b", "a//b", "a/", "C:/absolute", "a\\b", "a\n"]
        .map(projectRelativeLocator => ({ ...sequence, projectRelativeLocator })),
      ...["width", "height", "frameCount", "thumbnailFrame"].flatMap(key =>
        [0, -1, 1.5, "1", null, Number.MAX_SAFE_INTEGER + 1].map(value => ({ ...sequence, [key]: value }))),
    ]) invalid({ wallOfTextCountdown: candidate });
  });
  it("rejects explicit null, unknown root fields and malformed identity", () => {
    for (const key of ["narrationPace", "narratorVoice", "videoFormat", "imageBackground", "framingProfile", "presenterStill", "visualOnlyStillDurationMs", "imageMotionDefault", "hideEncodedBars", "allowJumpCuts"]) invalid({ [key]: null });
    invalid({ unknown: true });
    invalid({ id: "not-a-uuid" });
    invalid({ version: 0 });
    invalid({ settingsHash: "not-a-hash" });
  });
});
