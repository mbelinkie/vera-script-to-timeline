import { isFootage } from "./z20-card-order.js";
import { z20Blocks } from "./z20-model.js";
import { spokenBoundary } from "./narration-data.js";
import { projectReturnCards } from "./z35-data.js";

const identity = value => typeof value === "string" && value.length > 0;
const text = value => typeof value === "string" ? value.trim() : "";
const frame = value => Number.isSafeInteger(value) && value >= 0;
const clipKey = pin => identity(pin?.researchProjectId) && identity(pin?.clipId)
  ? JSON.stringify([pin.researchProjectId, pin.clipId]) : null;

// Source frame rate and media descriptors are not in the authorized saved
// receipt. Never translate frames into seconds using a project/default fps.
function selectedRange(payload, pin, binding, range) {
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
function selectedSeconds(selected, pin, binding) {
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

function boundary(row, anchor, ordinal = false) {
  const offset = spokenBoundary(row, anchor);
  return offset === null ? null : offset - (ordinal && anchor.affinity === "after" ? 0.5 : 0);
}
function start(row, slot, ordinal = false) {
  const b = slot.boundaryBefore;
  if (b?.kind === "row_start") return 0;
  return ["spoken_word", "audible_word_end"].includes(b?.kind) ? boundary(row, b.anchor, ordinal) : null;
}
function overlayCue(row, point) {
  if (!["word", "audible_word_end"].includes(point?.kind)) return null;
  const offset = boundary(row, point.anchor);
  return offset === null ? null : offset - Number(point.anchor.affinity === "after");
}
function overlayOrder(row, event, blocks) {
  let point = event.timing?.start;
  const seen = new Set([event.id + ":start"]);
  while (point?.kind === "event_edge") {
    const key = point.eventId + ":" + point.edge;
    if (seen.has(key)) return null;
    seen.add(key);
    point = row.overlayEvents.find(e => e.id === point.eventId)?.timing?.[point.edge];
  }
  if (["word", "audible_word_end"].includes(point?.kind)) return boundary(row, point.anchor, true);
  if (point?.kind === "between_blocks") {
    const index = blocks.indexOf(row);
    if (blocks[index - 1]?.id === point.beforeBlockId && row.id === point.afterBlockId) return 0;
    if (row.id === point.beforeBlockId && blocks[index + 1]?.id === point.afterBlockId) {
      return row.plainDirection ? 0 : row.tokens.filter(t => t.spoken !== false).length;
    }
  }
  return null;
}

function narratedOwners(row, blocks) {
  const slots = (row.primaryVisualSequence?.slots ?? []).filter(s => s.kind === "content");
  const overlays = row.overlayEvents ?? [];
  const candidates = [
    ...slots.map(s => ({ id: s.id, kind: "primary", payload: s.payload, cue: start(row, s), order: start(row, s, true),
      cutaway: s.relation?.kind === "cutaway" })),
    ...overlays.map(e => ({ id: e.id, kind: "overlay", payload: e.payload,
      cue: overlayCue(row, e.timing?.start),
      order: overlayOrder(row, e, blocks), excluded: !!(e.lowerThird || e.quoteBox || e.table) })),
  ];
  // Ordinals include other numbered visual occurrences, not On Camera or
  // compact returns. Keep unknown anchors unnumbered rather than guessing.
  const numbered = (row.primaryVisualSequence ? candidates : []).filter(c => c.payload?.kind !== "on_camera" && c.order !== null)
    .sort((a, b) => a.order - b.order || Number(a.kind === "overlay") - Number(b.kind === "overlay") ||
      a.id.localeCompare(b.id));
  const ordinals = new Map(numbered.map((c, i) => [c.id, i + 1]));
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

// The saved script surface only. Attached hidden owners, Stash and audio are
// never card sources. Each placement owns its own range, even for one pin.
export function footageOccurrences(document, commentCounts = new Map()) {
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
    const title = text(payload.displayName) || text(pin?.video?.title) ||
      text(payload.source?.description) || "Footage";
    const transcript = text(pin?.englishText) || text(pin?.loggedSelection?.text) || title;
    const comments = commentCounts.get(key);
    cards.push({
      key, rowId: row.id, rowType: row.type, rowName: names.get(row.id) ?? null, placementId: id, payloadId: payload.payloadId,
      kind, cue, ordinal, cutaway, title, transcript, selected, clipKey: clipKey(pin),
      selectedSeconds: selectedSeconds(selected, pin, binding),
      needSeconds: kind === "primary" ? needSeconds(row, id, blocks) : null,
      clipId: clipKey(pin) ? pin.clipId : null, clipVersion: clipKey(pin) ? pin.clipVersion : null,
      audioPolicy: ["mute", "quiet", "full"].includes(payload.audioPolicy) ? payload.audioPolicy : null,
      waiting: kind === "unattached", mediaUnavailable: true,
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
      for (const owner of narratedOwners(row, blocks)) {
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
