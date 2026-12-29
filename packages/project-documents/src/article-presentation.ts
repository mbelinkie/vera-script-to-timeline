import { createHash } from "node:crypto";
import type { ArticlePresentationV2, ArticlePresentationHighlightV2, NarrationBlockV2, NarratedVisualPayloadV2,
  StandaloneVisualPayloadV2, WordInpointAnchor } from "@vera/contracts/v2";
import type { PageRevision } from "@vera/contracts/page-revision";
import { articleAnchorProblem, articleOnCurrentWords, articlePin, articleWordAnchors } from "@vera/contracts/article-presentation";
import { articlePage, articleCameraPresets, initialArticleHolds, matchArticleFraming } from "@vera/contracts/article-presentation-framing";
import { evaluateYouTubePresentation, evaluateYouTubeCamera } from "@vera/contracts/youtube-presentation-evaluator";
import { ProjectDocumentInputError } from "./model.js";

type Visual = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
const id = (payloadId: string, key: string) => {
  const hex = createHash("sha256").update(payloadId + ":" + key).digest("hex");
  return hex.slice(0, 8) + "-" + hex.slice(8, 12) + "-4" + hex.slice(13, 16) + "-8" + hex.slice(17, 20) + "-" + hex.slice(20, 32);
};
const invalid = (message: string) => new ProjectDocumentInputError(message);
const seconds = (i: number) => ({ numerator: i * 2, denominator: 5 });
// The shared timeline checks exact word-edge equality. Use the same rational
// conversion for every projected boundary, including the acoustic onset.
const elapsed = (i: number) => seconds(i).numerator / seconds(i).denominator;

export function articleSavedHighlights(payloadId: string, revision: PageRevision | undefined, pageWidth: number) {
  if (!revision) return [];
  const scale = pageWidth / revision.capture.width;
  return revision.groups.map(group => ({
    id: group.id, name: group.name,
    boxes: group.regions.flatMap(region => (region.shape === "lines" ? region.lineBoxes ?? [] : [region.box])
      .map((rect, i) => ({ id: id(payloadId, group.id + ":" + region.id + ":" + i),
        x: rect.x * scale, y: rect.y * scale, width: rect.width * scale, height: rect.height * scale }))),
  })).filter(group => group.boxes.length);
}

export function initialArticlePresentation(payload: Visual, anchors: WordInpointAnchor[], page: ReturnType<typeof articlePage>,
  savedHighlights: ReturnType<typeof articleSavedHighlights>): ArticlePresentationV2 {
  const pin = articlePin(payload);
  if (!pin || !anchors.length) throw invalid("Article needs a saved picture and spoken words.");
  const presets = articleCameraPresets(page);
  const frames: ArticlePresentationV2["frames"] = initialArticleHolds(anchors.length).map((hold, i) => ({
    id: id(payload.payloadId, "initial:" + i), first: anchors[hold.first]!, last: anchors[hold.last]!,
    crop: presets.find(preset => preset.key === hold.preset)!.crop, outgoing: "ease",
    preset: hold.preset, automatic: true,
  }));
  const groups: ArticlePresentationHighlightV2[] = [];
  const current = new Map<string, ArticlePresentationHighlightV2>();
  const ordered = (payload.pageCues ?? []).map(cue => ({ cue, index: anchors.findIndex(a =>
    a.tokenId === cue.anchor.tokenId && a.blockId === cue.anchor.blockId && a.quotedWord === cue.anchor.quotedWord) }));
  if (ordered.some(item => item.index < 0)) throw invalid("Saved Page cues need review before presentation editing.");
  ordered.sort((a, b) => a.index - b.index);
  for (const { cue, index } of ordered) {
    for (const change of cue.changes) {
      const source = savedHighlights.find(group => group.id === change.groupId);
      if (!source) throw invalid("A saved Page highlight is unavailable.");
      if (change.direction === "on" && !current.has(change.groupId)) {
        const groupId = id(payload.payloadId, cue.id + ":" + source.id);
        const group: ArticlePresentationHighlightV2 = {
          id: groupId, on: anchors[index]!, fadeInSeconds: .3, fadeOutSeconds: .3,
          boxes: source.boxes.map(box => ({ ...box, id: id(groupId, box.id) })) as ArticlePresentationHighlightV2["boxes"],
        };
        groups.push(group); current.set(change.groupId, group);
      } else if (change.direction === "off" && current.has(change.groupId)) {
        current.get(change.groupId)!.off = anchors[index]!;
        current.delete(change.groupId);
      }
    }
  }
  return { ...pin, frames, groups };
}

/** An editor projection, not compiler evidence. The shared word timeline
 * uses a clearly labelled estimated narration clock; persisted cues use
 * only exact word anchors. */
export function projectArticlePresentation(input: {
  payload: Visual; row: NarrationBlockV2; start: number; end: number;
  documentId: string; projectId: string; revision: number; digest: string; rowEditRevision: number;
  rasterBase64: string; researchRevision?: PageRevision;
}) {
  const { payload, row, start, end } = input;
  const source = payload.source;
  const raster = source.kind === "research_page_revision" ? source :
    source.kind === "capture_revision" ? source.identity : undefined;
  if (!raster) throw invalid("Article needs an exact saved picture.");
  const page = articlePage(raster), anchors = articleWordAnchors(row, start, end);
  const savedHighlights = articleSavedHighlights(payload.payloadId, input.researchRevision, page.width);
  const initial = () => initialArticlePresentation(payload, anchors, page, savedHighlights);
  const current = payload.articlePresentation && articleOnCurrentWords(payload.articlePresentation, row, start, end);
  // Nothing is saved until the person edits. If every camera word is gone, offer the first zoom again.
  const state = !current ? initial() : current.lost && !current.state.frames.length && payload.articlePresentation?.frames.length
    ? { ...current.state, frames: initial().frames } : current.state;
  const problem = articleAnchorProblem(state, row, start, end);
  if (problem) throw invalid(problem);
  const track = { transcriptVersionId: input.documentId, trackId: row.id, trackVersion: 1 };
  const holds = anchors.map((anchor, i) => ({
    ref: { ...track, tokenId: anchor.tokenId }, text: anchor.quotedWord,
    loggedHold: { start: seconds(i), end: seconds(i + 1) },
    playerOnset: seconds(i), visibleElapsed: { start: seconds(i), end: seconds(i + 1) },
  }));
  const span = { start: seconds(0), end: seconds(anchors.length) };
  const use = { startSeconds: 0, endSeconds: elapsed(anchors.length) };
  const ordinal = (anchor: WordInpointAnchor) => anchors.findIndex(a => a.tokenId === anchor.tokenId);
  const word = (anchor: WordInpointAnchor) => {
    const i = ordinal(anchor), hold = holds[i]!;
    return { ref: hold.ref, text: hold.text, ordinal: i };
  };
  const frames = state.frames.map(frame => ({ ...frame, first: word(frame.first), last: word(frame.last) }));
  const groups = state.groups.map(({ off, ...group }) => ({ ...group, on: word(group.on), ...(off && { off: word(off) }) }));
  const resolved = {
    page, use,
    frames: frames.map(frame => ({ id: frame.id, crop: frame.crop, outgoing: frame.outgoing,
      hold: { startSeconds: elapsed(frame.first.ordinal), endSeconds: elapsed(frame.last.ordinal + 1) } })),
    groups: groups.map(group => ({ id: group.id, boxes: group.boxes,
      onSeconds: elapsed(group.on.ordinal), ...(group.off && { offSeconds: elapsed(group.off.ordinal) }),
      fadeInSeconds: group.fadeInSeconds, fadeOutSeconds: group.fadeOutSeconds })),
  };
  const sorted = [...resolved.frames].sort((a,b) => a.hold.startSeconds - b.hold.startSeconds);
  const frameLabels = sorted.map((frame, i) => ({ id: frame.id, label: String(i + 1), status: "active" }));
  const groupLabels = groups.map((group, i) => ({ id: group.id, label: String(i + 1), status: group.off?.ordinal === group.on.ordinal ? "inactive" : "active" }));
  const preview = evaluateYouTubePresentation(resolved, 0);
  const fit = (selected: typeof groups) => matchArticleFraming(page, raster.width, 1920, selected.flatMap(group => group.boxes));
  const matchFramings = groups.map((group, i) => ({ id: group.id, label: "Highlight " + (i + 1),
    crop: fit([group]), groupIds: [group.id] }));
  if (groups.length) matchFramings.push({ id: "all", label: "All highlights", crop: fit(groups), groupIds: groups.map(group => group.id) });
  const pin = { captureId: state.captureId, revisionId: state.captureVersion, rasterDigest: state.rasterDigest };
  return {
    kind: "article" as const, unsaved: !payload.articlePresentation,
    ...(current?.lost && { notice: "Some words this article used were removed from the script. Check the timing below. Your next change saves it." }),
    anchors, savedHighlights, matchFramings,
    sourceTextStatus: "unavailable" as const, maxCameraWidth: page.maxCameraWidth,
    identity: { projectId: input.projectId, documentId: input.documentId, revision: input.revision, digest: input.digest,
      rowEditRevision: input.rowEditRevision, rowId: row.id, payloadId: payload.payloadId, placementId: payload.payloadId, rowVersion: row.version },
    // This adapter is ephemeral, for the existing shared editor only.
    saved: { enabled: true, capture: pin, template: null, frames, groups },
    capture: { pin, width: raster.width, height: raster.height, mimeType: "image/png", base64: input.rasterBase64 },
    captureStatus: "ready", pageWidth: page.width, pageHeight: page.height, videoCenterY: null,
    outputRaster: { width: 1920, height: 1080 }, framings: articleCameraPresets(page),
    timing: { status: "word", sourceBasis: { track, holds, alignmentRange: span, playerRange: span, duration: seconds(anchors.length) } },
    resolution: { status: "ready", input: resolved, frames: frameLabels, groups: groupLabels },
    timeline: { footage: use, use, words: holds.map((hold, i) => ({ id: hold.ref.tokenId, text: hold.text,
      startSeconds: elapsed(i), endSeconds: elapsed(i + 1), onsetSeconds: elapsed(i) })),
      holds: resolved.frames.map(frame => ({ id: frame.id, ...frame.hold })),
      highlights: resolved.groups.map(group => ({ id: group.id, ...groupLabels.find(label => label.id === group.id), startSeconds: group.onSeconds,
        endSeconds: Math.min(use.endSeconds, group.offSeconds === undefined ? Infinity :
          group.offSeconds === group.onSeconds ? group.onSeconds : group.offSeconds + group.fadeOutSeconds) })) },
    cameraSamples: Object.fromEntries(holds.map((hold, i) => [hold.ref.tokenId, evaluateYouTubeCamera(resolved, elapsed(i)).crop])),
    staticPreview: preview, durationSeconds: use.endSeconds, canEnable: false, canDisable: false, trimRange: null,
  };
}
