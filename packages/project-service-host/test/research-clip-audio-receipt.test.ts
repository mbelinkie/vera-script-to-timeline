import { describe, expect, it, vi } from "vitest";
import { researchClipAudioFixture, researchId } from "../../contracts/test/issue-367-fixture.js";
import { clipAudioReceiptCodec } from "../src/research-clip-audio-receipt.js";

const key = Buffer.alloc(32, 1);
const origin = "http://127.0.0.1:42117";
const hash = "sha256:" + "a".repeat(64);
const source = researchClipAudioFixture(920500).span.source;
const payload = { identity: "b".repeat(64), selection: "c".repeat(64), source, durationSamples: 192000 };
const selectionSource = {
  mediaReferenceId: researchId(1), artifactId: researchId(2), artifactVersion: 1, contentHash: hash,
  researchSelection: { researchProjectId: researchId(3), sourceId: researchId(4), sourceVersion: 2,
    itemId: researchId(5), itemVersion: 3, title: "Synthetic speech", startMs: 0, endMs: 4000, playbackHash: hash },
};

describe("prepared Research audio receipts", () => {
  it("rejects altered encoded payloads and signatures", () => {
    const codec = clipAudioReceiptCodec(key, origin);
    const receipt = codec.seal(payload);
    const [encoded, signature] = receipt.split(".") as [string, string];
    const alter = (value: string) => (value[0] === "a" ? "b" : "a") + value.slice(1);
    expect(codec.open(alter(encoded) + "." + signature)).toBeNull();
    expect(codec.open(encoded + "." + alter(signature))).toBeNull();
    expect(codec.open(receipt)).toEqual(payload);
  });

  it.each(["clip", "stash"] as const)("round-trips %s and refuses a different key, origin or purpose", (purpose) => {
    const codec = clipAudioReceiptCodec(key, origin, purpose);
    const receipt = codec.seal(payload);
    expect(codec.open(receipt)).toEqual(payload);
    expect(clipAudioReceiptCodec(Buffer.alloc(32, 2), origin, purpose).open(receipt)).toBeNull();
    expect(clipAudioReceiptCodec(key, origin + "/other", purpose).open(receipt)).toBeNull();
    expect(clipAudioReceiptCodec(key, origin, purpose === "clip" ? "stash" : "clip").open(receipt)).toBeNull();
  });

  it("allows saved selections only for stash preparation", () => {
    const selection = { ...payload, source: selectionSource };
    const stash = clipAudioReceiptCodec(key, origin, "stash");
    const clip = clipAudioReceiptCodec(key, origin);
    expect(stash.open(stash.seal(selection))).toEqual(selection);
    expect(clip.open(clip.seal(selection))).toBeNull();
  });

  it("#2444 allows only saved selections for a Library file, and never another purpose's receipt", () => {
    const selection = { ...payload, source: selectionSource };
    const file = clipAudioReceiptCodec(key, origin, "file");
    expect(file.open(file.seal(selection))).toEqual(selection);
    expect(file.open(file.seal(payload))).toBeNull();
    const stash = clipAudioReceiptCodec(key, origin, "stash");
    expect(file.open(stash.seal(selection))).toBeNull();
    expect(stash.open(file.seal(selection))).toBeNull();
  });

  it("rejects malformed, oversized, expired and invalid signed receipts", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(0);
      const codec = clipAudioReceiptCodec(key, origin);
      for (const value of [null, {}, "", "invalid", "a".repeat(65537)]) expect(codec.open(value)).toBeNull();
      expect(() => codec.seal({ ...payload, identity: "a".repeat(65536) })).toThrow("too large");
      for (const invalid of [{ ...payload, identity: "wrong" }, { ...payload, selection: "wrong" },
        { ...payload, durationSamples: 0 }, { ...payload, durationSamples: 1.5 },
        { ...payload, source: { mediaReferenceId: source.mediaReferenceId, artifactId: source.artifactId, artifactVersion: source.artifactVersion, contentHash: source.contentHash } }]) {
        expect(codec.open(codec.seal(invalid))).toBeNull();
      }
      const receipt = codec.seal(payload);
      vi.setSystemTime(599999);
      expect(codec.open(receipt)).toEqual(payload);
      vi.setSystemTime(600000);
      expect(codec.open(receipt)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
