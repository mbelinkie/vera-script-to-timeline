// #84: what the F19 r3 design says about a changed Research range, from the saved
// script and the choices API. Pure: no DOM, no requests.

const lower = value => typeof value === "string" ? value.toLowerCase() : "";
const dash = "–";

/** One saved use by the identity the choices API gives it: its pin, verified cut and trim. */
export function savedRangeUse(document, occurrenceId) {
  const id = lower(occurrenceId);
  const use = (pin, binding, range) => pin ? { pin, binding: binding ?? null, range: range ?? null } : null;
  const visual = owner => use(owner.researchClip, owner.frameBinding, owner.visualOnlyTiming?.selectedSourceRange);
  for (const row of [...(document?.activeDraft?.blocks ?? []), ...(document?.stash ?? []).flatMap(bundle => bundle.rows)]) {
    if (row.type === "visual_only") {
      if (lower(row.id) === id) return visual(row);
      const child = row.additionalVisuals?.find(item => lower(item.payload?.payloadId) === id);
      if (child) return visual(child);
    } else if (row.type === "narration") {
      const clip = row.attachedFootage?.clip;
      if (clip && lower(clip.id) === id) return visual(clip);
      const payload = [...(row.primaryVisualSequence?.slots ?? []), ...(row.unattachedVisuals ?? []), ...(row.overlayEvents ?? [])]
        .map(owner => owner.payload).find(item => item && lower(item.payloadId) === id);
      if (payload) return use(payload.researchClip, payload.frameBinding, payload.selectedSourceRange);
    }
  }
  return null;
}

/** The script card for one listed use. Stash and hidden owners have none. */
export function cardForUse(cards, occurrence, document) {
  const id = lower(occurrence.occurrenceId), { kind, rowId } = occurrence.location ?? {};
  if (!savedRangeUse(document, id)) return null;
  if (kind === "active_visual") return cards.find(card => card.kind === "visual_only" && lower(card.placementId) === id) ?? null;
  if (kind === "active_primary" || kind === "active_overlay") return cards.find(card => lower(card.payloadId) === id) ?? null;
  // An attached clip shows through its row's one projected picture.
  if (kind === "active_attachment") {
    const clipId = lower(savedRangeUse(document, id).pin.clipId);
    return cards.find(card => card.kind === "primary" && lower(card.rowId) === lower(rowId) && lower(card.clipId) === clipId) ?? null;
  }
  return null;
}

const clock = (ms, tenths) => {
  const seconds = Math.floor(ms / 1000);
  return String(Math.floor(seconds / 60)).padStart(2, "0") + ":" + String(seconds % 60).padStart(2, "0") +
    (tenths ? "." + Math.floor(ms % 1000 / 100) : "");
};
/** r3's mm:ss, with tenths when whole seconds would hide the difference. */
export function rangeText({ startMs, endMs }, tenths = false) {
  return clock(startMs, tenths) + dash + clock(endMs, tenths);
}
const same = (a, b) => rangeText(a) === rangeText(b);
const whole = range => clock(range.startMs) !== clock(range.endMs);
/** Both ranges of one comparison, in the same precision. */
export function rangePair(saved, changed) {
  const tenths = !whole(saved) || !whole(changed) || same(saved, changed);
  return { saved: rangeText(saved, tenths), changed: rangeText(changed, tenths) };
}

/** The part of the source this use plays, on the Research clip's own clock. */
export function playedRange({ pin, binding, range }) {
  const logged = { startMs: pin.loggedSelection.exportStartMs, endMs: pin.loggedSelection.exportEndMs };
  const frames = binding ? binding.loggedEndFrame - binding.loggedStartFrame : 0;
  if (!range || !(frames > 0) || range.startFrame === binding.loggedStartFrame && range.durationFrames === frames) {
    return { ...logged, logged, trimmed: false };
  }
  const at = frame => Math.round(logged.startMs + (frame - binding.loggedStartFrame) * (logged.endMs - logged.startMs) / frames);
  return { startMs: at(range.startFrame), endMs: at(range.startFrame + range.durationFrames), logged, trimmed: true };
}

export function playedText(use) {
  const played = playedRange(use);
  if (!played.trimmed) return { plays: "Plays " + rangeText(played, !whole(played)), note: "Full logged range" };
  const text = rangePair(played, played.logged);
  return { plays: "Plays " + text.saved, note: "Trimmed from logged " + text.changed };
}

/** An estimate from the words the card covers; only a build measures the recorded narration. */
export function shortfallText(card, changed) {
  const short = (card?.needSeconds ?? 0) - (changed.endMs - changed.startMs) / 1000;
  if (!(short >= 0.1)) return "";
  return "About " + short.toFixed(1) + "s shorter than the narration it covers. A build refuses a range that doesn’t cover its words.";
}

export const messages = {
  kept: "Kept the saved range. You can update later.",
  updated: "Clip range updated to match Research.",
  compareDenied: "You no longer have access to this Research project. Nothing changed.",
  denied: "Couldn't update this use. You no longer have access to this Research project. You can still edit the script.",
  unconfirmed: "Couldn't confirm your access. Nothing changed.",
  // r3 has no words for these three.
  stale: "The range or the script changed while you were comparing. Nothing was updated.",
  presentation: "This clip has a YouTube presentation made for its saved range. Nothing was updated.",
  destination: "The pictures on these words have changed. Choose a destination in Sorting.",
  uncertain: "The range change could not be confirmed. Reload the saved script before editing again.",
};
export const mediaFailed = range => "Media for " + range + " couldn’t be prepared. The clip range is saved.";
export const mediaUnbuildable = range =>
  "Media for " + range + " can’t be built because its sound starts more than one video frame before its picture. The clip range is saved.";

/** Refusals are known not to have written anything. */
export function rangeFailure(status, body) {
  if (status === 403) return "denied";
  if (status === 409 && body?.operationCode === "YOUTUBE_PRESENTATION_REVIEW_REQUIRED") return "presentation";
  if (status === 409 && body?.operationCode === "RESTORE_CUTAWAY_CHANGED") return "destination";
  if (status === 422 && body?.error === "timed_version_needs_review") return "review";
  return status === 409 || status === 404 ? "stale" : "unconfirmed";
}
export const rangeRefusal = failure => messages[failure] ?? messages.unconfirmed;

const reviewed = view => ({ researchProjectId: view.researchProjectId, clipId: view.clipId,
  expectedClipVersion: view.saved.clipVersion, expectedLatestVersion: view.changed.clipVersion });
/**
 * The exact versions the writer reviewed; the host refuses anything newer. `followUp` is
 * what an updated Stash item does next, saved with the update: its other changed clips
 * (`views`) and the moves that put it in the script (#2229).
 */
export function rangeChoiceBody(choice, view, revision, newId, followUp) {
  return { choice, ...reviewed(view), expectedRevision: revision,
    ...(followUp ? { followUp: { operations: followUp.operations,
      choices: followUp.views.map(other => ({ occurrenceId: other.occurrenceId, ...reviewed(other) })) } } : {}),
    ...(choice === "update" ? { clientMutationId: newId() } : {}) };
}
