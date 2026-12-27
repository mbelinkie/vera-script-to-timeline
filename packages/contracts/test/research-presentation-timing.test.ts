import { describe, expect, it } from "vitest";
import type { ResearchWordEvidence } from "../src/research-clip-client.js";
import { elapsedToSource, presentationTimeBase, sourceToElapsed } from "../src/research-presentation-timing.js";

const t = (numerator: number, denominator = 1) => ({ numerator, denominator });
const interval = (start: ReturnType<typeof t>, end: ReturnType<typeof t>) => ({ start, end });
const evidence: ResearchWordEvidence = {
  transcriptVersionId: "version-a", trackId: "track-a", trackVersion: 3,
  firstFrame: t(1), frameDuration: t(1001, 24000), frameCount: 96,
  words: [
    { tokenId: "a", segmentId: "cue-a", text: "yes", startMs: 1041, endMs: 1084 },
    { tokenId: "b", segmentId: "cue-b", text: "yes", startMs: 1510, endMs: 1530 },
    { tokenId: "c", segmentId: "cue-b", text: "next", startMs: 1530, endMs: 1566 },
  ],
};
const range = { startFrame: 12, durationFrames: 12 };
describe("Research presentation exact time base", () => {
  it("preserves same-frame and repeated words, and uses the next onset or footage end for holds", () => {
    const base = presentationTimeBase(evidence, t(-1, 2), range);
    expect(base.alignmentRange).toEqual(interval(t(3001, 2000), t(2001, 1000)));
    expect(base.playerRange).toEqual(interval(t(2001, 2000), t(1501, 1000)));
    expect(base.duration).toEqual(t(1001, 2000));
    expect(base.holds.map(w => w.ref)).toEqual(["a", "b", "c"].map(tokenId =>
      ({ transcriptVersionId: "version-a", trackId: "track-a", trackVersion: 3, tokenId })));
    expect(base.holds[0]).toMatchObject({ acousticOnsetMs: 1041, acousticEndMs: 1084,
      playerOnset: t(541, 1000), loggedHold: interval(t(541, 1000), t(101, 100)),
      visibleElapsed: interval(t(0), t(19, 2000)) });
    expect(base.holds[1]).toMatchObject({ playerOnset: t(101, 100),
      visibleElapsed: interval(t(19, 2000), t(59, 2000)) });
    expect(base.holds[2]).toMatchObject({ playerOnset: t(103, 100),
      loggedHold: interval(t(103, 100), t(563, 125)),
      visibleElapsed: interval(t(59, 2000), base.duration) });
    const shifted = presentationTimeBase(evidence, t(2, 3), range);
    expect(shifted.holds.map(w => w.visibleElapsed)).toEqual(base.holds.map(w => w.visibleElapsed));
    expect(shifted.playerRange).not.toEqual(base.playerRange);
  });
  it("round trips alignment and player coordinates including closed endpoints", () => {
    const base = presentationTimeBase(evidence, t(-1, 2), range);
    for (const [sourceRange, onset] of [
      [base.playerRange, t(101, 100)], [base.alignmentRange, t(151, 100)],
    ] as const) {
      expect(sourceToElapsed(sourceRange.start, sourceRange)).toEqual(t(0));
      expect(sourceToElapsed(sourceRange.end, sourceRange)).toEqual(base.duration);
      expect(elapsedToSource(base.duration, sourceRange)).toEqual(sourceRange.end);
      expect(sourceToElapsed(onset, sourceRange)).toEqual(t(19, 2000));
      expect(elapsedToSource(t(19, 2000), sourceRange)).toEqual(onset);
      expect(sourceToElapsed(t(0), sourceRange)).toBeNull();
      expect(elapsedToSource(t(1), sourceRange)).toBeNull();
      expect(elapsedToSource(t(-1), sourceRange)).toBeNull();
    }
  });
  it("keeps initial silence and preserves logged anchors outside the selected range", () => {
    const base = presentationTimeBase({ ...evidence, words: evidence.words.slice(1) }, t(0),
      { startFrame: 0, durationFrames: 4 });
    expect(base.holds.map(w => w.visibleElapsed)).toEqual([null, null]);
    const full = presentationTimeBase(evidence, t(0), { startFrame: 0, durationFrames: 96 });
    expect(full.holds[0]!.visibleElapsed?.start).toEqual(t(41, 1000));
    expect(full.holds.at(-1)!.visibleElapsed?.end).toEqual(full.duration);
    const crossing = presentationTimeBase({ ...evidence, words: [
      { ...evidence.words[0]!, startMs: 950, endMs: 1040 }, ...evidence.words.slice(1),
    ] }, t(0), { startFrame: 0, durationFrames: 2 });
    expect(crossing.holds[0]).toMatchObject({ acousticOnsetMs: 950, playerOnset: t(19, 20),
      visibleElapsed: interval(t(0), t(1001, 12000)) });
  });
  it("rejects invalid range, offset, clock and incomplete or unordered evidence", () => {
    for (const invalid of [
      { startFrame: -1, durationFrames: 1 }, { startFrame: 0, durationFrames: 0 },
      { startFrame: 95, durationFrames: 2 }, { startFrame: 0.5, durationFrames: 2 },
    ]) expect(() => presentationTimeBase(evidence, t(0), invalid)).toThrow(RangeError);
    for (const offset of [t(-2), t(1, 0), t(0.5)]) {
      expect(() => presentationTimeBase(evidence, offset, range)).toThrow(RangeError);
    }
    for (const invalid of [
      { ...evidence, frameDuration: t(0) }, { ...evidence, trackVersion: 0 },
      { ...evidence, words: [] }, { ...evidence, words: [...evidence.words].reverse() },
      { ...evidence, words: [evidence.words[0]!, { ...evidence.words[1]!, tokenId: evidence.words[0]!.tokenId }] },
      { ...evidence, words: [{ ...evidence.words[0]!, tokenId: "" }] },
      { ...evidence, words: [{ ...evidence.words[0]!, startMs: 0, endMs: 1000 }] },
    ]) expect(() => presentationTimeBase(invalid, t(0), range)).toThrow(RangeError);
    expect(sourceToElapsed(t(1), interval(t(2), t(1)))).toBeNull();
    expect(() => elapsedToSource(t(1, 0), interval(t(1), t(2)))).toThrow(RangeError);
  });
});
