import { captureStillCredit } from "./z32-still-credit.js";
import { quoteBackgroundPicture } from "./quote-passage.js";
import { captureStashCard } from "./z51-card-action-model.js";
import { visualOrdinals, z32Kind } from "./z20-card-order.js";
import { z20Blocks } from "./z20-model.js";
export { z32Kind };
// Read-only projection of saved occurrences, not of timing or design samples.
const wanted = new Map([["image", "still"], ["capture", "web-capture"]]);
const text = value => typeof value === "string" && value.trim() ? value : null;
const validId = id => typeof id === "string" && id.length > 0;

// A web page saved by its address is named by it, without "https://www." or a closing slash.
function pageAddress(source) {
  if (source?.kind !== "url" || !text(source.url)) return null;
  try {
    const { host, pathname, search } = new URL(source.url);
    return host ? host.replace(/^www\./u, "") + pathname.replace(/\/$/u, "") + search : null;
  } catch { return null; }
}

export function z32CardData(payload, pin) {
  const kind = z32Kind(payload, pin);
  if (kind === null) return null;
  const source = payload.source;
  const pending = payload.pictureKind === "unresolved_visual" &&
    source?.kind === "unresolved_visual" && wanted.get(source.wantedPictureKind) === kind;
  let detail = null;
  if (kind === "undefined") detail = text(payload.description);
  else if (kind === "placeholder") detail = source?.kind === "intentional_placeholder" ? text(source.text) : null;
  else if (kind === "need-to-find" || pending) detail = source?.kind === "unresolved_visual" ? text(source.description) : null;
  else if (kind === "still") detail = text(payload.displayName) ?? text(payload.researchStill?.title);
  else if (kind === "web-capture") detail = text(payload.displayName) ?? pageAddress(source) ??
    (source?.identity || source?.kind === "research_page_revision" ? "Saved web page" : null);

  const mediaKind = kind === "still" || kind === "web-capture";
  const selected = mediaKind && !pending && (
    (source?.kind === "url" && text(source.url) !== null) ||
    (kind === "still" && source?.kind === "media_reference" && validId(source.mediaReferenceId)) ||
    (kind === "web-capture" && source?.kind === "capture_revision" &&
      validId(source.captureId) && validId(source.revisionId)) ||
    (kind === "web-capture" && source?.kind === "research_page_revision" && validId(source.captureId) && validId(source.pageId))
  );
  return {
    kind, pending, selected, detail, ...(kind === "still" && text(payload.displayName) && text(payload.researchStill?.title) ? {displayName: text(payload.displayName), sourceTitle: text(payload.researchStill.title)} : {}), payloadId: payload.payloadId,
    ...(kind === "wall-of-text" ? { detail: "Wall of Text", copy: source.text } : {}),
    credit: kind === "still" && !pending ? text(payload.researchStill?.credit) : null,
    ...(kind === "still" && !pending && payload.researchStill ? {
      stillCredit: { show: payload.showResearchStillCredit === true },
      ...(payload.researchStill.researchProjectId && payload.researchStill.itemId && payload.researchStill.itemVersion
        ? { stillPin: { researchProjectId: payload.researchStill.researchProjectId,
          itemId: payload.researchStill.itemId, itemVersion: payload.researchStill.itemVersion } } : {}),
    } : {}),
    url: selected && source.kind === "url" ? source.url : null,
  };
}

function savedHold(timing) {
  if (!timing || timing.matchAudioDuration || timing.selectedSourceRange) return null;
  const { numerator, denominator } = timing.placementDuration ?? {};
  if (Number.isSafeInteger(numerator) && numerator > 0 &&
      Number.isSafeInteger(denominator) && denominator > 0) return String(numerator / denominator);
  if (Number.isSafeInteger(timing.durationOverrideMs) && timing.durationOverrideMs > 0) {
    return String(timing.durationOverrideMs / 1000);
  }
  // The project default is read elsewhere in the old app. Do not invent it here.
  return null;
}

// Spoken words, as r36 counts them: bracketed directions are not words.
const spoken = text => String(text ?? "").replace(/\[[^\]]*\]/gu, " ").trim().length > 0;

export function z32Rows(document) {
  const names = new Map(z20Blocks(document).map(item => [item.id, item.name]));
  const seenRows = new Set();
  const rows = [];
  for (const block of document.activeDraft.blocks) {
    if (!["narration", "visual_only"].includes(block?.type)) continue;
    if (!validId(block.id) || seenRows.has(block.id)) throw Error("Invalid or duplicate Z32 row identity");
    seenRows.add(block.id);
    const rowWords = block.type === "narration" && spoken(block.text);
    // The ⋯ menu's own rule for Reselect range (z51-visual-menus.js visualOf): a saved spoken token.
    const spokenTokens = (block.tokens ?? []).some(token => token.spoken !== false);
    const cards = [], seen = new Set(), swaps = new Set();
    function reserve(id) {
      if (!validId(id) || seen.has(id)) throw Error("Invalid or duplicate Z32 occurrence identity");
      seen.add(id);
    }
    function add(id, payload, ordinal, placement, displayOrdinal, timing, pin, cutaway = false) {
      reserve(id);
      const model = z32CardData(payload, pin);
      if (!model) return;
      if (!validId(model.payloadId)) throw Error("Missing Z32 payload identity");
      const picture = placement === "content" && quoteBackgroundPicture(block, payload);
      cards.push({
        ...(picture ? { quotePictureRevision: picture.revisionId } : {}),
        ...model, rowId: block.id, occurrenceId: id, ordinal, placement, displayOrdinal, cutaway,
        holdSeconds: placement === "standalone" ? savedHold(timing) : null, rowWords,
        // The captured Hold input belongs to the standalone Still Image shape.
        // A default hold may be set, but a source range or music match owns its timing.
        canEditHold: model.kind === "still" && placement === "standalone" &&
          timing?.kind === "visual_only" && !timing.matchAudioDuration && !timing.selectedSourceRange,
        canReselect: model.kind === "still" && placement === "content" && spokenTokens,
        canStash: !!captureStashCard(document, block.id, id, model.payloadId),
        ...(model.stillCredit ? { stillCredit: { ...model.stillCredit,
          basis: captureStillCredit(document, block.id, id, model.payloadId) } } : {}),
      });
    }
    // r36 canSwap: two level-0 visuals, neither On Camera nor a placeholder, and neither
    // a cutaway nor the visual a cutaway cuts away from.
    const swappable = payload => payload?.kind !== "on_camera" && z32Kind(payload) !== "placeholder";
    if (block.type === "narration") {
      const slots = block.primaryVisualSequence?.slots ?? [];
      const content = slots.filter(slot => slot.kind === "content");
      content.forEach((slot, i) => {
        const cut = item => item?.relation?.kind === "cutaway";
        if (swappable(slot.payload) && !cut(slot) && !cut(content[i + 1])) swaps.add(slot.id);
      });
      // The shared r36 numbering: the card's bracket and lane carry the same number.
      const ordinals = visualOrdinals(block, document);
      slots.forEach((slot, i) => {
        if (slot.kind === "content") {
          add(slot.id, slot.payload, i, "content", ordinals.get(slot.id) ?? null, undefined, undefined, slot.relation?.kind === "cutaway");
        } else if (slot.kind === "return") reserve(slot.id);
      });
      (block.unattachedVisuals ?? []).forEach((item, i) =>
        add(item.slotId, item.payload, slots.length + i, "waiting", null));
    } else {
      const items = [block, ...(block.additionalVisuals ?? [])];
      for (const item of items) if (swappable(item.payload)) swaps.add(item.payload?.payloadId);
      items.forEach((item, i) =>
        add(item.payload?.payloadId, item.payload, i, "standalone", null, item.visualOnlyTiming, item.researchClip));
    }
    // r36 cmRowName: a row with no words is named by its first titled visual.
    const rowName = rowWords ? names.get(block.id) : cards.find(card => card.detail)?.detail ?? names.get(block.id);
    for (const card of cards) {
      card.rowName = rowName;
      card.swappable = swaps.size > 1 && swaps.has(card.occurrenceId);
    }
    rows.push({ id: block.id, type: block.type, cards });
  }
  return rows;
}

// Only a saved URL source, never provenance, a design URL or an asset ID.
export function sameOriginImageURL(raw, base) {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const origin = new URL(base);
    const url = new URL(raw, origin);
    return ["http:", "https:"].includes(url.protocol) &&
      url.origin === origin.origin && !url.username && !url.password ? url.href : null;
  } catch { return null; }
}
