import { describe, expect, it } from "vitest";

import type { MusicEventV2 } from "../src/generated/contracts-v2.js";
import { applyRowAudioDucking } from "../src/row-audio-ducking.js";

const rate = { numerator: 24, denominator: 1 };
const narration = (startFrame: number, endFrame: number) => ({
  kind: "narration" as const, trackRole: "narration" as const, recordRange: { startFrame, endFrame },
});
const point = (frameOffset: number, gainMilliDb: number) => ({ frameOffset, gainMilliDb });

function cue(role: "music" | "ambience" | "dialogue", gainDb: number, startFrame = 0, endFrame = 120) {
  const music: MusicEventV2 = {
    spanId: "span", startRowId: "start", endRowId: "end", audioHash: "hash",
    gainDb, fadeInFrames: 0, fadeOutFrames: 0, requestedEndFrame: endFrame,
  };
  return {
    kind: role === "music" ? "music" as const : "row_audio" as const,
    trackRole: role, recordRange: { startFrame, endFrame }, music,
  };
}

describe("offline row audio ducking", () => {
  it.each([
    ["music", -12, -18_000],
    ["ambience", -18, -24_000],
  ] as const)("drops and returns %s over 12 frames", (role, base, ducked) => {
    const bed = cue(role, base);
    applyRowAudioDucking([bed, narration(24, 72)], rate);
    expect(bed.music.levelPoints).toEqual([
      point(12, base * 1_000), point(24, ducked), point(72, ducked), point(84, base * 1_000),
    ]);
  });

  it("holds the ducked level across a gap of 23 frames and returns across a gap of 24", () => {
    const bed = cue("music", -12, 0, 168);
    applyRowAudioDucking([bed, narration(24, 48), narration(71, 95), narration(119, 143)], rate);
    expect(bed.music.levelPoints).toEqual([
      point(12, -12_000), point(24, -18_000), point(95, -18_000), point(107, -12_000),
      point(119, -18_000), point(143, -18_000), point(155, -12_000),
    ]);
  });

  it("starts ducked under narration and clips the return at the cue end", () => {
    const bed = cue("music", -12, 30, 78);
    applyRowAudioDucking([bed, narration(24, 72)], rate);
    expect(bed.music.levelPoints).toEqual([point(0, -18_000), point(42, -18_000), point(48, -15_000)]);
  });

  it("continues ducking for speech that extends past narration", () => {
    const bed = cue("music", -12);
    const speech = cue("dialogue", -6, 48, 96);
    const originalSpeech = structuredClone(speech);
    applyRowAudioDucking([speech, bed, narration(24, 72)], rate);
    expect(bed.music.levelPoints).toEqual([
      point(12, -12_000), point(24, -18_000), point(96, -18_000), point(108, -12_000),
    ]);
    expect(speech).toEqual(originalSpeech);
  });

  it("leaves a quieter Low cue and a cue clear of both ramps at their base gains", () => {
    const low = cue("music", -27);
    const clear = cue("ambience", -18, 84, 120);
    applyRowAudioDucking([low, clear, narration(24, 72)], rate);
    expect(low.music).toMatchObject({ gainDb: -27 });
    expect(low.music).not.toHaveProperty("levelPoints");
    expect(clear.music).not.toHaveProperty("levelPoints");
  });
});
