import { describe, expect, it } from "vitest";
import type { YouTubePresentationV2 } from "../src/generated/contracts-v2.js";
import { youTubeCameraPresets } from "../src/youtube-camera-presets.js";
import { validCameraCrop } from "../src/youtube-presentation-evaluator.js";

const revisionId = "00000000-0000-4000-8000-000000000901", older = "00000000-0000-4000-8000-000000000800";
const state = (height: number, comment?: Partial<NonNullable<YouTubePresentationV2["topComment"]>>): YouTubePresentationV2 => ({
  enabled: true, frames: [], groups: [],
  capture: { captureId: "00000000-0000-4000-8000-000000000900", revisionId, rasterDigest: "sha256:" + "a".repeat(64) },
  template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: "sha256:" + "b".repeat(64) },
  player: { measured: { revisionId, x: 0, y: 112, width: 1280, height } },
  ...(comment && { topComment: { revisionId, x: 32, y: 1510, width: 1216, height: 270, ...comment } }),
});
const crops = (value: YouTubePresentationV2) => Object.fromEntries(youTubeCameraPresets(value).map(({ key, crop }) => [key, crop]));
const near = (crop: { x: number; y: number; width: number } | null | undefined, x: number, y: number, width: number) => {
  expect(crop?.x).toBeCloseTo(x, 2); expect(crop?.y).toBeCloseTo(y, 2); expect(crop?.width).toBeCloseTo(width, 2);
};

// Page measurements of the two captures in the approved design (#2004).
describe("the Producer's four framings", () => {
  it("frames a 16:9 page: only Whole player and Top comment reach past it", () => {
    const { whole_player, video, details, top_comment } = crops(state(720, { textRight: 460 }));
    near(whole_player, -579.05, 0, 2438.1);
    near(video, 0, 112, 1280);
    near(details, 0, 650, 1280);
    near(top_comment, -102.86, 1414.86, 731.43);
  });

  it("frames a 4:3 page: the whole taller video, with white at its sides", () => {
    const { whole_player, video, details, top_comment } = crops(state(960, { y: 1750, height: 324, textRight: 968 }));
    near(whole_player, -579.05, 0, 2438.1);
    near(video, -213.33, 112, 1706.67);
    near(details, 0, 890, 1280);
    near(top_comment, -102.86, 1654.86, 1118.86);
  });

  it("uses the comment column when the widest line was not measured, and its height when that is larger", () => {
    near(crops(state(720, {})).top_comment, -102.86, 1414.86, 1248 + 48 + 102.86);
    near(crops(state(720, { height: 700, textRight: 460 })).top_comment, -102.86, 1414.86, (95.143 + 700 + 46) * 16 / 9);
  });

  it("offers no Top comment, with a reason, when none was measured on this capture", () => {
    for (const value of [state(720), state(720, { revisionId: older })]) {
      const presets = youTubeCameraPresets(value);
      expect(presets.map(({ name }) => name)).toEqual(["Whole player", "Video", "Details", "Top comment"]);
      expect(presets[3]).toEqual({ key: "top_comment", name: "Top comment", crop: null,
        reason: "Top comment isn’t available. No comment was measured on this page." });
    }
  });

  it("never offers a framing that cannot be saved, whatever the player's shape", () => {
    for (const player of [{ x: 0, y: 0, width: 1280, height: 2880 }, { x: 1200, y: 2800, width: 40, height: 40 }, { x: 0, y: 0, width: 1, height: 1 }]) {
      const value = state(720, { y: 2000, height: 880 });
      value.player = { measured: { revisionId, ...player } };
      for (const { key, crop } of youTubeCameraPresets(value)) expect(validCameraCrop(crop!), key).toBe(true);
    }
  });
});
