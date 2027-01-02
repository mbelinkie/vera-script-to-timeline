import { describe, expect, it } from "vitest";
import { researchId } from "./issue-367-fixture.js";
import { readAudioSelection, readMusicSelection, readAudioAsset, readMusicAsset } from "../src/research-music-records.js";

const projectId = researchId(710002);
const itemId = researchId(710001);
const sourceId = researchId(710003);
const content = { title: "Synthetic excerpt", startMs: 100, endMs: 400 };
const item = { id: itemId, projectId, sourceId, version: 3, kind: "audio",
  createdAt: "2026-01-02T03:04:05Z", content };
const selection = { researchProjectId: projectId, itemId, sourceId, itemVersion: 3, ...content };
const sha256 = "a".repeat(64);
const partial = { durationMs: 1000, playbackDurationMs: 1000, mimeType: "audio/wav",
  playbackSha256: sha256, origin: { kind: "url" } };
const manifest = { ...partial, peaks: Array.from({ length: 256 }, () => 0.2) };
const candidate = { status: "candidate", mimeType: "audio/wav", playbackHash: "sha256:" + sha256 };

describe("Research audio record readers", () => {
  it.each(["speech", "music", "sound_effect", "ambience"] as const)("reads a %s selection", (role) => {
    const record = { ...item, id: itemId.toUpperCase(), projectId: projectId.toUpperCase(),
      sourceId: sourceId.toUpperCase(), content: { ...content, role, text: "Synthetic speech" } };
    expect(readAudioSelection(record, projectId, itemId)).toEqual({
      ...selection, role, createdAt: item.createdAt, ...(role === "speech" ? { speechExcerpt: "Synthetic speech" } : {}),
    });
  });

  it("reads an unassigned selection and omits unusable optional speech and date metadata", () => {
    expect(readAudioSelection(item, projectId, itemId)).toEqual({ ...selection, createdAt: item.createdAt });
    expect(readAudioSelection({ ...item, createdAt: "bad", content: { ...content, role: "speech", text: " " } },
      projectId, itemId)).toEqual({ ...selection, role: "speech" });
  });

  it("throws on wrong identity or incomplete envelopes and returns null for invalid selections", () => {
    for (const invalid of [{ ...item, projectId: sourceId }, { ...item, id: sourceId }, { ...item, sourceId: undefined },
      { ...item, kind: "quote" }, { ...item, version: 0 }, { ...item, content: undefined }]) {
      expect(() => readAudioSelection(invalid, projectId, itemId)).toThrow("different Library item");
    }
    for (const invalid of [{ ...content, title: undefined }, { ...content, title: " " },
      { ...content, role: "dialogue" }, { ...content, startMs: -1 }, { ...content, startMs: 400 },
      { ...content, endMs: 100.5 }, { ...content, endMs: 30 * 60000 + 1 }]) {
      expect(readAudioSelection({ ...item, content: invalid }, projectId, itemId)).toBeNull();
    }
  });

  it("projects only music selections, refusing other roles and invalid records", () => {
    expect(readMusicSelection({ ...item, content: { ...content, role: "music" } }, projectId, itemId)).toEqual(selection);
    expect(readMusicSelection(item, projectId, itemId)).toBeNull();
    expect(readMusicSelection({ ...item, content: { ...content, role: "speech" } }, projectId, itemId)).toBeNull();
    expect(readMusicSelection({ ...item, content: { ...content, role: "music", endMs: 0 } }, projectId, itemId)).toBeNull();
    expect(() => readMusicSelection({ ...item, projectId: sourceId }, projectId, itemId)).toThrow();
    expect(() => readMusicSelection({ ...item, id: sourceId }, projectId, itemId)).toThrow();
  });

  it("reads the full manifest and deliberately accepts the partial music projection", () => {
    expect(readAudioAsset(manifest, selection)).toEqual(candidate);
    expect(readAudioAsset(partial, selection)).toEqual({ status: "unavailable" });
    expect(readAudioAsset(partial, selection, false)).toEqual(candidate);
    expect(readMusicAsset(partial, selection)).toEqual(candidate);
    const local = { ...manifest, playbackDurationMs: 500, origin: { kind: "file", originalSha256: sha256 } };
    expect(readAudioAsset(local, selection)).toEqual({ status: "relink_required" });
    expect(readMusicAsset({ ...local, origin: { kind: "file" } }, selection)).toEqual({ status: "relink_required" });
    expect(readAudioAsset({ ...local, origin: { kind: "file" } }, selection)).toEqual({ status: "unavailable" });
  });

  it("accepts an uploaded file only when the kept bytes are the whole original", () => {
    const uploaded = { ...manifest, origin: { kind: "file", originalSha256: sha256 } };
    expect(readAudioAsset(uploaded, selection)).toEqual(candidate);
    expect(readMusicAsset(uploaded, selection)).toEqual(candidate);
    for (const preview of [{ ...uploaded, origin: { kind: "file", originalSha256: "b".repeat(64) } },
      { ...uploaded, playbackDurationMs: 999 }]) {
      // Even a selection inside the preview stays refused: it is low quality.
      expect(readAudioAsset(preview, selection)).toEqual({ status: "relink_required" });
      expect(readMusicAsset(preview, selection)).toEqual({ status: "relink_required" });
    }
    expect(readAudioAsset(uploaded, { ...selection, endMs: 1001 })).toEqual({ status: "unavailable" });
  });

  it("refuses malformed assets and selections outside their duration in either projection", () => {
    for (const invalid of [{ ...manifest, origin: undefined }, { ...manifest, origin: { kind: "other" } },
      { ...manifest, durationMs: 399, playbackDurationMs: 399 }, { ...manifest, playbackDurationMs: 999 },
      { ...manifest, mimeType: "video/mp4" }, { ...manifest, playbackSha256: "bad" }]) {
      expect(readAudioAsset(invalid, selection)).toEqual({ status: "unavailable" });
      expect(readMusicAsset(invalid, selection)).toEqual({ status: "unavailable" });
    }
    for (const peaks of [[0.5], [...manifest.peaks.slice(1), NaN], [...manifest.peaks.slice(1), 1.1]]) {
      expect(readAudioAsset({ ...manifest, peaks }, selection)).toEqual({ status: "unavailable" });
    }
  });
});
