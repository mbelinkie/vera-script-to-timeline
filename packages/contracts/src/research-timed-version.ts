/** A clip that changed in Research only because its words were timed (#2465). */
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import type { NarratedVisualPayloadV2, ResearchClipSnapshotV2, ResearchFrameBindingV2, ScriptDocumentV2,
  VisualOnlyAdditionalV2 } from "./generated/contracts-v2.js";
import { transcriptResearchClipV2 } from "./research-plain-clip.js";

/**
 * Research has no marker for this, so it is recognized by what stays: the very next version of the same clip,
 * the same words between the same two segments, on a newer transcript. Timing moves an edge only where the clip
 * had no padding, and then exactly onto the timed word; any other move of an edge is a person's.
 * A second change in between could be a person's, so anything later is left to the ordinary review.
 */
export function isTimedVersionV2(saved: ResearchClipSnapshotV2, latest: ResearchClipSnapshotV2): boolean {
  const rest = (pin: ResearchClipSnapshotV2) =>
    ({ ...pin, clipVersion: 0, updatedAt: "", loggedSelection: null });
  const before = saved.loggedSelection, after = latest.loggedSelection;
  const start = after.exportStartMs === before.exportStartMs ||
    before.exportStartMs === before.transcriptStartMs && after.exportStartMs === after.transcriptStartMs;
  const end = after.exportEndMs === before.exportEndMs ||
    before.exportEndMs === before.transcriptEndMs && after.exportEndMs === after.transcriptEndMs;
  return start && end && latest.clipVersion === saved.clipVersion + 1 && sameAuthoringJsonV2(rest(saved), rest(latest)) &&
    before.timingPrecision !== "word" && before.trackId !== after.trackId &&
    after.transcriptVersion > before.transcriptVersion && before.text === after.text &&
    before.firstSegmentId === after.firstSegmentId && before.lastSegmentId === after.lastSegmentId;
}

/** The saved version, or its timed successor: footage already verified for it is still this clip. */
export function isSavedOrTimedVersionV2(saved: ResearchClipSnapshotV2, current: ResearchClipSnapshotV2): boolean {
  return sameAuthoringJsonV2(saved, current) || isTimedVersionV2(saved, current);
}

export interface TimedCutV2 { binding: ResearchFrameBindingV2; sameFrameRate: boolean }

/**
 * Move one saved use to the timed version, keeping what it plays. Null leaves it to the ordinary review.
 *
 * Trims are frames of one cut. When the logged edges did not move, the new cut has the same frames and every
 * trim still fits. When they did, a trim would play different footage, so only a use that plays its whole clip follows.
 * Without `cut`, answers whether the use could follow, before its new cut exists.
 */
export function takeUpTimedVersionV2(document: ScriptDocumentV2, occurrenceId: string,
  latest: ResearchClipSnapshotV2, cut?: TimedCutV2): ScriptDocumentV2 | null {
  const next = structuredClone(document);
  const is = (id: string) => id.toLowerCase() === occurrenceId.toLowerCase();
  let found = 0, fits = true;

  function swap(owner: Pick<VisualOnlyAdditionalV2, "researchClip" | "frameBinding">,
    payload: VisualOnlyAdditionalV2["payload"] | NarratedVisualPayloadV2,
    timing: { selectedSourceRange?: { startFrame: number; durationFrames: number };
      sourceUsage?: NarratedVisualPayloadV2["sourceUsage"] }, wholeClip: boolean): void {
    found++;
    const saved = transcriptResearchClipV2(owner.researchClip), old = owner.frameBinding;
    const page = payload.youtubePresentation;
    if (!saved || !isTimedVersionV2(saved, latest) || page?.frames.length || page?.groups.length) { fits = false; return; }
    if (old) {
      const { source } = payload, range = timing.selectedSourceRange;
      const binding = cut?.binding ?? { ...old, clipVersion: latest.clipVersion };
      const before = saved.loggedSelection, after = latest.loggedSelection;
      const sameFrames = before.exportStartMs === after.exportStartMs && before.exportEndMs === after.exportEndMs &&
        old.loggedStartFrame === binding.loggedStartFrame && old.loggedEndFrame === binding.loggedEndFrame &&
        (cut?.sameFrameRate ?? true);
      const untrimmed = !range || (range.startFrame === old.loggedStartFrame &&
        range.durationFrames === old.loggedEndFrame - old.loggedStartFrame);
      if (binding.clipId !== latest.clipId || binding.clipVersion !== latest.clipVersion ||
          source.kind !== "media_reference" || source.mediaReferenceId !== old.mediaReferenceId ||
          !sameFrames && (timing.sourceUsage?.sourceOutFrame !== undefined || !(wholeClip && untrimmed))) { fits = false; return; }
      if (range && !sameFrames) timing.selectedSourceRange = { startFrame: binding.loggedStartFrame,
        durationFrames: binding.loggedEndFrame - binding.loggedStartFrame };
      if (!sameFrames && timing.sourceUsage) timing.sourceUsage = { sourceInFrame: binding.loggedStartFrame };
      source.mediaReferenceId = binding.mediaReferenceId;
      owner.frameBinding = structuredClone(binding);
    } else if (timing.selectedSourceRange) { fits = false; return; }
    owner.researchClip = structuredClone(latest);
  }
  const wordless = (visual: VisualOnlyAdditionalV2) => {
    const timing = visual.visualOnlyTiming;
    swap(visual, visual.payload, timing, !timing.placementDuration && !timing.matchAudioDuration &&
      timing.durationOverrideMs === undefined);
  };

  function visit(row: ScriptDocumentV2["activeDraft"]["blocks"][number], stashed: boolean): void {
    const before = found;
    if (row.type === "visual_only") {
      if (is(row.id)) wordless(row);
      for (const child of row.additionalVisuals ?? []) if (is(child.payload.payloadId)) wordless(child);
    } else if (row.type === "narration") {
      const clip = row.attachedFootage?.clip, sequence = row.primaryVisualSequence;
      const attached = !!clip && is(clip.id);
      if (attached) {
        swap(clip, clip.payload, clip.visualOnlyTiming, false);
        clip.version++;
      }
      // An attached clip is also drawn by its row's one picture, which has to stay the same clip.
      const mirrored = attached && !stashed && row.stashOrigin?.kind === "note" && row.stashOrigin.returnEligible;
      let pictures = 0;
      for (const slot of sequence?.slots ?? []) {
        if (slot.kind !== "content" || slot.payload.kind !== "visual" || !mirrored && !is(slot.payload.payloadId)) continue;
        swap(slot.payload, slot.payload, slot.payload, slot.playoutPolicy === "complete_logged_clip");
        slot.version++;
        pictures++;
      }
      for (const waiting of row.unattachedVisuals ?? []) {
        if (!is(waiting.payload.payloadId)) continue;
        swap(waiting.payload, waiting.payload, waiting.payload, false);
        waiting.version++;
        pictures++;
      }
      if (pictures && sequence) sequence.version++;
      for (const event of row.overlayEvents) {
        if (!is(event.payload.payloadId)) continue;
        swap(event.payload, event.payload, event.payload, false);
        event.version++;
      }
      if (mirrored && pictures === 1) found--;
    }
    if (found !== before) row.version++;
  }
  for (const row of next.activeDraft.blocks) visit(row, false);
  for (const bundle of next.stash ?? []) for (const row of bundle.rows) visit(row, true);
  return fits && found === 1 ? next : null;
}
