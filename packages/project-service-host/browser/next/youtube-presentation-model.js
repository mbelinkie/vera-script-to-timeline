import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";

// UI-only state. The host owns eligibility, timing and capture evidence.
export const DEFAULT_INSPECTOR_WIDTH = 360;
// Below one source pixel per output pixel the compositor must enlarge the
// crop, so its text and raster details may look soft at the project output.
const SOFT_CROP_WARNING_SOURCE_PIXELS_PER_OUTPUT_PIXEL = 1;

/**
 * Compare the pixels in a page crop with the project's actual output raster.
 * This deliberately uses page and capture dimensions, never the editor's
 * zoom, pan or CSS viewport size.
 */
export function cropResolution(crop, pageWidth, pageHeight, capture, outputRaster) {
  if (![crop?.width, crop?.height, pageWidth, pageHeight, capture?.width, capture?.height,
    outputRaster?.width, outputRaster?.height].every(value => Number.isFinite(value) && value > 0)) return null;
  const sourceWidth = capture.width * crop.width / pageWidth;
  const sourceHeight = capture.height * crop.height / pageHeight;
  const sourcePixelsPerOutputPixel = Math.min(sourceWidth / outputRaster.width, sourceHeight / outputRaster.height);
  if (![sourceWidth, sourceHeight, sourcePixelsPerOutputPixel].every(value => Number.isFinite(value) && value > 0)) return null;
  return { sourceWidth, sourceHeight, outputWidth: outputRaster.width, outputHeight: outputRaster.height,
    sourcePixelsPerOutputPixel,
    warning: sourcePixelsPerOutputPixel < SOFT_CROP_WARNING_SOURCE_PIXELS_PER_OUTPUT_PIXEL };
}

export function preferredInspectorWidth(value) {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.max(260, Math.min(560, Math.round(value)))
    : DEFAULT_INSPECTOR_WIDTH;
}
export function appliedInspectorWidth(preferred, available, minimumCanvas, dividerWidth) {
  if (![available, minimumCanvas, dividerWidth].every(Number.isFinite) ||
      available < 0 || minimumCanvas < 0 || dividerWidth < 0) return null;
  const room = Math.floor(available - minimumCanvas - dividerWidth);
  return room < 260 ? null : Math.min(preferredInspectorWidth(preferred), room);
}

export function placementSummary(saved, resolution, durationSeconds) {
  const duration = Number.isFinite(durationSeconds) && durationSeconds > 0
    ? durationSeconds.toFixed(1) + " s" : null;
  const total = saved ? saved.frames.length + saved.groups.length : 0;
  if (!saved?.enabled) return { state: total ? "kept" : "off", total, duration };
  // The default camera has no words to review, timed or not.
  if (total && resolution?.status !== "ready") return { state: "review", total, duration };
  const count = items => (items ?? []).filter(p => p.status === "active" || p.status === "clipped").length;
  return { state: total ? "active" : "empty", duration,
    frames: { active: count(resolution?.frames), total: saved.frames.length },
    groups: { active: count(resolution?.groups), total: saved.groups.length } };
}

// Research times a logged clip's words overnight. A cut with no word clock was
// made before that; any other gap in the evidence will not fix itself by waiting.
export function timingPending(projection) {
  return projection?.timing?.status === "unavailable" && projection.timing.reason === "missing_clock";
}

// A viewport box is not a timeline group; never identify either by its label.
export function selectionFromViewport(hit, saved) {
  if (!hit || !saved) return null;
  if (hit.kind === "frame") return saved.frames.some(f => f.id === hit.id)
    ? { kind: "camera", id: hit.id } : null;
  if (hit.kind !== "highlight") return null;
  const groups = saved.groups.filter(g => g.boxes.some(b => b.id === hit.id));
  return groups.length === 1 ? { kind: "highlight", id: groups[0].id, boxId: hit.id } : null;
}
export function reconcileSelection(selection, saved) {
  if (!selection || !saved) return null;
  if (selection.kind === "camera") return saved.frames.some(f => f.id === selection.id)
    ? { kind: "camera", id: selection.id } : null;
  if (selection.kind === "transition") {
    const ordered = [...saved.frames].sort((a,b) => a.first.ordinal-b.first.ordinal);
    const i = ordered.findIndex(f => f.id === selection.from);
    return i >= 0 && ordered[i+1]?.id === selection.to
      ? { kind: "transition", from: selection.from, to: selection.to } : null;
  }
  if (selection.kind !== "highlight") return null;
  const group = saved.groups.find(g => g.id === selection.id);
  const box = group?.boxes.find(b => b.id === selection.boxId) ?? group?.boxes[0];
  return box ? { kind: "highlight", id: group.id, boxId: box.id } : null;
}
export function selectionFromTimeline(hit, previous, saved) {
  if (!hit) return null;
  return reconcileSelection(hit.kind === "highlight" && previous?.kind === "highlight" &&
    previous.id === hit.id ? previous : hit, saved);
}
export function viewportSelection(selection, saved) {
  const current = reconcileSelection(selection, saved);
  return { selectedFrameId: current?.kind === "camera" ? current.id : null,
    selectedHighlightId: current?.kind === "highlight" ? current.boxId : null };
}

// Read and write requests share the exact acknowledged occurrence basis. This
// constructor is not authorization; the server independently resolves it.
export function presentationReadBody(projectId, head, card) {
  if (!head?.document || head.document.projectId !== projectId || !card?.rowId || !card.payloadId ||
      !Number.isSafeInteger(head.revision) || head.revision < 0 ||
      !/^sha256:[a-f0-9]{64}$/.test(head.digest) ||
      !Number.isSafeInteger(head.document.rowEditRevision ?? 0) || (head.document.rowEditRevision ?? 0) < 0) return null;
  if (!(card.kind === "visual_only" && card.placementId === card.rowId || card.kind === "primary")) return null;
  return { timelineProjectId: projectId, expectedRevision: head.revision, expectedDigest: head.digest,
    expectedRowEditRevision: head.document.rowEditRevision ?? 0, rowId: card.rowId,
    payloadId: card.payloadId, action: "presentation" };
}
export function matchesPresentationProjection(head, card, projection) {
  const request = presentationReadBody(head?.document?.projectId, head, card);
  const identity = projection?.identity;
  if (!request || !identity || identity.projectId !== request.timelineProjectId ||
      identity.documentId !== head.document.id || identity.revision !== request.expectedRevision ||
      identity.digest !== request.expectedDigest || identity.rowEditRevision !== request.expectedRowEditRevision ||
      identity.rowId !== card.rowId || identity.payloadId !== card.payloadId ||
      identity.placementId !== card.placementId) return false;
  const row = head.document.activeDraft?.blocks?.find(b => b.id === card.rowId);
  if (!row || row.version !== identity.rowVersion ||
      (card.kind === "visual_only" ? row.type !== "visual_only" : row.type !== "narration")) return false;
  const sequence = row.type === "narration" ? row.primaryVisualSequence : null;
  const slot = sequence?.slots?.find(s => s.id === card.placementId && s.kind === "content");
  const payload = row.type === "visual_only" ? row.payload : slot?.payload;
  const pin = row.type === "visual_only" ? row.researchClip : payload?.researchClip;
  return payload?.payloadId === card.payloadId && !!pin &&
    identity.sequenceVersion === (sequence?.version ?? null) && identity.slotVersion === (slot?.version ?? null) &&
    identity.clipId === pin.clipId && identity.clipVersion === pin.clipVersion &&
    identity.researchProjectId === pin.researchProjectId;
}
export function toggleBody(projectId, head, card, projection, enabled, clientMutationId) {
  if (!matchesPresentationProjection(head, card, projection) || head.document.projectId !== projectId ||
      typeof enabled !== "boolean" || typeof clientMutationId !== "string" ||
      enabled === (projection.saved?.enabled ?? false) ||
      (enabled ? !projection.canEnable : !projection.canDisable)) return null;
  const i = projection.identity;
  return { timelineProjectId: projectId, expectedRevision: i.revision, expectedDigest: i.digest,
    expectedRowEditRevision: i.rowEditRevision, clientMutationId,
    command: { kind: "edit_youtube_presentation", rowId: i.rowId, payloadId: i.payloadId,
      expectedRowVersion: i.rowVersion, expectedSequenceVersion: i.sequenceVersion,
      expectedSlotVersion: i.slotVersion, edit: { kind: "set_enabled", enabled } } };
}

// Acquisition is a separate explicit gesture, never an ordinary toggle or read.
export function acquisitionBody(projectId, head, card, projection, clientMutationId) {
  if (!projection?.canAcquireCapture || projection.saved || projection.canEnable) return null;
  const body = toggleBody(projectId, head, card, { ...projection, canEnable: true }, true, clientMutationId);
  return body && { ...body, acquisition: { kind: "begin" } };
}

export function captureFailureMessage(reason) {
  const messages = {
    youtube_consent_required: "YouTube requires consent.",
    youtube_sign_in_required: "YouTube requires sign-in.",
    youtube_required_content_unavailable: "The required YouTube page content is missing.",
    youtube_description_unavailable: "The YouTube description could not be captured.",
    youtube_top_comment_unavailable: "The top YouTube comment could not be captured.",
    youtube_profile_violation: "The page did not meet the capture requirements.",
    origin_capture_refused: "YouTube refused the capture request.",
    youtube_capture_disabled: "YouTube page capture is turned off.",
  };
  return (Object.hasOwn(messages, reason) ? messages[reason] : "YouTube page capture was not available.") +
    " Footage is unchanged. Check the box to try again.";
}

// What the writer reads before accepting a page. The codes themselves stay in the saved record.
export function captureWarningText(codes) {
  const messages = {
    allowed_provider_read_post: "The page asked YouTube for its own data, such as the top comment.",
    blocked_web_font: "Some fonts were not loaded.",
    blocked_media: "The video on the page was not played.",
    blocked_subresource: "Some pictures or files were not loaded.",
    blocked_frame: "An embedded frame was not loaded.",
  };
  const lines = codes.map(code => Object.hasOwn(messages, code) ? messages[code] : "The page tried something VERA does not allow, and it was blocked.");
  return ["Check this picture of the page before you use it.", ...new Set(lines)].join(" ");
}

// Exact acknowledged basis; do not submit pins, timing or other client evidence.
export function setAuthoredBody(projectId, head, card, projection, frames, groups, clientMutationId) {
  if (!matchesPresentationProjection(head, card, projection) || head.document.projectId !== projectId ||
      !projection.saved?.enabled || projection.resolution?.status !== "ready" ||
      typeof clientMutationId !== "string" || !Array.isArray(frames) || !Array.isArray(groups) ||
      (same(frames, projection.saved.frames) && same(groups, projection.saved.groups))) return null;
  const i = projection.identity;
  return { timelineProjectId: projectId, expectedRevision: i.revision, expectedDigest: i.digest,
    expectedRowEditRevision: i.rowEditRevision, clientMutationId,
    command: { kind: "edit_youtube_presentation", rowId: i.rowId, payloadId: i.payloadId,
      expectedRowVersion: i.rowVersion, expectedSequenceVersion: i.sequenceVersion,
      expectedSlotVersion: i.slotVersion, edit: { kind: "set_authored", frames, groups } } };
}

// Turning a page on may measure it again: only its measurements may differ from what was saved.
export function remeasured(prior, state) {
  const { player, topComment: _comment, ...rest } = state;
  const { measured: _measured, ...kept } = player ?? {};
  const before = prior.player?.measured;
  const restored = { ...kept, ...(before && { measured: before }) };
  return { ...rest, ...(Object.keys(restored).length && { player: restored }), ...(prior.topComment && { topComment: prior.topComment }) };
}
