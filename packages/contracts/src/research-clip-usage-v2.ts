import type {
  NarrationBlockV2,
  NarratedVisualPayloadV2,
  ResearchClipSnapshotV2,
  ResearchFrameBindingV2,
  ScriptDocumentV2,
  StandaloneVisualPayloadV2,
  VisualOnlyTimingV2,
} from "./generated/contracts-v2.js";
import type { ResearchLoggedCandidateInputV2 } from "./authoring-v2-research-snapshot.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import { isPlainResearchClipV2, type ResearchClipRecordV2 } from "./research-plain-clip.js";

type Row = Exclude<ScriptDocumentV2["activeDraft"]["blocks"][number], { type: "section" }>;
type ClipIdentity = Pick<ResearchClipSnapshotV2, "researchProjectId" | "clipId">;
type SelectedRange = NonNullable<VisualOnlyTimingV2["selectedSourceRange"]>;
type OwnerPayload = Pick<NarratedVisualPayloadV2, "payloadId" | "source" | "pictureKind">;

export type SavedResearchClipSurfaceV2 = "script" | "stash";

export type ResearchClipLocationKindV2 = "visual_only" | "primary" | "overlay" | "unattached" | "attached" | "audio";

export interface ResearchClipUseLocationV2 {
  rowId: string;
  /** Saved row, visual-placement or audio-span ID, independent of excerpt and Research revision. */
  placementId: string;
  kind: ResearchClipLocationKindV2;
  rowExcerpt: string;
}

export interface ResearchClipUsageV2 extends ClipIdentity {
  scriptCount: number;
  scriptUses: ResearchClipUseLocationV2[];
  stashCount: number;
  stashUses: ResearchClipUseLocationV2[];
}

/** Read-only view of one saved occurrence; snapshot and trim data belong to the saved document. */
export interface SavedResearchClipOccurrenceV2<Snapshot extends ResearchClipRecordV2 = ResearchClipRecordV2> {
  readonly surface: SavedResearchClipSurfaceV2;
  readonly location: ResearchClipUseLocationV2;
  readonly snapshot: Snapshot;
  readonly payloadId: string;
  readonly pictureKind: OwnerPayload["pictureKind"];
  readonly mediaReferenceId: string | undefined;
  readonly frameBinding: ResearchFrameBindingV2 | undefined;
  readonly selectedSourceRange: SelectedRange | undefined;
}

/** Source-range overlap compares YouTube video times, so a clip without that evidence is no match. */
export function hasTranscriptSnapshotV2(
  occurrence: SavedResearchClipOccurrenceV2,
): occurrence is SavedResearchClipOccurrenceV2<ResearchClipSnapshotV2> {
  return !isPlainResearchClipV2(occurrence.snapshot);
}

/** Use the authored row text, not transcript text or the spoken-only projection. */
function rowExcerpt(row: Row): string {
  if (row.type === "visual_only") return "";
  const text = row.text.trim();
  const words = text.match(/\S+/gu) ?? [];
  return words.length <= 8
    ? text
    : `${words.slice(0, 3).join(" ")} … ${words.slice(-5).join(" ")}`;
}

/**
 * An attached footage owner can also be displayed as a single primary slot.
 * Authored edits clear return eligibility without removing that exact mirror,
 * so provenance flags cannot decide the count. Independent or stale placements
 * are still counted separately unless every mirror field matches exactly.
 */
function hasExactAttachedMirror(row: NarrationBlockV2): boolean {
  const clip = row.attachedFootage?.clip;
  const slots = row.primaryVisualSequence?.slots;
  const slot = slots?.length === 1 ? slots[0] : undefined;
  if (!clip || slot?.kind !== "content" || slot.payload.kind !== "visual") return false;

  const payload = slot.payload;
  const selected = clip.visualOnlyTiming.selectedSourceRange;
  return payload.pictureKind === clip.payload.pictureKind &&
    payload.framingPolicy === clip.payload.framingPolicy &&
    payload.audioPolicy === (clip.payload.audioPolicy === "quiet" ? "quiet" : "mute") &&
    sameAuthoringJsonV2(payload.source, clip.payload.source) &&
    sameAuthoringJsonV2(payload.researchClip, clip.researchClip) &&
    sameAuthoringJsonV2(payload.frameBinding, clip.frameBinding) &&
    sameAuthoringJsonV2(payload.selectedSourceRange, selected) &&
    sameAuthoringJsonV2(payload.sourceUsage, selected ? { sourceInFrame: selected.startFrame } : null);
}

/**
 * Enumerate saved Research footage in structural script and canonical Stash order.
 * Exact attachment mirrors retain their primary placement; other owners stay distinct.
 * Treat the returned pin and trim references as read-only. Callers validate untrusted documents.
 */
export function listSavedResearchClipOccurrencesV2(
  document: ScriptDocumentV2,
): SavedResearchClipOccurrenceV2[] {
  const occurrences: SavedResearchClipOccurrenceV2[] = [];
  const visit = (row: Row, surface: SavedResearchClipSurfaceV2): void => {
    const excerpt = rowExcerpt(row);
    const add = (
      snapshot: ResearchClipRecordV2 | undefined,
      kind: ResearchClipLocationKindV2,
      placementId: string,
      payload: Pick<StandaloneVisualPayloadV2, "payloadId" | "source" | "pictureKind">,
      frameBinding: ResearchFrameBindingV2 | undefined,
      selectedSourceRange: SelectedRange | undefined,
    ): void => {
      if (!snapshot || payload.pictureKind === "wall_of_text" || payload.source.kind === "wall_of_text") return;
      occurrences.push({
        surface, location: { rowId: row.id, placementId, kind, rowExcerpt: excerpt },
        snapshot, payloadId: payload.payloadId, pictureKind: payload.pictureKind,
        mediaReferenceId: payload.source.kind === "media_reference" ? payload.source.mediaReferenceId : undefined,
        frameBinding, selectedSourceRange,
      });
    };

    if (row.type === "visual_only") {
      add(row.researchClip, "visual_only", row.id, row.payload,
        row.frameBinding, row.visualOnlyTiming.selectedSourceRange);
      for (const visual of row.additionalVisuals ?? []) {
        add(visual.researchClip, "visual_only", visual.payload.payloadId, visual.payload,
          visual.frameBinding, visual.visualOnlyTiming.selectedSourceRange);
      }
    } else if (row.type === "narration") {
      // These are structural saved-occurrence order, not inferred playback times.
      for (const slot of row.primaryVisualSequence?.slots ?? []) {
        if (slot.kind === "content" && slot.payload.kind === "visual") {
          const payload = slot.payload;
          add(payload.researchClip, "primary", slot.id, payload, payload.frameBinding, payload.selectedSourceRange);
        }
      }
      for (const overlay of row.overlayEvents) {
        const payload = overlay.payload;
        add(payload.researchClip, "overlay", overlay.id, payload, payload.frameBinding, payload.selectedSourceRange);
      }
      for (const loose of row.unattachedVisuals ?? []) {
        const payload = loose.payload;
        add(payload.researchClip, "unattached", loose.slotId, payload, payload.frameBinding, payload.selectedSourceRange);
      }
      if (row.attachedFootage && !hasExactAttachedMirror(row)) {
        const clip = row.attachedFootage.clip;
        add(clip.researchClip, "attached", clip.id, clip.payload,
          clip.frameBinding, clip.visualOnlyTiming.selectedSourceRange);
      }
    }
  };

  for (const row of document.activeDraft.blocks) {
    if (row.type !== "section") visit(row, "script");
  }

  const parked = (document.stash ?? []).flatMap((bundle) => bundle.rows);
  if (document.stashOutline) {
    const byId = new Map(parked.map((row) => [row.id, row] as const));
    const seen = new Set<string>();
    for (const item of document.stashOutline) {
      const row = byId.get(item.rowId);
      if (!row || seen.has(row.id)) continue;
      visit(row, "stash");
      seen.add(row.id);
    }
    // A partially migrated/legacy outline must not hide a parked occurrence.
    for (const row of parked) {
      if (seen.has(row.id)) continue;
      visit(row, "stash");
      seen.add(row.id);
    }
  } else {
    for (const row of parked) visit(row, "stash");
  }

  return occurrences;
}

/**
 * Derive current script and Stash occurrences without modifying the document.
 * The optional authorized catalog identities also produce zero-use records.
 * Callers validate untrusted documents and enforce Research catalog access.
 */
export function indexResearchClipUsageV2(
  document: ScriptDocumentV2,
  knownClips: readonly ClipIdentity[] = [],
): ResearchClipUsageV2[] {
  const index = new Map<string, ResearchClipUsageV2>();
  const ensure = (identity: ClipIdentity): ResearchClipUsageV2 => {
    const key = JSON.stringify([identity.researchProjectId, identity.clipId]);
    let entry = index.get(key);
    if (!entry) {
      entry = {
        researchProjectId: identity.researchProjectId,
        clipId: identity.clipId,
        scriptCount: 0,
        scriptUses: [],
        stashCount: 0,
        stashUses: [],
      };
      index.set(key, entry);
    }
    return entry;
  };
  for (const identity of knownClips) ensure(identity);

  for (const occurrence of listSavedResearchClipOccurrencesV2(document)) {
    const entry = ensure(occurrence.snapshot);
    if (occurrence.surface === "script") entry.scriptUses.push(occurrence.location);
    else entry.stashUses.push(occurrence.location);
  }

  // Audio-only placements are independent script uses, not picture occurrences.
  const rowsById = new Map(document.activeDraft.blocks.map((row) => [row.id, row] as const));
  for (const span of document.rowAudioSpans ?? []) {
    const snapshot = span.source.researchClipAudio?.snapshot;
    const row = rowsById.get(span.startRowId);
    if (!snapshot || !row || row.type === "section") continue;
    ensure(snapshot).scriptUses.push({
      rowId: row.id, placementId: span.id, kind: "audio", rowExcerpt: rowExcerpt(row),
    });
  }

  return [...index.values()].map((entry) => ({
    ...entry,
    scriptCount: entry.scriptUses.length,
    stashCount: entry.stashUses.length,
  }));
}

export interface ResearchSourceSecondsV2 {
  readonly numerator: number;
  readonly denominator: number;
}
export interface ResearchSourceIntervalV2 {
  readonly start: ResearchSourceSecondsV2;
  readonly end: ResearchSourceSecondsV2;
}
export type VerifiedResearchTrimIntervalsV2 = ReadonlyMap<string, ResearchSourceIntervalV2>;

export interface ResearchOverlapSurfaceV2 {
  count: number | null;
  confirmedUses: ResearchClipUseLocationV2[];
}
export interface ResearchClipOverlapUsageV2 {
  script: ResearchOverlapSurfaceV2;
  stash: ResearchOverlapSurfaceV2;
}

/** Scope verified source-clock evidence to the exact saved owner and head. */
export function savedResearchTrimEvidenceKeyV2(
  document: ScriptDocumentV2, occurrence: SavedResearchClipOccurrenceV2<ResearchClipSnapshotV2>,
): string {
  const { surface, location: l, snapshot: s, payloadId, pictureKind,
    mediaReferenceId, frameBinding: b, selectedSourceRange: r } = occurrence;
  return JSON.stringify([
    document.id, document.projectId, document.liveHeadSequence, document.liveContentHash,
    document.rowEditRevision ?? 0,
    surface, l.rowId, l.placementId, l.kind, payloadId, pictureKind,
    s.researchProjectId, s.clipId, s.clipVersion, s.catalogVideoId, s.video.youtubeVideoId,
    s.loggedSelection.exportStartMs, s.loggedSelection.exportEndMs,
    mediaReferenceId, b?.clipId, b?.clipVersion, b?.mediaReferenceId,
    b?.loggedStartFrame, b?.loggedEndFrame, r?.startFrame, r?.durationFrames,
  ]);
}

function validTime(t: ResearchSourceSecondsV2 | undefined): t is ResearchSourceSecondsV2 {
  return !!t && Number.isSafeInteger(t.numerator) && t.numerator >= 0 &&
    Number.isSafeInteger(t.denominator) && t.denominator > 0;
}

function before(a: ResearchSourceSecondsV2, b: ResearchSourceSecondsV2): boolean {
  return BigInt(a.numerator) * BigInt(b.denominator) <
    BigInt(b.numerator) * BigInt(a.denominator);
}

function validInterval(i: ResearchSourceIntervalV2 | undefined): i is ResearchSourceIntervalV2 {
  return !!i && validTime(i.start) && validTime(i.end) && before(i.start, i.end);
}

function millis(start: number, end: number): ResearchSourceIntervalV2 {
  return { start: { numerator: start, denominator: 1000 },
    end: { numerator: end, denominator: 1000 } };
}

/**
 * "full" uses its frozen logged bounds, "trim" needs verified source-clock evidence,
 * and "invalid" can never produce an exact count.
 */
export function savedResearchOccurrenceRangeKindV2(
  o: SavedResearchClipOccurrenceV2,
): "full" | "trim" | "invalid" {
  const r = o.selectedSourceRange;
  const b = o.frameBinding;
  if (!r) return r === undefined && b === undefined && o.pictureKind === "unresolved_visual"
    ? "full" : "invalid";
  const end = r.startFrame + r.durationFrames;
  if (!b || o.pictureKind !== "clip" || !o.mediaReferenceId ||
      b.mediaReferenceId !== o.mediaReferenceId || b.clipId !== o.snapshot.clipId ||
      b.clipVersion !== o.snapshot.clipVersion ||
      !Number.isSafeInteger(b.loggedStartFrame) || b.loggedStartFrame < 0 ||
      !Number.isSafeInteger(b.loggedEndFrame) || b.loggedEndFrame <= b.loggedStartFrame ||
      !Number.isSafeInteger(r.startFrame) || r.startFrame < b.loggedStartFrame ||
      !Number.isSafeInteger(r.durationFrames) || r.durationFrames <= 0 ||
      !Number.isSafeInteger(end) || end > b.loggedEndFrame) return "invalid";
  return r.startFrame === b.loggedStartFrame && end === b.loggedEndFrame ? "full" : "trim";
}

type CurrentFootage = Pick<ResearchLoggedCandidateInputV2,
  "id" | "projectId" | "catalogVideoId" | "video" | "selection">;

/** Only verified original-video intervals can establish a trimmed occurrence’s overlap. */
export function deriveResearchClipOverlapUsageV2(
  document: ScriptDocumentV2,
  candidate: CurrentFootage,
  verifiedTrimIntervals: VerifiedResearchTrimIntervalsV2 = new Map(),
): ResearchClipOverlapUsageV2 {
  const current = millis(candidate.selection.exportStartMs, candidate.selection.exportEndMs);
  const ids = [candidate.id, candidate.projectId, candidate.catalogVideoId,
    candidate.video.youtubeVideoId];
  if (!ids.every(id => typeof id === "string" && id.length > 0) || !validInterval(current)) {
    throw new RangeError("Invalid current Research footage interval or identity");
  }
  const result: ResearchClipOverlapUsageV2 = {
    script: { count: 0, confirmedUses: [] }, stash: { count: 0, confirmedUses: [] },
  };
  for (const o of listSavedResearchClipOccurrencesV2(document).filter(hasTranscriptSnapshotV2)) {
    const s = o.snapshot;
    if (s.researchProjectId !== candidate.projectId || s.clipId !== candidate.id ||
        s.catalogVideoId !== candidate.catalogVideoId ||
        s.video.youtubeVideoId !== candidate.video.youtubeVideoId) continue;
    const bucket = result[o.surface];
    const kind = savedResearchOccurrenceRangeKindV2(o);
    const interval = kind === "full"
      ? millis(s.loggedSelection.exportStartMs, s.loggedSelection.exportEndMs)
      : kind === "trim" ? verifiedTrimIntervals.get(savedResearchTrimEvidenceKeyV2(document, o)) : undefined;
    if (!validInterval(interval)) {
      bucket.count = null;
      continue;
    }
    if (before(interval.start, current.end) && before(current.start, interval.end)) {
      bucket.confirmedUses.push(o.location);
      if (bucket.count !== null) bucket.count += 1;
    }
  }
  return result;
}
