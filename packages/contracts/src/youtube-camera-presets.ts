import type { YouTubePresentationCropV2, YouTubePresentationFrameV2, YouTubePresentationV2 } from "./generated/contracts-v2.js";
import { resolveYouTubePlayer } from "./youtube-page-composite.js";
import { MAX_CAMERA_WIDTH, MIN_CAMERA_WIDTH, PAGE_WIDTH } from "./youtube-presentation-evaluator.js";

export type YouTubeCameraPresetKey = NonNullable<YouTubePresentationFrameV2["preset"]>;
export type YouTubeCameraPreset = { key: YouTubeCameraPresetKey; name: string } & (
  { crop: YouTubePresentationCropV2; reason?: undefined } | { crop: null; reason: string });

/**
 * #2004: the Producer's own Resolve framings, in page units, for this capture.
 * They can reach past the page: a whole 4:3 player, or white around a 16:9 one.
 */
export function youTubeCameraPresets(state: YouTubePresentationV2): YouTubeCameraPreset[] {
  const player = resolveYouTubePlayer(state);
  const crop = (x: number, y: number, width: number): YouTubePresentationCropV2 => ({ x, y, width });
  const whole = PAGE_WIDTH * 1920 / 1008;
  const video = Math.min(MAX_CAMERA_WIDTH, Math.max(MIN_CAMERA_WIDTH, player.width, player.height * 16 / 9));
  const presets: YouTubeCameraPreset[] = [
    { key: "whole_player", name: "Whole player", crop: crop((PAGE_WIDTH - whole) / 2, 0, whole) },
    { key: "video", name: "Video", crop: crop(player.x + (player.width - video) / 2,
      player.y + (player.height - video * 9 / 16) / 2, video) },
    { key: "details", name: "Details", crop: crop(0, player.y + player.height - 182, PAGE_WIDTH) },
  ];
  const comment = state.topComment?.revisionId === state.capture.revisionId ? state.topComment : undefined;
  if (!comment) return [...presets, { key: "top_comment", name: "Top comment", crop: null, reason: "Top comment isn’t available. No comment was measured on this page." }];
  const left = comment.x - 134.857;
  // Older captures only have the comment column.
  const right = comment.textRight ?? comment.x + comment.width;
  return [...presets, { key: "top_comment", name: "Top comment", crop: crop(left, comment.y - 95.143,
    Math.min(MAX_CAMERA_WIDTH, Math.max(PAGE_WIDTH / 1.75, right + 48 - left, (95.143 + comment.height + 46) * 16 / 9))) }];
}
