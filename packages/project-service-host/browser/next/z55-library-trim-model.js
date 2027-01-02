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

// Storage is only a proposed trim. The insertion host must independently verify
// the immutable media reference and bounds before applying it to the document.
export function storedTrimChoice(key, storage) {
  if (!key) return null;
  try {
    const saved = JSON.parse(storage?.getItem(key) ?? "null");
    if (!saved || !uuid.test(saved.mediaReferenceId) || !positive(saved.numerator) || !positive(saved.denominator) ||
        !validRange(saved.range, saved.total)) return null;
    return { mediaReferenceId: saved.mediaReferenceId, totalFrames: saved.total,
      frameRate: { numerator: saved.numerator, denominator: saved.denominator },
      normal: { start: saved.range.start, end: saved.range.end } };
  } catch { return null; }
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


// Selected words fix the record interval. A source-point edit changes one
// discriminated point only; it never changes the ordinary personal trim.
export function createSelectedPointModel(description, initial) {
  const total = description.totalFrames;
  const clamp = (edge, frame) => edge === "end" ? Math.max(1, Math.min(total, frame)) :
    Math.max(0, Math.min(total - 1, frame));
  let committed = { edge: initial.edge, frame: clamp(initial.edge, initial.frame) }, draft = null;
  return {
    point: () => ({ ...(draft ?? committed) }),
    committedPoint: () => ({ ...committed }),
    range: () => {
      const { edge, frame } = draft ?? committed;
      return edge === "end" ? { start: 0, end: frame } : { start: frame, end: total };
    },
    committed: () => committed.edge === "end" ? { start: 0, end: committed.frame } : { start: committed.frame, end: total },
    begin() { draft = { ...committed }; },
    update(edge, frame) {
      if (!draft || !["start", "end"].includes(edge) || !Number.isSafeInteger(frame)) return;
      draft = { edge, frame: clamp(edge, frame) };
    },
    cancel() { draft = null; },
    commit() {
      if (!draft) return false;
      const changed = draft.edge !== committed.edge || draft.frame !== committed.frame;
      committed = draft; draft = null;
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
