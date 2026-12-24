import { evaluateYouTubePresentation, DEFAULT_FADE_SECONDS, type EvaluationInput } from "@vera/contracts/youtube-presentation-evaluator";
import { compareTrim } from "../browser/next/youtube-trim-impact.js";
import { compareTrimProjections, normalizedSupport, previewTrim, proposedInterval, proposedUse,
  trimItems, trimSnapshot } from "../browser/next/youtube-trim-projection.js";
import { captureFixture } from "./youtube-presentation-capture-fixture.js";
import { presentationPdfFixture } from "./youtube-presentation-pdf-fixture.js";
import { describe, expect, it, vi } from "vitest";
import { createResearchClipOccurrenceV2, validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import { presentationTimeBase, type ResearchPresentationTiming } from "@vera/contracts/research-presentation-timing";
import type { ResearchWordEvidence } from "@vera/contracts/research-clip-client";
import type { YouTubePresentationV2 } from "@vera/contracts/v2";
import { ProjectAuthError } from "@vera/project-authorization";
import { CaptureServiceError } from "@vera/public-page-capture";
import type { PrincipalRef } from "@vera/contracts";
import { researchCandidate, researchId, researchOccurrence, researchStashFixture } from "../../contracts/test/issue-367-fixture.js";
import { appliedInspectorWidth, preferredInspectorWidth, placementSummary, selectionFromViewport, cropResolution,
  viewportSelection, selectionFromTimeline, reconcileSelection, remeasured, presentationReadBody,
  matchesPresentationProjection, toggleBody, setAuthoredBody } from "../browser/next/youtube-presentation-model.js";
import { createPresentationEditorController, type PresentationEditorIntent } from "../browser/next/youtube-presentation-editor.js";
import { anchorAt, anchorIndex, drawHighlight, selectionBoxes, selectHighlight, highlightGeometry, reviseHighlightBox, removeHighlight,
  highlightTiming, reviseHighlightTiming } from "../browser/next/youtube-highlight-editor-model.js";
import { addCameraFrame, cameraLayout, changeCameraCrop, changeCameraEdge, changeCameraTransition, deleteCameraFrame } from "../browser/next/youtube-camera-editor-model.js";
import { evaluateYouTubeCamera } from "@vera/contracts/youtube-presentation-evaluator";
import { layoutLane, validateTimeline, wordAction, wordSeek } from "../browser/next/youtube-timeline-model.js";
import { projectYouTubePresentation, verifiedCapture, readSelectedPresentationPdf, type PresentationEvidence, type PresentationReadPort } from "../src/youtube-presentation-projection.js";
import { handleResearchMedia } from "../src/research-media-authoring.js";
import type { AuthoringResearchAccess } from "../src/authoring.js";

const hash = "sha256:" + "a".repeat(64);
const q = (numerator: number, denominator = 1) => ({ numerator, denominator });
const wordEvidence: ResearchWordEvidence = {
  transcriptVersionId: "transcript-v4", trackId: researchId(710005), trackVersion: 4,
  firstFrame: q(2), frameDuration: q(1, 24), frameCount: 96,
  words: [2200, 3000, 4200, 5000].map((startMs, index) => ({
    tokenId: researchId(910100 + index), segmentId: researchId(710007), text: "repeat", startMs, endMs: startMs + 100,
  })),
};
const offset = q(-1, 2);
const full = presentationTimeBase(wordEvidence, offset, { startFrame: 0, durationFrames: 96 });
const timing: ResearchPresentationTiming = { status: "word", sourceTrackRole: "english_only",
  sourceBasis: presentationTimeBase(wordEvidence, offset, { startFrame: 24, durationFrames: 36 }) };
const evidence: PresentationEvidence = { timing, footage: {
  startSeconds: full.playerRange.start.numerator / full.playerRange.start.denominator,
  endSeconds: full.playerRange.end.numerator / full.playerRange.end.denominator,
} };
const anchor = (index: number) => {
  const hold = full.holds[index]!;
  return { ref: hold.ref, text: hold.text, ordinal: index };
};
function pins() {
  return { capture: { captureId: researchId(990001), revisionId: researchId(990002), rasterDigest: hash },
    template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: hash } };
}
function state(): YouTubePresentationV2 {
  return { ...pins(), enabled: true,
    frames: [
      { id: researchId(990003), first: anchor(0), last: anchor(1), crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" },
      { id: researchId(990004), first: anchor(3), last: anchor(3), crop: { x: 0, y: 300, width: 640 }, outgoing: "cut" },
    ],
    groups: [{ id: researchId(990005), on: anchor(1), off: anchor(2), fadeInSeconds: 0.3, fadeOutSeconds: 0.3,
      boxes: [{ id: researchId(990006), x: 10, y: 20, width: 50, height: 60 },
        { id: researchId(990007), x: 100, y: 200, width: 80, height: 90 }] }],
  };
}
function fixture(selectedRange = { startFrame: 24, endFrame: 60 }) {
  const doc = researchStashFixture().doc;
  const row = createResearchClipOccurrenceV2({
    rowId: researchId(990100), payloadId: researchId(990101), orderKey: "clip-990100", candidate: researchCandidate(),
    frameBinding: { clipId: researchId(710001), clipVersion: 3, mediaReferenceId: researchId(710008),
      loggedStartFrame: 0, loggedEndFrame: 96 }, selectedRange,
  });
  row.payload.audioPolicy = "full";
  doc.activeDraft.blocks = [row];
  const head = { document: doc, revision: 4, digest: hash };
  const card = { kind: "visual_only", rowId: row.id, placementId: row.id, payloadId: row.payload.payloadId };
  return { head, row, card };
}

describe("YouTube presentation editor placement projection", () => {
  it("distinguishes legacy, selected pins without bytes, empty, kept and review", () => {
    const { head, row, card } = fixture();
    expect(validateScriptDocumentV2(head.document).valid).toBe(true);
    const project = () => projectYouTubePresentation(head, card.rowId, card.payloadId, evidence, pins())!;
    const missing = projectYouTubePresentation(head, card.rowId, card.payloadId, evidence)!;
    expect(missing).toMatchObject({ saved: null, captureStatus: "selection_unavailable", canEnable: false, canDisable: false });
    expect(placementSummary(missing.saved, missing.resolution, missing.durationSeconds)).toEqual({ state: "off", total: 0, duration: "1.5 s" });
    expect(project()).toMatchObject({ canEnable: true, captureStatus: "unavailable", capture: null,
      staticPreview: { crop: { x: 0, y: 0, width: 1280 } } });
    row.payload.youtubePresentation = { ...pins(), enabled: true, frames: [], groups: [] };
    expect(placementSummary(project().saved, project().resolution, project().durationSeconds)).toMatchObject({ state: "empty" });
    row.payload.youtubePresentation = state();
    const result = project();
    expect(placementSummary(result.saved, result.resolution, result.durationSeconds)).toEqual({
      state: "active", duration: "1.5 s", frames: { active: 1, total: 2 }, groups: { active: 1, total: 1 },
    });
    const before = JSON.stringify(row.payload.youtubePresentation);
    row.payload.youtubePresentation.enabled = false;
    expect(placementSummary(project().saved, project().resolution, project().durationSeconds)).toMatchObject({ state: "kept", total: 3 });
    row.payload.youtubePresentation.enabled = true;
    expect(JSON.stringify(row.payload.youtubePresentation)).toBe(before);
    const wrong = structuredClone(evidence);
    if (wrong.timing.status !== "word") throw new Error("expected word timing");
    wrong.timing.sourceBasis.track.trackVersion++;
    const review = projectYouTubePresentation(head, card.rowId, card.payloadId, wrong)!;
    expect(review.timeline).toBeNull();
    expect(placementSummary(review.saved, review.resolution, review.durationSeconds)).toMatchObject({ state: "review", total: 3 });
    expect(review.canDisable).toBe(true);
  });

  it("uses full logged source with leading silence, clipped words and original versioned token IDs", () => {
    const { head, row, card } = fixture();
    row.payload.youtubePresentation = state();
    const result = projectYouTubePresentation(head, card.rowId, card.payloadId, evidence)!;
    expect(result.timeline).toMatchObject({
      footage: { startSeconds: 1.5, endSeconds: 5.5 }, use: { startSeconds: 2.5, endSeconds: 4 },
      words: [{ id: anchor(0).ref.tokenId, startSeconds: 1.7, endSeconds: 2.5 },
        { id: anchor(1).ref.tokenId, startSeconds: 2.5, endSeconds: 3.7 },
        { id: anchor(2).ref.tokenId, startSeconds: 3.7, endSeconds: 4.5 },
        { id: anchor(3).ref.tokenId, startSeconds: 4.5, endSeconds: 5.5 }],
      holds: [{ id: state().frames[0]!.id, startSeconds: 1.7, endSeconds: 3.7 },
        { id: state().frames[1]!.id, startSeconds: 4.5, endSeconds: 5.5 }],
    });
    expect(validateTimeline(result.timeline)).not.toBeNull();
    expect(result.timing).toEqual(timing);
  });

  it("separates repeated source placements and refuses a stale or cross-owner toggle", () => {
    const { head, row, card } = fixture();
    const sibling = researchOccurrence(990200);
    head.document.activeDraft.blocks.push(sibling);
    expect(row.researchClip?.clipId).toBe(sibling.researchClip?.clipId);
    const projection = projectYouTubePresentation(head, card.rowId, card.payloadId, evidence, pins())!;
    expect(matchesPresentationProjection(head, card, projection)).toBe(true);
    expect(toggleBody(head.document.projectId, head, card, projection, true, researchId(990500))).toMatchObject({
      expectedRevision: 4, command: { rowId: row.id, payloadId: row.payload.payloadId,
        expectedRowVersion: row.version, expectedSlotVersion: null, expectedSequenceVersion: null, edit: { enabled: true } },
    });
    expect(matchesPresentationProjection(head, { ...card, rowId: sibling.id, placementId: sibling.id, payloadId: sibling.payload.payloadId }, projection)).toBe(false);
    expect(toggleBody(head.document.projectId, { ...head, revision: 5 }, card, projection, true, researchId(990500))).toBeNull();
    row.version++;
    expect(matchesPresentationProjection(head, card, projection)).toBe(false);
    expect(presentationReadBody(head.document.projectId, head, { ...card, kind: "overlay" })).toBeNull();
  });

  it("samples exact pre-insertion camera crops at eligible source onsets, including a nonlinear move", () => {
    const { head, row, card } = fixture();
    row.payload.youtubePresentation = state();
    row.payload.youtubePresentation.frames[0]!.last = anchor(0);
    const fullEvidence: PresentationEvidence = { ...evidence, timing: { status: "word",
      sourceTrackRole: "english_only", sourceBasis: full } };
    const projection = projectYouTubePresentation(head, card.rowId, card.payloadId, fullEvidence)!;
    const saved = projection.saved!;
    const word = anchor(2).ref.tokenId;
    expect(Object.keys(projection.cameraSamples)).toEqual([anchor(1).ref.tokenId, word]);
    if (projection.resolution?.status !== "ready") throw new Error("expected ready");
    const crop = evaluateYouTubeCamera(projection.resolution.input, 3.7).crop;
    expect(crop.y).toBeCloseTo(194.4);
    expect(projection.cameraSamples[word]).toEqual(crop);
    expect(crop).not.toEqual(projection.staticPreview!.crop);
    const newId = researchId(990099);
    const frames = addCameraFrame(projection, word, newId)!;
    expect(frames.at(-1)).toEqual({ id: newId, first: anchor(2), last: anchor(2), crop, outgoing: "ease" });
    expect(frames.slice(0, -1)).toEqual(saved.frames);
    expect(frames[0]).not.toBe(saved.frames[0]);
    expect(addCameraFrame(projection, anchor(0).ref.tokenId, newId)).toBeNull();
    expect(addCameraFrame(projection, word, saved.frames[0]!.id)).toBeNull();
    expect(setAuthoredBody(head.document.projectId, head, card, projection, frames, saved.groups, researchId(990098)))
      .toMatchObject({ command: { edit: { kind: "set_authored", frames, groups: saved.groups } } });
    expect(setAuthoredBody(head.document.projectId, head, card, projection, saved.frames, saved.groups, researchId(990098))).toBeNull();
    expect(setAuthoredBody(head.document.projectId, { ...head, revision: 5 }, card, projection,
      frames, saved.groups, researchId(990098))).toBeNull();
    // Trim excludes earlier and later onset; the full clipped last word is retained.
    const trimmed = projectYouTubePresentation(head, card.rowId, card.payloadId, evidence)!;
    expect(addCameraFrame(trimmed, anchor(3).ref.tokenId, newId)).toBeNull();
    expect(addCameraFrame(trimmed, word, newId)!.at(-1)?.last).toEqual(anchor(2));
    expect(saved.frames).toHaveLength(2);
  });

  it("adapts full-source anchors, immutable page crop and directed choices without overlap", () => {
    const saved = state(), a = saved.frames[0]!, b = saved.frames[1]!;
    expect(cameraLayout(saved, full).pairs).toEqual([{ from: a.id, to: b.id, gap: 1, canMove: true, effective: "ease" }]);
    const moved = changeCameraCrop(saved, a.id, { hit: { kind: "frame", id: a.id, role: "body" },
      start: { x: 0, y: 0 }, point: { x: 9999, y: 9999 } })!;
    expect(moved[0]!.crop).toEqual({ x: 1240, y: 2840, width: 640 });
    expect(changeCameraCrop(saved, a.id, { hit: { kind: "frame", id: a.id, role: "body" },
      start: { x: 0, y: 0 }, point: { x: 0, y: 0 } })).toBeNull();
    const touching = { ...saved, frames: changeCameraEdge(saved, full, a.id, "end", 999)! };
    expect(touching.frames[0]!.last).toEqual(anchor(2));
    expect(cameraLayout(touching, full).pairs[0]).toMatchObject({ gap: 0, canMove: false, effective: "cut" });
    expect(changeCameraTransition(touching, full, a.id, b.id, "linear")).toBeNull();
    expect(changeCameraEdge(touching, full, a.id, "end", 3)).toBeNull();
    const reopened = { ...touching, frames: changeCameraEdge(touching, full, a.id, "end", 1)! };
    expect(cameraLayout(reopened, full).pairs[0]!.effective).toBe("ease");
    expect(changeCameraTransition(reopened, full, a.id, b.id, "linear")![0]!.outgoing).toBe("linear");
    expect(deleteCameraFrame(saved, b.id)).toEqual([a]);
    expect(deleteCameraFrame(saved, "missing")).toBeNull();
    const wrong = structuredClone(saved);
    wrong.frames[0]!.first.ref = anchor(1).ref;
    expect(() => cameraLayout(wrong, full)).toThrow("Unresolved camera anchor");
    expect(saved.frames[0]!.crop).toEqual({ x: 0, y: 0, width: 640 });
  });

  it("keeps selected box across timeline selection and never matches a label", () => {
    const saved = state();
    const group = saved.groups[0]!;
    const selected = selectionFromViewport({ kind: "highlight", id: group.boxes[1]!.id }, saved);
    expect(selected).toEqual({ kind: "highlight", id: group.id, boxId: group.boxes[1]!.id });
    expect(selectionFromTimeline({ kind: "highlight", id: group.id }, selected, saved)).toEqual(selected);
    expect(viewportSelection(selected, saved)).toEqual({ selectedFrameId: null, selectedHighlightId: group.boxes[1]!.id });
    expect(selectionFromViewport({ kind: "highlight", id: group.id }, saved)).toBeNull();
    expect(reconcileSelection(selected, { ...saved, groups: [] })).toBeNull();
    expect(viewportSelection({ kind: "camera", id: saved.frames[0]!.id }, saved)).toEqual({
      selectedFrameId: saved.frames[0]!.id, selectedHighlightId: null,
    });
  });
  it("accepts new measurements from turning a page on, and nothing else that differs", () => {
    const revisionId = pins().capture.revisionId, rect = { revisionId, x: 0, y: 112, width: 1280, height: 720 };
    const topComment = { revisionId, x: 32, y: 1510, width: 1200, height: 270 };
    const moved = { ...rect, y: 200 };
    for (const prior of [state(), { ...state(), player: { correction: moved } }, { ...state(), player: { measured: rect, correction: moved }, topComment }]) {
      const next = { ...prior, player: { ...prior.player, measured: { ...rect, height: 960 } }, topComment: { ...topComment, textRight: 460 } };
      expect(remeasured(prior, next)).toEqual(prior);
      expect(remeasured(prior, { ...next, player: { ...next.player, correction: { ...moved, y: 300 } } })).not.toEqual(prior);
      expect(remeasured(prior, { ...next, frames: [] })).not.toEqual(prior);
    }
  });
  it("clamps applied width without changing preferred width", () => {
    expect(preferredInspectorWidth(undefined)).toBe(360);
    expect(preferredInspectorWidth(1000)).toBe(560);
    expect(preferredInspectorWidth(1)).toBe(260);
    expect(appliedInspectorWidth(520, 800, 300, 8)).toBe(492);
    expect(appliedInspectorWidth(520, 1000, 300, 8)).toBe(520);
    expect(appliedInspectorWidth(520, 500, 300, 8)).toBeNull();
  });
  it("compares the selected page crop with the real output raster", () => {
    const capture = { width: 1920, height: 4320 };
    const crop160 = cropResolution({ width: 160, height: 90 }, 1280, 2880, capture, { width: 1920, height: 1080 });
    expect(crop160).toEqual({ sourceWidth: 240, sourceHeight: 135, outputWidth: 1920, outputHeight: 1080,
      sourcePixelsPerOutputPixel: 0.125, warning: true });

    const fullPage = cropResolution({ width: 1280, height: 720 }, 1280, 2880, capture, { width: 1920, height: 1080 });
    expect(fullPage).toEqual({ sourceWidth: 1920, sourceHeight: 1080, outputWidth: 1920, outputHeight: 1080,
      sourcePixelsPerOutputPixel: 1, warning: false });

    const fullPage4k = cropResolution({ width: 1280, height: 720 }, 1280, 2880, capture, { width: 3840, height: 2160 });
    expect(fullPage4k).toEqual({ sourceWidth: 1920, sourceHeight: 1080, outputWidth: 3840, outputHeight: 2160,
      sourcePixelsPerOutputPixel: 0.5, warning: true });
    expect(cropResolution({ width: 160, height: 90 }, 1280, 2880, capture, undefined)).toBeNull();
  });
});

describe("exact reversible trim projections", () => {
  it("agrees with canonical evaluation at both edges, default fade and empty/through-end support", () => {
    const box = (id: string) => ({ id, x: 0, y: 0, width: 20, height: 20 });
    const input: EvaluationInput = {
      use: { startSeconds: 0, endSeconds: 10 },
      frames: [
        { id: "b", hold: { startSeconds: 6, endSeconds: 8 }, crop: { x: 0, y: 0, width: 640 }, outgoing: "cut" },
        { id: "a", hold: { startSeconds: 1, endSeconds: 3 }, crop: { x: 0, y: 0, width: 640 }, outgoing: "ease" },
        { id: "c", hold: { startSeconds: 8, endSeconds: 9 }, crop: { x: 0, y: 0, width: 640 }, outgoing: "linear" },
      ],
      groups: [
        { id: "a", onSeconds: 2, offSeconds: 4, boxes: [box("1"), box("2")] },
        { id: "open", onSeconds: 3, boxes: [box("3")] },
        { id: "empty", onSeconds: 3, offSeconds: 3, boxes: [box("4")] },
        { id: "early", onSeconds: 2, offSeconds: 2.1, fadeOutSeconds: 0.5, boxes: [box("5")] },
      ],
    };
    const original = structuredClone(input);
    expect(DEFAULT_FADE_SECONDS).toBe(0.3);
    const edges = [0, 1, 2, 2.1, 2.4, 2.6, 3, 4, 4.3, 6, 8, 9, 10];
    for (const startSeconds of edges) for (const endSeconds of edges) {
      if (startSeconds >= endSeconds) continue;
      const use = { startSeconds, endSeconds };
      const items = trimItems(input, use);
      const evaluated = evaluateYouTubePresentation({ ...input, use }, startSeconds);
      for (const [kind, expected] of [["frame", evaluated.frames], ["highlight", evaluated.groups]] as const) {
        expect(items.filter(item => item.kind === kind)).toHaveLength(expected.length);
        for (const e of expected) {
          const item = items.find(x => x.kind === kind && x.id === e.id);
          expect(item?.status).toBe(e.status);
          expect(item?.visibleSeconds).toBe(e.visible ? e.visible.endSeconds - e.visible.startSeconds : undefined);
        }
      }
      expect(items.filter(x => x.kind === "transition").map(x => x.id)).toEqual([["a", "b"], ["b", "c"]]);
    }
    const cut = trimItems(input, { startSeconds: 6, endSeconds: 8 });
    expect(cut.find(x => x.kind === "highlight" && x.id === "a")).toMatchObject({ status: "inactive" });
    expect(cut.find(x => x.kind === "highlight" && x.id === "open")).toMatchObject({ status: "clipped", side: "in" });
    expect(cut.filter(x => x.kind === "transition").map(x => x.status)).toEqual(["inactive", "inactive"]);
    expect(compareTrim(trimItems(input, input.use), cut).notice?.byKind.highlight.excluded).toBe(2);
    expect(input).toEqual(original);
    expect(normalizedSupport(1, 5, { startSeconds: 2, endSeconds: 4 })).toEqual({
      status: "clipped", side: "both", visibleSeconds: 2,
    });
    expect(normalizedSupport(2, 2, { startSeconds: 1, endSeconds: 3 })).toEqual({ status: "inactive" });
    expect(normalizedSupport(3, Infinity, { startSeconds: 2, endSeconds: 4 })).toEqual({ status: "active", visibleSeconds: 1 });
  });

  it("predicts the independently resolved fractional frame clock without drift or boundary guesses", () => {
    const fractional = { ...wordEvidence, frameDuration: q(1001, 24000) };
    const fullBasis = presentationTimeBase(fractional, offset, { startFrame: 0, durationFrames: 96 });
    const asSpan = (basis: typeof fullBasis) => ({
      startSeconds: basis.playerRange.start.numerator / basis.playerRange.start.denominator,
      endSeconds: basis.playerRange.end.numerator / basis.playerRange.end.denominator,
    });
    const footage = asSpan(fullBasis);
    const saved = { min: 0, max: 96, start: 24, end: 60 };
    const base = presentationTimeBase(fractional, offset, { startFrame: 24, durationFrames: 36 });
    for (let start = 0; start < 96; start++) {
      for (const end of [start + 1, 96]) {
        const proposed = proposedInterval(saved, { edge: "range", startFrame: start, endFrame: end });
        expect(proposedUse(base, saved, proposed, footage)).toEqual(asSpan(
          presentationTimeBase(fractional, offset, { startFrame: start, durationFrames: end - start })));
      }
    }
    expect(proposedInterval(saved, { edge: "range", startFrame: 50, endFrame: 50 })).toBeNull();
    expect(proposedInterval(saved, { edge: "range", startFrame: -1, endFrame: 60 })).toBeNull();
    expect(proposedUse(base, saved, { ...saved, max: 95 }, footage)).toBeNull();
    expect(proposedUse(base, saved, saved, { ...footage, endSeconds: footage.endSeconds + 0.001 })).toBeNull();
    expect(proposedUse({ ...base, duration: q(1) }, saved, saved, footage)).toBeNull();
  });

  it("compares actual saved projections, restores authored IDs, and rejects stale ranges, owners and evidence", () => {
    const { head, row, card } = fixture();
    row.payload.youtubePresentation = state();
    const saved = structuredClone(row.payload.youtubePresentation);
    function project(startFrame: number, endFrame: number) {
      row.visualOnlyTiming.selectedSourceRange = { startFrame, durationFrames: endFrame - startFrame };
      const result = projectYouTubePresentation(head, card.rowId, card.payloadId, {
        ...evidence, timing: { status: "word", sourceTrackRole: "english_only",
          sourceBasis: presentationTimeBase(wordEvidence, offset, { startFrame, durationFrames: endFrame - startFrame }) },
      })!;
      return structuredClone(result);
    }
    const before = project(0, 96);
    const range = before.trimRange!;
    expect(range).toMatchObject({ min: 0, max: 96, start: 0, end: 96 });
    expect(trimSnapshot(before)).not.toBeNull();
    const cut = project(72, 96);
    const command = { edge: "range", startFrame: 72, endFrame: 96 } as const;
    const predicted = previewTrim(before, range, command);
    expect(predicted).toEqual(compareTrimProjections(before, cut));
    expect(predicted?.notice?.counts.excluded).toBe(3);
    expect(predicted?.preview.warning).toBe(true);
    const restored = project(0, 96);
    expect(compareTrimProjections(cut, restored)).toEqual(previewTrim(cut, cut.trimRange!, { edge: "reset" }));
    expect(compareTrimProjections(cut, restored)?.notice?.counts.restored).toBe(3);
    expect(compareTrimProjections(cut, restored)?.preview.warning).toBe(false);
    expect(restored.saved).toEqual(saved);
    expect(row.payload.youtubePresentation).toEqual(saved);
    expect(compareTrimProjections(before, restored)?.notice).toBeNull();
    expect(previewTrim(before, { ...range, start: 1 }, command)).toBeNull();
    expect(previewTrim(null, range, command)).toBeNull();
    expect(compareTrimProjections(before, { ...cut, identity: { ...cut.identity, placementId: "other" } })).toBeNull();
    expect(compareTrimProjections(before, { ...cut, trimRange: { ...cut.trimRange!, mediaReferenceId: "other" } })).toBeNull();
    const changed = structuredClone(cut);
    changed.saved!.frames[0]!.crop.width = 800;
    expect(compareTrimProjections(before, changed)).toBeNull();
    const stale = structuredClone(cut);
    if (stale.timing.status !== "word") throw new Error("expected word timing");
    stale.timing.sourceBasis.holds[0]!.text = "changed";
    expect(compareTrimProjections(before, stale)).toBeNull();
    const wrong = structuredClone(before);
    if (wrong.resolution?.status !== "ready") throw new Error("expected ready");
    wrong.resolution.frames[0] = { ...wrong.resolution.frames[0]!, status: "inactive" };
    expect(previewTrim(wrong, range, command)).toBeNull();
    row.payload.youtubePresentation.enabled = false;
    const off = project(0, 96);
    expect(previewTrim(off, range, command)).toEqual({ preview: { status: "disabled", warning: false }, notice: null });
    expect(compareTrimProjections(before, off)).toBeNull();
    expect(previewTrim({ ...before, timing: { status: "cue_only" } }, range, command)).toBeNull();
  });
});

describe("guarded presentation read and immutable capture", () => {
  it("only supplies bytes matching the exact capture revision and digest", () => {
    const raster = captureFixture(pins().capture);
    expect(verifiedCapture(raster.pin, raster)).toMatchObject({ width: 1280, height: 2880, mimeType: "image/png" });
    expect(verifiedCapture({ ...raster.pin, revisionId: researchId(123) }, raster)).toBeNull();
    expect(verifiedCapture({ ...raster.pin, rasterDigest: hash }, raster)).toBeNull();
    expect(verifiedCapture(raster.pin, { ...raster, png: Buffer.from("other") })).toBeNull();
    expect(verifiedCapture(raster.pin, undefined)).toBeNull();
  });
  it("reads only the selected registered PDF through the current and original saved references", async () => {
    const { head, row, card } = fixture();
    const raster = captureFixture(pins().capture);
    row.payload.youtubePresentation = { ...pins(), capture: raster.pin, enabled: true, frames: [], groups: [] };
    const { service, select, selection, pin, manifest, bytes } = presentationPdfFixture(head.document, card.payloadId, raster);
    const principal: PrincipalRef = { principalKind: "user", principalId: researchId(999900) };
    const signal = new AbortController().signal;
    const read = () => readSelectedPresentationPdf(service, select, principal, head.document, row.id, card.payloadId, raster, signal);
    const current = { ...selection.reference, resourceVersionDigest: head.document.liveContentHash };
    expect(await read()).toEqual({ pin, manifest, base64: bytes.toString("base64") });
    expect(select).toHaveBeenCalledExactlyOnceWith(principal, head.document, row.id, card.payloadId, raster.pin, signal);
    expect(service.readPageRepresentationManifest).toHaveBeenCalledExactlyOnceWith(head.document.projectId,
      raster.pin.revisionId, selection.reference, principal);
    expect(service.readPinnedPdfArtifact).toHaveBeenCalledExactlyOnceWith(pin, selection.reference, principal);
    expect(service.validateAuthoringReference).toHaveBeenCalledWith(head.document.projectId, current, principal);

    select.mockResolvedValueOnce(undefined);
    expect(await read()).toBeUndefined();
    service.readPageRepresentationManifest.mockResolvedValueOnce(null);
    expect(await read()).toBeUndefined();
    select.mockResolvedValueOnce({ ...selection, reference: { ...selection.reference, occurrenceId: researchId(999999) } });
    await expect(read()).rejects.toMatchObject({ code: "resource_not_found" });
    select.mockResolvedValueOnce({ ...selection, rasterArtifactId: researchId(999999) });
    await expect(read()).rejects.toMatchObject({ code: "version_conflict" });
    service.validateAuthoringReference.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    await expect(read()).rejects.toMatchObject({ status: 403 });
    service.readPinnedPdfArtifact.mockRejectedValueOnce(new CaptureServiceError("object_verification_unavailable", "Unavailable"));
    expect(await read()).toBeUndefined();
    service.readPinnedPdfArtifact.mockResolvedValueOnce({ manifest, bytes: Buffer.from("changed") });
    expect(await read()).toBeUndefined();
    service.readPinnedPdfArtifact.mockRejectedValueOnce(new CaptureServiceError("resource_not_found", "Refused"));
    await expect(read()).rejects.toMatchObject({ status: 404 });
    const abort = new AbortController();
    select.mockImplementationOnce(() => { abort.abort(); return Promise.resolve(selection); });
    await expect(readSelectedPresentationPdf(service, select, principal, head.document,
      row.id, card.payloadId, raster, abort.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
  it("checks permission, exact saved head and owner, and missing provider without worker calls", async () => {
    const doc = researchStashFixture(false).doc;
    const row = researchOccurrence(990100, false);
    doc.activeDraft.blocks = [row];
    const head = { document: doc, revision: 4, digest: hash };
    const catalog: AuthoringResearchAccess["catalog"] = {
      projects: vi.fn(() => Promise.resolve([{ id: researchCandidate().projectId, name: "synthetic" }])),
      clips: vi.fn(() => Promise.resolve([])), clip: vi.fn(() => Promise.resolve(researchCandidate())),
    };
    const authorizeTimelineProject = vi.fn<AuthoringResearchAccess["authorizeTimelineProject"]>(() => Promise.resolve());
    const research = { catalog, authorizeTimelineProject };
    let latest = head;
    const projects = vi.fn<(request: Request) => Promise<Response>>((request) => Promise.resolve(
      new URL(request.url).pathname.endsWith("/settings") ? new Response(null, { status: 503 }) : Response.json(latest)));
    const config = { projectId: doc.projectId, cwd: "/not-used", mediaRoot: "/not-used", python: "/not-used" };
    const body = { timelineProjectId: doc.projectId, expectedRevision: 4, expectedDigest: hash,
      expectedRowEditRevision: 0, rowId: row.id, payloadId: row.payload.payloadId, action: "presentation" };
    const post = (input: unknown = body, port: PresentationReadPort = {}) => handleResearchMedia(new Request("http://localhost/authoring/research-media", {
      method: "POST", body: JSON.stringify(input),
    }), config, research, projects, "synthetic", port);
    authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
    await expect(post()).rejects.toMatchObject({ status: 403 });
    expect(projects).not.toHaveBeenCalled();
    expect((await post({ ...body, expectedRevision: 3 })).status).toBe(409);
    expect((await post({ ...body, payloadId: researchId(99) })).status).toBe(404);
    expect((await post({ ...body, capture: pins().capture })).status).toBe(400);
    expect(await (await post()).json()).toMatchObject({ captureStatus: "selection_unavailable",
      canEnable: false, canDisable: false, timing: { status: "unavailable" } });
    // Retained authored state is still disableable on an unresolved cut.
    const raster = captureFixture(pins().capture);
    row.payload.youtubePresentation = { ...pins(), capture: raster.pin, enabled: true, frames: [], groups: [] };
    expect(await (await post()).json()).toMatchObject({ captureStatus: "unavailable", canDisable: true });
    const readCapture = vi.fn(() => Promise.resolve(raster));
    const ready = await post(body, { readCapture });
    expect(ready.status).toBe(200);
    expect(await ready.json()).toMatchObject({ captureStatus: "ready", capture: { pin: raster.pin } });
    expect(readCapture).toHaveBeenCalledWith(expect.objectContaining({ id: doc.id }), row.id, row.payload.payloadId, raster.pin, expect.any(AbortSignal));
    const changeHead = () => {
      latest = { ...head, revision: 5 };
      return Promise.resolve(raster);
    };
    expect((await post(body, { readCapture: changeHead })).status).toBe(409);
    latest = head;
    // Revocation while the provider was reading cannot release bytes.
    const revoke = vi.fn(() => {
      authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
      return Promise.resolve(raster);
    });
    await expect(post(body, { readCapture: revoke })).rejects.toMatchObject({ status: 403 });
    const pdfBody = { ...body, action: "presentation_pdf" };
    const absent = await post(pdfBody);
    expect(absent.status).toBe(200);
    expect(absent.headers.get("cache-control")).toBe("no-store");
    expect(await absent.json()).toMatchObject({ status: "unavailable" });
    const pdf = presentationPdfFixture(doc, row.payload.payloadId, raster);
    const principal: PrincipalRef = { principalKind: "user", principalId: researchId(999900) };
    const readSelectedPdf: NonNullable<PresentationReadPort["readSelectedPdf"]> =
      (...args) => readSelectedPresentationPdf(pdf.service, pdf.select, principal, ...args);
    const pdfPort = { readCapture, readSelectedPdf };
    expect((await post({ ...pdfBody, pin: pdf.pin }, pdfPort)).status).toBe(400);
    const readyPdf = await post(pdfBody, pdfPort);
    expect(readyPdf.status).toBe(200);
    expect(readyPdf.headers.get("cache-control")).toBe("no-store");
    expect(await readyPdf.json()).toMatchObject({ status: "ready", pin: pdf.pin, manifest: pdf.manifest,
      base64: pdf.bytes.toString("base64"), identity: { rowId: row.id, payloadId: row.payload.payloadId, revision: 4 } });
    pdf.service.readPinnedPdfArtifact.mockImplementationOnce(() => {
      latest = { ...head, revision: 5 };
      return Promise.resolve({ manifest: pdf.manifest, bytes: pdf.bytes });
    });
    const stalePdf = await post(pdfBody, pdfPort);
    expect(stalePdf.status).toBe(409);
    expect(await stalePdf.json()).not.toHaveProperty("base64");
    latest = head;
    pdf.service.readPinnedPdfArtifact.mockImplementationOnce(() => {
      authorizeTimelineProject.mockRejectedValueOnce(new ProjectAuthError("action_not_allowed", 403));
      return Promise.resolve({ manifest: pdf.manifest, bytes: pdf.bytes });
    });
    await expect(post(pdfBody, pdfPort)).rejects.toMatchObject({ status: 403 });
    pdf.service.readPageRepresentationManifest.mockRejectedValueOnce(new CaptureServiceError("action_not_allowed", "Refused"));
    const deniedPdf = await post(pdfBody, pdfPort);
    expect(deniedPdf.status).toBe(403);
    expect(await deniedPdf.json()).not.toHaveProperty("base64");
    expect(projects.mock.calls.every(([request]) => request.method === "GET")).toBe(true);
  });
});


describe("mounted presentation parent controller", () => {
  function setup(ready = true, empty = false) {
    const { head, row, card } = fixture();
    const raster = captureFixture(pins().capture);
    row.payload.youtubePresentation = { ...state(), capture: raster.pin,
      ...(empty ? { frames: [], groups: [] } : {}) };
    const projection = projectYouTubePresentation(head, card.rowId, card.payloadId, evidence,
      undefined, ready ? raster : undefined)!;
    let current = true;
    const publish = vi.fn(), close = vi.fn(), intent = vi.fn<(value: PresentationEditorIntent) => void>();
    const controller = createPresentationEditorController({ projection, current: () => current, publish, close, intent });
    return { projection, controller, publish, close, intent, stale: () => { current = false; } };
  }

  it("publishes one shared selection for both child snapshots and the inspector, preserving the second box", () => {
    const { controller, projection, publish } = setup();
    const saved = projection.saved!;
    const group = saved.groups[0]!, box = group.boxes[1]!, camera = saved.frames[0]!;
    expect(controller.snapshot().viewport.imageSrc).toBeNull();
    controller.capture("blob:synthetic");
    expect(controller.snapshot().viewport.frames?.[0]?.rect).toEqual({ x: 0, y: 0, width: 640, height: 360 });
    controller.viewportCallbacks.onSelect({ kind: "highlight", id: box.id });
    expect(publish.mock.lastCall?.[0]).toMatchObject({
      selection: { kind: "highlight", id: group.id, boxId: box.id }, item: group,
      viewport: { selectedHighlightId: box.id, selectedFrameId: null },
      timeline: { selected: { kind: "highlight", id: group.id }, sourceTimeSeconds: null, playing: false, clockAvailable: false },
    });
    controller.timelineCallbacks.onSelect({ kind: "highlight", id: group.id });
    expect(controller.snapshot().viewport.selectedHighlightId).toBe(box.id);
    controller.timelineCallbacks.onSelect({ kind: "camera", id: camera.id });
    expect(controller.snapshot()).toMatchObject({ item: camera,
      viewport: { selectedHighlightId: null, selectedFrameId: camera.id },
      timeline: { selected: { kind: "camera", id: camera.id } } });
    const calls = publish.mock.calls.length;
    controller.viewportCallbacks.onSelect({ kind: "highlight", id: group.id });
    expect(publish).toHaveBeenCalledTimes(calls);
    expect(controller.snapshot().viewport.liveRect).toEqual({ ...camera.crop,
      height: camera.crop.width * 9 / 16 });
  });

  it("retains selectable inactive frames and group boxes, including selection across surfaces", () => {
    const { controller, projection, intent } = setup();
    const before = structuredClone(projection.saved);
    const inactive = projection.saved!.frames[1]!;
    const clipped = projection.saved!.frames[0]!;
    controller.capture("blob:synthetic");
    controller.timelineCallbacks.onSelect({ kind: "camera", id: inactive.id });
    const snapshot = controller.snapshot();
    expect(snapshot.selectedLabel?.status).toBe("inactive");
    expect(snapshot.viewport.frames).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: inactive.id, inactive: true, trimStatus: "inactive" }),
      expect.objectContaining({ id: clipped.id, inactive: false, trimStatus: "clipped" }),
    ]));
    expect(snapshot.viewport.selectedFrameId).toBe(inactive.id);
    expect(layoutLane(snapshot.timeline!.holds, snapshot.timeline!.use).find(item => item.item.id === inactive.id))
      .toMatchObject({ item: { id: inactive.id }, status: "inactive", startSeconds: 4.5, endSeconds: 5.5 });
    controller.viewportCallbacks.onSelect({ kind: "frame", id: clipped.id });
    expect(controller.snapshot().selectedLabel?.status).toBe("clipped");
    expect(controller.snapshot().timeline?.selected).toMatchObject({ kind: "camera", id: clipped.id });
    expect(projection.saved).toEqual(before);
    expect(intent).not.toHaveBeenCalled();
  });

  it("keeps zero-duration highlight support as a selectable point and does not invent a fade", () => {
    const { head, row, card } = fixture();
    const raster = captureFixture(pins().capture);
    const authored = state();
    authored.groups[0]!.off = authored.groups[0]!.on;
    row.payload.youtubePresentation = { ...authored, capture: raster.pin };
    const projection = projectYouTubePresentation(head, card.rowId, card.payloadId, evidence, undefined, raster)!;
    const group = authored.groups[0]!;
    const controller = createPresentationEditorController({ projection, current: () => true,
      publish: vi.fn(), intent: vi.fn(), close: vi.fn() });
    controller.capture("blob:synthetic");
    controller.timelineCallbacks.onSelect({ kind: "highlight", id: group.id });
    const snapshot = controller.snapshot();
    expect(snapshot.selectedLabel?.status).toBe("inactive");
    expect(snapshot.timeline?.highlights).toEqual([expect.objectContaining({ id: group.id, status: "inactive",
      startSeconds: 2.5, endSeconds: 2.5 })]);
    expect(snapshot.viewport.highlights?.map(x => [x.id, x.trimStatus])).toEqual(group.boxes.map(box => [box.id, "inactive"]));
  });

  it("routes exact full-cut word references, rejects excluded/occupied/unknown words, and cancels without writes", () => {
    const { controller, projection, intent, close } = setup();
    const before = JSON.stringify(projection);
    controller.capture("blob:synthetic");
    const callback = (value: Parameters<typeof controller.timelineCallbacks.onAdd>[0]) =>
      controller.timelineCallbacks.onAdd(value);
    callback({ kind: "camera", wordId: anchor(1).ref.tokenId }); // occupied
    callback({ kind: "highlight", wordId: anchor(0).ref.tokenId }); // excluded
    callback({ kind: "highlight", wordId: "repeat" }); // label is not an ID
    expect(intent).not.toHaveBeenCalled();
    callback({ kind: "highlight", wordId: anchor(1).ref.tokenId });
    expect(intent).toHaveBeenLastCalledWith({ identity: projection.identity, type: "add", kind: "highlight", anchor: anchor(1) });
    expect(controller.snapshot().pending?.anchor).toEqual(anchor(1));
    controller.cancel();
    expect(intent).toHaveBeenLastCalledWith({ identity: projection.identity, type: "cancel-add", kind: "highlight", anchor: anchor(1) });
    expect(controller.snapshot().pending).toBeNull();
    callback({ kind: "camera", wordId: anchor(2).ref.tokenId });
    expect(controller.snapshot().pending?.anchor).toEqual(anchor(2));
    controller.done();
    expect(intent).toHaveBeenLastCalledWith({ identity: projection.identity, type: "cancel-add", kind: "camera", anchor: anchor(2) });
    expect(close).toHaveBeenCalledTimes(1);
    callback({ kind: "highlight", wordId: anchor(1).ref.tokenId });
    controller.done();
    expect(close).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(projection)).toBe(before);
  });

  it("cancels a versioned geometry sample on Done and ignores stale callbacks and delayed capture", () => {
    const { controller, projection, intent, close, publish, stale } = setup();
    controller.capture("blob:synthetic");
    const frame = projection.saved!.frames[0]!;
    controller.timelineCallbacks.onSelect({ kind: "camera", id: frame.id });
    const sample = { phase: "start" as const, pointerId: 1, hit: { kind: "frame" as const, id: frame.id, role: "nw" as const },
      start: { x: 0, y: 0 }, point: { x: 0, y: 0 }, startScreen: { x: 0, y: 0 }, screenPoint: { x: 0, y: 0 }, scale: 1 };
    controller.viewportCallbacks.onEditIntent(sample);
    expect(intent).toHaveBeenLastCalledWith({ identity: projection.identity, type: "geometry",
      selection: { kind: "camera", id: frame.id }, sample });
    controller.cancel();
    expect(intent.mock.lastCall?.[0]).toMatchObject({ type: "geometry", sample: { phase: "cancel" } });
    stale();
    const publications = publish.mock.calls.length, intents = intent.mock.calls.length;
    controller.capture("blob:late");
    controller.viewportCallbacks.onEditIntent({ ...sample, phase: "end" });
    controller.timelineCallbacks.onAdd({ kind: "highlight", wordId: anchor(1).ref.tokenId });
    controller.done();
    expect(publish).toHaveBeenCalledTimes(publications);
    expect(intent).toHaveBeenCalledTimes(intents);
    expect(close).not.toHaveBeenCalled();
    controller.dispose();
  });

  it("keeps width preference independent of the applied width and resets it; missing capture never enables intents", () => {
    const { controller, intent } = setup(false);
    expect(controller.snapshot()).toMatchObject({ viewport: { imageSrc: null, editable: false, frames: [], highlights: [] },
      timeline: { clockAvailable: false, editable: false } });
    controller.capture("blob:unverified");
    controller.timelineCallbacks.onAdd({ kind: "highlight", wordId: anchor(1).ref.tokenId });
    expect(intent).not.toHaveBeenCalled();
    expect(controller.snapshot().viewport.imageSrc).toBeNull();
    expect(controller.setWidth(560)).toBe(560);
    expect(controller.resize(717)).toBe(409);
    expect(controller.resize(500)).toBeNull();
    expect(controller.resize(1000)).toBe(560);
    expect(controller.setWidth(undefined)).toBe(360);
    expect(controller.resize(717)).toBe(360);
  });

  function editableSetup(sourceEvidence = evidence, initial = state(), selectedRange?: { startFrame: number; endFrame: number }) {
    const { head, row, card } = fixture(selectedRange);
    const raster = captureFixture(pins().capture);
    row.payload.youtubePresentation = { ...initial, capture: raster.pin };
    const projection = projectYouTubePresentation(head, card.rowId, card.payloadId, sourceEvidence, undefined, raster)!;
    let fresh = projection, live = true, id = 991000;
    const commit = vi.fn((before: typeof projection, frames: YouTubePresentationV2["frames"], groups: YouTubePresentationV2["groups"], label: string): Promise<{ ok: true; projection: typeof projection } | { ok: false; message: string }> => {
      expect(before).toBe(fresh);
      expect(label).toBeTruthy();
      row.payload.youtubePresentation = { ...before.saved!, frames, groups };
      row.version++; head.revision++; head.document.rowEditRevision = (head.document.rowEditRevision ?? 0) + 1;
      fresh = projectYouTubePresentation(head, card.rowId, card.payloadId, sourceEvidence, undefined, raster)!;
      return Promise.resolve({ ok: true as const, projection: fresh });
    });
    const intent = vi.fn();
    const controller = createPresentationEditorController({ projection, current: () => live, publish: vi.fn(),
      intent, close: vi.fn(), commit, newId: () => researchId(++id) });
    controller.capture("blob:synthetic");
    const sample = { phase: "start" as const, pointerId: 1, hit: null, start: { x: 50, y: 60 },
      point: { x: 50, y: 60 }, startScreen: { x: 200, y: 240 }, screenPoint: { x: 200, y: 240 }, scale: 4 };
    const draw = () => {
      controller.viewportCallbacks.onEditIntent(sample);
      const end = { ...sample, phase: "end" as const, point: { x: 80, y: 100 }, screenPoint: { x: 320, y: 400 } };
      controller.viewportCallbacks.onEditIntent({ ...end, phase: "move" });
      expect(controller.snapshot().viewport.draftRect).toEqual({ x: 50, y: 60, width: 30, height: 40 });
      controller.viewportCallbacks.onEditIntent(end);
      controller.viewportCallbacks.onEditIntent(end);
    };
    const start = () => controller.timelineCallbacks.onAdd({ kind: "highlight", wordId: anchor(1).ref.tokenId });
    return { controller, commit, projection, sample, draw, start, intent, stale: () => { live = false; } };
  }
  it("previews from the original page crop, returns or cancels without a write, and commits only the final sample", async () => {
    const { controller, projection, commit, stale, intent } = editableSetup();
    const frame = projection.saved!.frames[0]!;
    const before = structuredClone(frame);
    controller.capture("blob:synthetic");
    controller.timelineCallbacks.onSelect({ kind: "camera", id: frame.id });
    const edit = controller.viewportCallbacks.onEditIntent;
    const sample = { phase: "start" as const, pointerId: 1, hit: { kind: "frame" as const, id: frame.id, role: "body" as const },
      start: { x: 100, y: 100 }, point: { x: 100, y: 100 }, startScreen: { x: 0, y: 0 }, screenPoint: { x: 0, y: 0 }, scale: 4 };
    edit(sample);
    edit({ ...sample, phase: "move", point: { x: 200, y: 300 } });
    expect(controller.snapshot().viewport.liveRect).toEqual({ x: 100, y: 200, width: 640, height: 360 });
    expect(controller.snapshot().viewport.frames?.[0]?.rect).toEqual({ x: 100, y: 200, width: 640, height: 360 });
    edit({ ...sample, phase: "move", pointerId: 2, point: { x: 500, y: 600 } });
    expect(controller.snapshot().viewport.liveRect).toMatchObject({ x: 100, y: 200 });
    edit({ ...sample, phase: "end" });
    expect(commit).not.toHaveBeenCalled();
    expect(controller.snapshot().item).toEqual(before);
    edit(sample);
    edit({ ...sample, phase: "move", point: { x: 5000, y: 5000 } });
    expect(controller.snapshot().viewport.liveRect).toEqual({ x: 1240, y: 2840, width: 640, height: 360 });
    edit({ ...sample, phase: "cancel" });
    expect(controller.snapshot().item).toEqual(before);
    expect(commit).not.toHaveBeenCalled();
    const corner = { ...sample, hit: { ...sample.hit, role: "se" as const } };
    edit(corner);
    edit({ ...corner, phase: "move", point: { x: -1000, y: 9000 } });
    expect(controller.snapshot().viewport.liveRect).toEqual({ x: 0, y: 0, width: 160, height: 90 });
    edit({ ...corner, phase: "end", point: { x: 420, y: 9000 } });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.lastCall?.[1]).toEqual([{ ...frame, crop: { x: 0, y: 0, width: 960 } }, projection.saved!.frames[1]]);
    expect(commit.mock.lastCall?.[2]).toEqual(projection.saved!.groups);
    expect(frame).toEqual(before);
    expect(intent).not.toHaveBeenCalled();
    edit({ ...corner, phase: "end", point: { x: 640, y: 100 } });
    expect(commit).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().viewport.liveRect).toEqual({ x: 0, y: 0, width: 960, height: 540 });
    edit(sample);
    edit({ ...sample, phase: "move", point: { x: 140, y: 140 } });
    stale();
    edit({ ...sample, phase: "end", point: { x: 180, y: 180 } });
    controller.deleteCamera();
    controller.dispose();
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("shows the camera catch and live Command bypass from one saved crop, then writes only the terminal result", async () => {
    const { controller, projection, commit } = editableSetup();
    const frame = projection.saved!.frames[0]!;
    controller.timelineCallbacks.onSelect({ kind: "camera", id: frame.id });
    const edit = controller.viewportCallbacks.onEditIntent;
    const sample = { phase: "start" as const, pointerId: 1, hit: { kind: "frame" as const, id: frame.id, role: "body" as const },
      start: { x: 100, y: 100 }, point: { x: 100, y: 100 }, startScreen: { x: 0, y: 0 }, screenPoint: { x: 0, y: 0 }, scale: 4 };
    const near = { ...sample, phase: "move" as const, point: { x: 418, y: 100 }, screenPoint: { x: 1272, y: 0 } };
    edit(sample); edit(near);
    expect(controller.snapshot().viewport).toMatchObject({ cameraGuideX: 640, liveRect: { x: 320, y: 0, width: 640, height: 360 } });
    edit({ ...near, metaKey: true, pointerId: 2 });
    expect(controller.snapshot().viewport.cameraGuideX).toBe(640);
    edit({ ...near, metaKey: true });
    expect(controller.snapshot().viewport).toMatchObject({ cameraGuideX: null, liveRect: { x: 318, y: 0, width: 640, height: 360 } });
    edit({ ...near, metaKey: false });
    expect(controller.snapshot().viewport.cameraGuideX).toBe(640);
    edit({ ...near, phase: "cancel" });
    expect(controller.snapshot().viewport.cameraGuideX).toBeNull();
    expect(controller.snapshot().item).toEqual(frame);
    expect(commit).not.toHaveBeenCalled();
    edit(sample); edit(near);
    controller.capture(null);
    expect(controller.snapshot().viewport.cameraGuideX).toBeNull();
    controller.capture("blob:synthetic");
    edit({ ...near, phase: "end" });
    expect(commit).not.toHaveBeenCalled();
    edit(sample); edit(near);
    edit({ ...near, phase: "end" });
    edit({ ...near, phase: "end" });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.lastCall?.[1]).toEqual([{ ...frame, crop: { x: 320, y: 0, width: 640 } }, projection.saved!.frames[1]]);
    expect(commit.mock.lastCall?.[2]).toEqual(projection.saved!.groups);
    expect(controller.snapshot().viewport.cameraGuideX).toBeNull();
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().viewport.liveRect).toEqual({ x: 320, y: 0, width: 640, height: 360 });
    edit(sample);
    edit({ ...sample, phase: "move", point: { x: 102, y: 100 } });
    expect(controller.snapshot().viewport.cameraGuideX).toBe(640);
    edit({ ...sample, phase: "end", point: { x: 102, y: 100 } });
    expect(commit).toHaveBeenCalledTimes(1); // snapped to the already saved crop
    expect(controller.snapshot().viewport.cameraGuideX).toBeNull();
  });

  it("switches Option-centered resize at the same point and commits the release modifier exactly once", async () => {
    const { controller, projection, commit } = editableSetup();
    const frame = projection.saved!.frames[0]!;
    controller.timelineCallbacks.onSelect({ kind: "camera", id: frame.id });
    const edit = controller.viewportCallbacks.onEditIntent;
    const sample = { phase: "start" as const, pointerId: 4, hit: { kind: "frame" as const, id: frame.id, role: "se" as const },
      start: { x: 640, y: 360 }, point: { x: 640, y: 360 }, startScreen: { x: 0, y: 0 }, screenPoint: { x: 0, y: 0 }, scale: 4 };
    const move = { ...sample, phase: "move" as const, point: { x: 560, y: 315 }, screenPoint: { x: -320, y: -180 } };
    edit(sample); edit(move);
    expect(controller.snapshot().viewport.liveRect).toEqual({ x: 0, y: 0, width: 560, height: 315 });
    edit({ ...move, altKey: true });
    expect(controller.snapshot().viewport.liveRect).toEqual({ x: 80, y: 45, width: 480, height: 270 });
    edit({ ...move, altKey: false });
    expect(controller.snapshot().viewport.liveRect).toEqual({ x: 0, y: 0, width: 560, height: 315 });
    expect(commit).not.toHaveBeenCalled();
    edit({ ...move, phase: "end", altKey: true });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.lastCall?.[1]).toEqual([{ ...frame, crop: { x: 80, y: 45, width: 480 } }, projection.saved!.frames[1]]);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().viewport.liveRect).toEqual({ x: 80, y: 45, width: 480, height: 270 });
  });

  it("snaps a full-source edge from the saved anchor, previews, cancels and commits only once", async () => {
    const { controller, projection, commit, stale } = editableSetup();
    const a = projection.saved!.frames[0]!, b = projection.saved!.frames[1]!;
    controller.capture("blob:synthetic");
    controller.timelineCallbacks.onSelect({ kind: "camera", id: a.id });
    const edge = (sample: Parameters<NonNullable<typeof controller.timelineCallbacks.onHoldEdge>>[0]) => controller.timelineCallbacks.onHoldEdge!(sample);
    const sample = { phase: "start" as const, pointerId: 7, id: a.id, edge: "end" as const, position: 1 };
    edge(sample);
    edge({ ...sample, phase: "move", position: 999 });
    expect(controller.snapshot().item).toMatchObject({ last: anchor(2) });
    expect(controller.snapshot().timeline?.pairs).toEqual([{ from: a.id, to: b.id, gap: 0, canMove: false, effective: "cut" }]);
    expect(projection.saved!.frames[0]!.last).toEqual(anchor(1));
    edge({ ...sample, phase: "end", pointerId: 8, position: 2 });
    expect(commit).not.toHaveBeenCalled();
    edge({ ...sample, phase: "end" });
    expect(commit).not.toHaveBeenCalled();
    expect(controller.snapshot().item).toEqual(a);
    edge(sample);
    edge({ ...sample, phase: "move", position: 2 });
    edge({ ...sample, phase: "cancel", position: 2 });
    expect(commit).not.toHaveBeenCalled();
    edge(sample);
    edge({ ...sample, phase: "end", position: 999 });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.lastCall?.[1]).toEqual([{ ...a, last: anchor(2) }, b]);
    expect(commit.mock.lastCall?.[2]).toEqual(projection.saved!.groups);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    controller.timelineCallbacks.onSelect({ kind: "transition", from: a.id, to: b.id });
    expect(controller.snapshot().transition).toMatchObject({ gap: 0, effective: "cut", canMove: false, duration: 0 });
    controller.setTransition("cut");
    controller.setTransition("linear");
    expect(commit).toHaveBeenCalledTimes(1);
    controller.setEdge(a.id, "end", 1);
    expect(commit).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().transition).toMatchObject({ gap: 1, effective: "ease", canMove: true });
    controller.setTransition("linear");
    expect(commit).toHaveBeenCalledTimes(3);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().transition?.effective).toBe("linear");
    controller.setTransition("linear");
    controller.timelineCallbacks.onSelect({ kind: "transition", from: b.id, to: a.id });
    expect(controller.snapshot().selection).toEqual({ kind: "transition", from: a.id, to: b.id });
    stale();
    controller.setTransition("cut");
    expect(commit).toHaveBeenCalledTimes(3);
  });

  it("selects the incoming pair for later frames and outgoing for the first without replacing camera selection", async () => {
    const initial = state();
    const a = { ...initial.frames[0]!, last: anchor(0) };
    const b = { ...initial.frames[1]!, first: anchor(2), last: anchor(2) };
    const c = { ...initial.frames[1]!, id: researchId(990099) };
    const { controller, commit } = editableSetup(evidence, { ...initial, frames: [c, a, b] });
    const select = (id: string) => controller.timelineCallbacks.onSelect({ kind: "camera", id });
    select(a.id);
    expect(controller.snapshot().transition).toMatchObject({ from: a.id, to: b.id, effective: "ease", gap: 1 });
    expect(controller.snapshot().item).toEqual(a);
    select(b.id);
    expect(controller.snapshot().transition).toMatchObject({ from: a.id, to: b.id, effective: "ease" });
    expect(controller.snapshot().viewport.selectedFrameId).toBe(b.id);
    controller.setTransition("linear");
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.lastCall?.[1]).toEqual([c, { ...a, outgoing: "linear" }, b]);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().selection).toEqual({ kind: "camera", id: b.id });
    expect(controller.snapshot().transition?.effective).toBe("linear");
    controller.setTransition("linear");
    select(c.id);
    expect(controller.snapshot().transition).toMatchObject({ from: b.id, to: c.id, effective: "cut", canMove: false });
    controller.setTransition("ease");
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("keeps synthetic outer endpoints pinned and advances both saved anchors only on an explicit last-start edit", async () => {
    const initial = state();
    const a = initial.frames[0]!;
    const b = { ...initial.frames[1]!, first: anchor(2), last: anchor(2) };
    const { controller, projection, commit } = editableSetup(evidence, { ...initial, frames: [b, a] });
    const select = (id: string) => controller.timelineCallbacks.onSelect({ kind: "camera", id });
    const edge = controller.timelineCallbacks.onHoldEdge!.bind(controller.timelineCallbacks);
    const sample = { phase: "start" as const, pointerId: 11, id: a.id, edge: "start" as const, position: 0 };
    select(a.id);
    expect(controller.snapshot().edgeControls.map(c => c.edge)).toEqual(["end"]);
    edge(sample); edge({ ...sample, phase: "end", position: 1 });
    controller.setEdge(a.id, "start", 1);
    select(b.id);
    expect(controller.snapshot().edgeControls).toMatchObject([{ id: b.id, edge: "start", min: 2, max: 3 }]);
    const end = { ...sample, id: b.id, edge: "end" as const, position: 2 };
    edge(end); edge({ ...end, phase: "end", position: 3 });
    expect(commit).not.toHaveBeenCalled();
    const start = { ...end, edge: "start" as const };
    edge(start); edge({ ...start, phase: "move", position: 99 });
    expect(controller.snapshot().item).toMatchObject({ first: anchor(3), last: anchor(3) });
    expect(projection.saved!.frames[0]).toEqual(b);
    edge({ ...start, phase: "cancel", position: 3 });
    expect(controller.snapshot().item).toEqual(b);
    edge(start); edge({ ...start, phase: "end", position: 99 });
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.lastCall?.[1]).toEqual([{ ...b, first: anchor(3), last: anchor(3) }, a]);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().selection).toEqual({ kind: "camera", id: b.id });
  });

  it("gives a single camera no transition or editable outer edge", () => {
    const initial = state(), a = initial.frames[0]!;
    const { controller, commit } = editableSetup(evidence, { ...initial, frames: [a] });
    controller.timelineCallbacks.onSelect({ kind: "camera", id: a.id });
    expect(controller.snapshot().transition).toBeNull();
    expect(controller.snapshot().edgeControls).toEqual([]);
    controller.setTransition("linear");
    controller.setEdge(a.id, "end", 2);
    expect(commit).not.toHaveBeenCalled();
  });

  it("reports the exact trim transition status without changing its authored duration or type", () => {
    const initial = state();
    const [a, b] = initial.frames;
    const selection = { kind: "transition" as const, from: a!.id, to: b!.id };
    const snapshots = [[60, 96, "inactive"], [0, 60, "inactive"], [0, 96, "active"]] as const;
    let duration: number | undefined;
    for (const [startFrame, endFrame, status] of snapshots) {
      const sourceEvidence: PresentationEvidence = { ...evidence, timing: {
        status: "word", sourceTrackRole: "english_only",
        sourceBasis: presentationTimeBase(wordEvidence, offset, { startFrame, durationFrames: endFrame - startFrame }),
      } };
      const { controller, projection, commit } = editableSetup(sourceEvidence, initial, { startFrame, endFrame });
      controller.timelineCallbacks.onSelect(selection);
      const snapshot = controller.snapshot();
      expect(snapshot.selection).toEqual(selection);
      expect(snapshot.transition).toMatchObject({ status, effective: "ease", canMove: true });
      expect(trimSnapshot(projection)?.find(item => item.kind === "transition")?.status).toBe(status);
      expect(snapshot.transition!.duration).toBeGreaterThan(0);
      duration ??= snapshot.transition!.duration;
      expect(snapshot.transition!.duration).toBe(duration);
      expect(projection.saved!.frames).toEqual(initial.frames);
      expect(commit).not.toHaveBeenCalled();
    }
  });

  it("rejoins actual neighbors using the earlier outgoing and retains source ranks", async () => {
    const { controller, projection, commit } = editableSetup();
    const a = projection.saved!.frames[0]!, b = projection.saved!.frames[1]!;
    controller.capture("blob:synthetic");
    controller.timelineCallbacks.onSelect({ kind: "transition", from: a.id, to: b.id });
    controller.setTransition("linear");
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    controller.timelineCallbacks.onAdd({ kind: "camera", wordId: anchor(2).ref.tokenId });
    const added = commit.mock.lastCall![1].at(-1)!;
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().timeline?.pairs).toMatchObject([
      { from: a.id, to: added.id, effective: "cut" },
      { from: added.id, to: b.id, effective: "cut" },
    ]);
    expect(controller.snapshot().timeline?.holds.find(h => h.id === b.id)?.label).toBe("C");
    controller.deleteCamera();
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().timeline?.pairs).toEqual([{ from: a.id, to: b.id, gap: 1, canMove: true, effective: "linear" }]);
    expect(controller.snapshot().timeline?.holds.find(h => h.id === b.id)?.label).toBe("B");
  });

  it("adds only an eligible camera word and retains its evaluated crop and existing groups", async () => {
    const { controller, projection, commit, intent } = editableSetup();
    const add = (sample: Parameters<typeof controller.timelineCallbacks.onAdd>[0]) => controller.timelineCallbacks.onAdd(sample);
    for (const i of [0, 1, 3]) add({ kind: "camera", wordId: anchor(i).ref.tokenId });
    expect(commit).not.toHaveBeenCalled();
    add({ kind: "camera", wordId: anchor(2).ref.tokenId });
    expect(commit).toHaveBeenCalledTimes(1);
    const [basis, frames, groups, label] = commit.mock.lastCall!;
    expect(basis).toBe(projection);
    expect(frames.at(-1)).toMatchObject({ first: anchor(2), last: anchor(2),
      crop: projection.cameraSamples[anchor(2).ref.tokenId], outgoing: "ease" });
    expect(groups).toEqual(projection.saved!.groups);
    expect(label).toBe("Add camera frame");
    add({ kind: "camera", wordId: anchor(2).ref.tokenId });
    expect(commit).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().selection).toEqual({ kind: "camera", id: frames.at(-1)!.id });
    expect(intent).not.toHaveBeenCalled();
    controller.deleteCamera();
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(commit).toHaveBeenCalledTimes(2);
    expect(commit.mock.lastCall?.[1]).toEqual(projection.saved!.frames);
    expect(commit.mock.lastCall?.[2]).toEqual(projection.saved!.groups);
    expect(controller.snapshot().selection).toBeNull();
  });

  it("adds, swaps, adjusts and resets a framing past the page, one save each, and refuses one that is unavailable", async () => {
    const { controller, projection, commit } = editableSetup();
    const word = anchor(2).ref.tokenId, idle = () => vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    const whole = projection.framings.find(({ key }) => key === "whole_player")!.crop!;
    expect(whole.x).toBeLessThan(0);
    controller.timelineCallbacks.onAdd({ kind: "camera", wordId: word, preset: "whole_player" });
    await idle();
    const added = () => commit.mock.lastCall![1].at(-1)!;
    expect(added()).toMatchObject({ crop: whole, preset: "whole_player", outgoing: "ease", first: anchor(2) });
    expect(projection.saved!.frames).toHaveLength(2);
    controller.setPreset("whole_player");
    controller.setPreset("top_comment"); // not measured on this page
    controller.setPreset("close_up");
    expect(commit).toHaveBeenCalledTimes(1);
    controller.setPreset("details");
    controller.setPreset("video"); // still saving
    await idle();
    expect(commit).toHaveBeenCalledTimes(2);
    expect(added()).toMatchObject({ crop: { x: 0, y: 650, width: 1280 }, preset: "details" });
    expect(commit.mock.lastCall![3]).toBe("Change framing");
    // The middle of the video catches up and down.
    const edit = controller.viewportCallbacks.onEditIntent;
    const drag = { phase: "start" as const, pointerId: 1, hit: { kind: "frame" as const, id: added().id, role: "body" as const },
      start: { x: 600, y: 700 }, point: { x: 600, y: 700 }, startScreen: { x: 0, y: 0 }, screenPoint: { x: 0, y: 0 }, scale: 1 };
    edit(drag);
    edit({ ...drag, phase: "move", point: { x: 660, y: 700 - 533 } });
    expect(controller.snapshot().viewport).toMatchObject({ cameraGuideX: null, cameraGuideY: 472 });
    edit({ ...drag, phase: "end", point: { x: 660, y: 700 - 533 } });
    await idle();
    expect(added()).toMatchObject({ crop: { x: 60, y: 112, width: 1280 }, preset: "details" });
    controller.setPreset("details");
    await idle();
    expect(added().crop).toEqual({ x: 0, y: 650, width: 1280 });
    expect(commit).toHaveBeenCalledTimes(4);
    controller.timelineCallbacks.onSelect({ kind: "highlight", id: projection.saved!.groups[0]!.id });
    controller.setPreset("video");
    expect(commit).toHaveBeenCalledTimes(4);
  });

  it("rejects a clipped first acoustic onset in both the projection and controller while saving the next word", async () => {
    const clippedEvidence = { ...wordEvidence, words: wordEvidence.words.map((word, index) =>
      index === 0 ? { ...word, startMs: 1900, endMs: 2100 } : word) };
    const basis = presentationTimeBase(clippedEvidence, q(-2), { startFrame: 0, durationFrames: 96 });
    const sourceEvidence: PresentationEvidence = { footage: { startSeconds: 0, endSeconds: 4 },
      timing: { status: "word", sourceTrackRole: "english_only", sourceBasis: basis } };
    const { controller, projection, commit, draw, start } = editableSetup(sourceEvidence,
      { ...state(), frames: [], groups: [] }, { startFrame: 0, endFrame: 96 });
    const first = anchor(0).ref.tokenId, next = anchor(1).ref.tokenId;
    const model = validateTimeline(projection.timeline)!;
    expect(model.words[0]).toMatchObject({ id: first, startSeconds: 0, onsetSeconds: -0.1 });
    expect(wordSeek(model, first)).toBe(0);
    expect(wordAction(model, first, "camera", true)).toBe(true);
    expect(wordAction(model, first, "highlight", true)).toBe(false);
    expect(wordAction(model, next, "highlight", true)).toBe(true);
    const displayed = validateTimeline(controller.snapshot().timeline)!;
    expect(wordAction(displayed, first, "highlight", true)).toBe(false);
    expect(wordAction(displayed, next, "highlight", true)).toBe(true);
    controller.timelineCallbacks.onAdd({ kind: "highlight", wordId: first });
    expect(controller.snapshot().pending).toBeNull();
    expect(commit).not.toHaveBeenCalled();
    start(); draw();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.lastCall?.[2]).toEqual([expect.objectContaining({ on: anchor(1) })]);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().timeline?.highlights).toEqual([expect.objectContaining({ startSeconds: 1 })]);
    expect(controller.snapshot().locked).toBe(false);
  });
  it("commits only the terminal draw, appends boxes to the acknowledged group, then removes one or all", async () => {
    const { controller, commit, projection, draw, start } = editableSetup();
    start();
    expect(controller.snapshot().viewport.mode).toBe("draw");
    draw();
    expect(commit).toHaveBeenCalledTimes(1);
    expect(controller.snapshot().busy).toBe(true);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    const selected = controller.snapshot().selection!;
    if (selected.kind !== "highlight") throw new Error("expected highlight");
    expect(controller.snapshot().viewport.imageSrc).toBe("blob:synthetic");
    expect(controller.snapshot().viewport.frames).toHaveLength(projection.saved!.frames.length);
    controller.addBox(); draw();
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(commit).toHaveBeenCalledTimes(2);
    expect(controller.snapshot().selection).toMatchObject({ kind: "highlight", id: selected.id });
    expect(controller.snapshot().item).toMatchObject({ boxes: [{ id: selected.boxId }, { id: researchId(991003) }] });
    controller.remove(true);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().selection).toEqual(selected);
    controller.remove(true);
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().selection).toBeNull();
    expect(commit).toHaveBeenCalledTimes(4);
    expect(commit.mock.lastCall?.[2]).toEqual(projection.saved!.groups);
  });
  it("selects a batch in one save, then appends one union box preserving the acknowledged timing", async () => {
    const { controller, commit, projection, start } = editableSetup();
    controller.setTextStatus("ready", { width: 640, height: 1440 });
    start();
    expect(controller.snapshot()).toMatchObject({ textMode: "text", textShape: "lines", viewport: { mode: "text" } });
    const epoch = controller.snapshot().viewport.textEpoch;
    const text = { text: "first\nsecond", rectangles: [
      { x: 30, y: 50, width: 40, height: 10 }, { x: 30, y: 62, width: 55, height: 10 },
    ] };
    controller.viewportCallbacks.onTextTerminal(epoch, text);
    controller.viewportCallbacks.onTextTerminal(epoch, text);
    expect(commit).toHaveBeenCalledTimes(1);
    const groups = commit.mock.lastCall![2];
    const group = groups.at(-1)!;
    expect(groups.slice(0, -1)).toEqual(projection.saved!.groups);
    expect(commit.mock.lastCall![1]).toEqual(projection.saved!.frames);
    expect(group).toMatchObject({ on: anchor(1), boxes: [
      { x: 60, y: 100, width: 80, height: 20 }, { x: 60, y: 124, width: 110, height: 20 },
    ] });
    expect(group).not.toHaveProperty("text");
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().viewport.highlights?.find(b => b.id === group.boxes[1]!.id)?.hideLabel).toBe(true);
    controller.addBox();
    controller.setTextShape("one");
    controller.viewportCallbacks.onTextTerminal(epoch, text);
    expect(commit).toHaveBeenCalledTimes(1);
    controller.viewportCallbacks.onTextTerminal(controller.snapshot().viewport.textEpoch, text);
    expect(commit).toHaveBeenCalledTimes(2);
    const appended = commit.mock.lastCall![2].at(-1)!;
    expect(appended).toEqual({ ...group, boxes: [...group.boxes,
      expect.objectContaining({ x: 58, y: 98, width: 114, height: 48 })] });
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().locked).toBe(false);
  });

  it("refuses unavailable, canceled, switched, empty, duplicate and stale text terminals without interrupting drawing", async () => {
    const { controller, commit, start, draw, sample, stale } = editableSetup();
    const text = { text: "word", rectangles: [{ x: 30, y: 50, width: 40, height: 10 }] };
    const terminal = (epoch = controller.snapshot().viewport.textEpoch) => controller.viewportCallbacks.onTextTerminal(epoch, text);
    start();
    controller.setTextMode("text");
    terminal();
    expect(controller.snapshot().viewport.mode).toBe("draw");
    controller.setTextStatus("loading");
    controller.viewportCallbacks.onEditIntent(sample);
    controller.setTextStatus("ready", { width: 640, height: 1440 });
    expect(controller.snapshot().viewport.mode).toBe("draw");
    controller.cancel();
    start();
    const first = controller.snapshot().viewport.textEpoch;
    controller.cancel();
    terminal(first);
    start();
    terminal(first);
    const second = controller.snapshot().viewport.textEpoch;
    controller.setTextShape("one");
    terminal(second);
    controller.viewportCallbacks.onTextTerminal(controller.snapshot().viewport.textEpoch, { text: "", rectangles: [] });
    controller.setTextMode("draw");
    terminal();
    expect(commit).not.toHaveBeenCalled();
    draw();
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(commit).toHaveBeenCalledTimes(1);
    start();
    stale();
    terminal();
    expect(commit).toHaveBeenCalledTimes(1);
  });

  it("cancels drafts and ignores late terminal samples, then locks after a refused save", async () => {
    const { controller, commit, start, draw, sample, stale } = editableSetup();
    start(); controller.viewportCallbacks.onEditIntent(sample);
    controller.cancel();
    controller.viewportCallbacks.onEditIntent({ ...sample, phase: "end", point: { x: 80, y: 100 },
      screenPoint: { x: 320, y: 400 } });
    expect(commit).not.toHaveBeenCalled();
    commit.mockResolvedValueOnce({ ok: false, message: "Presentation was not confirmed." });
    start(); draw();
    await vi.waitFor(() => expect(controller.snapshot().locked).toBe(true));
    expect(controller.snapshot().viewport.editable).toBe(false);
    expect(controller.snapshot().message).toBe("Presentation was not confirmed.");
    start(); stale(); controller.remove(false);
    expect(commit).toHaveBeenCalledTimes(1);
  });
  it("moves and resizes the selected box from its original geometry at 400% with one write per gesture", async () => {
    const { controller, commit, projection } = editableSetup();
    const box = projection.saved!.groups[0]!.boxes[1]!;
    controller.viewportCallbacks.onSelect({ kind: "highlight", id: box.id });
    const edit = controller.viewportCallbacks.onEditIntent;
    const move = { phase: "start" as const, pointerId: 2, hit: { kind: "highlight" as const, id: box.id, role: "body" as const },
      start: { x: 100, y: 200 }, point: { x: 100, y: 200 }, startScreen: { x: 400, y: 800 },
      screenPoint: { x: 400, y: 800 }, scale: 4 };
    edit(move);
    const end = { ...move, point: { x: 120, y: 230 }, screenPoint: { x: 480, y: 920 } };
    edit({ ...end, phase: "move" });
    expect(controller.snapshot().viewport.draftRect).toEqual({ x: 120, y: 230, width: 80, height: 90 });
    expect(commit).not.toHaveBeenCalled();
    edit({ ...end, phase: "end" });
    edit({ ...end, phase: "cancel" });
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(commit).toHaveBeenCalledTimes(1);
    const resize = { ...move, pointerId: 3, hit: { ...move.hit, role: "se" as const },
      start: { x: 200, y: 320 }, point: { x: 200, y: 320 } };
    edit(resize);
    edit({ ...resize, phase: "end", point: { x: 205, y: 330 } });
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(commit).toHaveBeenCalledTimes(2);
    expect(controller.snapshot().viewport.highlights?.find(h => h.id === box.id)?.rect).toMatchObject({
      x: 120, y: 230, width: 85, height: 100 });
    expect(controller.snapshot().viewport.selectedHighlightId).toBe(box.id);
  });
  it("previews highlight support with fade and through-end, cancels, and writes one exact terminal proposal", async () => {
    const { controller, projection, commit } = editableSetup();
    const group = projection.saved!.groups[0]!;
    const edge = controller.timelineCallbacks.onHighlightEdge!.bind(controller.timelineCallbacks);
    controller.timelineCallbacks.onSelect({ kind: "highlight", id: group.id });
    const original = controller.snapshot().timeline!.highlights![0]!;
    const sample = { id: group.id, edge: "end" as const, pointerId: 8, wordId: anchor(2).ref.tokenId };
    const move = { ...sample, phase: "move" as const, wordId: anchor(3).ref.tokenId };
    edge({ ...sample, phase: "start" });
    edge({ ...move, pointerId: 9 });
    expect(controller.snapshot().timeline!.highlights![0]).toEqual(original);
    edge(move);
    expect(controller.snapshot().timeline!.highlights![0]).toMatchObject({
      endSeconds: 4.8, edges: { endWordId: anchor(3).ref.tokenId } });
    expect(commit).not.toHaveBeenCalled();
    edge({ ...sample, phase: "move" });
    expect(controller.snapshot().timeline!.highlights![0]).toEqual(original);
    edge({ ...move, wordId: null });
    expect(controller.snapshot().timeline!.highlights![0]).toMatchObject({
      endSeconds: controller.snapshot().timeline!.footage.endSeconds, edges: { endWordId: null } });
    edge({ ...sample, phase: "cancel" });
    expect(controller.snapshot().timeline!.highlights![0]).toEqual(original);
    edge({ ...move, phase: "end" });
    expect(commit).not.toHaveBeenCalled();
    edge({ ...sample, phase: "start" });
    edge(move);
    const draft = controller.snapshot().timeline!.highlights![0];
    edge({ ...move, phase: "end" });
    edge({ ...move, phase: "end" });
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(commit.mock.lastCall?.[2]).toEqual([{ ...group, off: anchor(3) }]);
    expect(controller.snapshot().timeline!.highlights![0]).toEqual(draft);
  });
  it("commits exact selected word-edge and independent fade edits once, not no-ops or stale intents", async () => {
    const { controller, projection, commit, stale } = editableSetup();
    const group = projection.saved!.groups[0]!;
    const edge = controller.timelineCallbacks.onHighlightEdge!.bind(controller.timelineCallbacks);
    controller.timelineCallbacks.onSelect({ kind: "highlight", id: group.id });
    expect(controller.snapshot().timeline?.highlights?.[0]?.edges).toEqual({
      startWordId: anchor(1).ref.tokenId, endWordId: anchor(2).ref.tokenId, fadeOutSeconds: .3,
    });
    expect(controller.snapshot().timeline?.words[3]?.onsetSeconds).toBe(4.5);
    edge({ id: group.id, edge: "end", wordId: anchor(2).ref.tokenId });
    edge({ id: group.id, edge: "start", wordId: "repeat" });
    edge({ id: "wrong", edge: "end", wordId: null });
    expect(commit).not.toHaveBeenCalled();
    edge({ id: group.id, edge: "end", wordId: anchor(3).ref.tokenId });
    edge({ id: group.id, edge: "end", wordId: null }); // busy; not queued
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(commit).toHaveBeenCalledTimes(1);
    expect(controller.snapshot().item).toMatchObject({ off: anchor(3), fadeOutSeconds: .3 });
    expect(commit.mock.lastCall?.[1]).toEqual(projection.saved!.frames);
    controller.timingEdit(group.id, { kind: "fade", field: "fadeIn", direction: 1 });
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().item).toMatchObject({ fadeInSeconds: .4, fadeOutSeconds: .3 });
    controller.timingEdit(group.id, { kind: "fade", field: "fadeOut", direction: -1 });
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().item).toMatchObject({ fadeInSeconds: .4, fadeOutSeconds: .2 });
    edge({ id: group.id, edge: "end", wordId: null });
    await vi.waitFor(() => expect(controller.snapshot().busy).toBe(false));
    expect(controller.snapshot().item).not.toHaveProperty("off");
    expect(controller.snapshot().timeline?.highlights?.[0]?.edges?.endWordId).toBeNull();
    controller.timingEdit(group.id, { kind: "fade", field: "fadeOut", direction: 1 });
    edge({ id: group.id, edge: "end", wordId: null });
    expect(commit).toHaveBeenCalledTimes(4);
    stale();
    edge({ id: group.id, edge: "end", wordId: anchor(2).ref.tokenId });
    expect(commit).toHaveBeenCalledTimes(4);
  });
  it("does not adopt a late refresh after session invalidation", async () => {
    const { controller, commit, start, draw, stale } = editableSetup();
    start(); draw(); stale();
    await Promise.resolve(); await Promise.resolve();
    expect(controller.snapshot().selection).toBeNull();
    expect(commit).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("keeps a ready empty presentation at the canonical top crop without a fake clock", () => {
    const { controller, projection } = setup(true, true);
    controller.capture("blob:synthetic");
    expect(controller.snapshot()).toMatchObject({
      selection: null, item: null, viewport: { frames: [], highlights: [], editable: true,
        liveRect: { x: 0, y: 0, width: projection.pageWidth, height: projection.pageWidth * 9 / 16 } },
      timeline: { sourceTimeSeconds: null, clockAvailable: false, playing: false, holds: [], highlights: [] },
    });
  });
});

describe("placement-local manual highlight proposals", () => {
  const base = timing.status === "word" ? timing.sourceBasis : full;
  const groupId = researchId(990008), boxId = researchId(990009), extraBoxId = researchId(990010);
  const drag = { phase: "end" as const, start: { x: 50, y: 60 }, point: { x: 80, y: 100 },
    startScreen: { x: 200, y: 240 }, screenPoint: { x: 320, y: 400 }, scale: 4 };
  it("binds exact full-cut repeated words, and rejects ambiguous or stale witnesses", () => {
    expect(anchorAt(base, 2)).toEqual(anchor(2));
    expect(anchorIndex(base, anchor(2))).toBe(2);
    expect(anchorIndex(base, { ...anchor(2), ordinal: 1 })).toBeNull();
    expect(anchorIndex(base, { ...anchor(2), text: "other" })).toBeNull();
    expect(anchorIndex(base, { ...anchor(2), ref: { ...anchor(2).ref, trackVersion: 99 } })).toBeNull();
    const ambiguous = structuredClone(base);
    ambiguous.holds[0]!.ref = { ...ambiguous.holds[2]!.ref };
    expect(anchorIndex(ambiguous, anchor(2))).toBeNull();
  });
  it("does not persist an undrawn or canceled draft; creates independent groups and append-only boxes", () => {
    const saved = state();
    const before = structuredClone(saved);
    const target = { kind: "new" as const, anchor: anchor(1) };
    expect(drawHighlight(saved, base, target, { ...drag, phase: "cancel" }, boxId, groupId)).toBeNull();
    expect(drawHighlight(saved, base, target, { ...drag, screenPoint: { x: 206, y: 400 } }, boxId, groupId)).toBeNull();
    expect(drawHighlight(saved, base, target, drag, boxId, saved.frames[0]!.id)).toBeNull();
    const created = drawHighlight(saved, base, target, drag, boxId, groupId)!;
    expect(created.selection).toEqual({ kind: "highlight", id: groupId, boxId });
    expect(created.groups[0]).toBe(saved.groups[0]);
    expect(created.groups[1]).toEqual({ id: groupId, on: anchor(1), fadeInSeconds: 0.3, fadeOutSeconds: 0.3,
      boxes: [{ id: boxId, x: 50, y: 60, width: 30, height: 40 }] });
    const next = { ...saved, groups: created.groups };
    expect(drawHighlight(next, base, { kind: "existing", id: groupId }, drag, boxId.toUpperCase())).toBeNull();
    const appended = drawHighlight(next, base, { kind: "existing", id: groupId }, drag, extraBoxId)!;
    expect(appended.groups[0]).toBe(saved.groups[0]);
    expect(appended.groups[1]!.boxes[0]).toBe(created.groups[1]!.boxes[0]);
    expect(appended.groups[1]!.boxes).toHaveLength(2);
    expect(saved).toEqual(before);
  });
  it("maps logical text once, preserves separate lines and clips only union margin or floating edges", () => {
    const logical = { width: 640, height: 1440 }, page = { width: 1280, height: 2880 };
    const selected = { text: "title and description", rectangles: [
      { x: 10, y: 30, width: 100, height: 12 }, { x: 10, y: 45, width: 60, height: 12 }] };
    expect(selectionBoxes(selected, logical, page, "lines")).toEqual([
      { x: 20, y: 60, width: 200, height: 24 }, { x: 20, y: 90, width: 120, height: 24 }]);
    expect(selectionBoxes(selected, logical, page, "one")).toEqual([{ x: 18, y: 58, width: 204, height: 58 }]);
    expect(selectionBoxes(selected, logical, { ...page, height: 1440 }, "lines")).toBeNull();
    const edge = { ...selected, rectangles: [{ x: 639, y: 1439, width: 1.00000000001, height: 1 }] };
    expect(selectionBoxes(edge, logical, page, "one")).toEqual([{ x: 1276, y: 2876, width: 4, height: 4 }]);
    expect(selectionBoxes({ ...selected, rectangles: [{ x: 0, y: 0, width: 1, height: 1 }] }, logical, page, "one"))
      .toEqual([{ x: 0, y: 0, width: 4, height: 4 }]);
    for (const rect of [{ x: 630, y: 30, width: 30, height: 10 }, { x: -1, y: 30, width: 10, height: 10 },
      { x: 0, y: 0, width: 0, height: 10 }, { x: NaN, y: 0, width: 1, height: 1 }])
      expect(selectionBoxes({ ...selected, rectangles: [rect] }, logical, page, "one")).toBeNull();
    expect(selectionBoxes({ ...selected, rectangles: [] }, logical, page, "lines")).toBeNull();
    expect(selectionBoxes({ ...selected, text: " " }, logical, page, "lines")).toBeNull();
    expect(selectionBoxes(selected, logical, page, "one", -1)).toBeNull();
  });
  it("creates or appends one immutable batch, refuses duplicate IDs, stale anchors and every capacity overflow", () => {
    const saved = state(), before = structuredClone(saved);
    const target = { kind: "new" as const, anchor: anchor(2) };
    const rect = { x: 20, y: 40, width: 0.5, height: 0.25 };
    const rects = [rect, { ...rect, y: 60 }];
    const ids = ["abcdef01-0000-4000-8000-000000000001", extraBoxId];
    const created = selectHighlight(saved, base, target, rects, ids, groupId)!;
    expect(created.groups[0]).toBe(saved.groups[0]);
    expect(created.groups[1]).toEqual({ id: groupId, on: anchor(2), fadeInSeconds: .3, fadeOutSeconds: .3,
      boxes: rects.map((r, i) => ({ ...r, id: ids[i] })) });
    expect(created.selection).toEqual({ kind: "highlight", id: groupId, boxId: ids[0] });
    const existing = { kind: "existing" as const, id: saved.groups[0]!.id };
    const appended = selectHighlight(saved, base, existing, rects, ids)!;
    expect(appended.groups[0]).toEqual({ ...saved.groups[0], boxes: [...saved.groups[0]!.boxes, ...created.groups[1]!.boxes] });
    expect(appended.groups[0]!.boxes[0]).toBe(saved.groups[0]!.boxes[0]);
    expect(saved).toEqual(before);
    expect(selectHighlight(saved, base, target, rects, [ids[0]!, ids[0]!.toUpperCase()], groupId)).toBeNull();
    expect(selectHighlight(saved, base, target, rects, [saved.frames[0]!.id, ids[1]!], groupId)).toBeNull();
    expect(selectHighlight(saved, base, target, rects, ids, ids[0])).toBeNull();
    expect(selectHighlight(saved, base, target, rects, [ids[0]!], groupId)).toBeNull();
    expect(selectHighlight(saved, base, { ...target, anchor: { ...target.anchor, text: "stale" } }, rects, ids, groupId)).toBeNull();
    expect(selectHighlight(saved, base, target, [rect, { ...rect, x: 1280 }], ids, groupId)).toBeNull();
    const group = saved.groups[0]!;
    const makeGroup = (n: number, count: number): YouTubePresentationV2["groups"][number] => {
      const box = (i: number) => ({ ...rect, id: researchId(600000 + n * 100 + i) });
      return { ...group, id: researchId(500000 + n),
        boxes: [box(0), ...Array.from({ length: count - 1 }, (_, i) => box(i + 1))] };
    };
    const near = { ...saved, groups: [makeGroup(0, 98)] };
    const nearTarget = { kind: "existing" as const, id: near.groups[0]!.id };
    expect(selectHighlight(near, base, nearTarget, rects, ids)?.groups[0]?.boxes).toHaveLength(100);
    near.groups[0] = makeGroup(0, 99);
    expect(selectHighlight(near, base, nearTarget, rects, ids)).toBeNull();
    const total = { ...saved, groups: Array.from({ length: 20 }, (_, n) => makeGroup(n, n === 19 ? 98 : 100)) };
    expect(selectHighlight(total, base, target, rects, ids, groupId)?.groups).toHaveLength(21);
    total.groups[19] = makeGroup(19, 99);
    expect(selectHighlight(total, base, target, rects, ids, groupId)).toBeNull();
    const max = { ...saved, groups: Array.from({ length: 500 }, (_, n) => makeGroup(n, 1)) };
    expect(selectHighlight(max, base, target, rects, ids, groupId)).toBeNull();
    expect(selectHighlight(saved, base, target, Array.from({length: 101}, () => rect),
      Array.from({length: 101}, (_, i) => researchId(900000 + i)), groupId)).toBeNull();
  });
  it("uses original geometry at 400%, commits terminal changes only, and distinguishes box from group removal", () => {
    const saved = state();
    const group = saved.groups[0]!, box = group.boxes[1]!;
    const original = structuredClone(saved);
    const move = { ...drag, start: { x: 100, y: 200 }, point: { x: 121.25, y: 231.5 } };
    expect(highlightGeometry(saved, group.id, box.id, { ...move, phase: "move" })).toEqual({
      x: 121.25, y: 231.5, width: 80, height: 90 });
    expect(reviseHighlightBox(saved, group.id, box.id, { ...move, phase: "move" })).toBeNull();
    const moved = reviseHighlightBox(saved, group.id, box.id, move)!;
    expect(moved.groups[0]!.boxes[0]).toBe(group.boxes[0]);
    expect(moved.groups[0]!.boxes[1]).toEqual({ ...box, x: 121.25, y: 231.5 });
    const resized = reviseHighlightBox(saved, group.id, box.id, { ...move, point: { x: 1000, y: 1000 } }, "nw")!;
    expect(resized.groups[0]!.boxes[1]).toEqual({ id: box.id, x: 176, y: 286, width: 4, height: 4 });
    const removed = removeHighlight(saved, group.id, box.id)!;
    expect(removed.groups[0]!.boxes).toEqual([group.boxes[0]]);
    expect(removed.selection).toEqual({ kind: "highlight", id: group.id, boxId: group.boxes[0].id });
    expect(removeHighlight({ ...saved, groups: removed.groups }, group.id, group.boxes[0].id)).toEqual({ groups: [], selection: null });
    expect(removeHighlight(saved, group.id)).toEqual({ groups: [], selection: null });
    expect(saved).toEqual(original);
  });
  it("steps and repairs a legacy tie only when the selected edge is explicitly revised", () => {
    const saved = state();
    const group = saved.groups[0]!;
    group.off = structuredClone(group.on);
    const sibling = { ...structuredClone(group), id: groupId, boxes: [{ ...group.boxes[0], id: boxId }] } as typeof group;
    saved.groups.push(sibling);
    const before = structuredClone(saved);
    expect(highlightTiming(base, group)).toEqual({ start: 1, end: 1, fadeIn: 0.3, fadeOut: 0.3 });
    expect(reviseHighlightTiming(saved, base, group.id, { kind: "start", target: 1 })).toBeNull();
    expect(reviseHighlightTiming(saved, base, group.id, { kind: "end", target: 1 })).toBeNull();
    expect(reviseHighlightTiming(saved, base, group.id, { kind: "end", target: 0 })).toBeNull();
    const fade = reviseHighlightTiming(saved, base, group.id, { kind: "fade", field: "fadeOut", direction: 1 })!;
    expect(fade.groups[0]).toEqual({ ...group, fadeOutSeconds: 0.4 });
    expect(fade.groups[1]).toBe(sibling);
    const later = reviseHighlightTiming(saved, base, group.id, { kind: "end", target: 3 })!;
    expect(later.groups[0]!.off).toEqual(anchor(3));
    const earlier = reviseHighlightTiming(saved, base, group.id, { kind: "start", target: 0 })!;
    expect(earlier.groups[0]!.on).toEqual(anchor(0));
    expect(earlier.groups[0]!.off).toEqual(anchor(1));
    const open = reviseHighlightTiming(saved, base, group.id, { kind: "end", target: "beyond" })!;
    expect(open.groups[0]).not.toHaveProperty("off");
    expect(open.groups[0]!.fadeOutSeconds).toBe(0.3);
    expect(reviseHighlightTiming({ ...saved, groups: open.groups }, base, group.id,
      { kind: "fade", field: "fadeOut", direction: 1 })).toBeNull();
    expect(saved).toEqual(before);
  });
  it("distinguishes final word from beyond, clamps independent fades and rejects stale anchors", () => {
    const saved = state(), group = saved.groups[0]!;
    const later = reviseHighlightTiming(saved, base, group.id, { kind: "end", target: 3 })!;
    expect(later.groups[0]!.off).toEqual(anchor(3));
    expect(reviseHighlightTiming({ ...saved, groups: later.groups }, base, group.id, { kind: "end", target: 3 })).toBeNull();
    const open = reviseHighlightTiming({ ...saved, groups: later.groups }, base, group.id, { kind: "end", target: "beyond" })!;
    expect(open.groups[0]!.off).toBeUndefined();
    group.fadeInSeconds = 2; group.fadeOutSeconds = 0.1;
    expect(reviseHighlightTiming(saved, base, group.id, { kind: "fade", field: "fadeIn", direction: 1 })).toBeNull();
    expect(reviseHighlightTiming(saved, base, group.id, { kind: "fade", field: "fadeOut", direction: -1 })).toBeNull();
    const down = reviseHighlightTiming(saved, base, group.id, { kind: "fade", field: "fadeIn", direction: -1 })!;
    expect(down.groups[0]).toMatchObject({ fadeInSeconds: 1.9, fadeOutSeconds: 0.1 });
    group.on = { ...group.on, ordinal: 2 };
    expect(reviseHighlightTiming(saved, base, group.id, { kind: "end", target: "beyond" })).toBeNull();
  });
  it("preserves both authored durations on edge edits and changes only the selected fade", () => {
    const saved = state(), group = saved.groups[0]!;
    group.fadeInSeconds = .8;
    group.fadeOutSeconds = 1.4;
    const end = reviseHighlightTiming(saved, base, group.id, { kind: "end", target: 3 })!;
    expect(end.groups[0]).toMatchObject({ off: anchor(3), fadeInSeconds: .8, fadeOutSeconds: 1.4 });
    const fade = reviseHighlightTiming(saved, base, group.id, { kind: "fade", field: "fadeIn", direction: 1 })!;
    expect(fade.groups[0]).toMatchObject({ fadeInSeconds: .9, fadeOutSeconds: 1.4 });
  });
  it("constructs only a changed authored command on the exact saved projection", () => {
    const { head, row, card } = fixture();
    row.payload.youtubePresentation = state();
    const projection = projectYouTubePresentation(head, card.rowId, card.payloadId, evidence)!;
    const saved = projection.saved!;
    const proposal = drawHighlight(saved, base, { kind: "new", anchor: anchor(1) }, drag, boxId, groupId)!;
    const id = researchId(990500);
    expect(setAuthoredBody(head.document.projectId, head, card, projection, saved.frames, saved.groups, id)).toBeNull();
    const request = setAuthoredBody(head.document.projectId, head, card, projection, saved.frames, proposal.groups, id)!;
    expect(request).toEqual({ timelineProjectId: head.document.projectId, expectedRevision: head.revision,
      expectedDigest: head.digest, expectedRowEditRevision: head.document.rowEditRevision ?? 0, clientMutationId: id,
      command: { kind: "edit_youtube_presentation", rowId: row.id, payloadId: card.payloadId,
        expectedRowVersion: row.version, expectedSequenceVersion: null, expectedSlotVersion: null,
        edit: { kind: "set_authored", frames: saved.frames, groups: proposal.groups } } });
    expect(setAuthoredBody(head.document.projectId, { ...head, revision: head.revision + 1 },
      card, projection, saved.frames, proposal.groups, id)).toBeNull();
    expect(setAuthoredBody(head.document.projectId, head, { ...card, placementId: groupId },
      projection, saved.frames, proposal.groups, id)).toBeNull();
  });
});
