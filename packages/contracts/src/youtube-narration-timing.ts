/** Narration-clock cues use absolute program frames, never Research source trim.
 * The existing evaluator receives the same clock expressed in seconds. */
import type { FrameRangeV2, NarrationBlockV2, RationalRate, WordInpointAnchor, YouTubePresentationV2 } from "./generated/contracts-v2.js";
import { youtubeNarrationCueProblemsV2, youtubePresentationStaticProblemsV2, type YouTubePresentationReviewV2 } from "./authoring-v2-youtube-presentation.js";
import { evaluateYouTubePresentation, type EvaluationInput } from "./youtube-presentation-evaluator.js";

export type YouTubeNarrationWordTiming = FrameRangeV2 & {
  tokenId: string; text: string; timing: "estimated" | "measured";
};
export type YouTubeNarrationPlan = {
  status: "review"; issues: YouTubePresentationReviewV2[];
} | {
  status: "ready";
  timing: "estimated" | "measured";
  picture: FrameRangeV2;
  visible: FrameRangeV2[];
  words: (YouTubeNarrationWordTiming & { anchor: WordInpointAnchor })[];
  frames: (FrameRangeV2 & { id: string })[];
  groups: { id: string; onFrame: number; offFrame?: number }[];
  input: EvaluationInput;
};

export interface YouTubeNarrationTimingInput {
  state: YouTubePresentationV2;
  row: NarrationBlockV2;
  coverage: readonly WordInpointAnchor[];
  words: readonly YouTubeNarrationWordTiming[];
  picture: FrameRangeV2;
  /** Primary picture intervals after structural cutaways, not source ranges. */
  visible: readonly FrameRangeV2[];
  frameRate: RationalRate;
  timing: "estimated" | "measured";
  requireMeasured?: boolean;
}

/** Subtract child picture ranges without changing the parent's clock on return. */
export function youtubeVisibleRanges(picture: FrameRangeV2, interruptions: readonly FrameRangeV2[]): FrameRangeV2[] {
  let ranges = [{ startFrame: picture.startFrame, endFrame: picture.endFrame }];
  for (const cut of interruptions) {
    ranges = ranges.flatMap(range => cut.endFrame <= range.startFrame || cut.startFrame >= range.endFrame ? [range] : [
      { startFrame: range.startFrame, endFrame: Math.min(range.endFrame, cut.startFrame) },
      { startFrame: Math.max(range.startFrame, cut.endFrame), endFrame: range.endFrame },
    ].filter(item => item.endFrame > item.startFrame));
  }
  return ranges;
}

export function planYouTubeNarrationTiming(options: YouTubeNarrationTimingInput): YouTubeNarrationPlan {
  const { state, row, coverage, picture, visible, frameRate } = options;
  const cues = state.narration ?? { frames: [], groups: [] };
  const issues = youtubeNarrationCueProblemsV2(cues, row, coverage);
  const invalid = (edge: string): YouTubeNarrationPlan => ({ status: "review", issues: [{ id: "presentation", edge, reason: "invalid_timing" }] });
  if (issues.length) return { status: "review", issues };
  const validRange = (range: FrameRangeV2) => Number.isSafeInteger(range.startFrame) && Number.isSafeInteger(range.endFrame) &&
    range.startFrame >= 0 && range.endFrame > range.startFrame;
  if (!validRange(picture) || !visible.length || visible.some((range, index) => !validRange(range) ||
      range.startFrame < picture.startFrame || range.endFrame > picture.endFrame ||
      (index > 0 && visible[index - 1]!.endFrame > range.startFrame)) ||
      ![frameRate.numerator, frameRate.denominator].every(value => Number.isSafeInteger(value) && value > 0) ||
      state.frames.length || state.groups.length || youtubePresentationStaticProblemsV2(state).length) return invalid("basis");
  const words: Extract<YouTubeNarrationPlan, { status: "ready" }>["words"] = [];
  for (const anchor of coverage) {
    const matches = options.words.filter(word => word.tokenId === anchor.tokenId && word.text === anchor.quotedWord);
    const word = matches.length === 1 ? matches[0] : undefined;
    const interval = word && visible.find(range => word.startFrame >= range.startFrame && word.startFrame < range.endFrame);
    if (!word || !interval || !validRange(word) || (words.length && words.at(-1)!.endFrame > word.startFrame)) return invalid("words");
    words.push({ ...word, endFrame: Math.min(word.endFrame, interval.endFrame), anchor: { ...anchor } });
  }
  if (!words.length) return invalid("words");
  const timing = options.timing === "measured" && words.every(word => word.timing === "measured") ? "measured" : "estimated";
  if (options.requireMeasured && timing !== "measured") return invalid("measured");
  const byToken = new Map(words.map(word => [word.tokenId, word]));
  const frames = cues.frames.map(frame => ({ id: frame.id, startFrame: byToken.get(frame.first.tokenId)!.startFrame,
    endFrame: byToken.get(frame.last.tokenId)!.endFrame }));
  const groups = cues.groups.map(group => ({ id: group.id, onFrame: byToken.get(group.on.tokenId)!.startFrame,
    ...(group.off ? { offFrame: byToken.get(group.off.tokenId)!.startFrame } : {}) }));
  const seconds = (frame: number) => frame * frameRate.denominator / frameRate.numerator;
  const input: EvaluationInput = {
    use: { startSeconds: seconds(picture.startFrame), endSeconds: seconds(picture.endFrame) },
    frames: cues.frames.map((frame, index) => ({ id: frame.id, crop: { ...frame.crop }, outgoing: frame.outgoing,
      hold: { startSeconds: seconds(frames[index]!.startFrame), endSeconds: seconds(frames[index]!.endFrame) } })),
    groups: cues.groups.map((group, index) => ({ id: group.id, onSeconds: seconds(groups[index]!.onFrame),
      ...(groups[index]!.offFrame !== undefined ? { offSeconds: seconds(groups[index]!.offFrame!) } : {}),
      boxes: group.boxes.map(box => ({ ...box })), fadeInSeconds: group.fadeInSeconds, fadeOutSeconds: group.fadeOutSeconds })),
  };
  try {
    evaluateYouTubePresentation(input, input.use.startSeconds);
  } catch (error) {
    if (!(error instanceof RangeError || error instanceof TypeError)) throw error;
    return invalid("evaluation");
  }
  return { status: "ready", timing, picture: { ...picture }, visible: visible.map(range => ({ ...range })), words, frames, groups, input };
}
