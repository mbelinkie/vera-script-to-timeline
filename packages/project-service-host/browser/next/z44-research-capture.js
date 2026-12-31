// Capture a versioned Research identity without requiring a script selection.
// The host resolves every source (including credit and verified audio).
import { sameAuthoringJsonV2 as same } from "../../../contracts/browser/authoring-v2-json.js";
import { matchesQuoteDestination } from "./z54-quote-placement-model.js";
import { projectReturnCards } from "./z35-data.js";

const uuid = value => typeof value === "string" && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const version = value => Number.isSafeInteger(value) && value > 0;
const top = item => item.sectionId === null && item.noteRowId === null;

export function researchCaptureIntent(document, source, confirmed = false) {
  if (!document || !uuid(source?.researchProjectId)) return null;
  const researchProjectId = source.researchProjectId.toLowerCase();
  const location = { sectionId: null, noteRowId: null,
    afterItemId: (document.stashResearchItems ?? []).filter(top).at(-1)?.id ?? null };
  if (source.kind === "clip" && uuid(source.clipId) && version(source.clipVersion) && confirmed)
    return { action: "capture_clip_audio", researchProjectId, clipId: source.clipId.toLowerCase(),
      clipVersion: source.clipVersion, authorizationConfirmed: true, location };
  if (!uuid(source.itemId) || !version(source.itemVersion)) return null;
  const identity = { researchProjectId, itemId: source.itemId.toLowerCase(), itemVersion: source.itemVersion };
  if (source.kind === "still" || source.kind === "quote" && uuid(source.sourceId))
    return { action: source.kind === "quote" ? "capture_quote" : "capture_still", ...identity, location };
  if (source.kind === "file" && version(source.sourceVersion) &&
      ["music", "ambience", "effects", "dialogue"].includes(source.role))
    return { action: "capture_audio", ...identity, sourceVersion: source.sourceVersion, role: source.role, location };
  return null;
}

export function matchesResearchCapture(prior, next, intent, source) {
  if (!next || next.id !== prior.id || next.projectId !== prior.projectId ||
      next.rowEditRevision !== (prior.rowEditRevision ?? 0) + 1) return false;
  const items = prior.stashResearchItems ?? [], actual = next.stashResearchItems ?? [];
  if (actual.length !== items.length + 1) return false;
  const added = actual.filter(item => !items.some(old => old.id === item.id));
  if (added.length !== 1 || !uuid(added[0].id) || !top(added[0])) return false;
  const item = added[0], pin = item.source?.researchSelection, clip = item.source?.researchClipAudio?.snapshot;
  const identity = value => value?.researchProjectId === intent.researchProjectId &&
    value.itemId === intent.itemId && value.itemVersion === intent.itemVersion;
  if (intent.action === "capture_quote") {
    if (item.kind !== "quote" || item.quote?.researchProjectId !== intent.researchProjectId ||
        item.quote.researchQuoteId !== intent.itemId || item.quote.researchQuoteVersion !== intent.itemVersion ||
        item.quote.researchSourceId !== source.sourceId?.toLowerCase()) return false;
  } else if (intent.action === "capture_still") {
    if (item.kind !== "still" || !identity(item.still) ||
        typeof source.credit === "string" && source.credit.length > 0 && item.still.credit !== source.credit) return false;
  } else if (intent.action === "capture_audio") {
    if (item.kind !== "audio" || item.role !== intent.role || !identity(pin) ||
        pin.sourceVersion !== intent.sourceVersion || clip) return false;
  } else if (intent.action === "capture_clip_audio") {
    if (item.kind !== "audio" || item.role !== "dialogue" || pin ||
        clip?.researchProjectId !== intent.researchProjectId || clip.clipId !== intent.clipId ||
        clip.clipVersion !== intent.clipVersion) return false;
  } else return false;
  const expected = structuredClone(prior);
  const ordered = expected.stashResearchItems ??= [];
  const after = intent.location.afterItemId;
  const at = after === null ? ordered.findIndex(top) : ordered.findIndex(old => old.id === after && top(old));
  if (after !== null && at < 0) return false;
  ordered.splice(at < 0 ? ordered.length : at + (after === null ? 0 : 1), 0, item);
  expected.rowEditRevision = next.rowEditRevision;
  return same(expected, next);
}

// Only the chosen occurrence may disappear, and only the destination row may
// change. The host owns visual coverage and the creation of fresh IDs.
export function matchesResearchStashPlacement(prior, next, item, placement) {
  if (placement?.kind !== "selected_words" || !next || next.id !== prior.id ||
      next.projectId !== prior.projectId || next.rowEditRevision !== (prior.rowEditRevision ?? 0) + 1) return false;
  const saved = prior.stashResearchItems ?? [];
  if (saved.filter(entry => entry.id === item.id && same(entry, item)).length !== 1) return false;
  const old = prior.activeDraft.blocks.find(row => row.id === placement.rowId);
  const row = next.activeDraft?.blocks?.find(row => row.id === placement.rowId);
  if (old?.type !== "narration" || row?.type !== "narration" || old.text !== row.text || !same(old.tokens, row.tokens)) return false;
  const expected = structuredClone(prior);
  const index = expected.activeDraft.blocks.findIndex(block => block.id === row.id);
  expected.activeDraft.blocks[index] = row;
  expected.stashResearchItems = saved.filter(entry => entry.id !== item.id);
  if (!expected.stashResearchItems.length) delete expected.stashResearchItems;
  expected.rowEditRevision = next.rowEditRevision;
  if (!same(expected, next)) return false;
  if (item.kind === "quote") {
    const additions = row.overlayEvents.filter(event => !old.overlayEvents.some(previous => previous.id === event.id));
    if (additions.length !== 1 || !old.overlayEvents.every(previous => row.overlayEvents.some(event => same(previous, event)))) return false;
    const event = additions[0], box = event.quoteBox;
    const fields = Object.entries(item.quote).filter(([key]) => key !== "spokenText");
    return !!box?.researchQuoteUseId && fields.every(([key, value]) => same(box[key], value)) &&
      matchesQuoteDestination(prior, placement, row, event, next);
  }
  if (item.kind !== "still") return false;
  const existing = new Set([...(old.primaryVisualSequence?.slots ?? []).map(slot => slot.payload?.payloadId),
    ...(old.unattachedVisuals ?? []).map(slot => slot.payload?.payloadId)]);
  const added = (row.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "content" &&
    !existing.has(slot.payload?.payloadId) && same(slot.payload?.researchStill, item.still));
  if (added.length !== 1) return false;
  const spoken = row.tokens.filter(token => token.spoken !== false);
  const start = spoken.findIndex(token => token.id === placement.startTokenId), end = spoken.findIndex(token => token.id === placement.endTokenId);
  if (start < 0 || end < start) return false;
  const projection = projectReturnCards(row, next.activeDraft.blocks);
  const cards = projection.cards.filter(card => card.slotId === added[0].id);
  return projection.renderable && cards.length === 1 && cards[0].kind === "visual" && !cards[0].compact &&
    cards[0].startTokenIndex === start && cards[0].endTokenIndexExclusive === end + 1;
}

// Shared action for catalog-owned controls. No mutation is sent from a viewer
// or an expired card; the server independently checks authorization and pins.
export function bindResearchCapture(button, edits, source, current = () => true) {
  button.addEventListener("click", async event => {
    event.preventDefault();
    event.stopPropagation();
    if (button.disabled || !button.isConnected || !edits.writable || !current()) return;
    const chosen = source();
    if (!chosen) return;
    const confirmed = chosen.kind === "clip" && button.ownerDocument.defaultView.confirm(
      "Confirm you have rights to acquire and use this logged cut as audio only.");
    if (chosen.kind === "clip" && !confirmed) return;
    button.disabled = true;
    try {
      await edits.captureResearch(chosen, confirmed, { current: () => button.isConnected && current() });
    } finally {
      if (button.isConnected && current()) button.disabled = false;
    }
  });
}
