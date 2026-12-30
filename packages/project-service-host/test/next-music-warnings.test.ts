import { expect, it } from "vitest";
import { parseMusicWarnings, describeMusicWarnings } from "../browser/next/music-warnings-model.js";

const documentId = "12345678-1234-1234-1234-123456789abc";
const buildId = "abcdef01-1234-1234-1234-123456789abc";
const report = { buildId, documentId, documentRevision: 2, musicWarnings: [
  { code: "MUSIC_SOURCE_SHORTER", message: "<bed.wav> ended early" },
  { code: "SPEECH_OVER_NARRATION", message: "Speech clip plays over narration." },
] };
const saved = { documentId, revision: 2 };

it("distinguishes a missing build from a build with no warnings", () => {
  expect(describeMusicWarnings(parseMusicWarnings({ report: null }), null)).toEqual({
    status: "No completed build report is available for this project yet.", warnings: [],
  });
  expect(describeMusicWarnings(parseMusicWarnings({ report: { ...report, musicWarnings: [] } }), saved)).toEqual({
    status: "Build abcdef01 · saved script · no sound warnings.", warnings: [],
  });
});

it("keeps messages, order, labels and the exact saved-script relationship", () => {
  const parsed = parseMusicWarnings({ report });
  expect(describeMusicWarnings(parsed, saved)).toEqual({
    status: "Build abcdef01 · saved script · 2 sound warnings.",
    warnings: [
      { label: "Sound ends early", message: "<bed.wav> ended early" },
      { label: "Speech over narration", message: "Speech clip plays over narration." },
    ],
  });
  expect(describeMusicWarnings(parsed, { ...saved, revision: 3 }).status)
    .toBe("Build abcdef01 · earlier script version · 2 sound warnings.");
  for (const basis of [null, { ...saved, revision: 1 }, { ...saved, documentId: buildId }]) {
    expect(describeMusicWarnings(parsed, basis).status)
      .toBe("Build abcdef01 · saved script version could not be confirmed · 2 sound warnings.");
  }
  expect(describeMusicWarnings(parseMusicWarnings({ report: { ...report, musicWarnings: [report.musicWarnings[0]] } }), saved).status)
    .toBe("Build abcdef01 · saved script · 1 sound warning.");
});

it("shows every plain label and overflow message without inventing a total or inheriting object keys", () => {
  const warnings = [
    { code: "MUSIC_FILE_MISSING", message: "Missing" },
    { code: "MUSIC_SPAN_INVALID", message: "Cannot place" },
    { code: "MUSIC_SETTINGS_UNSUPPORTED", message: "Unsupported" },
    { code: "toString", message: "Unknown" },
    { code: "MORE_MUSIC_WARNINGS", message: "More warnings were omitted." },
  ];
  expect(describeMusicWarnings(parseMusicWarnings({ report: { ...report, musicWarnings: warnings } }), saved)).toEqual({
    status: "Build abcdef01 · saved script · sound warnings.",
    warnings: [
      { label: "Sound file missing", message: "Missing" },
      { label: "Sound can’t be placed", message: "Cannot place" },
      { label: "Sound settings aren’t supported", message: "Unsupported" },
      { label: "Sound warning", message: "Unknown" },
      { label: "Additional warnings", message: "More warnings were omitted." },
    ],
  });
});

it("rejects malformed reports instead of calling them missing or warning-free", () => {
  for (const body of [
    undefined, {}, { report: undefined }, { report: [] },
    { report: { ...report, buildId: "not a UUID" } },
    { report: { ...report, documentId: "not a UUID" } },
    { report: { ...report, documentRevision: -1 } },
    { report: { ...report, documentRevision: 2.5 } },
    { report: { ...report, musicWarnings: null } },
    { report: { ...report, musicWarnings: Array(33).fill(report.musicWarnings[0]) } },
    { report: { ...report, musicWarnings: [null] } },
    { report: { ...report, musicWarnings: [{ code: "", message: "Warning" }] } },
    { report: { ...report, musicWarnings: [{ code: "MUSIC_FILE_MISSING", message: "" }] } },
    { report: { ...report, musicWarnings: [{ code: "MUSIC_FILE_MISSING", message: "x".repeat(1001) }] } },
    { report: { ...report, musicWarnings: [{ code: "MUSIC_FILE_MISSING", message: "invalid\ncontrol" }] } },
  ]) expect(() => parseMusicWarnings(body)).toThrow();
});
