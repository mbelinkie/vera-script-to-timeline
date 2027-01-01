/** Resolve a saved article onto an actual compiled shot, never the editor's
 * estimated word clock. A renderer must still verify the capture bytes. */
import type {
  ArticlePresentationV2, FrameRangeV2, NarratedVisualPayloadV2, NarrationBlockV2,
  RationalRate, StandaloneVisualPayloadV2, WordInpointAnchor,
} from "./generated/contracts-v2.js";
import { ARTICLE_WORDS_CHANGED, articleAnchorProblem, articleOnCurrentWords, articlePin, articlePresentationProblem } from "./article-presentation.js";
import { articlePage } from "./article-presentation-framing.js";
import { resolveHighlightAppearance } from "./highlight-appearance.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { evaluateYouTubePresentation, type EvaluationInput, type ShotSample } from "./youtube-presentation-evaluator.js";

type Visual = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
export interface ArticleShotPlan {
  pin: Pick<ArticlePresentationV2, "captureId" | "captureVersion" | "rasterDigest">;
  raster: { width: number; height: number };
  recordRange: FrameRangeV2;
  frameRate: RationalRate;
  input: EvaluationInput;
}

interface ArticleShotTimingInput {
  payload: Visual;
  row: NarrationBlockV2 | undefined;
  /** Verified compiler word onsets, in absolute program frames. */
  wordFrames: ReadonlyMap<string, number>;
  picture: FrameRangeV2;
  rowRange: FrameRangeV2;
  frameRate: RationalRate;
  interrupted: boolean;
}

/** Build-only entry point: callers supply verified recorded word onsets. */
export function planArticleShot(input: ArticleShotTimingInput): ArticleShotPlan | string {
  return resolveArticleShot(input, "Article presentation needs verified recorded word timing.");
}

/** Preview-only entry point. Its measured or estimated onsets never become Build evidence. */
export function planPreviewArticleShot(
  input: Omit<ArticleShotTimingInput, "wordFrames"> & { words: readonly { tokenId: string; startFrame: number }[] },
): ArticleShotPlan | string {
  return resolveArticleShot({ ...input, wordFrames: new Map(input.words.map(word => [word.tokenId, word.startFrame])) },
    "Article presentation needs usable preview word timing.");
}

function resolveArticleShot({
  payload, row, wordFrames, picture, rowRange, frameRate, interrupted,
}: ArticleShotTimingInput, missingTiming: string): ArticleShotPlan | string {
  if (interrupted || !row) return "An article presentation needs one uninterrupted shot over its own narration.";
  const saved = payload.articlePresentation;
  const pin = articlePin(payload);
  if (!saved || !pin) return "Article presentation needs its exact saved capture.";
  const problem = articlePresentationProblem(payload);
  if (problem) return problem;
  const source = payload.source;
  const raster = source.kind === "research_page_revision" ? source : source.kind === "capture_revision" ? source.identity : undefined;
  if (!raster) return "Article raster is unavailable.";
  const { startFrame, endFrame } = picture;
  if (![startFrame, endFrame, rowRange.startFrame, rowRange.endFrame, frameRate.numerator, frameRate.denominator].every(Number.isSafeInteger) ||
      startFrame < rowRange.startFrame || endFrame > rowRange.endFrame || endFrame <= startFrame ||
      frameRate.numerator <= 0 || frameRate.denominator <= 0) return "Article presentation has invalid recorded shot timing.";
  const words = spokenTokensV2(row);
  const { state, lost } = articleOnCurrentWords(saved, row, 0, words.length);
  if (lost) return ARTICLE_WORDS_CHANGED;
  const anchorProblem = articleAnchorProblem(state, row, 0, words.length);
  if (anchorProblem) return anchorProblem;
  const seconds = (absoluteFrame: number) => (absoluteFrame - startFrame) * frameRate.denominator / frameRate.numerator;
  const exactFrame = (tokenId: string): number => {
    const frame = wordFrames.get(tokenId);
    if (frame === undefined || !Number.isSafeInteger(frame) ||
        frame < rowRange.startFrame || frame >= rowRange.endFrame)
      throw new RangeError(missingTiming);
    return frame;
  };
  const onset = (anchor: WordInpointAnchor) => {
    const frame = exactFrame(anchor.tokenId);
    if (frame < startFrame || frame >= endFrame)
      throw new RangeError("An article cue falls on a word spoken while this picture is not on screen.");
    return frame;
  };
  const holdEnd = (anchor: WordInpointAnchor) => {
    const i = words.findIndex(word => word.id === anchor.tokenId);
    const next = words[i + 1];
    // The selected last word holds until the next onset on the caller’s clock,
    // or the end of its own shot.
    const stop = next ? exactFrame(next.id) : rowRange.endFrame;
    if (stop <= onset(anchor)) throw new RangeError("Article camera hold collapses at the output frame rate.");
    return Math.min(stop, endFrame);
  };
  try {
    const input: EvaluationInput = {
      page: articlePage(raster),
      use: { startSeconds: 0, endSeconds: seconds(endFrame) },
      frames: state.frames.map(frame => ({
        id: frame.id, crop: frame.crop, outgoing: frame.outgoing,
        hold: { startSeconds: seconds(onset(frame.first)), endSeconds: seconds(holdEnd(frame.last)) },
      })),
      groups: state.groups.map(group => ({
        id: group.id, boxes: group.boxes, onSeconds: seconds(onset(group.on)),
        ...(group.off && { offSeconds: seconds(onset(group.off)) }),
        fadeInSeconds: group.fadeInSeconds, fadeOutSeconds: group.fadeOutSeconds,
      })),
    };
    // Validate all saved geometry, ordering, fades and resolved ranges even
    // when the first displayed frame has no highlights.
    evaluateYouTubePresentation(input, 0);
    return { pin, raster: { width: raster.width, height: raster.height }, recordRange: { ...picture }, frameRate: { ...frameRate }, input };
  } catch (error) {
    return error instanceof Error ? error.message : "Article timing could not be resolved.";
  }
}

/** Sample exactly one output frame. Frames are half-open; never render Out. */
export function sampleArticleShot(plan: ArticleShotPlan, recordFrame: number): ShotSample {
  const { startFrame, endFrame } = plan.recordRange;
  if (!Number.isSafeInteger(recordFrame) || recordFrame < startFrame || recordFrame >= endFrame)
    throw new RangeError("Article sample is outside its shot.");
  return evaluateYouTubePresentation(plan.input, (recordFrame - startFrame) * plan.frameRate.denominator / plan.frameRate.numerator);
}

/** Compact, bounded renderer input. Keep sampling in the shared evaluator, not
 * in a second Python interpolation implementation. Ranges are absolute and
 * half-open; callers may request adjacent batches without a repeated frame. */
export function sampleArticleFrames(plan: ArticleShotPlan, range: FrameRangeV2) {
  const { startFrame, endFrame } = range;
  if (![startFrame, endFrame].every(Number.isSafeInteger) ||
      startFrame < plan.recordRange.startFrame || endFrame > plan.recordRange.endFrame ||
      endFrame <= startFrame || endFrame - startFrame > 1200)
    throw new RangeError("Invalid or oversized article render frame batch.");
  // Cap the worst-case box/frame product before allocating the batch.
  // Dense highlight sets can be sampled in smaller adjacent batches.
  const boxCount = plan.input.groups.reduce((count, group) => count + group.boxes.length, 0);
  if ((endFrame - startFrame) * boxCount > 80_000)
    throw new RangeError("Article render frame batch has too much highlight geometry; request a smaller batch.");
  const featherPageUnits = resolveHighlightAppearance(plan.input.appearance).featherPageUnits;
  return Array.from({ length: endFrame - startFrame }, (_, index) => {
    const recordFrame = startFrame + index;
    const { crop, dimOpacity, groups } = sampleArticleShot(plan, recordFrame);
    return { recordFrame, crop, dimOpacity, featherPageUnits,
      boxes: groups.flatMap(group => group.boxes).filter(box => box.strength > 0) };
  });
}
