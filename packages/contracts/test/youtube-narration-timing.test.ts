import { describe, expect, it } from "vitest";
import { planYouTubeNarrationTiming, youtubeVisibleRanges, type YouTubeNarrationTimingInput } from "../src/youtube-narration-timing.js";
import { evaluateYouTubePresentation } from "../src/youtube-presentation-evaluator.js";
import { freshIds, narration, wordAnchor } from "./support/generate-v2.js";

function fixture(): YouTubeNarrationTimingInput {
  const id = freshIds(7100);
  const row = narration(id, "same middle same last", "a0");
  const coverage = row.tokens.map((_, i) => wordAnchor(row, i));
  const picture = { startFrame: 100, endFrame: 150 };
  const words = row.tokens.map((token, i) => ({ tokenId: token.id, text: token.value,
    startFrame: 100 + i * 12, endFrame: i === 3 ? 150 : 112 + i * 12, timing: "measured" as const }));
  return { row, coverage, picture, visible: [picture], words, timing: "measured", frameRate: { numerator: 24000, denominator: 1001 },
    state: { enabled: true, capture: { captureId: id(), revisionId: id(), rasterDigest: "sha256:" + "a".repeat(64) },
      template: { projectRevisionId: "revision_" + "b".repeat(24), packageDigest: "sha256:" + "c".repeat(64) },
      frames: [], groups: [], narration: { frames: [
        { id: id(), first: coverage[0]!, last: coverage[0]!, crop: { x: 0, y: 0, width: 1280 }, outgoing: "cut" },
        { id: id(), first: coverage[2]!, last: coverage[3]!, crop: { x: 10, y: 100, width: 640 }, outgoing: "ease" },
      ], groups: [{ id: id(), on: coverage[1]!, off: coverage[3]!, fadeInSeconds: 0.3, fadeOutSeconds: 0.3,
        boxes: [{ id: id(), x: 10, y: 10, width: 50, height: 50 }] }] } } };
}

describe("absolute narration clock", () => {
  it("preserves exact frame boundaries, repeated identities and fractional-rate evaluator samples", () => {
    const input = fixture();
    const result = planYouTubeNarrationTiming(input);
    if (result.status !== "ready") throw new Error(JSON.stringify(result));
    expect(result.timing).toBe("measured");
    expect(result.frames.map(({ startFrame, endFrame }) => [startFrame, endFrame])).toEqual([[100, 112], [124, 150]]);
    expect(result.groups[0]).toMatchObject({ onFrame: 112, offFrame: 136 });
    const sample = (frame: number) => evaluateYouTubePresentation(result.input, frame * 1001 / 24000);
    expect(sample(123).crop.width).toBe(1280);
    expect(sample(124).crop.width).toBe(640);
    expect(sample(112).groups[0]!.opacity).toBe(0);
    expect(sample(113).groups[0]!.opacity).toBeGreaterThan(0);
    expect(sample(136).groups[0]!.opacity).toBe(1);
    expect(sample(137).groups[0]!.opacity).toBeLessThan(1);
  });

  it("allows estimates for preview but never measured Build, and refuses missing or rewritten identities", () => {
    const input = fixture();
    input.words = input.words.map(word => ({ ...word, timing: "estimated" }));
    expect(planYouTubeNarrationTiming(input)).toMatchObject({ status: "ready", timing: "estimated" });
    expect(planYouTubeNarrationTiming({ ...input, requireMeasured: true })).toMatchObject({ status: "review" });
    expect(planYouTubeNarrationTiming({ ...input, words: input.words.slice(1) })).toMatchObject({ status: "review" });
    input.state.narration!.frames[0]!.first = { ...input.state.narration!.frames[0]!.first, quotedWord: "rewritten" };
    expect(planYouTubeNarrationTiming(input)).toMatchObject({ status: "review", issues: [{ reason: "rewritten" }] });
  });

  it("keeps the absolute clock through a cutaway, clips the last visible hold and reviews lost coverage", () => {
    const input = fixture();
    input.state.narration!.groups = [];
    input.coverage = input.coverage.filter((_, i) => i !== 1);
    input.visible = youtubeVisibleRanges(input.picture, [{ startFrame: 110, endFrame: 124 }]);
    expect(planYouTubeNarrationTiming(input)).toMatchObject({ status: "ready", frames: [
      { startFrame: 100, endFrame: 110 }, { startFrame: 124, endFrame: 150 },
    ] });
    expect(planYouTubeNarrationTiming({ ...input, coverage: input.coverage.slice(1) })).toMatchObject({ status: "review" });
  });
});
