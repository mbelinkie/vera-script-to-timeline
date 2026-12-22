// All ranges are half-open, in decoded cut-local frames. No document mutation.
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const positive = n => Number.isSafeInteger(n) && n > 0;
export function trimKey(actorId, timelineProjectId, card) {
  if (![actorId, timelineProjectId, card?.projectId, card?.clipId].every(id => typeof id === "string" && uuid.test(id)) ||
      !positive(card.clipVersion)) return null;
  return "vera.authoring.libraryTrim.v1:" + [actorId, timelineProjectId, card.projectId, card.clipId, card.clipVersion].join(":");
}

export function verifiedDescription(card, value) {
  if (!value || value.clipId !== card.clipId || value.clipVersion !== card.clipVersion ||
      typeof value.mediaReferenceId !== "string" || !uuid.test(value.mediaReferenceId) ||
      !positive(value.totalFrames) || !positive(value.frameRate?.numerator) || !positive(value.frameRate?.denominator)) return null;
  const timing = value.transcriptTiming;
  const transcriptTiming = ["word", "cue"].includes(timing?.precision) && Array.isArray(timing.entries) &&
    timing.entries.every(entry => entry && Number.isSafeInteger(entry.startFrame) && Number.isSafeInteger(entry.endFrame) &&
      entry.startFrame >= 0 && entry.endFrame > entry.startFrame && entry.endFrame <= value.totalFrames &&
      typeof entry.text === "string" && entry.text.trim()) ? timing : null;
  return { mediaReferenceId: value.mediaReferenceId, totalFrames: value.totalFrames, frameRate: { numerator: value.frameRate.numerator, denominator: value.frameRate.denominator }, transcriptTiming };
}

export function validRange(range, total) {
  return positive(total) && Number.isSafeInteger(range?.start) && Number.isSafeInteger(range?.end) &&
    range.start >= 0 && range.end > range.start && range.end <= total;
}

export function createTrimModel(description, key, storage) {
  const { totalFrames: total, frameRate, mediaReferenceId } = description;
  if (!positive(total) || !key || !uuid.test(mediaReferenceId)) throw new Error("Expected verified trim identity");
  let committed = { start: 0, end: total }, draft = null;
  try {
    const saved = JSON.parse(storage?.getItem(key) ?? "null");
    if (saved?.mediaReferenceId === mediaReferenceId && saved.total === total && saved.numerator === frameRate.numerator &&
        saved.denominator === frameRate.denominator && validRange(saved.range, total)) committed = { start: saved.range.start, end: saved.range.end };
  } catch { /* malformed or inaccessible preferences are not media authority */ }
  return {
    range: () => ({ ...(draft ?? committed) }),
    committed: () => ({ ...committed }),
    begin() { draft = { ...committed }; },
    update(edge, frame) {
      if (!draft || !Number.isSafeInteger(frame)) return;
      if (edge === "start") draft.start = Math.max(0, Math.min(draft.end - 1, frame));
      if (edge === "end") draft.end = Math.min(total, Math.max(draft.start + 1, frame));
    },
    cancel() { draft = null; },
    commit() {
      if (!draft) return false;
      const changed = committed.start !== draft.start || committed.end !== draft.end;
      if (changed) {
        committed = draft;
        try { storage?.setItem(key, JSON.stringify({ mediaReferenceId, total, ...frameRate, range: committed })); }
        catch { /* still retained for this open session */ }
      }
      draft = null;
      return changed;
    },
  };
}


// Called only on a completed edit, never from pointermove, open or seek.
// The authorization/identity read may finish after the dialog was abandoned.
export async function commitVerifiedTrim({ read, card, description, model, signal, isCurrent }) {
  let fresh;
  try { fresh = verifiedDescription(card, await read("describe", {}, signal)); }
  catch (error) { model.cancel(); throw error; }
  if (signal.aborted || !isCurrent()) { model.cancel(); return false; }
  if (!fresh || fresh.mediaReferenceId !== description.mediaReferenceId ||
      fresh.totalFrames !== description.totalFrames ||
      fresh.frameRate.numerator !== description.frameRate.numerator ||
      fresh.frameRate.denominator !== description.frameRate.denominator) {
    model.cancel();
    throw new Error("The verified cut changed.");
  }
  model.commit();
  return true;
}
