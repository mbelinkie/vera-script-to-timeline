import type { ContentSlot, NarratedVisualPayloadV2, NarrationBlockV2 } from "./generated/contracts-v2.js";
import {
  attachVisualV2,
  replaceRangeWithCameraV2,
  derivedCoverageIdV2,
  hasVisualWordRangeV2,
  isCoverageRefusalV2,
  removeVisualV2,
  type CoverageRefusalV2,
} from "./authoring-v2-coverage.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import { droppedVisualDetailsV2, retypeVisualPayloadV2 } from "./authoring-v2-visual-type.js";
import type { DroppedVisualDetailV2, VisualSequenceEditCommandV2, VisualTypeChangeV2 } from "./authoring-v2.js";

/**
 * The life of one visual card after it exists (S03 §4, #578): move it to
 * another row, attach it to words, change its type, delete it, or lift it out
 * for Stash. Every function here edits the rows it is given in place and
 * either completes or returns a refusal having changed nothing; the callers
 * work on a private copy of the document and make the edit one Undo entry.
 *
 * A visual is found either on words (a content slot in the row's sequence) or
 * waiting for Attach to words (`unattachedVisuals`). On Camera is neither: it
 * is what fills the words no visual covers (D193), so it cannot be moved,
 * stashed, deleted or retyped.
 */

export interface VisualLifecycleOutcomeV2 {
  slotIds: string[];
  payloadIds: string[];
  dropped?: DroppedVisualDetailV2[];
}

export type VisualLifecycleResultV2 = VisualLifecycleOutcomeV2 | CoverageRefusalV2;
type SelectionType = Extract<VisualSequenceEditCommandV2, { kind: "add_visual_on_selection" }>["visualType"];
type ReplaceResearchClip = Extract<VisualSequenceEditCommandV2, { kind: "replace_research_clip" }>;
const selectionTypes = ["onscreen_placeholder", "need_to_find", "visual_undefined", "web_capture", "on_camera"];

function sourceFreePayload(payloadId: string, type: Exclude<SelectionType, "on_camera">) {
  const initial = { kind: "undefined" as const, payloadId, description: "No visual has been chosen for these words." };
  if (type === "visual_undefined") return initial;
  const result = retypeVisualPayloadV2(initial, { type });
  return result.ok ? result.payload : null;
}

function refusal(code: string, message: string, entityId?: string): CoverageRefusalV2 {
  return { code, message, ...(entityId ? { entityId } : {}) };
}

function placedSlot(row: NarrationBlockV2, slotId: string): ContentSlot | undefined {
  return row.primaryVisualSequence?.slots.find((slot): slot is ContentSlot => slot.kind === "content" && slot.id === slotId);
}

function dropWaiting(row: NarrationBlockV2, slotId: string): void {
  const rest = (row.unattachedVisuals ?? []).filter((item) => item.slotId !== slotId);
  if (rest.length > 0) row.unattachedVisuals = rest;
  else delete row.unattachedVisuals;
}

function bump(row: NarrationBlockV2): void {
  if (row.primaryVisualSequence) row.primaryVisualSequence.version += 1;
}

/** Take a placed visual off its words and store the recalculated row. */
function unplace(row: NarrationBlockV2, slotId: string): { slotIds: string[]; payloadIds: string[] } | CoverageRefusalV2 {
  const removed = removeVisualV2(row, slotId);
  if (isCoverageRefusalV2(removed)) return removed;
  row.primaryVisualSequence!.slots = removed.slots;
  bump(row);
  return { slotIds: removed.changedSlotIds, payloadIds: removed.payloadIds };
}

/**
 * Lift one visual out of its row, keeping its source and trim, for a move to
 * another row or to Stash. On Camera fills the words it leaves.
 */
export function liftVisualV2(
  row: NarrationBlockV2,
  slotId: string,
  purpose: "moved" | "stashed",
): { payload: NarratedVisualPayloadV2; slotIds: string[]; payloadIds: string[] } | CoverageRefusalV2 {
  const waiting = (row.unattachedVisuals ?? []).find((item) => item.slotId === slotId);
  if (waiting) {
    dropWaiting(row, slotId);
    bump(row);
    return { payload: waiting.payload, slotIds: [slotId], payloadIds: [waiting.payload.payloadId] };
  }
  const slot = placedSlot(row, slotId);
  if (!slot) return refusal("VISUAL_SLOT_MISSING", "Choose a visual that is in this row.", slotId);
  if (slot.payload.kind === "on_camera") {
    return refusal("ON_CAMERA_NOT_A_VISUAL", `On Camera fills the words no visual covers, so it cannot be ${purpose}. Move or stash a visual instead.`, slotId);
  }
  if (slot.payload.kind === "undefined") {
    return refusal("VISUAL_UNDEFINED_EMPTY", `Visual Undefined has no picture yet, so there is nothing to be ${purpose}. Choose a type for it first.`, slotId);
  }
  const payload = slot.payload;
  const unplaced = unplace(row, slotId);
  if (isCoverageRefusalV2(unplaced)) return unplaced;
  return { payload, ...unplaced };
}

/** Drag a card to another row (D87, D88, D146). */
export function moveVisualToRowV2(
  source: NarrationBlockV2,
  destination: NarrationBlockV2,
  slotId: string,
): VisualLifecycleResultV2 {
  if (source.id === destination.id) {
    return refusal("CROSS_ROW_REQUIRED", "This visual is already in that row. Use Attach to words or Set range to place it on different words.", slotId);
  }
  const wordless = spokenTokensV2(destination).length === 0;
  const destinationSequence = destination.primaryVisualSequence;
  const only = destinationSequence?.slots.length === 1 ? destinationSequence.slots[0] : undefined;
  if (wordless) {
    // A row with no narration has no words to wait for: the visual is simply that row's picture (D146).
    if (!destinationSequence) {
      return refusal("PRIMARY_SEQUENCE_MISSING", "The row you are moving to has no picture sequence to hold a visual.", destination.id);
    }
    const free = only?.kind === "content" &&
      (only.payload.kind === "undefined" || only.payload.kind === "on_camera" && only.payload.presenterChoiceId === null);
    if (!free) {
      return refusal("WORDLESS_ROW_VISUAL_TAKEN", "That row has no narration and already holds a picture. A row without words holds one picture for now; move or delete it first.", destination.id);
    }
  }
  const lifted = liftVisualV2(source, slotId, "moved");
  if (isCoverageRefusalV2(lifted)) return lifted;
  const slotIds = [...lifted.slotIds];
  if (wordless) {
    slotIds.push(only!.id, slotId);
    destinationSequence!.slots = [{
      id: slotId, kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: lifted.payload, playoutPolicy: "match_structural_interval", version: 1,
    }];
  } else {
    destination.unattachedVisuals = [...(destination.unattachedVisuals ?? []), { slotId, payload: lifted.payload, version: 1 }];
  }
  bump(destination);
  return { slotIds: [...new Set(slotIds)], payloadIds: lifted.payloadIds };
}

/** Attach to words (D113): the waiting visual takes the whole selection and its neighbours make room. */
export function attachVisualToWordsV2(
  row: NarrationBlockV2,
  slotId: string,
  startTokenId: string,
  endTokenId: string,
): VisualLifecycleResultV2 {
  const attached = attachVisualV2(row, slotId, startTokenId, endTokenId);
  if (isCoverageRefusalV2(attached)) return attached;
  row.primaryVisualSequence!.slots = attached.slots;
  dropWaiting(row, slotId);
  if (attached.unattached.length > 0) row.unattachedVisuals = [...(row.unattachedVisuals ?? []), ...attached.unattached];
  bump(row);
  return { slotIds: attached.changedSlotIds, payloadIds: attached.payloadIds };
}

/** Park an ordinary source-free visual without changing any spoken coverage. */
export function addWaitingVisualV2(
  row: NarrationBlockV2, slotId: string, payloadId: string,
  visualType: Extract<VisualSequenceEditCommandV2, { kind: "add_waiting_visual" }>["visualType"],
): VisualLifecycleResultV2 {
  const sequence = row.primaryVisualSequence;
  if (!sequence || sequence.version >= Number.MAX_SAFE_INTEGER || row.state !== "active" ||
      row.plainDirection || !spokenTokensV2(row).length) {
    return refusal("WAITING_VISUAL_ROW_INVALID", "Choose an active row with spoken words.", row.id);
  }
  if (!["onscreen_placeholder", "need_to_find", "web_capture"].includes(visualType)) {
    return refusal("ADD_VISUAL_TYPE_INVALID", "Choose a supported waiting visual.", slotId);
  }
  if (sequence.slots.some(slot => slot.id === slotId) || row.unattachedVisuals?.some(slot => slot.slotId === slotId)) {
    return refusal("VISUAL_SLOT_ID_DUPLICATE", "Use a fresh visual identity.", slotId);
  }
  const initial = retypeVisualPayloadV2({ kind: "undefined", payloadId, description: "No visual has been chosen for these words." }, { type: visualType });
  if (!initial.ok) return refusal(initial.code, initial.message, slotId);
  if (initial.payload.kind !== "visual") return refusal("VISUAL_ADD_SOURCE_MISSING", "Choose a supported visual.", slotId);
  row.unattachedVisuals = [...(row.unattachedVisuals ?? []), { slotId, payload: initial.payload, version: 1 }];
  bump(row);
  return { slotIds: [slotId], payloadIds: [payloadId] };
}

/** Add a source-free visual on selected spoken words as one atomic sequence edit (D94). */
export function addVisualOnSelectionV2(
  row: NarrationBlockV2,
  slotId: string,
  payloadId: string,
  startTokenId: string,
  endTokenId: string,
  visualType: SelectionType,
): VisualLifecycleResultV2 {
  const version = row.primaryVisualSequence?.version;
  if (version === undefined) return refusal("PRIMARY_SEQUENCE_MISSING", "The row has no picture sequence.", row.id);
  // A command from JSON is not guaranteed to respect its TypeScript discriminant.
  if (!selectionTypes.includes(visualType)) {
    return refusal("ADD_VISUAL_TYPE_INVALID", "Choose an available source-free visual type.", slotId);
  }
  if (version >= Number.MAX_SAFE_INTEGER) {
    return refusal("SEQUENCE_VERSION_EXHAUSTED", "This picture sequence cannot advance its version.", row.id);
  }
  if (row.primaryVisualSequence!.slots.some((slot) => slot.id === slotId) ||
      (row.unattachedVisuals ?? []).some((item) => item.slotId === slotId)) {
    return refusal("VISUAL_SLOT_ID_DUPLICATE", "Use a fresh visual identity for the selected words.", slotId);
  }

  if (visualType === "on_camera") {
    if (row.state !== "active" || row.plainDirection || !spokenTokensV2(row).length)
      return refusal("RANGE_ROW_INVALID", "Choose spoken words in an active narration row.", row.id);
    const result = replaceRangeWithCameraV2(row, slotId, startTokenId, endTokenId);
    if (isCoverageRefusalV2(result)) return result;
    row.primaryVisualSequence!.slots = result.slots;
    if (result.unattached.length) row.unattachedVisuals = [...(row.unattachedVisuals ?? []), ...result.unattached];
    bump(row);
    return { slotIds: result.changedSlotIds, payloadIds: result.payloadIds };
  }

  // The existing Attach/Change functions mutate rows on success; never expose
  // their intermediate changes or version bumps to the caller on failure.
  const scratch = structuredClone(row);
  const initial = sourceFreePayload(payloadId, visualType === "visual_undefined" ? "need_to_find" : visualType);
  if (initial?.kind !== "visual") {
    return refusal("VISUAL_ADD_SOURCE_MISSING", "The new visual cannot be placed on words.", slotId);
  }
  scratch.unattachedVisuals = [...(scratch.unattachedVisuals ?? []), { slotId, payload: initial, version: 1 }];
  const attached = attachVisualToWordsV2(scratch, slotId, startTokenId, endTokenId);
  if (isCoverageRefusalV2(attached)) return attached;

  let outcome = attached;
  if (visualType === "visual_undefined") {
    // Undefined cannot wait unattached; attach an ephemeral Need to Find,
    // then change its placed payload. Neither temporary state is published.
    const changed = changeVisualTypeV2(scratch, slotId, { type: "visual_undefined" });
    if (isCoverageRefusalV2(changed)) return changed;
    outcome = {
      slotIds: [...new Set([...attached.slotIds, ...changed.slotIds])],
      payloadIds: [...new Set([...attached.payloadIds, ...changed.payloadIds])],
    };
  }

  scratch.primaryVisualSequence!.version = version + 1;
  if (scratch.unattachedVisuals === undefined) delete row.unattachedVisuals;
  Object.assign(row, scratch);
  return outcome;
}

/** Replace the interval's visual without making its neighbours give up and retake words. */
export function replaceResearchClipV2(row: NarrationBlockV2, command: ReplaceResearchClip): VisualLifecycleResultV2 {
  const { slotId, payloadId, visualType } = command;
  const sequence = row.primaryVisualSequence;
  const slot = placedSlot(row, slotId);
  const old = slot?.payload;
  if (row.state !== "active" || row.plainDirection || row.attachedFootage || !sequence ||
      row.version >= Number.MAX_SAFE_INTEGER || sequence.version >= Number.MAX_SAFE_INTEGER ||
      !slot || old?.kind !== "visual" || !old.researchClip || old.youtubePresentation ||
      old.payloadId !== payloadId || !hasVisualWordRangeV2(row, slotId)) {
    return refusal("RESEARCH_CLIP_REPLACEMENT_UNAVAILABLE", "Choose the current Research clip on spoken words in an editable row.", slotId);
  }
  if (!selectionTypes.includes(visualType)) {
    return refusal("RESEARCH_CLIP_REPLACEMENT_TYPE", "Still Image, Graphic and Footage need a source picked. Choose a type that needs no source.", slotId);
  }
  const dropped = droppedVisualDetailsV2(old, { type: visualType });
  if (visualType === "on_camera") {
    if (slot.relation.kind === "cutaway") {
      return refusal("RESEARCH_CLIP_CAMERA_CUTAWAY", "On Camera cannot replace a cutaway here.", slotId);
    }
    const removed = unplace(row, slotId);
    if (isCoverageRefusalV2(removed)) return removed;
    row.version += 1;
    return { ...removed, dropped };
  }

  const { newSlotId, newPayloadId } = command;
  const payload = sourceFreePayload(newPayloadId, visualType);
  if (!payload) return refusal("RESEARCH_CLIP_REPLACEMENT_TYPE", "Choose a type that needs no source.", slotId);
  const changedSlotIds = [slotId, newSlotId];
  sequence.slots = sequence.slots.map(item => {
    if (item === slot) return { ...slot, id: newSlotId, payload, version: 1 };
    if (item.kind === "return" && item.parentSlotId === slotId) {
      changedSlotIds.push(item.id);
      return { ...item, parentSlotId: newSlotId, version: item.version + 1 };
    }
    if (item.kind === "content" && item.relation.kind === "cutaway" && item.relation.parentSlotId === slotId) {
      changedSlotIds.push(item.id);
      return { ...item, relation: { ...item.relation, parentSlotId: newSlotId }, version: item.version + 1 };
    }
    return item;
  });
  bump(row);
  row.version += 1;
  return { slotIds: changedSlotIds, payloadIds: [payloadId, newPayloadId], dropped };
}

/** Recognize a replacement in a saved document pair for comment replay.
 * The row revision distinguishes the On Camera choice from ordinary Delete.
 */
export function replacedResearchShotV2(before: NarrationBlockV2, after: NarrationBlockV2, slotId: string): string | undefined {
  const prior = before.primaryVisualSequence;
  const next = after.primaryVisualSequence;
  if (!prior || !next || next.id !== prior.id || next.version !== prior.version + 1 ||
      after.version !== before.version + 1 || after.text !== before.text || placedSlot(after, slotId)) return undefined;
  const old = placedSlot(before, slotId)?.payload;
  if (old?.kind !== "visual" || !old.researchClip) return undefined;
  const base = { kind: "replace_research_clip" as const, blockId: before.id, slotId, payloadId: old.payloadId };
  const matches = (command: ReplaceResearchClip) => {
    const scratch = structuredClone(before);
    return !isCoverageRefusalV2(replaceResearchClipV2(scratch, command)) &&
      sameAuthoringJsonV2(scratch.primaryVisualSequence, next);
  };
  const candidate = next.slots[prior.slots.findIndex(slot => slot.id === slotId)];
  if (candidate?.kind === "content" && candidate.payload.kind !== "on_camera" &&
      !prior.slots.some(slot => slot.id === candidate.id)) {
    const ids = { newSlotId: candidate.id, newPayloadId: candidate.payload.payloadId };
    const types = ["onscreen_placeholder", "need_to_find", "visual_undefined", "web_capture"] as const;
    if (types.some(visualType => matches({ ...base, ...ids, visualType }))) return old.payloadId;
  }
  return matches({ ...base, visualType: "on_camera" }) ? old.payloadId : undefined;
}

/** Delete (D100): On Camera fills the words; the row's last visual leaves Visual Undefined on them instead. */
export function deleteVisualV2(row: NarrationBlockV2, slotId: string): VisualLifecycleResultV2 {
  const waiting = (row.unattachedVisuals ?? []).find((item) => item.slotId === slotId);
  if (waiting) {
    dropWaiting(row, slotId);
    bump(row);
    return { slotIds: [slotId], payloadIds: [waiting.payload.payloadId] };
  }
  const sequence = row.primaryVisualSequence;
  const slot = placedSlot(row, slotId);
  if (!sequence || !slot) return refusal("VISUAL_SLOT_MISSING", "Choose a visual that is in this row.", slotId);
  if (slot.payload.kind === "on_camera") {
    return refusal("ON_CAMERA_NOT_A_VISUAL", "On Camera fills the words no visual covers, so it cannot be deleted. Put a visual on those words instead.", slotId);
  }
  const others = sequence.slots.some((candidate) =>
    candidate.kind === "content" && candidate.id !== slotId && candidate.payload.kind !== "on_camera") ||
    (row.unattachedVisuals ?? []).length > 0;
  if (others) return unplace(row, slotId);
  if (slot.payload.kind === "undefined") {
    return refusal("VISUAL_UNDEFINED_LAST", "This row's only card is already Visual Undefined, so there is nothing left to delete.", slotId);
  }
  const deletedPayloadId = slot.payload.payloadId;
  const undefinedPayloadId = derivedCoverageIdV2(`${sequence.id}:deleted:${deletedPayloadId}`);
  slot.payload = { kind: "undefined", payloadId: undefinedPayloadId, description: "The row's last visual was deleted." };
  slot.version += 1;
  bump(row);
  return { slotIds: [slotId], payloadIds: [deletedPayloadId, undefinedPayloadId] };
}

/** Change type (D93, D100): the visual keeps its words and identity; what the new type cannot hold is reported. */
export function changeVisualTypeV2(row: NarrationBlockV2, slotId: string, to: VisualTypeChangeV2): VisualLifecycleResultV2 {
  const waiting = (row.unattachedVisuals ?? []).find((item) => item.slotId === slotId);
  const slot = waiting ? undefined : placedSlot(row, slotId);
  if (!waiting && !slot) return refusal("VISUAL_SLOT_MISSING", "Choose a visual that is in this row.", slotId);
  if (slot?.payload.kind === "on_camera") {
    return refusal("ON_CAMERA_NOT_A_VISUAL", "On Camera fills the words no visual covers, so it has no type to change. Add a visual on those words instead.", slotId);
  }
  const current = (waiting?.payload ?? slot!.payload);
  if (current.kind === "visual" && current.youtubePresentation) {
    return refusal("YOUTUBE_PRESENTATION_REVIEW_REQUIRED",
      "Move or explicitly delete this saved presentation placement before changing its picture type.", slotId);
  }

  if (to.type === "on_camera") {
    // On Camera is not stored as a visual: choosing it means nothing covers these words any more.
    const dropped: DroppedVisualDetailV2[] = [{
      what: "visual",
      message: waiting
        ? "The visual was removed. It had no words, so nothing else in the row changes."
        : "The visual was removed, and On Camera now fills its words.",
    }];
    if (waiting) {
      dropWaiting(row, slotId);
      bump(row);
      return { slotIds: [slotId], payloadIds: [current.payloadId], dropped };
    }
    const unplaced = unplace(row, slotId);
    return isCoverageRefusalV2(unplaced) ? unplaced : { ...unplaced, dropped };
  }

  const retyped = retypeVisualPayloadV2(current, to);
  if (!retyped.ok) return refusal(retyped.code, retyped.message, slotId);
  if (waiting) {
    if (retyped.payload.kind !== "visual") {
      return refusal("CHANGE_TYPE_NEEDS_WORDS", "Visual Undefined marks words that still need a picture. Attach this visual to words first, or delete it.", slotId);
    }
    waiting.payload = retyped.payload;
    waiting.version += 1;
  } else {
    const staysFootage = retyped.payload.kind === "visual" && retyped.payload.pictureKind === "clip";
    if (slot!.playoutPolicy === "complete_logged_clip" && !staysFootage) {
      return refusal("COMPLETE_CLIP_REPAIR_REQUIRED", "This footage plays to its own end and the next cut depends on it. Give the next cut an exact word before changing its type.", slotId);
    }
    slot!.payload = retyped.payload;
    slot!.version += 1;
  }
  bump(row);
  return { slotIds: [slotId], payloadIds: [current.payloadId], dropped: retyped.dropped };
}
