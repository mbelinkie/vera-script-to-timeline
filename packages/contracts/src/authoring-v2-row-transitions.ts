import type { ScriptDocumentV2 } from "./generated/contracts-v2.js";

type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];
type Row = Exclude<Block, { type: "section" }>;

/** Section headings mark a divider without adding picture to it. */
export function rowTransitionDividerV2(
  blocks: readonly Block[], fromRowId: string | undefined, toRowId: string,
): { from?: Row; to: Row } | null {
  if (fromRowId === undefined) {
    const first = blocks.find((block): block is Row => block.type === "visual_only" ||
      block.type === "narration" && block.state === "active");
    return first?.id === toRowId ? { to: first } : null;
  }
  const rows = blocks.filter((block) => block.type !== "section");
  const index = rows.findIndex((row) => row.id === fromRowId);
  const from = rows[index];
  const to = rows[index + 1];
  return from && to?.id === toRowId ? { from, to } : null;
}

/** Swish alone may also join an On Camera row, with lower thirds the compiler keeps clear of it. */
export function transitionRowShapeForEffectV2(row: Row, effect: string | undefined): boolean {
  return effect === "Swish" && onCameraTransitionSlotV2(row) !== null || qualifiedTransitionRowShapeV2(row);
}

/** A writer can describe a dissolve between two full-row On Camera placeholders.
 * This is intent, not permission to deliver that effect on an untested target. */
export function authoringTransitionDividerShapeV2(divider: { from?: Row | undefined; to: Row }, effect: string | undefined,
  authoringWithoutTarget: boolean): boolean {
  if (authoringWithoutTarget && effect === "Cross Dissolve" && divider.from &&
      onCameraTransitionSlotV2(divider.from) && onCameraTransitionSlotV2(divider.to)) return true;
  return transitionRowShapeForEffectV2(divider.to, effect) &&
    (!divider.from || transitionRowShapeForEffectV2(divider.from, effect));
}

/** Even a review-state intent must not be invalidated by enabling independent sound. */
export function hasSavedRowTransitionV2(document: Pick<ScriptDocumentV2, "rowTransitions">, rowId: string): boolean {
  return (document.rowTransitions ?? []).some(intent => intent.fromRowId === rowId || intent.toRowId === rowId);
}

/** Sound switches must preserve every saved transition, including review-state intents. */
export function standaloneClipSoundTransitionReasonV2(document: Pick<ScriptDocumentV2, "rowTransitions">, rowId: string): string | undefined {
  return hasSavedRowTransitionV2(document, rowId) ? "Remove the transition first." : undefined;
}

/** Structural eligibility only. The compiler still verifies media and handles. */
export function qualifiedTransitionRowShapeV2(row: Row): boolean {
  if (row.type === "visual_only") {
    // A source-free Wall of Text is never a qualified clip at either edge.
    return !row.additionalVisuals?.length && row.payload.kind === "visual" &&
      row.payload.pictureKind === "clip" && row.payload.audioPolicy === "mute";
  }
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection === true ||
      row.overlayEvents.length !== 0 || row.primaryVisualSequence?.slots.length !== 1) return false;
  const slot = row.primaryVisualSequence.slots[0];
  return slot?.kind === "content" && slot.relation.kind === "base" &&
    slot.boundaryBefore.kind === "row_start" && slot.playoutPolicy === "match_structural_interval" &&
    slot.payload.kind === "visual" && slot.payload.pictureKind === "clip" && slot.payload.audioPolicy === "mute";
}

/** If Full is the only structural problem, explain how to make this divider eligible. */
export function fullSoundTransitionReasonV2(divider: { from?: Row | undefined; to: Row }, effect?: string): string | undefined {
  const full = (row: Row) => row.type === "visual_only" && !row.additionalVisuals?.length &&
    row.payload.kind === "visual" && row.payload.pictureKind === "clip" && row.payload.audioPolicy === "full";
  const rows = divider.from ? [divider.from, divider.to] : [divider.to];
  if (rows.some(full) && rows.every(row => full(row) || transitionRowShapeForEffectV2(row, effect))) {
    return "Switch this clip to No sound to add a transition.";
  }
  return undefined;
}

/** The one slot of a row that is On Camera from start to end, without a chosen recorded take. */
export function onCameraTransitionSlotV2(row: Row) {
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection === true ||
      row.overlayEvents.some((overlay) => !overlay.lowerThird) || row.primaryVisualSequence?.slots.length !== 1) return null;
  const slot = row.primaryVisualSequence.slots[0];
  return slot?.kind === "content" && slot.relation.kind === "base" && slot.boundaryBefore.kind === "row_start" &&
    slot.playoutPolicy === "match_structural_interval" && slot.payload.kind === "on_camera" &&
    slot.payload.presenterChoiceId === null ? slot : null;
}

/** The opening fade may coexist with the next dissolve; only the compiler
 * knows whether their actual frame spans overlap. Two-sided dividers retain
 * #677's conservative shared-row guard, including across section headings. */
export function rowTransitionConflictsV2(
  intents: NonNullable<ScriptDocumentV2["rowTransitions"]>, fromRowId: string | undefined, toRowId: string,
): boolean {
  return intents.some((intent) =>
    (intent.fromRowId === fromRowId && intent.toRowId === toRowId) ||
    (fromRowId !== undefined && intent.fromRowId !== undefined && intent.state === "active" &&
      [intent.fromRowId, intent.toRowId].some((id) => id === fromRowId || id === toRowId)));
}
