import { isFootage, visualOrdinals } from "./z20-card-order.js";
import { z20Blocks } from "./z20-model.js";
import { spokenBoundary } from "./narration-data.js";
import { projectReturnCards } from "./z35-data.js";
import { hasApproximateTimes } from "./approximate-times.js";
import { plainResearchCard } from "../plain-research-card.js";

const identity = value => typeof value === "string" && value.length > 0;
const text = value => typeof value === "string" ? value.trim() : "";
const frame = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => Number.isSafeInteger(value) && value > 0;
const clipKey = pin => identity(pin?.researchProjectId) && identity(pin?.clipId)
  ? JSON.stringify([pin.researchProjectId, pin.clipId]) : null;

export function soundOwner(script, rowId, payloadId) {
  const matches = script?.activeDraft.blocks.filter(row => row.id === rowId) ?? [];
  const row = matches[0];
  if (matches.length !== 1 || row?.type !== "visual_only" || row.additionalVisuals?.length ||
      row.clearedNarration || row.researchGapAudioDefaultPending || row.payload?.payloadId !== payloadId ||
      row.payload.kind !== "visual" || row.payload.pictureKind !== "clip" || row.payload.source?.kind !== "media_reference" ||
      !row.visualOnlyTiming?.selectedSourceRange || row.visualOnlyTiming.matchAudioDuration || row.visualOnlyTiming.placementDuration) return null;
  if (row.researchClip && (!row.frameBinding || row.frameBinding.mediaReferenceId !== row.payload.source.mediaReferenceId ||
      row.frameBinding.clipId !== row.researchClip.clipId || row.frameBinding.clipVersion !== row.researchClip.clipVersion)) return null;
  return row;
}
// A card menu must name the sole bound Draft occurrence, not a pin shared by many uses.
export function standaloneSoundModel(document, rowId, slotId, payloadId) {
  if (rowId !== slotId) return null;
  const row = soundOwner(document, rowId, payloadId);
  if (!row || !positive(row.version) || !Number.isSafeInteger(row.version + 1) ||
      !["mute", "quiet", "full"].includes(row.payload.audioPolicy) ||
      (document.stashGroups ?? []).some(group => group.rowIds.includes(rowId)) ||
      !selectedRange(row.payload, row.researchClip, row.frameBinding, row.visualOnlyTiming.selectedSourceRange)) return null;
  const transition = (document.rowTransitions ?? []).some(intent => intent.fromRowId === rowId || intent.toRowId === rowId);
  return { row, policy: row.payload.audioPolicy, fullRefusal: transition ? "Remove the transition first." :
    "Verified clip audio is unavailable.", canCheck: !transition && !!row.researchClip && row.researchClip.transcriptEvidence !== "none" };
}

export function localVideoId({ payload, researchClip, frameBinding }) {
  return !researchClip && !frameBinding && payload?.pictureKind === "clip" &&
    payload.source?.kind === "media_reference" ? payload.source.mediaReferenceId : null;
}

/** Add file places a whole video. A file's duration cannot time an arbitrary subrange. */
export function localVideoSeconds(file, range) {
  return file?.kind === "video" && positive(file.durationMs) && positive(file.frameCount) &&
    range?.startFrame === 0 && range.durationFrames === file.frameCount ? file.durationMs / 1000 : null;
}

// Source frame rate and media descriptors are not in the authorized saved
// receipt. Never translate frames into seconds using a project/default fps.
export function selectedRange(payload, pin, binding, range) {
  const end = range?.startFrame + range?.durationFrames;
  if (payload.pictureKind !== "clip" || payload.source?.kind !== "media_reference" ||
      !identity(payload.source.mediaReferenceId) ||
      !frame(range?.startFrame) || !frame(range?.durationFrames) ||
      range.durationFrames === 0 || !frame(end)) return null;
  if (pin && (!binding || binding.clipId !== pin.clipId ||
      binding.clipVersion !== pin.clipVersion ||
      binding.mediaReferenceId !== payload.source.mediaReferenceId ||
      !frame(binding.loggedStartFrame) || !frame(binding.loggedEndFrame) ||
      range.startFrame < binding.loggedStartFrame || end > binding.loggedEndFrame)) return null;
  return { startFrame: range.startFrame, durationFrames: range.durationFrames, endFrame: end };
}

// The receipt's own rate: the logged frames against the logged milliseconds of this
// clip version (never a project or default fps). Null when either is missing.
export function selectedSeconds(selected, pin, binding) {
  const ms = pin?.loggedSelection?.exportEndMs - pin?.loggedSelection?.exportStartMs;
  const frames = binding?.loggedEndFrame - binding?.loggedStartFrame;
  if (!selected || !binding || !(ms > 0) || !(frames > 0)) return null;
  return selected.durationFrames * ms / frames / 1000;
}

// r36 needSeconds: the spoken words this card covers, at r36's 2.6 words a second (WPS).
function needSeconds(row, slotId, blocks) {
  const card = projectReturnCards(row, blocks).cards.find(item => item.slotId === slotId && !item.compact);
  return card ? (card.endTokenIndexExclusive - card.startTokenIndex) / 2.6 : null;
}

const boundary = (row, anchor) => spokenBoundary(row, anchor);
function start(row, slot) {
  const b = slot.boundaryBefore;
  if (b?.kind === "row_start") return 0;
  return ["spoken_word", "audible_word_end"].includes(b?.kind) ? boundary(row, b.anchor) : null;
}
function overlayCue(row, point) {
  if (!["word", "audible_word_end"].includes(point?.kind)) return null;
  const offset = boundary(row, point.anchor);
  return offset === null ? null : offset - Number(point.anchor.affinity === "after");
}
function narratedOwners(row, document) {
  const slots = (row.primaryVisualSequence?.slots ?? []).filter(s => s.kind === "content");
  const overlays = row.overlayEvents ?? [];
  const candidates = [
    ...slots.map(s => ({ id: s.id, kind: "primary", payload: s.payload, cue: start(row, s),
      cutaway: s.relation?.kind === "cutaway" })),
    ...overlays.map(e => ({ id: e.id, kind: "overlay", payload: e.payload,
      cue: overlayCue(row, e.timing?.start), excluded: !!(e.lowerThird || e.quoteBox || e.table) })),
  ];
  // The shared r36 numbering: the bracket and lane carry the same number.
  const ordinals = visualOrdinals(row, document);
  const ordered = candidates.every(c => c.kind !== "primary" || c.cue !== null)
    ? [...candidates].sort((a, b) => (a.cue ?? Infinity) - (b.cue ?? Infinity) ||
        Number(a.kind === "overlay") - Number(b.kind === "overlay"))
    : candidates; // Preserve saved structural fallback for unresolved primary cues.
  return [
    ...ordered.filter(c => !c.excluded).map(c => ({ ...c, ordinal: ordinals.get(c.id) ?? null })),
    ...(row.unattachedVisuals ?? []).map(item => ({ id: item.slotId, kind: "unattached",
      payload: item.payload, cue: null, ordinal: null })),
  ];
}

// Match the saved comment attachment contract, not the media-frame selector.
// Narrated content and waiting cards use slot identity; overlays are unsupported.
export function footageCommentAnchorId({ kind, placementId, payloadId }) {
  if (kind === "visual_only") return payloadId;
  if (kind === "primary" || kind === "unattached") return placementId;
  return null;
}

// The saved script surface only. Attached hidden owners, Stash and audio are
// never card sources. Each placement owns its own range, even for one pin.
export function footageOccurrences(document, commentCounts = new Map(), localFiles) {
  // Validates duplicate active row identity before any mount; r36 names rows by their words.
  const names = new Map(z20Blocks(document).map(block => [block.id, block.name]));
  const blocks = document.activeDraft.blocks;
  const cards = [];
  const seen = new Set();
  const add = (row, owner, pin, binding, range) => {
    const { id, kind, payload, cue = null, ordinal = null, cutaway = false } = owner;
    if (!isFootage(payload, pin)) return;
    if (!identity(id) || !identity(payload.payloadId)) throw new Error("Invalid footage placement identity");
    const key = JSON.stringify([row.id, id]);
    if (seen.has(key)) throw new Error("Duplicate footage placement identity");
    seen.add(key);
    const selected = selectedRange(payload, pin, binding, range);
    const fileId = kind === "visual_only" && localVideoId({ payload, researchClip: pin, frameBinding: binding });
    const localVideo = fileId && localFiles?.file(fileId);
    const plain = plainResearchCard(pin);
    const sourceTitle = plain?.title || text(pin?.video?.title) || text(payload.source?.description) || "Footage";
    const displayName = text(payload.displayName);
    const title = displayName || sourceTitle;
    const isLocalVideo = localVideo?.kind === "video";
    const transcript = plain ? plain.words :
      text(pin?.englishText) || text(pin?.loggedSelection?.text) || (isLocalVideo ? title : sourceTitle);
    const comments = footageCommentAnchorId({ kind, placementId: id, payloadId: payload.payloadId })
      ? commentCounts.get(key) : 0;
    const youtubeVideoId = pin?.video?.youtubeVideoId ?? pin?.source?.youtubeVideoId;
    cards.push({
      ...(youtubeVideoId ? { youtubeVideoId } : {}),
      key, rowId: row.id, rowType: row.type, rowName: names.get(row.id) ?? null, placementId: id, payloadId: payload.payloadId,
      kind, cue, ordinal, cutaway, title, ...(displayName && !isLocalVideo ? { sourceTitle } : {}),
      displayName, transcript, selected, clipKey: clipKey(pin),
      ...(plain ? { plain } : {}),
      selectedSeconds: isLocalVideo ? localVideoSeconds(localVideo, selected) : selectedSeconds(selected, pin, binding),
      ...(isLocalVideo ? { localVideoId: fileId, hasLocalPicture: localVideo.hasPicture } : {}),
      needSeconds: kind === "primary" ? needSeconds(row, id, blocks) : null,
      clipId: clipKey(pin) ? pin.clipId : null, clipVersion: clipKey(pin) ? pin.clipVersion : null,
      transcriptEvidence: pin?.transcriptEvidence ?? null,
      audioPolicy: ["mute", "quiet", "full"].includes(payload.audioPolicy) ? payload.audioPolicy : null,
      waiting: kind === "unattached", mediaUnavailable: true,
      approximateTimes: hasApproximateTimes(pin?.loggedSelection),
      commentCount: Number.isSafeInteger(comments) && comments > 0 ? comments : 0,
    });
  };
  for (const row of blocks) {
    if (row.type === "visual_only") {
      for (const visual of [row, ...(row.additionalVisuals ?? [])]) {
        add(row, { id: visual === row ? row.id : visual.payload?.payloadId,
          kind: "visual_only", payload: visual.payload }, visual.researchClip,
        visual.frameBinding, visual.visualOnlyTiming?.selectedSourceRange);
      }
    } else if (row.type === "narration") {
      for (const owner of narratedOwners(row, document)) {
        const p = owner.payload;
        add(row, owner, p?.researchClip, p?.frameBinding, p?.selectedSourceRange);
      }
    }
  }
  const counts = new Map(), indices = new Map();
  for (const card of cards) if (card.clipKey) counts.set(card.clipKey, (counts.get(card.clipKey) ?? 0) + 1);
  return cards.map(card => {
    const repeatCount = card.clipKey ? counts.get(card.clipKey) : null;
    const repeatIndex = card.clipKey ? (indices.get(card.clipKey) ?? 0) + 1 : null;
    if (card.clipKey) indices.set(card.clipKey, repeatIndex);
    return { ...card, repeatCount, repeatIndex };
  });
}

// The existing research-media `frame` action, built only from the saved
// occurrence. The host resolves the visual-only row itself (clipRowId) and
// primary or waiting narrated payloads (payloadId); other placements keep the
// design's empty look rather than ask for something the host cannot verify.
export function footageFrameRequest(card, projectId, head) {
  const rowEditRevision = head?.document?.rowEditRevision ?? 0;
  if (!card?.selected || !card.clipId || !identity(projectId) ||
      !frame(head?.revision) || typeof head.digest !== "string" || !frame(rowEditRevision)) return null;
  const selector = card.kind === "visual_only"
    ? (card.placementId === card.rowId ? { clipRowId: card.rowId } : null)
    : ["primary", "unattached"].includes(card.kind) ? { payloadId: card.payloadId } : null;
  if (!selector) return null;
  return { timelineProjectId: projectId, ...selector, expectedRevision: head.revision,
    expectedDigest: head.digest, expectedRowEditRevision: rowEditRevision, action: "frame",
    frame: card.selected.startFrame };
}
