import { createHash } from "node:crypto";
import { findYouTubePresentationOwnerV2, isDefaultYouTubeMoveV2, resolveYouTubePresentationV2, evaluateYouTubePresentation,
  DEFAULT_FADE_SECONDS, PAGE_WIDTH, PAGE_HEIGHT, validateScriptDocumentV2, type YouTubePresentationResolutionV2 } from "@vera/contracts/authoring-v2";
import type { ResearchPresentationTiming, PresentationTime } from "@vera/contracts/research-presentation-timing";
import type { ScriptDocumentV2, YouTubePresentationV2 } from "@vera/contracts/v2";
import { youTubeCameraPresets, type YouTubeCameraPreset } from "@vera/contracts/youtube-camera-presets";
import { resolveYouTubePlayer } from "@vera/contracts/youtube-page-composite";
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
  evidence: PresentationEvidence, selectedPins?: PresentationPins, raster?: CaptureRaster, watchCaptureEnabled = false): YouTubePresentationProjection | null {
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
  const resolution = candidate && validCandidate ? resolveYouTubePresentationV2(candidate, timing) : null;
  const use = timing.status === "word" || timing.status === "needs_choice" ? span(timing.sourceBasis.playerRange) : null;
  let timeline: ReturnType<typeof validateTimeline> = null;
  const cameraSamples: YouTubePresentationProjection["cameraSamples"] = {};
  let staticPreview: ReturnType<typeof evaluateYouTubePresentation> | null = null;
  if (timing.status === "word" && footage && use && resolution?.status === "ready") {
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
  const trimRange = binding && range && (defaultMove || (timing.status === "word" && timeline)) ? {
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
