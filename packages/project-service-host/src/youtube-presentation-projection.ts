import { createHash } from "node:crypto";
import { findYouTubePresentationOwnerV2, isDefaultYouTubeMoveV2, resolveYouTubePresentationV2, evaluateYouTubePresentation,
  DEFAULT_FADE_SECONDS, PAGE_WIDTH, PAGE_HEIGHT, validateScriptDocumentV2, type YouTubePresentationResolutionV2, youtubePresentationModeV2, youtubeNarrationCoverageV2, spokenTokensV2 } from "@vera/contracts/authoring-v2";
import type { ResearchPresentationTiming, PresentationTime } from "@vera/contracts/research-presentation-timing";
import type { ScriptDocumentV2, YouTubePresentationV2 } from "@vera/contracts/v2";
import { youTubeCameraPresets, type YouTubeCameraPreset } from "@vera/contracts/youtube-camera-presets";
import { resolveYouTubePlayer } from "@vera/contracts/youtube-page-composite";
import type { PreviewPlanV2 } from "@vera/contracts/preview-plan-v2";
import { planYouTubeNarrationTiming, youtubeVisibleRanges, type YouTubeNarrationPlan } from "@vera/contracts/youtube-narration-timing";
import { evaluateYouTubeCamera } from "@vera/contracts/youtube-presentation-evaluator";
import { validateTimeline, wordAction, type SourceSpan, type TimelineInput } from "../browser/next/youtube-timeline-model.js";

export type PresentationPins = Pick<YouTubePresentationV2, "capture" | "template"> & {
  /** Player measured on this capture, in page units; saved when the page is turned on. */
  measuredPlayer?: NonNullable<YouTubePresentationV2["player"]>["measured"];
  /** The first comment on this capture; absent when none was measured. */
  measuredComment?: YouTubePresentationV2["topComment"];
};
export type PresentationHead = { revision: number; digest: string; document: ScriptDocumentV2 };
export type PresentationEvidence = { timing: ResearchPresentationTiming; footage: SourceSpan | null; durationSeconds?: number };
export type CaptureRaster = { pin: YouTubePresentationV2["capture"]; png: Uint8Array };
/** Host-owned only. Must authorize the immutable raster for this exact placement;
 * a pin alone proves neither availability nor access to the bytes. */
export type PresentationReadPort = {
  watchCaptureEnabled?: boolean;
  selectedPins?: (document: ScriptDocumentV2, rowId: string, payloadId: string) => Promise<PresentationPins | undefined>;
  readCapture?: (document: ScriptDocumentV2, rowId: string, payloadId: string,
    pin: YouTubePresentationV2["capture"], signal: AbortSignal) => Promise<CaptureRaster | undefined>;
};

export function presentationOwner(document: ScriptDocumentV2, rowId: string, payloadId: string) {
  const owner = findYouTubePresentationOwnerV2(document, rowId, payloadId);
  // Only owners supported by the existing shared occurrence Footage/trim panel.
  if (!owner || document.stashGroups?.some(group => group.rowIds.includes(rowId)) ||
      (owner.row.type === "visual_only" && owner.row.payload.payloadId !== payloadId)) return undefined;
  return owner;
}

const seconds = (q: PresentationTime) => q.numerator / q.denominator;
const span = (range: { start: PresentationTime; end: PresentationTime }): SourceSpan =>
  ({ startSeconds: seconds(range.start), endSeconds: seconds(range.end) });

export function verifiedCapture(pin: YouTubePresentationV2["capture"] | undefined, raster: CaptureRaster | undefined) {
  const bytes = raster && Buffer.from(raster.png);
  if (!pin || !raster || !bytes || bytes.length < 45 || bytes.length > 32 * 1024 * 1024 ||
      pin.captureId !== raster.pin.captureId || pin.revisionId !== raster.pin.revisionId ||
      pin.rasterDigest !== raster.pin.rasterDigest ||
      "sha256:" + createHash("sha256").update(bytes).digest("hex") !== pin.rasterDigest ||
      !bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) ||
      bytes.readUInt32BE(8) !== 13 || bytes.toString("ascii", 12, 16) !== "IHDR" ||
      !bytes.subarray(-12).equals(Buffer.from([0, 0, 0, 0, 73, 69, 78, 68, 174, 66, 96, 130]))) return null;
  const width = bytes.readUInt32BE(16), height = bytes.readUInt32BE(20);
  if (!width || !height || width > 8192 || height > 16384 ||
      width * PAGE_HEIGHT !== height * PAGE_WIDTH) return null;
  return { pin, width, height, mimeType: "image/png" as const, base64: bytes.toString("base64") };
}

export type YouTubePresentationProjection = {
  identity: { projectId: string; documentId: string; revision: number; digest: string;
    rowEditRevision: number; rowId: string; payloadId: string; placementId: string;
    rowVersion: number; sequenceVersion: number | null; slotVersion: number | null;
    researchProjectId: string; clipId: string; clipVersion: number };
  saved: YouTubePresentationV2 | null;
  timing: ResearchPresentationTiming;
  resolution: YouTubePresentationResolutionV2 | null;
  timeline: TimelineInput | null;
  /** Editor-only program clock. Never used as Research source or Build evidence. */
  narrationClock?: {
    plan: Extract<YouTubeNarrationPlan, { status: "ready" }> | null;
    frameRate: PreviewPlanV2["frameRate"] | null;
    editorResolution: Extract<YouTubePresentationResolutionV2, { status: "ready" }> | null;
    staleIds: string[];
  };
  cameraSamples: Record<string, ReturnType<typeof evaluateYouTubeCamera>["crop"]>;
  staticPreview: ReturnType<typeof evaluateYouTubePresentation> | null;
  pageWidth: number;
  pageHeight: number;
  /** The four framings for this page (#2004), and the middle of its video. */
  framings: YouTubeCameraPreset[];
  videoCenterY: number | null;
  outputRaster?: { width: number; height: number };
  capture: ReturnType<typeof verifiedCapture>;
  captureStatus: "ready" | "unavailable" | "selection_unavailable";
  canEnable: boolean;
  canAcquireCapture: boolean;
  canDisable: boolean;
  durationSeconds: number | null;
  /** Exact saved occurrence range on the verified decoded frame clock. */
  trimRange: { min: number; max: number; start: number; end: number; mediaReferenceId: string } | null;
};

export function projectYouTubePresentation(head: PresentationHead, rowId: string, payloadId: string,
  evidence: PresentationEvidence, selectedPins?: PresentationPins, raster?: CaptureRaster, preview?: PreviewPlanV2, watchCaptureEnabled = false): YouTubePresentationProjection | null {
  const owner = presentationOwner(head.document, rowId, payloadId);
  if (!owner) return null;
  const saved = owner.payload.youtubePresentation ?? null;
  const pins = saved ?? selectedPins;
  const candidate: YouTubePresentationV2 | null = saved ?? (pins ? {
    enabled: false, capture: pins.capture, template: pins.template, frames: [], groups: [],
  } : null);
  // The same document validation used for the real gesture rejects malformed
  // server selection pins. Never advertise a candidate the save cannot accept.
  let validCandidate = false;
  if (candidate) {
    const copy = structuredClone(head.document);
    presentationOwner(copy, rowId, payloadId)!.payload.youtubePresentation = candidate;
    validCandidate = validateScriptDocumentV2(copy).valid;
  }
  const { timing, footage } = evidence;
  const defaultMove = !!candidate && validCandidate && isDefaultYouTubeMoveV2(candidate) &&
    !(timing.status === "unavailable" && ["unbound_range", "invalid_range"].includes(timing.reason));
  const narrated = youtubePresentationModeV2(saved ?? undefined,
    owner.row.type === "narration" && spokenTokensV2(owner.row).length > 0) === "narration";
  let resolution = candidate && validCandidate && !narrated ? resolveYouTubePresentationV2(candidate, timing) : null;
  let narrationClock: YouTubePresentationProjection["narrationClock"];
  const use = timing.status === "word" || timing.status === "needs_choice" ? span(timing.sourceBasis.playerRange) : null;
  let timeline: ReturnType<typeof validateTimeline> = null;
  const cameraSamples: YouTubePresentationProjection["cameraSamples"] = {};
  let staticPreview: ReturnType<typeof evaluateYouTubePresentation> | null = null;
  if (!narrated && timing.status === "word" && footage && use && resolution?.status === "ready") {
    const { input, frames, groups } = resolution;
    const laneLabel = (items: typeof frames, id: string) => {
      const { label, status } = items.find(item => item.id === id)!;
      return { label, status };
    };
    timeline = validateTimeline({
      footage, use,
      words: timing.sourceBasis.holds.map(h => ({ id: h.ref.tokenId, text: h.text, ...span(h.loggedHold),
        onsetSeconds: seconds(h.playerOnset) })),
      holds: input.frames.map(f => ({ id: f.id, ...laneLabel(frames, f.id), ...f.hold })),
      highlights: input.groups.flatMap(g => {
        // Display only the support within the full cut; keep authored refs in saved state.
        const startSeconds = Math.max(footage.startSeconds, g.onSeconds);
        const endSeconds = Math.min(footage.endSeconds, g.offSeconds === undefined ? Infinity :
          g.offSeconds === g.onSeconds ? g.onSeconds : g.offSeconds + (g.fadeOutSeconds ?? DEFAULT_FADE_SECONDS));
        return endSeconds >= startSeconds ? [{ id: g.id, ...laneLabel(groups, g.id), startSeconds, endSeconds }] : [];
      }),
    });
    if (timeline) {
      staticPreview = evaluateYouTubePresentation(input, use.startSeconds);
      for (const word of timeline.words) {
        if (wordAction(timeline, word.id, "camera", true))
          cameraSamples[word.id] = evaluateYouTubeCamera(input, word.startSeconds).crop;
      }
    }
  }
  if (narrated) {
    narrationClock = { plan: null, frameRate: preview?.frameRate ?? null, editorResolution: null, staleIds: [] };
    if (candidate && validCandidate && owner.row.type === "narration" && owner.slot && preview?.documentId === head.document.id) {
      const row = owner.row;
      const picture = preview.pictures.find(item => item.id === owner.slot.id && item.rowId === row.id && item.payloadId === payloadId);
      const words = preview.rows.find(item => item.rowId === row.id);
      if (picture && words) {
        const coverage = youtubeNarrationCoverageV2(head.document, rowId, owner.slot.id, payloadId);
        const options = { row, coverage, words: words.words, picture,
          visible: youtubeVisibleRanges(picture, preview.pictures.filter(item => picture.layer === "main" && item.rowId === rowId && item.layer === "cutaway")),
          frameRate: preview.frameRate, timing: words.wordTiming === "measured" ? picture.timing : "estimated" as const };
        const result = planYouTubeNarrationTiming({ ...options, state: candidate });
        // The full resolution stays in review. A separate editing projection
        // exposes only the valid cues so the user can repair a stale cue without
        // dropping unrelated saved work or pretending the full plan is ready.
        const staleIds = result.status === "review" ? [...new Set(result.issues.map(issue => issue.id))] : [];
        const editing = result.status === "ready" ? result : planYouTubeNarrationTiming({ ...options, state: {
          ...candidate, narration: {
            frames: (candidate.narration?.frames ?? []).filter(frame => !staleIds.includes(frame.id)),
            groups: (candidate.narration?.groups ?? []).filter(group => !staleIds.includes(group.id)),
          },
        } });
        narrationClock.staleIds = staleIds;
        if (result.status === "review") resolution = result;
        if (editing.status === "ready") {
          const input = editing.input;
          const sample = evaluateYouTubePresentation(input, input.use.startSeconds);
          const labels = (items: typeof sample.frames, ids: string[]) => ids.map((id, index) => ({
            ...items.find(item => item.id === id)!, rank: index + 1, label: String(index + 1),
          }));
          const frames = labels(sample.frames, [...input.frames].sort((a, b) => a.hold.startSeconds - b.hold.startSeconds).map(frame => frame.id));
          const groups = labels(sample.groups, [...input.groups].sort((a, b) => a.onSeconds - b.onSeconds).map(group => group.id));
          const editorResolution = { status: "ready" as const, input, frames, groups };
          narrationClock = { ...narrationClock, plan: editing, editorResolution };
          if (result.status === "ready") resolution = editorResolution;
          const sec = (frame: number) => frame * preview.frameRate.denominator / preview.frameRate.numerator;
          timeline = validateTimeline({
            clock: "narration", footage: input.use, use: input.use,
            words: editing.words.map(word => ({ id: word.tokenId, text: word.text, startSeconds: sec(word.startFrame),
              endSeconds: sec(word.endFrame), onsetSeconds: sec(word.startFrame) })),
            holds: input.frames.map(frame => ({ ...frames.find(item => item.id === frame.id)!, ...frame.hold })),
            highlights: input.groups.map(group => ({
              ...groups.find(item => item.id === group.id)!, startSeconds: group.onSeconds,
              endSeconds: Math.min(input.use.endSeconds, group.offSeconds === undefined ? Infinity :
                group.offSeconds === group.onSeconds ? group.onSeconds : group.offSeconds + (group.fadeOutSeconds ?? DEFAULT_FADE_SECONDS)),
            })),
          });
          if (timeline) {
            staticPreview = sample;
            for (const word of timeline.words) if (wordAction(timeline, word.id, "camera", true))
              cameraSamples[word.id] = evaluateYouTubeCamera(input, word.startSeconds).crop;
          }
        }
      }
    }
    resolution ??= { status: "review", issues: [{ id: "presentation", edge: "narration", reason: "invalid_timing" }] };
  }
  // New acquisition requires a verified positive range, without inventing word timing.
  const validUntimedRange = timing.status !== "word" &&
    !(timing.status === "unavailable" && ["unbound_range", "invalid_range"].includes(timing.reason)) &&
    typeof evidence.durationSeconds === "number" && Number.isFinite(evidence.durationSeconds) && evidence.durationSeconds > 0;
  // The default camera never moves, so any instant of any range shows it.
  if (!staticPreview && defaultMove) {
    staticPreview = evaluateYouTubePresentation({ use: { startSeconds: 0, endSeconds: 1 }, frames: [], groups: [] }, 0);
  }
  const binding = owner.frameBinding;
  const range = owner.selectedSourceRange;
  const trimRange = binding && range && (defaultMove || narrated || (timing.status === "word" && timeline)) ? {
    min: binding.loggedStartFrame, max: binding.loggedEndFrame,
    start: range.startFrame, end: range.startFrame + range.durationFrames,
    mediaReferenceId: binding.mediaReferenceId,
  } : null;
  const player = candidate && validCandidate ? resolveYouTubePlayer(candidate) : null;
  const capture = validCandidate ? verifiedCapture(pins?.capture, raster) : null;
  return {
    identity: { projectId: head.document.projectId, documentId: head.document.id, revision: head.revision,
      digest: head.digest, rowEditRevision: head.document.rowEditRevision ?? 0, rowId, payloadId,
      placementId: owner.slot?.id ?? rowId, rowVersion: owner.row.version,
      sequenceVersion: owner.sequence?.version ?? null, slotVersion: owner.slot?.version ?? null,
      researchProjectId: owner.researchClip.researchProjectId, clipId: owner.researchClip.clipId,
      clipVersion: owner.researchClip.clipVersion },
    saved, timing, resolution, timeline, cameraSamples, staticPreview, trimRange,
    ...(narrationClock && { narrationClock }),
    pageWidth: PAGE_WIDTH, pageHeight: PAGE_HEIGHT, capture,
    framings: candidate && player ? youTubeCameraPresets(candidate) : [],
    videoCenterY: player ? player.y + player.height / 2 : null,
    captureStatus: capture ? "ready" as const : pins ? "unavailable" as const : "selection_unavailable" as const,
    canEnable: !saved?.enabled && owner.payload.pictureKind === "clip" && !!owner.frameBinding &&
      !!owner.selectedSourceRange && (defaultMove || (resolution?.status === "ready" && !!timeline)),
    canAcquireCapture: !saved && !pins && watchCaptureEnabled && owner.payload.pictureKind === "clip" &&
      !!binding && !!range && (timing.status === "word" || validUntimedRange),
    canDisable: saved?.enabled === true,
    durationSeconds: timing.status === "word" || timing.status === "needs_choice"
      ? seconds(timing.sourceBasis.duration) : evidence.durationSeconds ?? null,
  };
}
