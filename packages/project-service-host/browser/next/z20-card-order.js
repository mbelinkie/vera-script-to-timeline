import { spokenBoundary } from "./narration-data.js";
import { fullCameraCards } from "./z30-on-camera-data.js";
import { compactReturns, projectReturnCards } from "./z35-data.js";

const validId = id => typeof id === "string" && id.length > 0;
const wanted = new Map([["image", "still"], ["capture", "web-capture"]]);
const picture = new Map([
  ["image", "still"], ["capture", "web-capture"],
  ["intentional_placeholder", "placeholder"], ["unresolved_visual", "need-to-find"],
]);

// A pinned unresolved Research clip is already a footage occurrence, even
// when its selected range or media/frame binding cannot be proved.
export function isFootage(payload, pin = payload?.researchClip) {
  return payload?.kind === "visual" && (payload.pictureKind === "clip" ||
    (payload.pictureKind === "unresolved_visual" && validId(pin?.researchProjectId) && validId(pin?.clipId)));
}

export function z32Kind(payload, pin = payload?.researchClip) {
  if (payload?.kind === "undefined") return "undefined";
  if (payload?.kind !== "visual" || isFootage(payload, pin)) return null;
  // A retained quote picture now has an authorized thumbnail reader.
  if (payload.researchQuotePicture && !validId(payload.researchQuotePicture.revisionId)) return null;
  if (payload.pictureKind === "wall_of_text" && payload.source?.kind === "wall_of_text" &&
      typeof payload.source.text === "string") return "wall-of-text";
  if (payload.pictureKind === "unresolved_visual" && payload.source?.kind === "unresolved_visual" &&
      payload.source.wantedPictureKind !== undefined) {
    return wanted.get(payload.source.wantedPictureKind) ?? null;
  }
  return picture.get(payload.pictureKind) ?? null;
}

// Only the currently implemented card families own nodes. In particular
// Z32 is a primary/standalone/waiting region, not an overlay renderer.
export function cardOwner(payload, { pin = payload?.researchClip, event } = {}) {
  if (payload?.kind === "on_camera") return event ? null : "z30";
  if (payload?.kind === "visual" && payload.pictureKind === "graphic") return "z33";
  if (event && (event.lowerThird || event.quoteBox || event.table)) return null;
  if (isFootage(payload, pin)) return "z31";
  return !event && z32Kind(payload, pin) ? "z32" : null;
}

const offset = (row, anchor) => Array.isArray(row.tokens) ? spokenBoundary(row, anchor) : null;
const edge = (row, anchor) => {
  const index = offset(row, anchor);
  return index === null ? null : index - (anchor.affinity === "after" ? 0.5 : 0);
};

// This is the same untimed ordering formerly local to Z22 primaryOrdinals.
// Keep the saved primary slot order as a fallback when an anchor is stale.
export function savedOccurrences(row, savedDocument) {
  const events = new Map((row.overlayEvents ?? []).map(event => [event.id, event]));
  const pointOrder = event => {
    let point = event.timing?.start;
    const seen = new Set();
    if (point?.kind === "event_edge" && point.eventId === event.id) return null;
    while (point?.kind === "event_edge") {
      const key = point.eventId + ":" + point.edge;
      if (seen.has(key)) return null;
      seen.add(key);
      point = events.get(point.eventId)?.timing?.[point.edge];
    }
    if (point?.kind === "word" || point?.kind === "audible_word_end") return edge(row, point.anchor);
    if (point?.kind === "between_blocks") {
      const blocks = savedDocument?.activeDraft.blocks ?? [];
      const index = blocks.findIndex(block => block.id === row.id);
      const before = blocks.findIndex(block => block.id === point.beforeBlockId);
      const after = blocks.findIndex(block => block.id === point.afterBlockId);
      if (before === index - 1 && after === index) return 0;
      if (before === index && after === index + 1) return (row.tokens ?? []).filter(token => token.spoken !== false).length;
    }
    return null;
  };
  return [
    ...(row.primaryVisualSequence?.slots ?? []).map(slot => ({
      id: slot.id, primary: true, slot,
      start: slot.kind === "return" ? edge(row, slot.inpoint) :
        slot.boundaryBefore?.kind === "row_start" ? 0 : edge(row, slot.boundaryBefore?.anchor),
    })),
    ...[...events.values()].map(event => ({ id: event.id, primary: false, event, start: pointOrder(event) })),
  ];
}

export const compareSavedStarts = (a, b) =>
  a.start - b.start || Number(b.primary) - Number(a.primary) || a.id.localeCompare(b.id);

// r36 ordinals(): the one number a visual carries on its card, its label, its
// prose bracket and its connector lane. Rows with spoken words number their
// visuals in saved start order, primary
// before overlay at equal starts; a visual with no resolved start follows, in
// stored order. On Camera, Visual Undefined and returns are never numbered.
export function visualOrdinals(row, savedDocument) {
  // Spoken words are the saved tokens' spoken flag, as brackets and lanes read
  // it (typed square brackets stay spoken); text only when tokens are absent.
  const words = Array.isArray(row?.tokens) ? row.tokens.some(token => token.spoken !== false)
    : !!String(row?.text ?? "").replace(/\[[^\]]*\]/gu, " ").trim();
  if (row?.type !== "narration" || row.plainDirection || !words) return new Map();
  const numbered = payload => !["on_camera", "undefined"].includes(payload?.kind);
  const sorted = savedOccurrences(row, savedDocument).map((item, index) => ({ ...item, index }))
    .filter(item => item.primary ? item.slot.kind === "content" && numbered(item.slot.payload) : numbered(item.event.payload))
    .sort((a, b) => a.start === null || b.start === null
      ? Number(a.start === null) - Number(b.start === null) || a.index - b.index : compareSavedStarts(a, b));
  return new Map(sorted.map((item, index) => [item.id, index + 1]));
}

// The plan names saved slots, not payloads (which may be reused). Compact
// returns name the structural return slot, or their own sequential camera
// slot when canonical appearance projection compacted that camera passage.
export function savedCardSlots(row, savedDocument) {
  if (row.type === "visual_only") return [row, ...(row.additionalVisuals ?? [])].flatMap((item, i) => {
    const owner = cardOwner(item.payload, { pin: item.researchClip ?? item.payload?.researchClip });
    if (!owner) return [];
    const id = i === 0 ? row.id : item.payload.payloadId;
    return [{ id, sourceId: owner === "z32" ? item.payload.payloadId : id, owner,
      payloadId: item.payload.payloadId, start: null }];
  });
  if (row.type !== "narration") return [];
  const occurrences = savedOccurrences(row, savedDocument);
  const hasWords = Array.isArray(row.tokens);
  const returns = hasWords ? compactReturns(row, projectReturnCards(row, savedDocument.activeDraft.blocks)) : [];
  const cameras = hasWords ? fullCameraCards(row) : [];
  const primary = occurrences.filter(item => item.primary);
  const overlays = occurrences.filter(item => !item.primary);
  // Preserve the primary sequence itself, including unknown anchors. Known
  // overlay starts use the canonical primary-before-overlay tie break.
  const ordered = primary.every(item => item.start !== null)
    ? [...occurrences].sort((a, b) => a.start === null ? (b.start === null ? 0 : 1) :
      b.start === null ? -1 : compareSavedStarts(a, b))
    : [...primary, ...overlays];
  const plan = [];
  for (const item of ordered) {
    const { id, slot, event } = item;
    const compact = slot?.kind === "return"
      ? returns.find(card => card.slotId === slot.parentSlotId && card.start === offset(row, slot.inpoint))
      : slot?.kind === "content" ? returns.find(card => card.slotId === id &&
        card.start === (slot.boundaryBefore?.kind === "row_start" ? 0 : offset(row, slot.boundaryBefore?.anchor))) : null;
    if (compact) {
      plan.push({ id, sourceId: compact.slotId, owner: "z35", payloadId: compact.payload.payloadId, start: compact.start });
      continue;
    }
    if (slot?.kind === "return") continue;
    const payload = slot?.payload ?? event?.payload;
    const owner = cardOwner(payload, { event });
    if (!owner) continue;
    const camera = owner === "z30" ? cameras.find(card => card.slotId === id) : null;
    if (owner === "z30" && !camera) continue; // Coalesced adjacent camera passage.
    plan.push({ id, sourceId: id, owner, payloadId: payload.payloadId,
      start: camera ? camera.startTokenIndex : slot ?
        (slot.boundaryBefore?.kind === "row_start" ? 0 : offset(row, slot.boundaryBefore?.anchor)) :
        item.start === null ? null : Math.floor(item.start) });
  }
  for (const item of row.unattachedVisuals ?? []) {
    const owner = cardOwner(item.payload);
    if (owner && owner !== "z30") plan.push({ id: item.slotId, sourceId: item.slotId, owner,
      payloadId: item.payload.payloadId, start: null });
  }
  return plan;
}

// One insertion authority for all independent region mounts. A slot may be
// published only once, regardless of mount order. Non-card chrome stays
// outside the ordered slots; lanes precede the final add-visual zone.
export function insertCard(right, savedDocument, owner, sourceId, node, appearanceStart) {
  const row = savedDocument.activeDraft.blocks.find(block => block.id === right.getAttribute("data-rowid"));
  const plan = savedCardSlots(row, savedDocument);
  const index = plan.findIndex(slot => slot.owner === owner && slot.sourceId === sourceId &&
    (owner !== "z35" || slot.start === appearanceStart));
  if (index < 0) throw Error("No saved card slot for " + owner + ": " + sourceId);
  const slot = plan[index];
  const children = [...right.children];
  if (children.some(child => child.getAttribute("data-next-card-slot") === slot.id)) {
    throw Error("Duplicate saved card slot: " + slot.id);
  }
  node.setAttribute("data-next-card-slot", slot.id);
  node.setAttribute("data-next-card-owner", owner);
  node.setAttribute("data-next-card-order", String(index));
  if (slot.payloadId) node.setAttribute("data-next-card-payload", slot.payloadId);
  if (slot.start !== null) node.setAttribute("data-next-card-start", String(slot.start));
  const later = children.find(child => child.hasAttribute("data-z34-lane") || child.hasAttribute("data-addzone") ||
    child.hasAttribute("data-next-card-order") && Number(child.getAttribute("data-next-card-order")) > index);
  if (later) right.insertBefore(node, later);
  else right.append(node);
}

export function insertRightChrome(right, node) {
  const addzone = [...right.children].find(child => child.hasAttribute("data-addzone"));
  if (addzone) right.insertBefore(node, addzone);
  else right.append(node);
}

export function fullCardTarget(right, occurrenceId, payloadId, start) {
  const cards = [...right.children].filter(node => node.getAttribute("data-next-card-slot") === occurrenceId);
  const card = cards.length === 1 ? cards[0] : null;
  return card && ["z31", "z32", "z33"].includes(card.getAttribute("data-next-card-owner")) &&
    card.getAttribute("data-slot") === occurrenceId &&
    card.getAttribute("data-next-card-payload") === payloadId &&
    card.getAttribute("data-next-card-start") === String(start) ? card : null;
}
