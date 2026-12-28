import type { ArticlePresentationV2, NarratedVisualPayloadV2, StandaloneVisualPayloadV2, NarrationBlockV2, WordInpointAnchor } from "./generated/contracts-v2.js";
import { articlePage } from "./article-presentation-framing.js";
import { validCameraCrop } from "./youtube-presentation-evaluator.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";

type Visual = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;

export function articlePin(payload: Visual): Pick<ArticlePresentationV2, "captureId" | "captureVersion" | "rasterDigest"> | undefined {
  const source = payload.source;
  if (source.kind === "research_page_revision") return { captureId: source.captureId, captureVersion: source.revisionHash, rasterDigest: source.rasterDigest };
  if (source.kind === "capture_revision" && source.identity)
    return { captureId: source.captureId, captureVersion: source.revisionId, rasterDigest: source.identity.rasterDigest };
  return undefined;
}

export function articlePresentationProblem(payload: Visual): string | undefined {
  const state = payload.articlePresentation;
  if (!state) return;
  const pin = articlePin(payload);
  if (!pin || payload.pictureKind !== "capture" || state.captureId !== pin.captureId ||
      state.captureVersion !== pin.captureVersion || state.rasterDigest !== pin.rasterDigest)
    return "Article presentation must use its exact saved capture.";
  const source = payload.source;
  const raster = source.kind === "research_page_revision" ? source : source.kind === "capture_revision" ? source.identity : undefined;
  if (!raster) return "Article raster is unavailable.";
  const page = articlePage(raster);
  const boxes = state.groups.flatMap(group => group.boxes);
  const ids = [...state.frames.map(frame => frame.id), ...state.groups.map(group => group.id), ...boxes.map(box => box.id)];
  if (boxes.length > 2000 || new Set(ids.map(id => id.toLowerCase())).size !== ids.length)
    return "Article camera frames and highlights must have distinct IDs and bounded geometry.";
  if (state.frames.some(frame => !validCameraCrop(frame.crop, page))) return "Article camera must show part of the saved picture.";
  if (boxes.some(box => ![box.x, box.y, box.width, box.height].every(Number.isFinite) ||
    box.x < 0 || box.y < 0 || box.width <= 0 || box.height <= 0 || box.x + box.width > page.width ||
    box.y + box.height > page.height)) return "Article highlight must be inside its saved picture.";
  return undefined;
}

/** Exact current anchors are required on an edit. Retained intent can become
 * unresolved after a text edit; do not silently retarget or delete it. */
export function articleAnchorProblem(state: ArticlePresentationV2, row: NarrationBlockV2,
  start: number, end: number): string | undefined {
  const words = spokenTokensV2(row);
  if (row.state !== "active" || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
      start < 0 || end > words.length || start >= end) return "Article needs a current spoken-word range.";
  const index = (anchor: WordInpointAnchor) => {
    if (anchor.blockId !== row.id || anchor.affinity !== "before" ||
        words.filter(word => word.id === anchor.tokenId).length !== 1) return -1;
    const i = words.findIndex(word => word.id === anchor.tokenId), word = words[i];
    return i >= start && i < end && word && word.value === anchor.quotedWord &&
      row.text.slice(word.startOffset, word.endOffset) === word.value ? i : -1;
  };
  const holds = state.frames.map(frame => ({ first: index(frame.first), last: index(frame.last) }))
    .sort((a, b) => a.first - b.first);
  if (holds.some((hold, i) => hold.first < 0 || hold.last < hold.first ||
      (i > 0 && holds[i - 1]!.last >= hold.first))) return "Article camera holds need distinct current words in order.";
  if (state.groups.some(group => {
    const on = index(group.on), off = group.off ? index(group.off) : end;
    return on < 0 || off < on;
  })) return "Article highlights need current cue words in order.";
  return undefined;
}

/** Keep the precise stored anchors, even when the preview uses an estimated
 * clock. Only the renderer may convert these to actual recorded word times. */
export function articleWordAnchors(row: NarrationBlockV2, start: number, end: number): WordInpointAnchor[] {
  const words = spokenTokensV2(row);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 ||
      end > words.length || start >= end || row.state !== "active") return [];
  return words.slice(start, end).map(word => ({
    blockId: row.id, tokenId: word.id, quotedWord: word.value, affinity: "before", anchorVersion: row.version,
  }));
}
