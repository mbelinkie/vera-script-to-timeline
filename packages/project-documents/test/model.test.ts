import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import type { AuthoringProjectSettingsV1, AuthoringProjectSettingsV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { describe, expect, it } from "vitest";
import { researchId, researchOccurrence } from "../../contracts/test/issue-367-fixture.js";

import {
  assertFrozenYouTubePresentationsOnPut,
  youtubePresentationOwnerFingerprint,
  checkedDocument,
  checkedSettings,
  checkedStoredSettings,
  effectiveSettings,
  mergedSettings,
  PROJECT_SETTING_KEYS,
  PROJECT_SETTINGS_DEFAULTS,
  QUALIFIED_VIDEO_FORMATS,
  videoFormatTimeline,
  requireSettingKey,
  sameSettingValue,
  SettingConflictError,
  settingValue,
  upgradeSettingsV1,
  fingerprint,
  requireRevision,
  requireUuid,
  sha256,
} from "../src/model.js";

function draft(projectId: string): ScriptDocumentV2 {
  return {
    schemaVersion: "script-document/v2",
    id: randomUUID(), projectId, title: "Draft",
    activeDraft: { blocks: [], supportingItems: [] },
    ideaOutline: [], extras: [], liveHeadSequence: 3,
    liveStateVector: "", liveContentHash: "sha256:" + "a".repeat(64),
  };
}

describe("project storage typed boundary", () => {
  it("restores only the exact last saved owner, not a forged or rekeyed historical presentation", async () => {
    const previous = draft(randomUUID());
    const historical = structuredClone(previous);
    const clip: VisualOnlyBlockV2 = researchOccurrence(991100);
    const hash = "sha256:" + "a".repeat(64);
    clip.payload.youtubePresentation = { enabled: false, frames: [], groups: [],
      capture: { captureId: researchId(991001), revisionId: researchId(991002), rasterDigest: hash },
      template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash } };
    historical.activeDraft.blocks.push(clip);
    const lookup = (id: string) => Promise.resolve(youtubePresentationOwnerFingerprint(historical, id));
    await expect(assertFrozenYouTubePresentationsOnPut(previous, historical, lookup)).resolves.toBeUndefined();
    const altered = structuredClone(historical);
    const row = altered.activeDraft.blocks[0];
    if (row?.type !== "visual_only") throw new Error("Missing fixture");
    row.payload.youtubePresentation!.enabled = true;
    await expect(assertFrozenYouTubePresentationsOnPut(previous, altered, lookup)).rejects.toMatchObject({
      status: 409, metadata: { operationCode: "YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED" },
    });
    row.payload.youtubePresentation!.enabled = false;
    row.payload.payloadId = randomUUID();
    await expect(assertFrozenYouTubePresentationsOnPut(previous, altered, lookup)).rejects.toMatchObject({
      status: 409, metadata: { operationCode: "YOUTUBE_PRESENTATION_EVIDENCE_REQUIRED" },
    });
    // A genuinely new copy of a current verified presentation remains legal.
    altered.activeDraft.blocks.unshift(clip);
    row.id = randomUUID();
    await expect(assertFrozenYouTubePresentationsOnPut(historical, altered, lookup)).resolves.toBeUndefined();
  });

  it("roundtrips independent names for two placements of one still without touching their source", () => {
    const projectId = randomUUID();
    const input = draft(projectId);
    const mediaReferenceId = randomUUID();
    const firstPayloadId = randomUUID();
    const nextPayloadId = randomUUID();
    const source = { kind: "media_reference" as const, mediaReferenceId };
    input.activeDraft.blocks = [{
      type: "visual_only", id: randomUUID(), orderKey: "still-1", version: 1,
      payload: {
        kind: "visual", payloadId: firstPayloadId, pictureKind: "image",
        source, audioPolicy: "mute", displayName: "Establishing still",
      },
      visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 3000 },
      additionalVisuals: [{
        payload: {
          kind: "visual", payloadId: nextPayloadId, pictureKind: "image",
          source: structuredClone(source), audioPolicy: "mute",
        },
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 5000 },
      }],
    }];
    const stored = checkedDocument(input, projectId);
    const restored = checkedDocument(JSON.parse(stored.documentJson), projectId, input.id);
    expect(restored).toEqual(stored);
    expect(restored.document.activeDraft.blocks).toEqual(input.activeDraft.blocks);
    const row = restored.document.activeDraft.blocks[0];
    if (row?.type !== "visual_only") throw new Error("Expected wordless stills");
    expect(row.payload).toMatchObject({ payloadId: firstPayloadId, displayName: "Establishing still", source });
    expect(row.additionalVisuals![0].payload).toMatchObject({ payloadId: nextPayloadId, source });
    expect(row.additionalVisuals![0].payload).not.toHaveProperty("displayName");
    const unnamed = structuredClone(input);
    if (unnamed.activeDraft.blocks[0]?.type !== "visual_only") throw new Error("Expected stills");
    delete unnamed.activeDraft.blocks[0].payload.displayName;
    expect(checkedDocument(unnamed, projectId).digest).not.toBe(stored.digest);
    expect(restored.document.liveHeadSequence).toBe(3);
  });

  it("keeps internal and trailing LF bytes, frozen UTF-16 tokens and distinct save digests", () => {
    const projectId = randomUUID();
    const input = draft(projectId);
    const authoredText = "😀 hello\nworld\n";
    input.activeDraft.blocks = [{
      type: "narration", id: randomUUID(), orderKey: "a0", text: authoredText,
      tokens: [
        { id: randomUUID(), value: "😀", startOffset: 0, endOffset: 2 },
        { id: randomUUID(), value: "hello", startOffset: 3, endOffset: 8 },
        { id: randomUUID(), value: "world", startOffset: 9, endOffset: 14 },
      ],
      state: "active", timingPolicy: "narration_spine", notes: [], version: 1,
      overlayEvents: [], primaryVisualSequence: {
        id: randomUUID(), version: 1, slots: [{
          id: randomUUID(), version: 1, kind: "content", relation: { kind: "base" },
          boundaryBefore: { kind: "row_start" },
          payload: { kind: "on_camera", presenterChoiceId: null },
          playoutPolicy: "match_structural_interval",
        }],
      },
    }];

    const saved = checkedDocument(input, projectId);
    expect(saved.documentJson).toBe(JSON.stringify(input));
    expect(saved.documentJson).toContain(JSON.stringify(authoredText));
    expect(saved.document.activeDraft.blocks[0]).toEqual(input.activeDraft.blocks[0]);
    expect(saved.digest).toBe(sha256(saved.documentJson));
    expect(checkedDocument(JSON.parse(saved.documentJson), projectId)).toEqual(saved);

    const spaced = structuredClone(input);
    const row = spaced.activeDraft.blocks[0];
    if (row?.type !== "narration") throw new Error("Expected a narration row.");
    row.text = authoredText.replaceAll("\n", " ");
    const withoutBreaks = checkedDocument(spaced, projectId);
    expect(withoutBreaks.digest).not.toBe(saved.digest);
    expect(withoutBreaks.document.activeDraft.blocks[0]).toMatchObject({ tokens: saved.document.activeDraft.blocks[0]!.type === "narration" ? saved.document.activeDraft.blocks[0]!.tokens : [] });
  });

  it("roundtrips exact accepted authoring fields without advancing collaboration state", () => {
    const projectId = randomUUID();
    const input = draft(projectId);
    const saved = checkedDocument(input, projectId);
    expect(saved.document).toEqual(input);
    expect(saved.digest).toBe(sha256(saved.documentJson));
    expect(saved.document.liveHeadSequence).toBe(3);
    expect(saved.document.liveContentHash).toBe(input.liveContentHash);
    expect(checkedDocument(JSON.parse(saved.documentJson), projectId).digest).toBe(saved.digest);
  });

  it("refuses different identity, schema damage, invalid revision or request key", () => {
    const projectId = randomUUID();
    const input = draft(projectId);
    expect(() => checkedDocument(input, randomUUID())).toThrow();
    expect(() => checkedDocument(input, projectId, randomUUID())).toThrow();
    expect(() => checkedDocument({ ...input, extras: [{}] }, projectId)).toThrow();
    expect(() => checkedDocument({ ...input, unknown: "secret" }, projectId)).toThrow();
    expect(() => requireRevision(Number.MAX_SAFE_INTEGER + 1)).toThrow();
    expect(() => requireUuid("not-an-actor")).toThrow();
  });

  it("validates typed settings while keeping the supplied settingsHash opaque", () => {
    const projectId = randomUUID();
    const settings = {
      schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId,
      version: 1, settingsHash: "sha256:" + "b".repeat(64),
    };
    const saved = checkedSettings(settings, projectId);
    expect(saved.settings.settingsHash).toBe(settings.settingsHash);
    expect(saved.digest).toBe(sha256(saved.settingsJson));
    expect(saved.digest).not.toBe(settings.settingsHash);
    expect(() => checkedSettings(settings, randomUUID())).toThrow();
    expect(() => checkedSettings({ ...settings, extra: 1 }, projectId)).toThrow();
    expect(() => checkedSettings({ ...settings, settingsHash: "invalid" }, projectId)).toThrow();
  });

  it("keeps idempotency fingerprint insensitive to field insertion order", () => {
    expect(fingerprint({ a: 2, z: { b: 1, a: 2 } }))
      .toBe(fingerprint({ z: { a: 2, b: 1 }, a: 2 }));
    expect(fingerprint({ a: 1 })).not.toBe(fingerprint({ a: 2 }));
  });
});

function legacySettings(): AuthoringProjectSettingsV1 {
  return {
    schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId: randomUUID(),
    version: 7, settingsHash: "sha256:" + "b".repeat(64),
    presenterStill: {
      mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1,
      contentHash: "sha256:" + "c".repeat(64), projectRelativeLocator: "media/still.png",
      width: 1920, height: 1080, provenance: { origin: "local_import", originalFilename: "still.png" },
    },
    visualOnlyStillDurationMs: 3000, imageMotionDefault: { mode: "none" }, hideEncodedBars: false,
  };
}

type VideoFormat = NonNullable<AuthoringProjectSettingsV2["videoFormat"]>;
const formatFixtures = JSON.parse(readFileSync(
  new URL("../../../tests/data/video-formats.json", import.meta.url), "utf8",
)) as Array<{ format: VideoFormat; timeline: ReturnType<typeof videoFormatTimeline> }>;
const qualificationRecords = JSON.parse(readFileSync(
  new URL("../../../docs/verification/video-formats/qualified-formats.json", import.meta.url), "utf8",
)) as Array<{ format: VideoFormat; status: string; resolveVersion: string; evidence: string; recordedAt: string }>;

describe("exact video format and native qualification", () => {
  it("maps every design combination to independent exact rational timeline metadata", () => {
    const expectedFormats = ["23.976", "25", "29.97", "30"].flatMap(frameRate =>
      ["1920x1080", "3840x2160"].map(resolution => ({ frameRate, resolution, audioSampleRateHz: 48000 })));
    expect(formatFixtures.map(row => fingerprint(row.format)).sort()).toEqual(expectedFormats.map(fingerprint).sort());
    for (const { format, timeline } of formatFixtures) {
      expect(videoFormatTimeline(format)).toEqual(timeline);
    }
    const mapped = videoFormatTimeline(PROJECT_SETTINGS_DEFAULTS.videoFormat);
    mapped.frameRate.numerator = 25;
    expect(videoFormatTimeline(PROJECT_SETTINGS_DEFAULTS.videoFormat)).toEqual({
      frameRate: { numerator: 24000, denominator: 1001 }, width: 1920, height: 1080, audioSampleRate: 48000,
    });
  });

  it("matches the selectable formats exactly to passed native records with real repository evidence", () => {
    const root = realpathSync(fileURLToPath(new URL("../../../", import.meta.url)));
    const known = new Set(formatFixtures.map(row => fingerprint(row.format)));
    const seen = new Set<string>();
    const passed: string[] = [];
    for (const row of qualificationRecords) {
      const key = fingerprint(row.format);
      expect(known.has(key)).toBe(true);
      expect(seen.has(key)).toBe(false);
      seen.add(key);
      expect(["passed", "failed"]).toContain(row.status);
      expect(row.resolveVersion.trim()).not.toBe("");
      expect(row.recordedAt).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
      expect(row.evidence.trim()).not.toBe("");
      expect(isAbsolute(row.evidence)).toBe(false);
      expect(row.evidence.split("/")).not.toContain("..");
      const path = realpathSync(resolve(root, row.evidence));
      const within = relative(root, path);
      expect(within).not.toBe("..");
      expect(within.startsWith("../") || isAbsolute(within)).toBe(false);
      expect(statSync(path).isFile()).toBe(true);
      if (row.status === "passed") passed.push(key);
    }
    expect(QUALIFIED_VIDEO_FORMATS.map(fingerprint).sort()).toEqual(passed.sort());
  });

  it("keeps the historical default fixed and preserves stored formats even after withdrawal", () => {
    const old = legacySettings();
    const defaultFormat = { frameRate: "23.976", resolution: "1920x1080", audioSampleRateHz: 48000 };
    expect(PROJECT_SETTINGS_DEFAULTS.videoFormat).toEqual(defaultFormat);
    expect(effectiveSettings(old).videoFormat).toEqual(defaultFormat);
    expect(effectiveSettings(null).videoFormat).toEqual(defaultFormat);
    const passed = new Set(qualificationRecords.filter(row => row.status === "passed").map(row => fingerprint(row.format)));
    for (const { format } of formatFixtures) {
      const stored = { ...upgradeSettingsV1(old), videoFormat: format };
      const raw = JSON.stringify(stored);
      const checked = checkedStoredSettings(stored, old.projectId, old.id);
      expect(checked.settingsJson).toBe(raw);
      expect(checked.digest).toBe(sha256(raw));
      expect(effectiveSettings(checked.settings).videoFormat).toEqual(format);
      expect(JSON.stringify(stored)).toBe(raw);
      if (!passed.has(fingerprint(format))) {
        expect(() => checkedSettings(stored, old.projectId, old.id)).toThrow();
      }
    }
  });
});

describe("per-setting project settings model", () => {
  it("keeps the agent and project defaults fixture in parity", () => {
    const { imageBackground, framingProfile, videoFormat } = PROJECT_SETTINGS_DEFAULTS;
    expect({ imageBackground, framingProfile, videoFormat }).toEqual(JSON.parse(readFileSync(
      new URL("../../../tests/data/project-settings-defaults.json", import.meta.url), "utf8",
    )));
  });

  it("upgrades legacy data immutably without materializing defaults or altering opaque hashes", () => {
    const old = legacySettings();
    const original = structuredClone(old);
    const checked = checkedSettings(old, old.projectId, old.id);
    expect(checked.settingsJson).toBe(JSON.stringify(original));
    expect(checked.digest).toBe(sha256(JSON.stringify(original)));
    const upgraded = upgradeSettingsV1(old);
    expect(upgraded).toEqual({ ...original, schemaVersion: "authoring-project-settings/v2" });
    expect(checkedSettings(upgraded, old.projectId, old.id).settings).toEqual(upgraded);
    expect(effectiveSettings(null)).toEqual(PROJECT_SETTINGS_DEFAULTS);
    expect(effectiveSettings(old)).toEqual({
      ...PROJECT_SETTINGS_DEFAULTS,
      framingProfile: { ...PROJECT_SETTINGS_DEFAULTS.framingProfile, stillContentHash: old.presenterStill!.contentHash },
    });
    expect(effectiveSettings(old)).not.toHaveProperty("hideEncodedBars");
    upgraded.presenterStill!.width = 640;
    const effective = effectiveSettings(old);
    effective.framingProfile.tight.zoomPercent = 101;
    expect(old).toEqual(original);
    expect(effectiveSettings(old).framingProfile.tight.zoomPercent).toBe(240);
    expect(PROJECT_SETTINGS_DEFAULTS.narrationPace).toEqual({ source: "manual", manualWordsPerMinute: 150 });
    expect(PROJECT_SETTINGS_DEFAULTS.videoFormat).toEqual({
      frameRate: "23.976", resolution: "1920x1080", audioSampleRateHz: 48000,
    });
    expect(PROJECT_SETTINGS_DEFAULTS.narratorVoice).toEqual({ profileId: "inworld-arthur-tts-2-en-us-v1" });
    expect(PROJECT_SETTINGS_DEFAULTS.imageBackground).toEqual({ mode: "black" });
  });

  it("checks measured arithmetic, host qualification and still hash, including historical reads", () => {
    const doc = upgradeSettingsV1(legacySettings());
    const measured = { sampleMediaReferenceId: randomUUID(), spokenWords: 301, durationMs: 120000, wordsPerMinute: 151 };
    const profile = { ...PROJECT_SETTINGS_DEFAULTS.framingProfile, stillContentHash: doc.presenterStill!.contentHash };
    const valid: AuthoringProjectSettingsV2 = {
      ...doc, narrationPace: { source: "measured", manualWordsPerMinute: 150, measured },
      narratorVoice: PROJECT_SETTINGS_DEFAULTS.narratorVoice, videoFormat: PROJECT_SETTINGS_DEFAULTS.videoFormat,
      imageBackground: { mode: "solid", color: "#aa33bb" }, framingProfile: profile,
    };
    expect(checkedSettings(valid, doc.projectId).settings).toEqual(valid);
    expect(effectiveSettings(valid)).toMatchObject({
      narrationPace: valid.narrationPace, framingProfile: profile, imageBackground: valid.imageBackground,
    });
    const invalid = [
      { ...valid, narrationPace: { ...valid.narrationPace, measured: { ...measured, wordsPerMinute: 150 } } },
      { ...valid, narrationPace: { source: "manual", manualWordsPerMinute: 150, measured: { ...measured, wordsPerMinute: 150 } } },
      { ...valid, narrationPace: { source: "measured", manualWordsPerMinute: 150 } },
      { ...valid, narrationPace: { source: "manual", manualWordsPerMinute: 59 } },
      { ...valid, narrationPace: { source: "manual", manualWordsPerMinute: 261 } },
      { ...valid, framingProfile: { ...profile, stillContentHash: doc.settingsHash } },
      { ...valid, presenterStill: undefined },
      { ...valid, framingProfile: { ...profile, tight: { ...profile.tight, zoomPercent: 301 } } },
      { ...valid, framingProfile: { ...profile, wide: { ...profile.wide, zoomPercent: 99 } } },
      { ...valid, imageBackground: { mode: "solid", color: "#AA33BB" } },
      { ...valid, imageBackground: { mode: "black", color: undefined } },
      { ...valid, extra: true },
    ];
    for (const input of invalid) {
      expect(() => checkedSettings(input, doc.projectId)).toThrow();
      expect(() => checkedStoredSettings(input, doc.projectId)).toThrow();
    }
    const previouslyQualified = [
      { ...valid, narratorVoice: { profileId: "other-voice" } },
      { ...valid, videoFormat: { ...valid.videoFormat, frameRate: "25" } },
      { ...valid, videoFormat: { ...valid.videoFormat, resolution: "3840x2160" } },
    ];
    for (const input of previouslyQualified) {
      expect(() => checkedSettings(input, doc.projectId)).toThrow();
      expect(checkedStoredSettings(input, doc.projectId).settings).toEqual(input);
    }
    expect(() => checkedSettings(valid, randomUUID())).toThrow();
    expect(() => checkedSettings(valid, doc.projectId, randomUUID())).toThrow();
  });

  it("merges and resets every registered setting, preserving unrelated settings", () => {
    const old = legacySettings();
    const values = {
      narrationPace: { source: "manual", manualWordsPerMinute: 180 },
      narratorVoice: PROJECT_SETTINGS_DEFAULTS.narratorVoice,
      videoFormat: PROJECT_SETTINGS_DEFAULTS.videoFormat,
      imageBackground: { mode: "blurred_copy" },
      presenterImage: {
        presenterStill: old.presenterStill!,
        framingProfile: { ...PROJECT_SETTINGS_DEFAULTS.framingProfile, stillContentHash: old.presenterStill!.contentHash },
      },
      visualOnlyStillDurationMs: 5000,
      imageMotionDefault: { mode: "none" },
      hideEncodedBars: false,
      highlightAppearance: { dimPercent: 0, featherPageUnits: 40 },
      graphicBackgroundAppearance: { blur: .025, darken: .6 },
      wallOfTextCountdown: {
        assetId: randomUUID(), contentHash: old.settingsHash, folderName: "countdown",
        projectRelativeLocator: "countdowns/sequence", frameCount: 120, width: 3840, height: 2160,
      },
      allowJumpCuts: true,
      transitions: {
        entries: [{ id: "resolve/native/simple/cross-dissolve", startingDurationFrames: 12 }],
        defaults: { presenterToBroll: null, brollToPresenter: null, brollToBroll: null },
      },
      rowAudioLowAttenuationDb: -7.5,
      quoteTemplateProjectRevisionId: "revision_" + "b".repeat(24),
      renderPresets: {
        entries: [{ id: "resolve/render-preset/my-review", name: "My Review", fingerprint: old.settingsHash }],
        defaultId: "resolve/render-preset/my-review",
      },
    };
    expect(PROJECT_SETTING_KEYS).toEqual(Object.keys(values));
    let head: AuthoringProjectSettingsV1 | AuthoringProjectSettingsV2 = old;
    for (const key of PROJECT_SETTING_KEYS) {
      const before = structuredClone(head);
      const result = mergedSettings(head, old.projectId, old.id, head.version + 1, key, values[key]);
      const { settingsHash, ...unsigned } = result.settings;
      expect(settingsHash).toBe(fingerprint(unsigned));
      expect(result.digest).toBe(sha256(result.settingsJson));
      expect(result.settingsJson).toBe(JSON.stringify(result.settings));
      expect(result.settings.version).toBe(head.version + 1);
      expect(settingValue(result.settings, key)).toEqual(values[key]);
      expect(head).toEqual(before);
      for (const other of PROJECT_SETTING_KEYS.filter(k => k !== key)) {
        expect(sameSettingValue(head, result.settings, other)).toBe(true);
      }
      head = result.settings;
    }
    for (const key of PROJECT_SETTING_KEYS) {
      const reset = mergedSettings(head, old.projectId, old.id, head.version + 1, key, null).settings;
      expect(settingValue(reset, key)).toBeNull();
      if (key === "presenterImage") {
        expect(reset).not.toHaveProperty("presenterStill");
        expect(reset).not.toHaveProperty("framingProfile");
      } else expect(reset).not.toHaveProperty(key);
      head = reset;
    }
    expect(effectiveSettings(head)).toEqual(PROJECT_SETTINGS_DEFAULTS);
    const first = mergedSettings(null, old.projectId, old.id, 1, "hideEncodedBars", false);
    expect(first.settings).toMatchObject({ id: old.id, projectId: old.projectId, version: 1, hideEncodedBars: false });
    expect(sameSettingValue(null, first.settings, "hideEncodedBars")).toBe(false);
  });

  it("reads settings saved before Allow jump cuts as not allowed, without changing a byte", () => {
    const v1 = legacySettings();
    const v2 = mergedSettings(null, v1.projectId, v1.id, 1, "hideEncodedBars", true).settings;
    for (const old of [v1, v2]) {
      const checked = checkedStoredSettings(old, old.projectId, old.id);
      expect(checked.settingsJson).toBe(JSON.stringify(old));
      expect(checked.settings).not.toHaveProperty("allowJumpCuts");
      expect(settingValue(old, "allowJumpCuts")).toBeNull();
      expect(effectiveSettings(old).allowJumpCuts).toBe(false);
      const allowed = mergedSettings(old, old.projectId, old.id, 8, "allowJumpCuts", true).settings;
      expect(effectiveSettings(allowed).allowJumpCuts).toBe(true);
      expect(allowed.hideEncodedBars).toBe(old.hideEncodedBars);
    }
    expect(effectiveSettings(null).allowJumpCuts).toBe(false);
  });

  it("keeps legacy countdown unset and validates thumbnail bounds and exact project shape on read and write", () => {
    const old = legacySettings();
    const originalJson = JSON.stringify(old);
    expect(checkedStoredSettings(old, old.projectId).settingsJson).toBe(originalJson);
    expect(settingValue(old, "wallOfTextCountdown")).toBeNull();
    expect(effectiveSettings(old).wallOfTextCountdown).toBeNull();
    expect(upgradeSettingsV1(old)).not.toHaveProperty("wallOfTextCountdown");
    const countdown = {
      assetId: randomUUID(), contentHash: old.settingsHash, folderName: "countdown",
      projectRelativeLocator: "countdowns/sequence", frameCount: 120, width: 3840, height: 2160,
    };
    const saved = mergedSettings(old, old.projectId, old.id, 8, "wallOfTextCountdown", countdown).settings;
    expect(saved.wallOfTextCountdown).toEqual(countdown);
    expect(effectiveSettings(saved).wallOfTextCountdown).toEqual(countdown);
    expect(saved.wallOfTextCountdown).not.toHaveProperty("thumbnailFrame");
    const manual = mergedSettings(saved, old.projectId, old.id, 9, "wallOfTextCountdown", {
      ...countdown, thumbnailFrame: 120,
    }).settings;
    expect(effectiveSettings(manual).wallOfTextCountdown?.thumbnailFrame).toBe(120);
    for (const invalid of [
      { ...countdown, thumbnailFrame: 121 },
      { ...countdown, width: 3841 },
      { ...countdown, width: 9007199254740991, height: 5066549580791807 },
    ]) {
      expect(() => mergedSettings(saved, old.projectId, old.id, 9, "wallOfTextCountdown", invalid)).toThrow();
      expect(() => checkedStoredSettings({ ...saved, wallOfTextCountdown: invalid }, old.projectId)).toThrow();
    }
    const otherFormat = { ...saved, videoFormat: { ...PROJECT_SETTINGS_DEFAULTS.videoFormat, resolution: "3840x2160" } };
    expect(checkedStoredSettings(otherFormat, old.projectId).settings).toEqual(otherFormat);
    expect(() => checkedSettings(otherFormat, old.projectId)).toThrow("Video format is not qualified.");
    const reset = mergedSettings(manual, old.projectId, old.id, 10, "wallOfTextCountdown", null).settings;
    expect(reset).not.toHaveProperty("wallOfTextCountdown");
    expect(effectiveSettings(reset).wallOfTextCountdown).toBeNull();
    expect(JSON.stringify(old)).toBe(originalJson);
  });

  it("treats the presenter still and its crop as one exact stored setting and clears stale crops", () => {
    const old = legacySettings();
    const group = {
      presenterStill: old.presenterStill!,
      framingProfile: { ...PROJECT_SETTINGS_DEFAULTS.framingProfile, stillContentHash: old.presenterStill!.contentHash },
    };
    const head = mergedSettings(old, old.projectId, old.id, 8, "presenterImage", group).settings;
    expect(sameSettingValue(old, head, "presenterImage")).toBe(false);
    const nextStill = { ...group.presenterStill, contentHash: "sha256:" + "d".repeat(64) };
    const next = mergedSettings(head, old.projectId, old.id, 9, "presenterImage", { presenterStill: nextStill }).settings;
    expect(next).not.toHaveProperty("framingProfile");
    expect(effectiveSettings(next).framingProfile).toEqual({
      ...PROJECT_SETTINGS_DEFAULTS.framingProfile, stillContentHash: nextStill.contentHash,
    });
    expect(head.framingProfile).toEqual(group.framingProfile);
    nextStill.width = 2;
    expect(next.presenterStill!.width).toBe(1920);
    expect(settingValue(next, "presenterImage")).toEqual({ presenterStill: next.presenterStill });
    for (const invalid of [
      { framingProfile: group.framingProfile }, { ...group, extra: 1 },
      { presenterStill: group.presenterStill, framingProfile: undefined },
      { presenterStill: nextStill, framingProfile: group.framingProfile },
    ]) expect(() => mergedSettings(head, old.projectId, old.id, 9, "presenterImage", invalid)).toThrow();
  });

  it("compares stored canonical values, not revision, default, or unrelated fields", () => {
    const old = legacySettings();
    const a = upgradeSettingsV1(old);
    const b = mergedSettings(a, old.projectId, old.id, 8, "narrationPace", {
      source: "manual", manualWordsPerMinute: 150,
    }).settings;
    const reordered = { ...b, narrationPace: { manualWordsPerMinute: 150, source: "manual" as const } };
    expect(sameSettingValue(b, reordered, "narrationPace")).toBe(true);
    expect(sameSettingValue(a, b, "narrationPace")).toBe(false);
    expect(effectiveSettings(a).narrationPace).toEqual(effectiveSettings(b).narrationPace);
    expect(sameSettingValue(a, b, "presenterImage")).toBe(true);
    expect(sameSettingValue(old, a, "hideEncodedBars")).toBe(true);
    const restored = mergedSettings(b, old.projectId, old.id, 9, "narrationPace", null).settings;
    expect(sameSettingValue(a, restored, "narrationPace")).toBe(true);
    expect(sameSettingValue(null, restored, "narrationPace")).toBe(true);
    expect(new SettingConflictError("narrationPace", settingValue(b, "narrationPace"), 8))
      .toMatchObject({ code: "setting_conflict", status: 409, metadata: {
        setting: "narrationPace", currentValue: b.narrationPace, currentSettingsRevision: 8,
      } });
    expect(new SettingConflictError("hideEncodedBars", false, 9).metadata?.currentValue).toBe(false);
    expect(new SettingConflictError("presenterImage", null, 9).metadata?.currentValue).toBeNull();
  });

  it("rejects unknown keys and non-JSON or unqualified direct merge values", () => {
    const old = legacySettings();
    for (const key of ["presenterStill", "framingProfile", "__proto__", "version", null, 3]) {
      expect(() => requireSettingKey(key)).toThrow();
    }
    for (const value of [undefined, NaN, Infinity, {}, [], { mode: "solid", color: undefined }, { mode: "black", extra: true }]) {
      expect(() => mergedSettings(old, old.projectId, old.id, 8, "imageBackground", value)).toThrow();
    }
    expect(() => mergedSettings(old, old.projectId, old.id, 8, "narratorVoice", { profileId: "unknown" })).toThrow();
    expect(() => mergedSettings(old, old.projectId, old.id, 8, "videoFormat", { ...PROJECT_SETTINGS_DEFAULTS.videoFormat, frameRate: "30" })).toThrow();
    expect(() => mergedSettings(old, old.projectId, old.id, -1, "hideEncodedBars", false)).toThrow();
    expect(() => mergedSettings(old, old.projectId, randomUUID(), 8, "hideEncodedBars", false)).toThrow();
  });

  it("rejects transition entry arrays that cannot round-trip as JSON", () => {
    const old = legacySettings();
    const entry = { id: "resolve/native/simple/cross-dissolve", startingDurationFrames: 12 };
    const getter = Object.defineProperty([entry], "0", { get: () => entry });
    const extra = Object.assign([entry], { extra: true });
    const cycle: unknown[] = [];
    cycle.push(cycle);
    for (const entries of [Array(1), getter, extra, cycle, [undefined]]) {
      expect(() => mergedSettings(old, old.projectId, old.id, 8, "transitions", {
        entries, defaults: { presenterToBroll: null, brollToPresenter: null, brollToBroll: null },
      })).toThrow(/Invalid settings JSON/);
    }
  });
});
