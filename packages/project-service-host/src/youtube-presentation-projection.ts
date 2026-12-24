import { createHash } from "node:crypto";
import type { DraftOccurrenceReference, PrincipalRef } from "@vera/contracts";
import { pdfPageManifestDigest, readPdfPageManifest, verifyPdfPagePin,
  type PdfPagePinV1, type PdfPageRepresentationManifestV1 } from "@vera/contracts/pdf-page-representation";
import { CaptureServiceError, readPinnedLocalPdfCapture, type CaptureService } from "@vera/public-page-capture";
import { findYouTubePresentationOwnerV2, resolveYouTubePresentationV2, evaluateYouTubePresentation,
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
/** Original protected selection association, supplied only by the trusted provider. */
export type PresentationCaptureSelection = {
  reference: DraftOccurrenceReference;
  rasterArtifactId: string;
  useDecisionId?: string;
};
export type PresentationCaptureSelectionPort = (principal: PrincipalRef, document: ScriptDocumentV2,
  rowId: string, payloadId: string, pin: YouTubePresentationV2["capture"],
  signal: AbortSignal) => Promise<PresentationCaptureSelection | undefined>;
export type PresentationPdf = { pin: PdfPagePinV1; manifest: PdfPageRepresentationManifestV1; base64: string };
type PresentationPdfService = Parameters<typeof readPinnedLocalPdfCapture>[0] &
  Pick<CaptureService, "readPageRepresentationManifest" | "validateAuthoringReference">;
/** Host-owned only. Must authorize the immutable raster for this exact placement;
 * a pin alone proves neither availability nor access to the bytes. */
export type PresentationReadPort = {
  selectedPins?: (document: ScriptDocumentV2, rowId: string, payloadId: string) => Promise<PresentationPins | undefined>;
  readCapture?: (document: ScriptDocumentV2, rowId: string, payloadId: string,
    pin: YouTubePresentationV2["capture"], signal: AbortSignal) => Promise<CaptureRaster | undefined>;
  readSelectedPdf?: (document: ScriptDocumentV2, rowId: string, payloadId: string,
    raster: CaptureRaster, signal: AbortSignal) => Promise<PresentationPdf | undefined>;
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

/** Both the saved occurrence and original protected selection pass the
 * CaptureService reference boundary; a matching digest is not a grant. */
export async function readSelectedPresentationPdf(service: PresentationPdfService, select: PresentationCaptureSelectionPort,
  principal: PrincipalRef, document: ScriptDocumentV2, rowId: string, payloadId: string,
  raster: CaptureRaster, signal: AbortSignal): Promise<PresentationPdf | undefined> {
  signal.throwIfAborted();
  const saved = presentationOwner(document, rowId, payloadId)?.payload.youtubePresentation;
  if (!saved?.enabled) return undefined;
  const verified = verifiedCapture(saved.capture, raster);
  if (!verified) return undefined;
  const selection = await select(principal, document, rowId, payloadId, saved.capture, signal);
  signal.throwIfAborted();
  if (!selection) return undefined;
  const reference: DraftOccurrenceReference = { kind: "draft_occurrence", projectId: document.projectId,
    resourceId: document.id, resourceVersionDigest: document.liveContentHash, occurrenceId: payloadId };
  const original = selection.reference;
  if (original.kind !== reference.kind || original.projectId !== reference.projectId ||
      original.resourceId !== reference.resourceId || original.occurrenceId !== reference.occurrenceId ||
      !/^sha256:[0-9a-f]{64}$/u.test(original.resourceVersionDigest)) {
    throw new CaptureServiceError("resource_not_found", "Unknown selected occurrence.");
  }
  const { captureId, revisionId, rasterDigest } = saved.capture;
  const { projectId } = reference;
  try {
    await service.validateAuthoringReference(projectId, reference, principal);
    const { revision } = await service.getRevision(projectId, revisionId, principal);
    if (revision.projectId !== projectId || revision.revisionId !== revisionId || revision.captureId !== captureId ||
        revision.artifact.artifactId !== selection.rasterArtifactId ||
        revision.artifact.digest !== rasterDigest || revision.artifact.width !== verified.width ||
        revision.artifact.height !== verified.height || revision.artifact.byteLength !== raster.png.byteLength)
      throw new CaptureServiceError("version_conflict", "Selected capture identity changed.");
    if (revision.status === "review_required") {
      if (!selection.useDecisionId) throw new CaptureServiceError("revision_requires_review", "Selected capture requires review.");
      await service.verifyAuthoringUseDecision(projectId, revisionId, selection.useDecisionId, reference, principal);
    } else if (selection.useDecisionId) {
      throw new CaptureServiceError("version_conflict", "Unexpected selected capture use decision.");
    }
    signal.throwIfAborted();
    const retained = await service.readPageRepresentationManifest(projectId, revisionId, original, principal);
    signal.throwIfAborted();
    if (!retained) return undefined;
    let manifest: PdfPageRepresentationManifestV1;
    try { manifest = readPdfPageManifest(retained.manifest); }
    catch { return undefined; }
    if (manifest.projectId !== projectId || manifest.captureId !== captureId || manifest.revisionId !== revisionId ||
        manifest.raster.artifactId !== selection.rasterArtifactId || manifest.raster.digest !== rasterDigest ||
        manifest.raster.width !== verified.width || manifest.raster.height !== verified.height ||
        manifest.raster.byteLength !== raster.png.byteLength ||
        pdfPageManifestDigest(manifest) !== retained.manifestDigest) {
      throw new CaptureServiceError("version_conflict", "Selected representation identity changed.");
    }
    if (manifest.outcome !== "pdf" || manifest.logicalRegion.x !== 0 || manifest.logicalRegion.y !== 0 ||
        manifest.logicalRegion.width * PAGE_HEIGHT !== manifest.logicalRegion.height * PAGE_WIDTH) return undefined;
    const pin: PdfPagePinV1 = { projectId, captureId, revisionId, rasterArtifactId: selection.rasterArtifactId,
      rasterDigest, manifestDigest: retained.manifestDigest, pdfArtifactId: manifest.pdf.artifactId, pdfDigest: manifest.pdf.digest };
    const result = await readPinnedLocalPdfCapture(service, { pin, selectionReferenceDigest: original.resourceVersionDigest,
      ...(selection.useDecisionId && { useDecisionId: selection.useDecisionId }) }, reference, principal);
    try { verifyPdfPagePin(result.manifest, pin, result.bytes); }
    catch { return undefined; }
    await service.validateAuthoringReference(projectId, reference, principal);
    signal.throwIfAborted();
    return { pin, manifest: result.manifest, base64: Buffer.from(result.bytes).toString("base64") };
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof CaptureServiceError && error.code === "object_verification_unavailable") return undefined;
    throw error;
  }
}

export function presentationIdentity(head: PresentationHead, rowId: string, payloadId: string,
  owner: NonNullable<ReturnType<typeof presentationOwner>>) {
  return { projectId: head.document.projectId, documentId: head.document.id, revision: head.revision,
      digest: head.digest, rowEditRevision: head.document.rowEditRevision ?? 0, rowId, payloadId,
      placementId: owner.slot?.id ?? rowId, rowVersion: owner.row.version,
      sequenceVersion: owner.sequence?.version ?? null, slotVersion: owner.slot?.version ?? null,
      researchProjectId: owner.researchClip.researchProjectId, clipId: owner.researchClip.clipId,
      clipVersion: owner.researchClip.clipVersion };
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
  canDisable: boolean;
  durationSeconds: number | null;
  /** Exact saved occurrence range on the verified decoded frame clock. */
  trimRange: { min: number; max: number; start: number; end: number; mediaReferenceId: string } | null;
};

export function projectYouTubePresentation(head: PresentationHead, rowId: string, payloadId: string,
  evidence: PresentationEvidence, selectedPins?: PresentationPins, raster?: CaptureRaster): YouTubePresentationProjection | null {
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
  const binding = owner.frameBinding;
  const range = owner.selectedSourceRange;
  const trimRange = binding && range && timing.status === "word" && timeline ? {
    min: binding.loggedStartFrame, max: binding.loggedEndFrame,
    start: range.startFrame, end: range.startFrame + range.durationFrames,
    mediaReferenceId: binding.mediaReferenceId,
  } : null;
  const player = candidate && validCandidate ? resolveYouTubePlayer(candidate) : null;
  const capture = validCandidate ? verifiedCapture(pins?.capture, raster) : null;
  return {
    identity: presentationIdentity(head, rowId, payloadId, owner),
    saved, timing, resolution, timeline, cameraSamples, staticPreview, trimRange,
    pageWidth: PAGE_WIDTH, pageHeight: PAGE_HEIGHT, capture,
    framings: candidate && player ? youTubeCameraPresets(candidate) : [],
    videoCenterY: player ? player.y + player.height / 2 : null,
    captureStatus: capture ? "ready" as const : pins ? "unavailable" as const : "selection_unavailable" as const,
    canEnable: !saved?.enabled && owner.payload.pictureKind === "clip" && !!owner.frameBinding &&
      !!owner.selectedSourceRange && resolution?.status === "ready" && !!timeline,
    canDisable: saved?.enabled === true,
    durationSeconds: timing.status === "word" || timing.status === "needs_choice"
      ? seconds(timing.sourceBasis.duration) : evidence.durationSeconds ?? null,
  };
}
