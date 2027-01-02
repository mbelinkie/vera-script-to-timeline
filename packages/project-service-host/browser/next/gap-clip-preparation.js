// Only a newly acknowledged, still-identical Draft occurrence gets automatic binding.
// The persisted intent is not a busy flag: another browser or a reopened page
// cannot know that a worker is running.
export const gettingClipReady = "Getting this clip ready…";
export const clipNeedsFootage = "Couldn’t get this clip ready. Open Footage to try again.";

export function gapRow(script, rowId) {
  const rows = script?.activeDraft?.blocks.filter(row => row.id === rowId) ?? [];
  return rows.length === 1 && rows[0].type === "visual_only" ? rows[0] : null;
}

export function pendingGapRow(script, rowId) {
  const row = gapRow(script, rowId);
  return row?.researchGapAudioDefaultPending === true && row.version === 1 &&
    row.researchClip && !("transcriptEvidence" in row.researchClip) && !row.frameBinding &&
    !row.stashOrigin && !row.clearedNarration && !row.additionalVisuals?.length &&
    row.payload?.pictureKind === "unresolved_visual" && row.payload.source?.kind === "unresolved_visual" &&
    row.payload.audioPolicy === "mute" && row.visualOnlyTiming?.kind === "visual_only" &&
    !row.visualOnlyTiming.selectedSourceRange && !row.visualOnlyTiming.placementDuration &&
    !row.visualOnlyTiming.matchAudioDuration && row.visualOnlyTiming.durationOverrideMs === undefined
    ? row : null;
}

/** The one clip on narration words with this slot or payload id. */
export function wordsClip(script, id) {
  const found = (script?.activeDraft?.blocks ?? []).flatMap(row => row.type !== "narration" ? [] :
    (row.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "content" && slot.payload?.kind === "visual" &&
      (slot.id === id || slot.payload.payloadId === id)).map(slot => ({ row, payload: slot.payload })));
  return found.length === 1 ? found[0] : null;
}

// A logged clip on words with no frame range yet. Without one it cannot be trimmed.
export function pendingWordsClip(script, id) {
  const found = wordsClip(script, id);
  const payload = found?.payload;
  return payload?.researchClip && !("transcriptEvidence" in payload.researchClip) && !payload.frameBinding &&
    payload.source?.kind === "unresolved_visual" &&
    !script.stashGroups?.some(group => group.rowIds.includes(found.row.id)) ? found : null;
}

// Never put a preparation card over a different payload or a playable picture.
export function preparationPlan(plan, preparation = []) {
  if (!preparation.length) return plan;
  return { ...plan, pictures: plan.pictures.map(picture => {
    if (picture.status !== "missing") return picture;
    const item = preparation.find(entry => entry.rowId === picture.rowId && entry.payloadId === picture.payloadId);
    return item ? { ...picture, card: item.status === "pending" ? gettingClipReady : clipNeedsFootage } : picture;
  }) };
}

// A deferred Play may resume only if the exact occurrences it waited on
// still exist as bound clips in the current plan. A move, delete, or refusal
// is not readiness, and a stale plan is not proof.
export function preparedForPlay(plan, waiting) {
  return waiting.every(item => plan.pictures.some(picture =>
    picture.rowId === item.rowId && picture.payloadId === item.payloadId &&
    picture.kind === "clip" && picture.source?.kind === "media_reference" &&
    ["available", "unchecked"].includes(picture.status)));
}
