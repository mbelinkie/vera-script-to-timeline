import { describe, expect, it } from "vitest";
import { researchId } from "./issue-367-fixture.js";
import {
  readStillItem, readStillChoice, readKeptStillProvenance, readKeptOriginalAsset,
  readKeptStillManifest, UnsupportedKeptStillError,
} from "../src/research-still-records.js";

const projectId = researchId(710002);
const itemId = researchId(710001);
const sourceId = researchId(710003);
const logger = researchId(710004);
const item = { id: itemId, projectId, sourceId, version: 4, kind: "still",
  content: { title: " Synthetic still ", credit: " Credit ", licence: " CC BY ", usageNote: "Use in context" },
  createdAt: "2026-01-02T03:04:05Z", createdBy: logger, topics: ["History"], privateField: "not public" };
const snapshot = { researchProjectId: projectId, itemId, sourceId, itemVersion: 4,
  title: "Synthetic still", credit: "Credit", licence: "CC BY", usageNote: "Use in context" };
const sha256 = "a".repeat(64);
const original = { versionId: "original-v4", sha256, byteCount: 1234, mimeType: "image/jpeg", width: 1920, height: 1080 };
const thumbnail = { ...original, versionId: "thumb-v4", width: 320, height: 180 };
const provenance = { kind: "still_crop", inputSha256: sha256, sourceUrl: "https://example.com/original.jpg",
  resolvedUrl: "https://cdn.example.com/original.jpg", pageUrl: "https://example.com/page", altText: "Synthetic still",
  parentItemId: researchId(710005), crop: { x: 0.1, y: 0.2, width: 0.7, height: 0.6 } };
const manifest = { assets: { original, thumbnail }, provenance };

describe("Research still record readers", () => {
  it("reads a frozen item, normalizes IDs and trims display metadata", () => {
    expect(readStillItem({ ...item, id: itemId.toUpperCase(), projectId: projectId.toUpperCase(),
      sourceId: sourceId.toUpperCase() }, projectId, itemId)).toEqual(snapshot);
    expect(readStillItem({ ...item, content: {} }, projectId)).toEqual({
      researchProjectId: projectId, itemId, sourceId, itemVersion: 4, title: "Saved still",
    });
  });

  it("refuses foreign, different, malformed or incomplete still items", () => {
    for (const invalid of [{ ...item, projectId: sourceId }, { ...item, id: sourceId },
      { ...item, sourceId: undefined }, { ...item, version: 0 }, { ...item, kind: "quote" },
      { ...item, content: undefined }, { ...item, content: { title: 42 } }]) {
      expect(() => readStillItem(invalid, projectId, itemId)).toThrow();
    }
  });

  it("projects the list choice with only catalog and public still fields", () => {
    expect(readStillChoice(item, projectId)).toEqual({
      researchProjectId: projectId, itemId, itemVersion: 4, title: snapshot.title,
      credit: snapshot.credit, licence: snapshot.licence, usageNote: snapshot.usageNote, topics: ["History"], logger, createdAt: item.createdAt,
    });
    expect(readStillChoice({ ...item, topics: undefined }, projectId).topics).toEqual([]);
    for (const invalid of [{ ...item, projectId: sourceId }, { ...item, id: "not-an-id" },
      { ...item, createdAt: "not-a-date" }, { ...item, createdBy: "not-an-id" },
      { ...item, topics: [""] }, { ...item, content: undefined }]) {
      expect(() => readStillChoice(invalid, projectId)).toThrow();
    }
  });

  it("reads provenance without retaining private data and refuses malformed URLs, hashes or crops", () => {
    expect(readKeptStillProvenance({ ...provenance, privateField: "ignored" })).toEqual(provenance);
    for (const invalid of [{ ...provenance, inputSha256: undefined }, { ...provenance, kind: "video" },
      { ...provenance, sourceUrl: "file:///private.jpg" }, { ...provenance, pageUrl: "https://user:pass@example.com" },
      { ...provenance, crop: { ...provenance.crop, width: 1 } },
      { ...provenance, crop: { ...provenance.crop, x: NaN } }]) {
      expect(() => readKeptStillProvenance(invalid)).toThrow();
    }
  });

  it("reads supported assets and distinguishes unsupported still dimensions from invalid manifests", () => {
    expect(readKeptOriginalAsset({ ...original, privateField: "ignored" })).toEqual(original);
    expect(readKeptOriginalAsset({ ...original, width: 4096, height: 4096 })).toMatchObject({ width: 4096, height: 4096 });
    expect(() => readKeptOriginalAsset({ ...original, width: 8193, height: 1 })).toThrow(UnsupportedKeptStillError);
    expect(() => readKeptOriginalAsset({ ...original, width: 4097, height: 4096 })).toThrow(UnsupportedKeptStillError);
    for (const invalid of [{ ...original, versionId: undefined }, { ...original, sha256: "bad" },
      { ...original, byteCount: 20 * 1024 * 1024 + 1 }, { ...original, width: 0 },
      { ...original, mimeType: "image/gif" }]) {
      expect(() => readKeptOriginalAsset(invalid)).toThrow("invalid kept still asset");
    }
  });

  it("reads the complete manifest and refuses absent or unsupported assets and bad thumbnails", () => {
    expect(readKeptStillManifest(manifest)).toEqual({ original, thumbnail, provenance });
    expect(() => readKeptStillManifest({ ...manifest, assets: { thumbnail } })).toThrow();
    expect(() => readKeptStillManifest({ ...manifest, assets: { original: { ...original, width: 8193, height: 1 }, thumbnail } })).toThrow(UnsupportedKeptStillError);
    expect(() => readKeptStillManifest({ ...manifest, assets: { original, thumbnail: { ...thumbnail, width: 321 } } })).toThrow();
    expect(() => readKeptStillManifest({ ...manifest, provenance: undefined })).toThrow();
  });
});
