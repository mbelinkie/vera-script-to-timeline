// DF-53: exact saved identities, not DOM order or catalog clip IDs as placement IDs.
// Both shared pure modules are already served at the root by authoring.ts's
// explicit asset allowlist; these relative imports work in Node and /next/.
import { scriptUsesFor } from "./saved-research-uses.js";
import { projectReturnCards } from "./z35-data.js";
import { rowGaps } from "../row-model.js";
import { visualOnlyIds, planVisualOnlyReorder } from "../visual-only-actions.js";
import { captureSelectedDrop, captureSelectedWordsPlacement, selectedDropPlacement } from "../visual-selection.js";

const id = value => typeof value === "string" && value.length > 0;
const version = value => Number.isSafeInteger(value) && value > 0 && value < Number.MAX_SAFE_INTEGER;
const uuid = value => id(value) && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu.test(value);
const wall = payload => payload?.pictureKind === "wall_of_text" || payload?.source?.kind === "wall_of_text";
const visual = payload => payload?.kind === "visual" && id(payload.payloadId) && !wall(payload);
const wordlessPayloads = row => [row.payload, ...(row.additionalVisuals ?? []).map(item => item.payload)];
const spoken = row => row.tokens?.some(token => token.spoken !== false);
const same = (current, snapshot) => !!current && !!snapshot &&
  Object.keys(current).every(key => current[key] === snapshot[key]);

function rowOf(doc, rowId) {
  const rows = doc?.activeDraft?.blocks?.filter(row => row.id === rowId);
  return id(rowId) && rows?.length === 1 ? rows[0] : null;
}

// Wordless rows have no state field; clearedNarration is an identity map, not
// a live narrated sequence. Include its version and exact mapping in the basis.
export function captureMoveRow(doc, rowId) {
  const row = rowOf(doc, rowId);
  if (!id(doc?.projectId) || !id(doc?.id) || !version(row?.version)) return null;
  const basis = { projectId: doc.projectId, documentId: doc.id, rowId, type: row.type, rowVersion: row.version };
  if (row.type === "narration") {
    const seq = row.primaryVisualSequence;
    if (row.state !== "active" || row.plainDirection || !id(seq?.id) || !version(seq.version) ||
        !Array.isArray(seq.slots) || !Array.isArray(row.tokens)) return null;
    return Object.freeze({ ...basis, sequenceId: seq.id, sequenceVersion: seq.version });
  }
  if (row.type !== "visual_only") return null;
  const ids = visualOnlyIds(row);
  if (!ids || !wordlessPayloads(row).every(visual)) return null;
  const map = row.clearedNarration;
  if (map && (!id(map.id) || !version(map.version) || !Array.isArray(map.slots) ||
      map.slots.length < 2 || map.slots.length !== ids.length ||
      new Set(map.slots.map(slot => slot.id)).size !== ids.length ||
      new Set(map.slots.map(slot => slot.visualId)).size !== ids.length ||
      !map.slots.every(slot => id(slot.id) && version(slot.version) && ids.includes(slot.visualId)))) return null;
  return Object.freeze({ ...basis, sequenceId: null, sequenceVersion: null,
    order: JSON.stringify(ids), clearedMap: map ? JSON.stringify([map.id, map.version, map.slots.map(slot => [slot.id, slot.visualId, slot.version])]) : null });
}

export function resolveMoveRow(doc, snapshot) {
  return snapshot && same(captureMoveRow(doc, snapshot.rowId), snapshot) ? rowOf(doc, snapshot.rowId) : null;
}

/** The card under the pointer must be a placed Research clip the host can replace. */
export function captureReplacement(doc, rowId, placementId, payloadId) {
  const row = rowOf(doc, rowId);
  if (!row || !version(row.version) || row.version === Number.MAX_SAFE_INTEGER ||
      doc.stashGroups?.some(group => group.rowIds.includes(row.id))) return null;
  let payload;
  if (row.type === "visual_only") {
    const item = row.id === placementId ? row : row.additionalVisuals?.find(item => item.payload.payloadId === placementId);
    if (item?.researchClip && !item.visualOnlyTiming.matchAudioDuration) payload = item.payload;
  } else if (row.type === "narration" && row.state === "active" && !row.attachedFootage) {
    const slot = row.primaryVisualSequence?.slots.find(slot => slot.id === placementId);
    if (slot?.kind === "content" && slot.playoutPolicy === "match_structural_interval" &&
        slot.payload.kind === "visual" && slot.payload.researchClip) payload = slot.payload;
  }
  return payload && payload.payloadId === payloadId && !payload.youtubePresentation
    ? { rowId, rowVersion: row.version, placementId, payloadId } : null;
}

/** Capture only a real primary content or waiting occurrence; never a return or overlay. */
export function captureNarratedCard(doc, rowId, slotId, payloadId) {
  const basis = captureMoveRow(doc, rowId);
  if (basis?.type !== "narration" || !id(slotId) || !id(payloadId)) return null;
  const row = rowOf(doc, rowId);
  const placed = row.primaryVisualSequence.slots.filter(slot => slot.id === slotId);
  const waiting = (row.unattachedVisuals ?? []).filter(slot => slot.slotId === slotId);
  if (placed.length + waiting.length !== 1) return null;
  const slot = placed[0] ?? waiting[0];
  if (placed.length && slot.kind !== "content" || !visual(slot.payload) ||
      slot.payload.payloadId !== payloadId || !version(slot.version)) return null;
  return Object.freeze({ ...basis, slotId, payloadId, slotVersion: slot.version,
    occurrence: placed.length ? "content" : "waiting" });
}

export function captureWordlessCard(doc, rowId, payloadId) {
  const basis = captureMoveRow(doc, rowId);
  if (basis?.type !== "visual_only" || !visualOnlyIds(rowOf(doc, rowId)).includes(payloadId)) return null;
  return Object.freeze({ ...basis, payloadId, occurrence: "wordless" });
}

export function resolveMoveCard(doc, snapshot) {
  if (!snapshot) return null;
  const current = snapshot.type === "narration"
    ? captureNarratedCard(doc, snapshot.rowId, snapshot.slotId, snapshot.payloadId)
    : captureWordlessCard(doc, snapshot.rowId, snapshot.payloadId);
  return same(current, snapshot) ? rowOf(doc, snapshot.rowId) : null;
}

/**
 * Resolve both captured bases in the writer queue. No command for a cancelled,
 * stale or no-op drag. IDs are injected by the caller only for model-required
 * new identities, not used to replace a saved slot. Conversion/trim/coverage
 * validation remains with the canonical host commands.
 */
export function planCardMove(doc, from, to, { beforePayloadId = null, newId } = {}) {
  const source = resolveMoveCard(doc, from), dest = resolveMoveRow(doc, to);
  if (!source || !dest) return null;
  if (source.id === dest.id) {
    return source.type === "visual_only" ? planVisualOnlyReorder(source, from.payloadId, beforePayloadId) : null;
  }
  if (source.type === "narration") {
    return { kind: "move_visual_to_row", blockId: from.rowId, slotId: from.slotId,
      destinationBlockId: to.rowId,
      ...(dest.type === "visual_only" ? { expectedDestinationRowVersion: to.rowVersion } : {}) };
  }
  const ids = visualOnlyIds(source);
  // The model requires a lossless map of at least two original slots.
  if (source.clearedNarration && ids.length <= 2) return null;
  const mapped = source.clearedNarration?.slots.find(slot => slot.visualId === from.payloadId);
  const needsSlot = !mapped && (dest.type === "narration" || dest.clearedNarration);
  const needsReplacement = ids.length === 1;
  if ((needsSlot || needsReplacement) && typeof newId !== "function") return null;
  const replacementPayloadId = needsReplacement ? newId() : undefined;
  const destinationSlotId = needsSlot ? newId() : undefined;
  if (needsReplacement && !uuid(replacementPayloadId) || needsSlot && !uuid(destinationSlotId) ||
      needsReplacement && needsSlot && replacementPayloadId.toLowerCase() === destinationSlotId.toLowerCase()) return null;
  return { kind: "move_wordless_visual", sourceRowId: from.rowId, payloadId: from.payloadId, destinationRowId: to.rowId,
    ...(needsReplacement ? { replacementPayloadId } : {}),
    ...(needsSlot ? { destinationSlotId } : {}),
    ...(dest.type === "narration" ? { expectedDestinationSequenceVersion: to.sequenceVersion } : {}) };
}

// The selection helper freezes UTF-16 offsets and committed spoken token IDs.
// Direct single-word guesses are not a reference route; a selection must have
// existed before the Library pointer-down. The DTO adapter also serves Attach.
export function captureWordDrop(doc, target) {
  const basis = captureMoveRow(doc, target?.rowId);
  if (basis?.type !== "narration") return null;
  const range = target.kind === "selected_words"
    ? captureSelectedWordsPlacement(doc, target) : captureSelectedDrop(doc, target);
  return range ? Object.freeze({ row: basis, range }) : null;
}

export function resolveWordDrop(doc, snapshot) {
  const row = resolveMoveRow(doc, snapshot?.row);
  return row?.type === "narration" && snapshot.range?.rowId === row.id
    ? selectedDropPlacement(doc, snapshot.range) : null;
}

/** An ordinary narrated visual-column drop lands waiting, with no invented words. */
export function resolveUnattachedDrop(doc, snapshot) {
  const row = resolveMoveRow(doc, snapshot);
  return row?.type === "narration" && spoken(row)
    ? { kind: "unattached", rowId: row.id, expectedRowVersion: snapshot.rowVersion,
      expectedSequenceVersion: snapshot.sequenceVersion } : null;
}

/** A Library drag is a copy from the current authorized catalog projection. */
export function captureLibraryCard(doc, catalog, identity) {
  if (!id(doc?.id) || !id(doc?.projectId) || catalog?.status !== "available" ||
      !uuid(catalog.projectId) || !uuid(identity?.projectId) || !uuid(identity?.clipId) ||
      catalog.projectId !== identity.projectId || !version(identity.clipVersion) ||
      !Array.isArray(catalog.cards)) return null;
  const matching = catalog.cards.filter(card => card.clipId === identity.clipId);
  if (matching.length !== 1 || matching[0].projectId !== catalog.projectId ||
      matching[0].clipVersion !== identity.clipVersion) return null;
  return Object.freeze({ timelineProjectId: doc.projectId, documentId: doc.id,
    projectId: identity.projectId, clipId: identity.clipId, clipVersion: identity.clipVersion,
    ...(matching[0].form ? { form: matching[0].form } : {}) });
}

export function resolveLibraryCard(doc, catalog, snapshot) {
  return same(captureLibraryCard(doc, catalog, snapshot), snapshot)
    ? { researchProjectId: snapshot.projectId, clipId: snapshot.clipId, clipVersion: snapshot.clipVersion,
      ...(snapshot.form ? { form: snapshot.form } : {}) } : null;
}

// The picker captures the exact structural gap, including empty sections and
// the terminal gap. A later insert/move cannot silently select a neighbor.
export function captureLibraryGap(doc, destination) {
  if (!id(doc?.projectId) || !id(doc?.id) || !destination ||
      ![destination.sectionId, destination.afterRowId, destination.beforeRowId].every(value => value === null || uuid(value))) return null;
  const gap = rowGaps(doc.activeDraft?.blocks).find(candidate => same(candidate, destination));
  return gap ? Object.freeze({ projectId: doc.projectId, documentId: doc.id,
    destination: Object.freeze({ ...gap }) }) : null;
}

export function resolveLibraryGap(doc, snapshot) {
  if (!snapshot || doc?.projectId !== snapshot.projectId || doc?.id !== snapshot.documentId) return null;
  const captured = captureLibraryGap(doc, snapshot.destination);
  return captured ? { kind: "gap", destination: captured.destination } : null;
}

export function resolveLibraryPlacement(doc, intent) {
  if (intent?.kind === "library-selected") return resolveWordDrop(doc, intent.target);
  if (intent?.kind === "library-unattached") return resolveUnattachedDrop(doc, intent.target);
  if (intent?.kind === "library-gap") return resolveLibraryGap(doc, intent.target);
  return null;
}

// Preparation must return precisely one new saved use in the requested row or
// gap, not an unrelated clip or another occurrence of the same source.
export function preparedLibraryUse(before, next, identity, placement) {
  if (next?.id !== before.id || next?.projectId !== before.projectId ||
      next.rowEditRevision !== (before.rowEditRevision ?? 0) + 1 ||
      !Array.isArray(next.activeDraft?.blocks)) return null;
  const source = { projectId: identity.researchProjectId, clipId: identity.clipId };
  const old = scriptUsesFor(before, source), uses = scriptUsesFor(next, source);
  const equal = (a, b) => a.rowId === b.rowId && a.placementId === b.placementId && a.version === b.version;
  const added = uses.filter(use => !old.some(prior => equal(use, prior)));
  if (uses.length !== old.length + 1 || !old.every(prior => uses.some(use => equal(use, prior))) ||
      added.length !== 1 || added[0].version !== identity.clipVersion) return null;
  const use = added[0];
  const row = rowOf(next, use.rowId);
  if (placement.kind !== "gap") {
    if (use.rowId !== placement.rowId || row?.type !== "narration") return null;
    if (placement.kind === "unattached") {
      return (row.unattachedVisuals ?? []).filter(slot => slot.slotId === use.placementId && slot.payload?.kind === "visual").length === 1 ? use : null;
    }
    if (placement.kind !== "selected_words" || !Array.isArray(row.tokens)) return null;
    const spoken = row.tokens.filter(token => token.spoken !== false);
    const start = spoken.findIndex(token => token.id === placement.startTokenId);
    const end = spoken.findIndex(token => token.id === placement.endTokenId);
    if (start < 0 || end < start) return null;
    const projection = projectReturnCards(row, next.activeDraft.blocks);
    const appearances = projection.cards.filter(card => card.slotId === use.placementId);
    return projection.renderable && appearances.length === 1 && appearances[0].kind === "visual" &&
      !appearances[0].compact && appearances[0].startTokenIndex === start && appearances[0].endTokenIndexExclusive === end + 1 ? use : null;
  }
  const { sectionId, afterRowId, beforeRowId } = placement.destination;
  const gaps = rowGaps(next.activeDraft.blocks);
  return row?.type === "visual_only" && !rowOf(before, row.id) && use.placementId === row.id &&
    gaps.some(gap => same(gap, { sectionId, afterRowId, beforeRowId: row.id })) &&
    gaps.some(gap => same(gap, { sectionId, afterRowId: row.id, beforeRowId })) ? use : null;
}

/** Selected menu uses the same frozen target shape as a physical Library drop. */
export function capturePickerTarget(doc, rowId, selection = null) {
  const row = captureMoveRow(doc, rowId);
  if (row?.type !== "narration") return null;
  if (!selection) return resolveUnattachedDrop(doc, row) ? { mode: "unattached", target: row } : null;
  const target = { row, range: selection };
  return resolveWordDrop(doc, target) ? { mode: "selected", target } : null;
}

/** A visuals-only row of its own between two rows. */
export function captureGapTarget(doc, gap) {
  const target = captureLibraryGap(doc, gap);
  return target ? { mode: "gap", target } : null;
}

export function resolvePickerTarget(doc, target) {
  return target?.mode === "selected" ? resolveWordDrop(doc, target.target)
    : target?.mode === "unattached" ? resolveUnattachedDrop(doc, target.target)
      : target?.mode === "gap" ? resolveLibraryGap(doc, target.target) : null;
}

export function captureStillCard(doc, catalog, identity) {
  if (!id(doc?.projectId) || !id(doc?.id) || catalog?.status !== "available" ||
      !uuid(catalog.projectId) || catalog.projectId !== identity?.researchProjectId ||
      !uuid(identity.itemId) || !version(identity.itemVersion) || !Array.isArray(catalog.stills)) return null;
  const found = catalog.stills.filter(item => item.itemId === identity.itemId);
  if (found.length !== 1 || found[0].itemVersion !== identity.itemVersion) return null;
  return Object.freeze({ timelineProjectId: doc.projectId, documentId: doc.id,
    researchProjectId: identity.researchProjectId, itemId: identity.itemId, itemVersion: identity.itemVersion });
}

export function resolveStillCard(doc, catalog, snapshot) {
  return same(captureStillCard(doc, catalog, snapshot), snapshot)
    ? { researchProjectId: snapshot.researchProjectId, itemId: snapshot.itemId, itemVersion: snapshot.itemVersion } : null;
}
