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

// Whether `row` is `pending` exactly as the host's own preparation saves it (research-media-authoring.ts
// `attach`), with nothing changed since: a later sound, trim or other edit differs in its version or range.
export function preparedFrom(pending, row, same) {
  const binding = row?.frameBinding, audioPolicy = row?.payload?.audioPolicy;
  if (!pending?.researchGapAudioDefaultPending || !binding || !["full", "mute"].includes(audioPolicy) ||
      binding.clipId !== pending.researchClip.clipId || binding.clipVersion !== pending.researchClip.clipVersion) return false;
  const { researchGapAudioDefaultPending: _consumed, ...kept } = pending;
  return same(row, { ...kept, version: pending.version + 1, frameBinding: binding,
    payload: { ...pending.payload, audioPolicy, pictureKind: "clip",
      source: { kind: "media_reference", mediaReferenceId: binding.mediaReferenceId } },
    visualOnlyTiming: { ...pending.visualOnlyTiming,
      selectedSourceRange: { startFrame: 0, durationFrames: binding.loggedEndFrame } } });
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

// The words' visuals `pending` as the host saves them once it has bound this clip, or null.
export function preparedWordsVisuals(pending, current, payloadId) {
  const binding = current?.slots?.find(slot => slot.payload?.payloadId === payloadId)?.payload.frameBinding;
  if (!binding || !pending) return null;
  return { ...pending, slots: pending.slots.map(slot => slot.payload?.payloadId !== payloadId ? slot : { ...slot,
    payload: { ...slot.payload, frameBinding: binding, pictureKind: "clip",
      source: { kind: "media_reference", mediaReferenceId: binding.mediaReferenceId },
      selectedSourceRange: { startFrame: 0, durationFrames: binding.loggedEndFrame },
      sourceUsage: { sourceInFrame: 0 } } }) };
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
