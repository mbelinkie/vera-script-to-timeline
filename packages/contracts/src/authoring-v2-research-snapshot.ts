/**
 * Pure bridge from Research's persisted ClipCandidate DTO to a Timeline occurrence.
 * No Research API, frame-rate conversion, media discovery, or readiness claim lives here.
 */
import type {
  NarratedVisualPayloadV2,
  NarrationBlockV2,
  ScriptDocumentV2,
  ResearchClipSnapshotV2,
  ResearchFrameBindingV2,
  ResearchPlainClipSnapshotV2,
  SourceFrameMapV1,
  VisualOnlyBlockV2,
} from "./generated/contracts-v2.js";

/** Fields actually persisted on Research's ClipCandidate; unrelated DTO fields may be present. */
export interface ResearchLoggedCandidateInputV2 {
  id: string;
  projectId: string;
  catalogVideoId: string;
  version: number;
  createdBy?: string;
  createdAt?: string;
  updatedAt?: string;
  video: {
    youtubeVideoId: string;
    canonicalUrl: string;
    title: string;
    channel?: string;
    sourceLanguage?: string;
  };
  selection: {
    trackId: string;
    transcriptVersion: number;
    firstSegmentId: string;
    lastSegmentId: string;
    firstTokenId?: string;
    lastTokenId?: string;
    transcriptStartMs: number;
    transcriptEndMs: number;
    exportStartMs: number;
    exportEndMs: number;
    text: string;
    timingPrecision: "word" | "cue" | "estimated";
  };
  englishText: string;
  originalText?: string;
}

export interface FrameIntervalV2 {
  startFrame: number;
  endFrame: number; // exclusive
}

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const goodId = (value: unknown): value is string => typeof value === "string" && uuid.test(value);
const positive = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const nonnegative = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const nonempty = (value: unknown): value is string => typeof value === "string" && value.length > 0;

function optionalString(value: unknown, label: string): void {
  if (value !== undefined && typeof value !== "string") throw new RangeError(`Invalid Research ${label}`);
}

function optionalId(value: unknown, label: string): void {
  if (value !== undefined && !goodId(value)) throw new RangeError(`Invalid Research ${label}`);
}

/** Copy immutable Research evidence, not a mutable reference into the catalog. */
export function snapshotResearchCandidateV2(input: ResearchLoggedCandidateInputV2): ResearchClipSnapshotV2 {
  const candidate = input;
  const v = candidate?.video;
  const s = candidate?.selection;
  if (!candidate || !v || !s ||
    !goodId(candidate.id) || !goodId(candidate.projectId) || !goodId(candidate.catalogVideoId) ||
    !positive(candidate.version) || !goodId(s.trackId) || !positive(s.transcriptVersion) ||
    !goodId(s.firstSegmentId) || !goodId(s.lastSegmentId) ||
    !nonempty(v.youtubeVideoId) || !nonempty(v.canonicalUrl) || !nonempty(v.title) ||
    !nonnegative(s.exportStartMs) || !nonnegative(s.transcriptStartMs) ||
    !nonnegative(s.transcriptEndMs) || !nonnegative(s.exportEndMs) ||
    s.exportStartMs > s.transcriptStartMs || s.transcriptStartMs >= s.transcriptEndMs ||
    s.transcriptEndMs > s.exportEndMs ||
    typeof s.text !== "string" || typeof candidate.englishText !== "string" ||
    !(["word", "cue", "estimated"] as const).includes(s.timingPrecision)) {
    throw new RangeError("Invalid Research logged clip candidate or selection");
  }
  optionalId(candidate.createdBy, "creator");
  optionalId(s.firstTokenId, "first token");
  optionalId(s.lastTokenId, "last token");
  optionalString(candidate.originalText, "original text");
  optionalString(v.channel, "channel");
  optionalString(v.sourceLanguage, "source language");
  for (const key of ["createdAt", "updatedAt"] as const) {
    const value = candidate[key];
    if (value !== undefined && (typeof value !== "string" ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) ||
      Number.isNaN(Date.parse(value)))) {
      throw new RangeError(`Invalid Research ${key}`);
    }
  }
  const snapshot: ResearchClipSnapshotV2 = {
    researchProjectId: candidate.projectId,
    clipId: candidate.id,
    clipVersion: candidate.version,
    catalogVideoId: candidate.catalogVideoId,
    ...(candidate.createdBy === undefined ? {} : { createdBy: candidate.createdBy }),
    ...(candidate.createdAt === undefined ? {} : { createdAt: candidate.createdAt }),
    ...(candidate.updatedAt === undefined ? {} : { updatedAt: candidate.updatedAt }),
    video: {
      youtubeVideoId: v.youtubeVideoId, canonicalUrl: v.canonicalUrl, title: v.title,
      ...(v.channel === undefined ? {} : { channel: v.channel }),
      ...(v.sourceLanguage === undefined ? {} : { sourceLanguage: v.sourceLanguage }),
    },
    loggedSelection: {
      trackId: s.trackId, transcriptVersion: s.transcriptVersion,
      firstSegmentId: s.firstSegmentId, lastSegmentId: s.lastSegmentId,
      ...(s.firstTokenId === undefined ? {} : { firstTokenId: s.firstTokenId }),
      ...(s.lastTokenId === undefined ? {} : { lastTokenId: s.lastTokenId }),
      transcriptStartMs: s.transcriptStartMs, transcriptEndMs: s.transcriptEndMs,
      exportStartMs: s.exportStartMs, exportEndMs: s.exportEndMs,
      text: s.text, timingPrecision: s.timingPrecision,
    },
    englishText: candidate.englishText,
    ...(candidate.originalText === undefined ? {} : { originalText: candidate.originalText }),
  };
  return structuredClone(snapshot);
}

/** Frame arithmetic is lawful ONLY with a separately supplied source-frame mapping. */
export function inwardUseRangeV2(logged: FrameIntervalV2, selected: FrameIntervalV2): {
  startFrame: number;
  durationFrames: number;
} {
  if (!nonnegative(logged?.startFrame) || !nonnegative(logged?.endFrame) ||
    !nonnegative(selected?.startFrame) || !nonnegative(selected?.endFrame) ||
    logged.startFrame >= logged.endFrame ||
    selected.startFrame < logged.startFrame || selected.endFrame > logged.endFrame ||
    selected.startFrame >= selected.endFrame) {
    throw new RangeError("Selection must stay inside the evidenced logged frame range");
  }
  return { startFrame: selected.startFrame, durationFrames: selected.endFrame - selected.startFrame };
}

export interface ResearchClipOccurrenceInputV2<Candidate = ResearchLoggedCandidateInputV2> {
  rowId: string;
  payloadId: string;
  orderKey: string;
  candidate: Candidate;
  /** Caller-supplied evidence, never inferred from millisecond transcript/export bounds. */
  frameBinding?: ResearchFrameBindingV2;
  /** Optional occurrence-local in/out; only legal when frameBinding exists. */
  selectedRange?: FrameIntervalV2;
  /** Set only by the authorized new Draft-gap insertion, never for legacy rows or Stash. */
  defaultAudioOnVerifiedGapBind?: true;
}

/** Save an unresolved clip when no verified Timeline media/frame binding is available. */
export function createResearchClipOccurrenceV2(input: ResearchClipOccurrenceInputV2):
  VisualOnlyBlockV2 & { researchClip?: ResearchClipSnapshotV2 };
export function createResearchClipOccurrenceV2(
  input: ResearchClipOccurrenceInputV2<ResearchLoggedCandidateInputV2 | ResearchPlainClipSnapshotV2>,
): VisualOnlyBlockV2;
export function createResearchClipOccurrenceV2(
  input: ResearchClipOccurrenceInputV2<ResearchLoggedCandidateInputV2 | ResearchPlainClipSnapshotV2>,
): VisualOnlyBlockV2 {
  if (!goodId(input.rowId) || !goodId(input.payloadId) || input.rowId === input.payloadId ||
    !nonempty(input.orderKey)) throw new RangeError("Invalid occurrence identity");
  const researchClip = "transcriptEvidence" in input.candidate
    ? structuredClone(input.candidate) : snapshotResearchCandidateV2(input.candidate);
  const binding = input.frameBinding;
  if (binding === undefined) {
    if (input.selectedRange !== undefined) throw new RangeError("Cannot select frames without a verified binding");
    return {
      type: "visual_only", id: input.rowId, orderKey: input.orderKey, version: 1,
      researchClip,
      ...(input.defaultAudioOnVerifiedGapBind && !("transcriptEvidence" in researchClip)
        ? { researchGapAudioDefaultPending: true as const } : {}),
      payload: {
        kind: "visual", payloadId: input.payloadId, pictureKind: "unresolved_visual",
        source: { kind: "unresolved_visual", description: "Research clip lacks verified Timeline media/frame binding" },
        audioPolicy: "mute", framingPolicy: "contain",
      },
      visualOnlyTiming: { kind: "visual_only" },
    };
  }
  if ("transcriptEvidence" in researchClip || !goodId(binding.mediaReferenceId) || !goodId(binding.clipId) || !positive(binding.clipVersion) ||
    binding.clipId !== researchClip.clipId || binding.clipVersion !== researchClip.clipVersion) {
    throw new RangeError("Frame binding is for a different Research clip revision");
  }
  const logged = { startFrame: binding.loggedStartFrame, endFrame: binding.loggedEndFrame };
  const use = inwardUseRangeV2(logged, input.selectedRange ?? logged);
  return {
    type: "visual_only", id: input.rowId, orderKey: input.orderKey, version: 1,
    researchClip,
    frameBinding: structuredClone(binding),
    payload: {
      kind: "visual", payloadId: input.payloadId, pictureKind: "clip",
      source: { kind: "media_reference", mediaReferenceId: binding.mediaReferenceId },
      audioPolicy: "mute",
    },
    visualOnlyTiming: { kind: "visual_only", selectedSourceRange: use },
  };
}

/** Only the original, unchanged single placement can consume the new gap default. */
export function hasPendingResearchGapAudioDefaultV2(row: VisualOnlyBlockV2): boolean {
  return row.researchGapAudioDefaultPending === true && row.version === 1 &&
    !!row.researchClip && !("transcriptEvidence" in row.researchClip) && !row.frameBinding &&
    !row.stashOrigin && !row.clearedNarration && !row.additionalVisuals?.length &&
    row.payload.pictureKind === "unresolved_visual" && row.payload.source.kind === "unresolved_visual" &&
    row.payload.audioPolicy === "mute" && !row.visualOnlyTiming.selectedSourceRange &&
    !row.visualOnlyTiming.placementDuration && !row.visualOnlyTiming.matchAudioDuration &&
    row.visualOnlyTiming.durationOverrideMs === undefined;
}

/** An empty verified stream list is silent; missing/malformed evidence is not a successful bind. */
export function verifiedResearchGapAudioPolicyV2(
  map: SourceFrameMapV1 | undefined,
): "full" | "mute" | undefined {
  const mappings = map?.sourceAudioStreamMappings;
  if (!map || !/^sha256:[0-9a-f]{64}$/u.test(map.probeHash) ||
    !Array.isArray(mappings) || !mappings.every(mapping =>
    mapping && Number.isSafeInteger(mapping.streamIndex) && mapping.streamIndex >= 0 &&
    Number.isSafeInteger(mapping.sampleRate) && mapping.sampleRate > 0 &&
    /^sha256:[0-9a-f]{64}$/u.test(mapping.audioHash) &&
    /^sha256:[0-9a-f]{64}$/u.test(mapping.probeHash) && mapping.probeHash === map.probeHash)) return undefined;
  return mappings.length ? "full" : "mute";
}

/** Pure use-range change: clearing out restores logged end, never a guessed file end. */
export function withResearchClipUseRangeV2(
  row: VisualOnlyBlockV2,
  range: FrameIntervalV2 | null,
): VisualOnlyBlockV2 {
  const binding = row.frameBinding;
  if (!binding || !row.researchClip || row.payload.pictureKind !== "clip") {
    throw new RangeError("A verified Research frame binding is required for trimming");
  }
  if (binding.clipId !== row.researchClip.clipId || binding.clipVersion !== row.researchClip.clipVersion ||
    row.payload.source.kind !== "media_reference" ||
    row.payload.source.mediaReferenceId !== binding.mediaReferenceId) {
    throw new RangeError("Cannot trim stale or mismatched Research media evidence");
  }
  const logged = { startFrame: binding.loggedStartFrame, endFrame: binding.loggedEndFrame };
  const current = row.visualOnlyTiming.selectedSourceRange;
  if (!current) throw new RangeError("Missing selected clip range");
  const selected = range ?? { startFrame: current.startFrame, endFrame: binding.loggedEndFrame };
  const newRange = inwardUseRangeV2(logged, selected);
  const copy = structuredClone(row);
  // A changed source trim starts a new wordless duration.
  if (current.startFrame !== newRange.startFrame || current.durationFrames !== newRange.durationFrames) {
    delete copy.visualOnlyTiming.placementDuration;
  }
  copy.visualOnlyTiming.selectedSourceRange = newRange;
  return copy;
}

/** Restore both ends in one edit, never infer a range from logged milliseconds. */
export function resetResearchClipOccurrenceV2(row: VisualOnlyBlockV2): VisualOnlyBlockV2 {
  const binding = row.frameBinding;
  if (!binding) throw new RangeError("A verified Research frame binding is required for trimming");
  return withResearchClipUseRangeV2(row, {
    startFrame: binding.loggedStartFrame, endFrame: binding.loggedEndFrame,
  });
}

export type ResearchClipTrimChangeV2 =
  | { edge: "in" | "out"; frame: number }
  | { edge: "clear_out" | "reset" }
  | ({ edge: "range" } & FrameIntervalV2);

/** Change just one occurrence's in/out. The source candidate and frame mapping are immutable. */
export function trimResearchClipOccurrenceV2(
  row: VisualOnlyBlockV2,
  change: ResearchClipTrimChangeV2,
): VisualOnlyBlockV2 {
  if (!change || !(change.edge === "clear_out" || change.edge === "reset" || change.edge === "range" ||
    ((change.edge === "in" || change.edge === "out") && Number.isSafeInteger(change.frame)))) {
    throw new RangeError("An exact source-frame trim is required");
  }
  const selected = row.visualOnlyTiming.selectedSourceRange;
  if (!selected || !Number.isSafeInteger(selected.startFrame + selected.durationFrames)) {
    throw new RangeError("An existing valid source-frame selection is required");
  }
  if (change.edge === "reset") return resetResearchClipOccurrenceV2(row);
  if (change.edge === "range") return withResearchClipUseRangeV2(row, {
    startFrame: change.startFrame, endFrame: change.endFrame,
  });
  const startFrame = change.edge === "in" ? change.frame : selected.startFrame;
  const endFrame = change.edge === "out" ? change.frame :
    change.edge === "clear_out" ? row.frameBinding?.loggedEndFrame : selected.startFrame + selected.durationFrames;
  if (endFrame === undefined) throw new RangeError("An evidenced logged end is required");
  return withResearchClipUseRangeV2(row, { startFrame, endFrame });
}

/** Primary and waiting payloads are independent; an attached note's base
 * mirror is edited through the authoritative clip row. */
export function findPrimaryResearchOwnerV2(document: ScriptDocumentV2, payloadId: string) {
  const owners: { row: NarrationBlockV2; item: { version: number }; payload: NarratedVisualPayloadV2 }[] = [];
  const visit = (row: ScriptDocumentV2["activeDraft"]["blocks"][number], stashed: boolean) => {
    if (row.type !== "narration") return;
    for (const slot of row.primaryVisualSequence?.slots ?? []) {
      if (slot.kind !== "content" || slot.payload.kind !== "visual" || slot.payload.payloadId !== payloadId) continue;
      if (!stashed && row.attachedFootage && row.stashOrigin?.kind === "note" && row.stashOrigin.returnEligible &&
          row.primaryVisualSequence?.slots.length === 1 && slot.relation.kind === "base" &&
          slot.boundaryBefore.kind === "row_start") continue;
      owners.push({ row, item: slot, payload: slot.payload });
    }
    for (const waiting of row.unattachedVisuals ?? []) {
      if (waiting.payload.payloadId === payloadId) owners.push({ row, item: waiting, payload: waiting.payload });
    }
  };
  for (const row of document.activeDraft.blocks) visit(row, false);
  for (const bundle of document.stash ?? []) for (const row of bundle.rows) visit(row, true);
  return owners.length === 1 ? owners[0] : undefined;
}

/** Reuse existing bound-occurrence frame arithmetic for narrated payloads. */
export function trimNarratedResearchPayloadV2(payload: NarratedVisualPayloadV2, change: ResearchClipTrimChangeV2) {
  if (!payload.selectedSourceRange || payload.sourceUsage?.sourceInFrame !== payload.selectedSourceRange.startFrame) {
    throw new RangeError("A matching narrated source selection is required");
  }
  const { selectedSourceRange, sourceUsage, researchClip, frameBinding, ...visual } = payload;
  const row: VisualOnlyBlockV2 = {
    type: "visual_only", id: payload.payloadId, orderKey: "trim", version: 1,
    payload: visual, visualOnlyTiming: { kind: "visual_only", selectedSourceRange },
    ...(researchClip ? { researchClip } : {}), ...(frameBinding ? { frameBinding } : {}),
  };
  const trimmed = trimResearchClipOccurrenceV2(row, change).visualOnlyTiming.selectedSourceRange!;
  return { selectedSourceRange: trimmed, sourceUsage: { ...sourceUsage, sourceInFrame: trimmed.startFrame } };
}
