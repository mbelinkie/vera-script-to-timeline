import type {
  PixelSizeV1, YouTubePresentationCommentRectV2, YouTubePageCompositeV1, YouTubePageInputV1, YouTubePresentationCropV2, YouTubePresentationV2,
} from "./generated/contracts-v2.js";
import {
  evaluateYouTubePresentation, PAGE_HEIGHT, PAGE_WIDTH, type EvaluationInput,
} from "./youtube-presentation-evaluator.js";

export type PageUnitRect = { x: number; y: number; width: number; height: number };
export type ResolvedYouTubePlayer = YouTubePageCompositeV1["player"];

/** Full-width 16:9 player below the masthead of the fixed watch-page template. */
export const YOUTUBE_TEMPLATE_PLAYER: Readonly<PageUnitRect> = { x: 0, y: 112, width: 1280, height: 720 };
const END_MARGIN = 40;
const END_DESCRIPTION_HEIGHT = 160;
const END_MIN_WIDTH = 640;

export function pageRectInside(rect: PageUnitRect): boolean {
  return [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite) &&
    rect.x >= 0 && rect.y >= 0 && rect.width > 0 && rect.height > 0 &&
    rect.x + rect.width <= PAGE_WIDTH && rect.y + rect.height <= PAGE_HEIGHT;
}

const samePageShape = (size: { width: number; height: number }): boolean =>
  size.width > 0 && size.width * PAGE_HEIGHT === size.height * PAGE_WIDTH;

/** Convert a player measured in logical CSS pixels; null when it cannot describe this page. */
export function youTubePlayerFromLogical(rect: PageUnitRect | null,
  viewport: { width: number; height: number }): PageUnitRect | null {
  if (!rect || !samePageShape(viewport)) return null;
  const scale = PAGE_WIDTH / viewport.width;
  const player = { x: rect.x * scale, y: rect.y * scale, width: rect.width * scale, height: rect.height * scale };
  return pageRectInside(player) ? player : null;
}

/** Convert the first comment, measured in capture pixels; null when it cannot describe this page. */
export function youTubeCommentFromRaster(rect: PageUnitRect, textRight: number | null, raster: PixelSizeV1):
  Omit<YouTubePresentationCommentRectV2, "revisionId"> | null {
  if (!samePageShape(raster)) return null;
  const unit = PAGE_WIDTH / raster.width;
  const comment = { x: rect.x * unit, y: rect.y * unit, width: rect.width * unit, height: rect.height * unit };
  if (!pageRectInside(comment)) return null;
  const right = textRight === null ? NaN : textRight * unit;
  return { ...comment, ...(right > comment.x && right <= PAGE_WIDTH ? { textRight: right } : {}) };
}

/**
 * A rectangle checked against the selected capture wins, the writer's first.
 * After a refresh an old correction is kept and flagged, never silently applied
 * over a fresh measurement and never dropped.
 */
export function resolveYouTubePlayer(state: YouTubePresentationV2): ResolvedYouTubePlayer {
  const { measured, correction } = state.player ?? {};
  const current = state.capture.revisionId;
  const use = (rect: PageUnitRect, origin: ResolvedYouTubePlayer["origin"], reviewRequired: boolean) =>
    ({ x: rect.x, y: rect.y, width: rect.width, height: rect.height, origin, reviewRequired });
  if (correction?.revisionId === current) return use(correction, "correction", false);
  if (measured?.revisionId === current) return use(measured, "measured", correction !== undefined);
  if (correction) return use(correction, "correction", true);
  return use(YOUTUBE_TEMPLATE_PLAYER, "template", true);
}

/** The whole clip, centered; whatever it does not cover is black fill. */
export function fitClipInPlayer(player: PageUnitRect, clip: PixelSizeV1): PageUnitRect {
  const wide = clip.width * player.height >= clip.height * player.width;
  const width = wide ? player.width : player.height * clip.width / clip.height;
  const height = wide ? player.width * clip.height / clip.width : player.height;
  return { x: player.x + (player.width - width) / 2, y: player.y + (player.height - height) / 2, width, height };
}

/** Unrounded capture pixels, so every renderer rounds once and in one place. */
export function pageRectToRaster(rect: PageUnitRect, raster: PixelSizeV1): PageUnitRect {
  const scale = raster.width / PAGE_WIDTH;
  return { x: rect.x * scale, y: rect.y * scale, width: rect.width * scale, height: rect.height * scale };
}

/** End framing: the view count and the top of the description, from bounds in capture pixels. */
export function youTubeEndFraming(bounds: { viewCount: PageUnitRect; description: PageUnitRect },
  raster: PixelSizeV1): YouTubePresentationCropV2 {
  const unit = PAGE_WIDTH / raster.width;
  const { viewCount, description } = bounds;
  const left = Math.min(viewCount.x, description.x) * unit;
  const right = Math.max(viewCount.x + viewCount.width, description.x + description.width) * unit;
  const top = Math.min(viewCount.y, description.y) * unit;
  const bottom = Math.max((viewCount.y + viewCount.height) * unit,
    description.y * unit + Math.min(description.height * unit, END_DESCRIPTION_HEIGHT));
  const width = Math.min(PAGE_WIDTH, Math.max(END_MIN_WIDTH, right - left + 2 * END_MARGIN,
    (bottom - top + 2 * END_MARGIN) * 16 / 9));
  const height = width * 9 / 16;
  const within = (value: number, limit: number): number => Math.min(Math.max(0, value), limit);
  return {
    x: within((left + right - width) / 2, PAGE_WIDTH - width),
    y: within((top + bottom - height) / 2, PAGE_HEIGHT - height),
    width,
  };
}

/** The one framing held for this use, or null when the camera moves or a highlight shows. */
export function youTubeStillFraming(input: EvaluationInput): YouTubePresentationCropV2 | null {
  const sample = evaluateYouTubePresentation(input, input.use.startSeconds);
  if (sample.groups.some(group => group.status !== "inactive")) return null;
  const visible = new Set(sample.frames.filter(frame => frame.status !== "inactive").map(frame => frame.id));
  const { x, y, width } = sample.crop;
  const moves = input.frames.some(({ id, crop }) => visible.has(id) &&
    (crop.x !== x || crop.y !== y || crop.width !== width));
  return moves ? null : { x, y, width };
}

const sameCrop = (a: YouTubePresentationCropV2, b: YouTubePresentationCropV2): boolean =>
  a.x === b.x && a.y === b.y && a.width === b.width;

/** Compose one frozen use, or say in the writer's terms why it cannot be built. */
export function youTubePageComposite(state: YouTubePresentationV2,
  page: YouTubePageInputV1 | undefined, measuredNarrationFraming: YouTubePresentationCropV2 | null = null): YouTubePageCompositeV1 | string {
  if (!page) return "The YouTube page picture for this clip is not ready. Prepare the page or turn the page off for this clip.";
  const { capture } = state;
  if (page.capture.captureId !== capture.captureId || page.capture.revisionId !== capture.revisionId ||
      page.capture.rasterDigest !== capture.rasterDigest) {
    return "The prepared YouTube page picture is not the version saved with this clip. Prepare the page again.";
  }
  if (!samePageShape(page.raster)) return "The YouTube page picture has the wrong shape. Capture the page again.";
  const narrated = !!(state.narration?.frames.length || state.narration?.groups.length);
  // A raster-preparation receipt cannot attest to a narration clock. Only the
  // compiler's own measured plan may authorize a still framing in this mode.
  const framing = narrated ? measuredNarrationFraming : page.framing;
  if (narrated && framing && page.framing && !sameCrop(framing, page.framing))
    return "The prepared YouTube framing differs from the measured narration. Prepare the page again.";
  if (!framing) return "This YouTube page has camera moves or highlights that can't be built yet, or its words need review.";
  const saved = (narrated ? state.narration!.frames : state.frames).map(frame => frame.crop);
  if (![{ x: 0, y: 0, width: PAGE_WIDTH }, ...saved].some(crop => sameCrop(crop, framing))) {
    return "The prepared YouTube framing is not one saved with this clip. Prepare the page again.";
  }
  const player = resolveYouTubePlayer(state);
  if (!pageRectInside(player)) return "The player rectangle is outside the YouTube page. Correct it or reset it.";
  return {
    version: 1,
    page: { capture: { ...capture }, raster: { ...page.raster } },
    template: { ...state.template },
    player,
    clip: fitClipInPlayer(player, page.clip),
    fill: "#000000",
    ...(pageRectInside({ ...framing, height: framing.width * 9 / 16 }) ? {} : { beyondPage: "#FFFFFF" as const }),
    framing: { ...framing },
  };
}
