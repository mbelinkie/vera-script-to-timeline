/**
 * Script preview plan (#1918): what is seen and heard, from when to when, for a script that may be unfinished.
 *
 * Picture boundaries inside a narration row are never re-derived here. Each row is handed to the build compiler's own
 * geometry (`resolveAuthoringRecordGeometryV2`), with measured narration timing when it is current and otherwise with
 * an equally exact, evenly spread estimate. The plan is for watching only: it is never build evidence.
 */
import { createHash } from "node:crypto";

import { isWordAnchorCurrentV2 } from "./authoring-v2-validation.js";
import { placementAnchorKeyV2, resolveTimedPlacementV2 } from "./authoring-v2-placement.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { defaultWordlessHoldV2, wordlessPlacementsV2 } from "./authoring-v2-wordless.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import { researchClipTitleV2, transcriptResearchClipV2 } from "./research-plain-clip.js";
import { narrationTrimV2, omittedImageFramingMotion, resolveAuthoringRecordGeometryV2, sourceFramesForDurationV2 } from "./compiler-core-v2.js";
import { EV24_COUNTRY_IDS, type readEv24AutomaticText } from "./ev24-lower-third.js";
import type {
  AuthoringDefaultsV2, CompilerDependenciesV2, ContentSlot, FrameRangeV2, LowerThirdV2, NarratedVisualPayloadV2,
  NarrationBlockV2, NarrationBoundaryEvidenceV1, NarrationTokenTimingMapV2, OccurrenceMediaResolutionV2,
  OverlayEventV2, QuoteBoxV2, RationalRate, RationalTime, ReturnSlot, RowAudioSpanIntentV2, ScriptDocumentV2,
  StandaloneVisualPayloadV2, SupportingItemV2, TableV2, TimedPlacement, VisualOnlyBlockV2,
} from "./generated/contracts-v2.js";
import { ROW_AUDIO_LEGACY_FADE_FRAMES, rowAudioLevelGainDbV2 } from "./row-audio-cue.js";
import {
  availableMusicFrames, planAmbienceFrames, planAnchoredMusicFrames, planMusicSpanFrames, planRowAudioFrames,
  planSpeechSpanFrames, type MusicRowBounds,
} from "./row-audio-music.js";
import { youtubeNarrationCoverageV2, youtubePresentationModeV2 } from "./authoring-v2-youtube-presentation.js";
import { planYouTubeNarrationTiming, youtubeVisibleRanges, type YouTubeNarrationPlan } from "./youtube-narration-timing.js";
import { planPreviewArticleShot, type ArticleShotPlan } from "./article-presentation-timing.js";
import { countdownPlacementV2 } from "./wall-countdown-v2.js";

/** The project default pace (packages/project-documents/src/model.ts), used only when no valid pace is supplied. */
export const PREVIEW_DEFAULT_WORDS_PER_MINUTE = 150;

export interface PreviewPlanInputV2 {
  document: ScriptDocumentV2;
  frameRate: RationalRate;
  /** Effective project narration pace (60-260), as the footer's runtime estimate uses. */
  wordsPerMinute: number | null;
  visualOnlyStillDurationMs: AuthoringDefaultsV2["visualOnlyStillDurationMs"];
  /** The project's saved picture zoom; absent is VERA's automatic zoom. */
  imageMotionDefault?: AuthoringDefaultsV2["imageMotionDefault"];
  /** Generated narration timing. A row is used only when it still matches the row's words. */
  timing?: readonly NarrationTokenTimingMapV2[];
  boundaryEvidence?: readonly NarrationBoundaryEvidenceV1[];
  quietGapEvidence?: CompilerDependenciesV2["narrationQuietGapEvidence"];
  /** The build's compiler version, so measured cuts land where the build would put them. */
  compilerVersion?: string;
  /** Speech made on this computer. Ignored unless it was made from the row's current text. */
  computerVoice?: readonly PreviewComputerVoiceV2[];
  /** Verified source facts, where the project has them. */
  sourceDescriptors?: readonly OccurrenceMediaResolutionV2[];
  /** What the caller knows about media files. A file not listed is reported as unchecked, never as present. */
  media?: readonly { mediaReferenceId: string; status: "available" | "offline" }[];
  musicBindings?: CompilerDependenciesV2["musicBindings"];
  rowAudioLowAttenuationDb?: number;
  /** `readEv24AutomaticText()`, supplied by the caller because it reads a file. */
  lowerThirdText?: ReturnType<typeof readEv24AutomaticText>;
  /** Length of the Producer's countdown artwork in project frames; absent leaves countdowns out. */
  countdownAssetFrames?: number;
}

export interface PreviewComputerVoiceV2 {
  blockId: string;
  textHash: string;
  audioId: string;
  durationSamples: number;
  sampleRate: number;
}

/** Measured: from real narration words, or an authored fixed length. Estimated: from pace, word position or a default. */
export type PreviewTimingV2 = "measured" | "estimated";
export type PreviewStatusV2 = "available" | "unchecked" | "offline" | "missing" | "unsupported";

interface Entry extends FrameRangeV2 {
  id: string;
  /** The row the entry starts in. */
  rowId: string;
  timing: PreviewTimingV2;
}

export interface PreviewWordV2 extends FrameRangeV2 { tokenId: string; text: string; timing: PreviewTimingV2 }

export interface PreviewRowV2 extends FrameRangeV2 {
  rowId: string;
  kind: "narration" | "wordless";
  section: string | null;
  /** How the row's length was found. */
  timing: PreviewTimingV2;
  /** How the word times were found; null when nothing is spoken. */
  wordTiming: PreviewTimingV2 | null;
  narration: "current" | "stale" | "missing" | "unusable" | "none";
  voice: "generated" | "computer" | "silent";
  words: PreviewWordV2[];
  notices: string[];
}

/** The point of the picture held at the middle of the frame, and its size against its framing. */
export interface PreviewZoomV2 { focusX: number; focusY: number; scale: number }

/** Paint order: a higher layer covers a lower one; within a layer the later array entry is on top. */
export const PREVIEW_LAYERS = { main: 1, cutaway: 2, overlay: 3, supporting: 4 } as const;

export interface PreviewPictureV2 extends Entry {
  layer: keyof typeof PREVIEW_LAYERS;
  payloadId: string | null;
  kind: "on_camera" | "wall_of_text" | "resolve_clip" | "none" | NarratedVisualPayloadV2["pictureKind"];
  name: string;
  status: PreviewStatusV2;
  /** Text for the labeled card. Always set unless the picture is available or unchecked. */
  card: string | null;
  source: NarratedVisualPayloadV2["source"] | StandaloneVisualPayloadV2["source"] | null;
  mediaReferenceId: string | null;
  framingPolicy?: "contain" | "cover" | "native";
  /** Stills only: the slow zoom the build gives this picture, from its first frame to its last. */
  zoom?: { start: PreviewZoomV2; end: PreviewZoomV2 };
  /** Saved article moves on the preview clock, never Build evidence. */
  article?: ArticleShotPlan;
  /** A saved article whose moves could not be resolved remains a still. */
  articleNotice?: string;
  onCamera?: { framing: "wide" | "tight"; takeId: string | null };
  /** Clips only. Frames count at `frameRate`, which is null when the clip's own rate is unknown. */
  clip?: { sourceInFrame: number; sourceOutFrame: number | null; frameRate: RationalRate | null };
  /** The clip has no more picture from this project frame on. */
  runsOutAtFrame?: number;
  /** End frame lies in another row. */
  endRowId?: string;
}

/** The one picture on top at each moment, in order and without overlaps. */
export interface PreviewShotV2 extends FrameRangeV2 {
  pictureId: string | null;
  rowId: string;
  /** Project frames already elapsed in the picture when this shot begins (a return, or a covered start). */
  pictureOffsetFrames: number;
  /** Same source carrying straight on from the previous shot, normally across a row boundary: do not reload. */
  continuesPrevious: boolean;
}

export type PreviewGraphicV2 = Entry & { name: string; status: "available" | "missing"; card: string | null } & (
  | { kind: "lower_third"; lines: [string, string]; values: LowerThirdV2["values"] }
  | { kind: "quote_box"; quote: string; speaker: string; speakerTitle: string; citation: string; italicSpan: QuoteBoxV2["italicSpan"]; templateProjectRevisionId?: string; backgroundEffect?: OverlayEventV2["backgroundEffect"] }
  | { kind: "table"; table: TableV2["values"]; highlightFrame: number | null; backgroundEffect?: OverlayEventV2["backgroundEffect"] }
  | { kind: "photo_credit"; text: string; pictureId: string }
  | { kind: "countdown"; assetRange: FrameRangeV2; pictureId: string });

export type PreviewSoundV2 = Entry & { name: string; status: PreviewStatusV2; card: string | null } & (
  | { kind: "narration"; voice: "generated"; audioId: string; cacheAssetId: string; locator: string; sourceStartFrame: number }
  | { kind: "narration"; voice: "computer"; audioId: string }
  | { kind: "clip"; pictureId: string; level: "quiet" | "full" }
  | { kind: "resolve_clip"; mediaId: string }
  | { kind: "music" | "ambience" | "effects" | "dialogue"; source: RowAudioSpanIntentV2["source"]; endRowId: string;
      /** Project-rate frames of the source, or null when the file's length is unknown. */
      sourceRange: FrameRangeV2 | null; gainDb: number | null });

export interface PreviewUnplacedV2 { id: string; rowId: string | null; name: string; reason: string }

export interface PreviewPlanV2 {
  schemaVersion: "preview-plan/v2";
  documentId: string;
  frameRate: RationalRate;
  durationFrames: number;
  pace: { wordsPerMinute: number; source: "project" | "default" };
  rows: PreviewRowV2[];
  pictures: PreviewPictureV2[];
  shots: PreviewShotV2[];
  graphics: PreviewGraphicV2[];
  sounds: PreviewSoundV2[];
  /** Derived narration-clock cues; source-clock presentations keep their existing path. */
  youtubeNarration?: { payloadId: string; pictureId: string; plan: YouTubeNarrationPlan }[];
  /** Content that belongs to the script but has no moment in it. */
  unplaced: PreviewUnplacedV2[];
}

type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];
type TimingMap = NarrationTokenTimingMapV2 | NarrationBoundaryEvidenceV1;
type Payload = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
type Point = NonNullable<TimedPlacement["start"]>;
type Ranges = ReadonlyMap<string, FrameRangeV2>;
interface WordTime { tokenId: string; start: RationalTime; end: RationalTime; startKnown: boolean; endKnown: boolean }
interface ClipFacts { inFrame: number; outFrame: number | null; rate: RationalRate | null }
interface PlannedRow { row: PreviewRowV2; block: Block; starts: Map<string, PreviewWordV2>; exactEnds: Map<string, { frame: number; known: boolean }>;
  /** Where the build pins row audio: it does not subtract a Resolve head trim, although the words are heard that much earlier. */
  pins: Map<string, { before: number; after: number }> }

const ZERO: RationalTime = { numerator: 0, denominator: 1 };
const NO_HASH = `sha256:${"0".repeat(64)}`;
/** Estimated times sit on this grid, so they stay small exact fractions. */
const GRID = 48_000;

const digest = (text: string): string => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const excerpt = (text: string): string => text.length > 60 ? `${text.slice(0, 57).trimEnd()}...` : text;

function rational(n: bigint, d: bigint): RationalTime {
  let [a, b] = [n, d];
  while (b) [a, b] = [b, a % b];
  const divisor = a || 1n;
  return { numerator: Number(n / divisor), denominator: Number(d / divisor) };
}
const seconds = (count: number, perSecond: RationalRate): RationalTime =>
  rational(BigInt(count) * BigInt(perSecond.denominator), BigInt(perSecond.numerator));
const compare = (a: RationalTime, b: RationalTime): number => {
  const difference = BigInt(a.numerator) * BigInt(b.denominator) - BigInt(b.numerator) * BigInt(a.denominator);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
};
/** The compiler's rounding: the first whole frame at or after a time. */
const frameAt = (time: RationalTime, rate: RationalRate): number => time.numerator === 0 ? 0 : sourceFramesForDurationV2(time, rate);

/**
 * Give every spoken word a start and end. Known times stay exact; the rest are spread by word position between them,
 * each word sounding for the first four fifths of its share.
 */
function spreadWords(row: NarrationBlockV2, duration: RationalTime, map?: TimingMap): WordTime[] {
  const spoken = spokenTokensV2(row);
  const index = new Map(spoken.map((token, at) => [token.id, at]));
  const starts = new Map<number, RationalTime>();
  const ends = new Map<number, RationalTime>();
  for (const mark of map?.tokens ?? []) {
    const at = index.get(mark.tokenId);
    if (at === undefined) continue;
    const start = "startTime" in mark ? mark.startTime as RationalTime : (mark as { onset?: RationalTime }).onset;
    if (start) starts.set(at, start);
    if (mark.audibleEnd) ends.set(at, mark.audibleEnd);
  }
  const knots: { at: number; time: RationalTime }[] = [];
  const knot = (at: number, time: RationalTime | undefined): void => {
    const last = knots.at(-1);
    if (time && (!last || compare(time, last.time) > 0) && (at === 0 || compare(time, duration) < 0)) knots.push({ at, time });
  };
  knot(0, starts.get(0) ?? ZERO);
  spoken.forEach((_, at) => { if (at) knot(at * 5, starts.get(at)); knot(at * 5 + 4, ends.get(at)); });
  knots.push({ at: spoken.length * 5, time: duration });
  let below = 0;
  const spread = (at: number): RationalTime => {
    while (knots[below + 1]!.at < at) below += 1;
    const a = knots[below]!; const b = knots[below + 1]!;
    if (a.at === at) return a.time;
    if (b.at === at) return b.time;
    const an = BigInt(a.time.numerator); const ad = BigInt(a.time.denominator);
    const bn = BigInt(b.time.numerator); const bd = BigInt(b.time.denominator);
    const width = BigInt(b.at - a.at); const share = BigInt(at - a.at);
    return rational((an * bd * (width - share) + bn * ad * share) * BigInt(GRID) / (ad * bd * width), BigInt(GRID));
  };
  return spoken.map((token, at) => ({
    tokenId: token.id, start: starts.get(at) ?? spread(at * 5), end: ends.get(at) ?? spread(at * 5 + 4),
    startKnown: starts.has(at), endKnown: ends.has(at),
  }));
}

/** An in-memory timing map in the compiler's own shape. It never leaves this module. */
function spreadMap(row: NarrationBlockV2, words: readonly WordTime[], samples: number, sampleRate: number): NarrationTokenTimingMapV2 {
  const spoken = spokenTokensV2(row);
  return {
    blockId: row.id, blockRevision: row.version, textHash: digest(row.text), tokenizationVersion: "script-document/v2-frozen-tokens",
    narrationAssetId: row.id, audioHash: NO_HASH, timingHash: NO_HASH, alignmentVersion: "preview-spread/v1", precision: "audible_word_marks",
    audio: { narrationAssetId: row.id, audioHash: NO_HASH, timingHash: NO_HASH, cacheAssetId: "0".repeat(64), locator: "preview/estimate.wav",
      durationSamples: samples, sampleRate, channels: 1 },
    tokens: words.map((word, at) => ({ tokenId: word.tokenId, startOffset: spoken[at]!.startOffset, endOffset: spoken[at]!.endOffset,
      quotedText: spoken[at]!.value, startTime: word.start, audibleEnd: word.end, endBasis: "evidenced_audible_end" })) as unknown as NarrationTokenTimingMapV2["tokens"],
  };
}

function pictureName(payload: Payload): string {
  if (payload.displayName) return payload.displayName;
  const narrated = payload as NarratedVisualPayloadV2;
  const title = narrated.researchClip ? researchClipTitleV2(narrated.researchClip) : narrated.researchStill?.title;
  if (title) return title;
  switch (payload.source.kind) {
    case "unresolved_visual": return payload.source.description;
    case "intentional_placeholder": return payload.source.text;
    case "wall_of_text": return excerpt(payload.source.text);
    case "url": return payload.source.url;
    default: return { clip: "Clip", image: "Photo", capture: "Page", graphic: "Graphic" }[payload.pictureKind as string] ?? "Picture";
  }
}

/** The clip receipt's own rate: logged frames against logged milliseconds, never a project default. */
function receiptRate(clip: NarratedVisualPayloadV2["researchClip"], binding: NarratedVisualPayloadV2["frameBinding"]): RationalRate | null {
  const pin = transcriptResearchClipV2(clip);
  const ms = (pin?.loggedSelection.exportEndMs ?? 0) - (pin?.loggedSelection.exportStartMs ?? 0);
  const frames = (binding?.loggedEndFrame ?? 0) - (binding?.loggedStartFrame ?? 0);
  return Number.isSafeInteger(ms) && ms > 0 && Number.isSafeInteger(frames) && frames > 0 ? rational(BigInt(frames) * 1000n, BigInt(ms)) : null;
}

/** Enough of a descriptor for the compiler to time a complete logged clip whose media is not prepared yet. */
function receiptDescriptor(payload: NarratedVisualPayloadV2, sequenceId: string, slotId: string): OccurrenceMediaResolutionV2 | null {
  return rangeDescriptor(payload, { kind: "primary_slot", sequenceId, slotId }, receiptRate(payload.researchClip, payload.frameBinding), payload.selectedSourceRange);
}

function rangeDescriptor(payload: Payload, owner: OccurrenceMediaResolutionV2["owner"], rate: RationalRate | null,
  range: NarratedVisualPayloadV2["selectedSourceRange"]): OccurrenceMediaResolutionV2 | null {
  if (!rate || !range || payload.source.kind !== "media_reference") return null;
  const endFrame = range.startFrame + range.durationFrames;
  const mediaReferenceId = payload.source.mediaReferenceId;
  return {
    payloadId: payload.payloadId, owner, mediaReferenceId,
    sourceSnapshot: { system: "research", snapshotId: mediaReferenceId, version: 1, packageId: mediaReferenceId, contentHash: NO_HASH, probeHash: NO_HASH },
    logicalSourceBounds: { startFrame: 0, endFrame, frameRate: rate },
    sourceFrameMap: { packageFrameZeroLogicalFrame: 0, packageVideoPtsOrigin: ZERO, loggedTimeAtPackageFrameZero: ZERO, decodedPackageFrameRate: rate,
      decodedPackageFrameCount: endFrame, packageVideoTimeBase: { numerator: rate.denominator, denominator: rate.numerator },
      sourceAudioStreamMappings: [], descriptorHash: NO_HASH, probeHash: NO_HASH },
    occurrenceSourceInFrame: range.startFrame, selectedSourceRange: { startFrame: range.startFrame, endFrame }, preparedMediaRequirementKey: null,
  } as unknown as OccurrenceMediaResolutionV2;
}

/** Compiler inputs for timing alone: no media, no native tracks and no identity a Build would accept. */
function timingDependencies(document: ScriptDocumentV2, frameRate: RationalRate, holdMs: number, version: string,
  evidence: Pick<CompilerDependenciesV2, "narrationTimingMaps" | "occurrenceResolutions"> & Partial<CompilerDependenciesV2>): CompilerDependenciesV2 {
  return {
    schemaVersion: "compiler-dependencies/v2", build: { buildId: document.id, manifestId: document.id, reportId: document.id, buildClass: "preview" },
    document: { documentId: document.id, projectId: document.projectId, revision: 1, liveHeadSequence: 0, contentHash: NO_HASH, textHash: NO_HASH, settingsHash: NO_HASH },
    compiler: { version, sourceHash: NO_HASH, profileHash: NO_HASH },
    authoringDefaults: { settingsHash: NO_HASH, visualOnlyStillDurationMs: holdMs, presenterStill: null, sourceAudioLevelPolicy: { version: "preview", quietGainDb: -18, fullGainDb: 0 } },
    timeline: { frameRate, width: 1, height: 1, audioSampleRate: GRID, startFrame: 0, durationFrames: 1 },
    tracks: [{ id: "video", kind: "video", index: 1, name: "video" }],
    roles: { primaryRootTrackId: "video", childTrackIds: [], overlayTrackIds: [], presenterTrackId: "video", placeholderTrackId: "video", narrationTrackId: "video", sourceAudioTrackIds: [], markerTrackId: "video" },
    preparedMedia: [], presenterAlignmentResolutions: [], ...evidence,
  };
}

const estimatedSamples = (words: number, wordsPerMinute: number): number => Math.ceil(words * 60 * GRID / wordsPerMinute);
const validPace = (pace: number | null): pace is number => Number.isSafeInteger(pace) && pace! >= 60 && pace! <= 260;

/** The script as its estimate times it: a row with nothing to say has no place on the narration clock. */
export function estimatedTimingDocumentV2(document: ScriptDocumentV2): ScriptDocumentV2 {
  const timed: ScriptDocumentV2 = { ...document, activeDraft: { ...document.activeDraft, blocks: document.activeDraft.blocks.map((block) =>
    block.type === "narration" && block.state === "active" && !spokenTokensV2(block).length ? { ...block, state: "excluded" as const } : block) } };
  delete timed.rowTransitions;
  return timed;
}

/**
 * Timing for a script that has never been built, from the same pace estimate Preview uses. It lets a writer see and
 * adjust where a sound falls. It is never Build evidence: a Build times the script again from its real narration.
 */
export function estimatedTimingV2({ document, frameRate, wordsPerMinute, visualOnlyStillDurationMs }:
  Pick<PreviewPlanInputV2, "document" | "frameRate" | "wordsPerMinute" | "visualOnlyStillDurationMs">): CompilerDependenciesV2 {
  const pace = validPace(wordsPerMinute) ? wordsPerMinute : PREVIEW_DEFAULT_WORDS_PER_MINUTE;
  const narrationTimingMaps: NarrationTokenTimingMapV2[] = [];
  const occurrenceResolutions: OccurrenceMediaResolutionV2[] = [];
  for (const block of document.activeDraft.blocks) {
    if (block.type === "narration" && block.state === "active") {
      const words = spokenTokensV2(block).length;
      if (!words) continue;
      const samples = estimatedSamples(words, pace);
      narrationTimingMaps.push(spreadMap(block, spreadWords(block, seconds(samples, { numerator: GRID, denominator: 1 })), samples, GRID));
    } else if (block.type === "visual_only") {
      for (const { payload, visualOnlyTiming, researchClip, frameBinding } of wordlessPlacementsV2(block)) {
        const item = rangeDescriptor(payload, { kind: "visual_only_block", blockId: block.id }, receiptRate(researchClip, frameBinding) ?? frameRate,
          visualOnlyTiming.selectedSourceRange);
        if (item) occurrenceResolutions.push(item);
      }
    }
  }
  return timingDependencies(document, frameRate, visualOnlyStillDurationMs, "compiler/v2", { narrationTimingMaps, occurrenceResolutions });
}

/** Row-local ranges from the build compiler for one row on its own, or null when it would refuse the row. */
function compilerRanges(input: PreviewPlanInputV2, row: NarrationBlockV2, slots: (ContentSlot | ReturnSlot)[], map: TimingMap, version: string): Ranges | null {
  const { document } = input;
  const sequence = { ...row.primaryVisualSequence!, slots };
  // Overlays, and a Resolve cut's own clips, do not move slot boundaries; they are placed separately.
  const alone: NarrationBlockV2 = { ...row, primaryVisualSequence: sequence, overlayEvents: [] };
  delete alone.resolveCut;
  const described = new Map((input.sourceDescriptors ?? []).map((item) => [item.payloadId, item]));
  const occurrenceResolutions = slots.flatMap((slot) => {
    if (slot.kind !== "content" || slot.payload.kind !== "visual") return [];
    const item = described.get(slot.payload.payloadId) ?? receiptDescriptor(slot.payload, sequence.id, slot.id);
    return item ? [item] : [];
  });
  const evidence = "verification" in map;
  // Picture-only edits move a row's version without changing its words, so the words decide whether timing is current.
  const current = { ...map, blockRevision: row.version };
  const dependencies = timingDependencies(document, input.frameRate, 1, version, {
    narrationTimingMaps: evidence ? [] : [current as NarrationTokenTimingMapV2], ...(evidence ? { narrationBoundaryEvidence: [current as NarrationBoundaryEvidenceV1] } : {}),
    ...(input.quietGapEvidence ? { narrationQuietGapEvidence: input.quietGapEvidence.filter((item) => item.blockId === row.id) } : {}),
    occurrenceResolutions,
  });
  const single: ScriptDocumentV2 = {
    schemaVersion: document.schemaVersion, id: document.id, projectId: document.projectId, title: document.title,
    activeDraft: { blocks: [alone], supportingItems: [] }, ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "", liveContentHash: NO_HASH,
  };
  return resolveAuthoringRecordGeometryV2(single, dependencies, row.id, single)?.ranges ?? null;
}

/** Keep every slot the compiler accepts, in script order, when it refuses the row as a whole. */
function rangesOneByOne(input: PreviewPlanInputV2, row: NarrationBlockV2, map: TimingMap): { ranges: Ranges; refused: Set<string> } {
  const kept: (ContentSlot | ReturnSlot)[] = [];
  const refused = new Set<string>();
  let ranges: Ranges = new Map();
  for (const slot of row.primaryVisualSequence!.slots) {
    const parent = slot.kind === "return" ? slot.parentSlotId : slot.relation.kind === "cutaway" ? slot.relation.parentSlotId : null;
    const next = parent === null || kept.some((item) => item.id === parent) ? compilerRanges(input, row, [...kept, slot], map, "compiler/v2") : null;
    if (!next) { refused.add(slot.id); continue; }
    kept.push(slot);
    ranges = next;
  }
  // With its return refused, a cutaway would run on over the following main picture. End it with its own passage instead.
  const clipped = new Map(ranges);
  for (const slot of kept) {
    if (slot.kind !== "content" || slot.relation.kind !== "cutaway") continue;
    const parentSlotId = slot.relation.parentSlotId;
    const own = clipped.get(slot.id); const parent = clipped.get(parentSlotId);
    if (own && parent && row.primaryVisualSequence!.slots.some((item) => item.kind === "return" && item.parentSlotId === parentSlotId && refused.has(item.id))) {
      clipped.set(slot.id, { startFrame: own.startFrame, endFrame: Math.max(own.startFrame + 1, Math.min(own.endFrame, parent.endFrame)) });
    }
  }
  return { ranges: clipped, refused };
}

/**
 * The build's slow zoom and the framing it needs, including a held photo with implicit cover framing. A picture follows
 * `mediaStillTreatment`; a page follows `resolve_page_motion` in prep_media_pages.py, which fills the frame to zoom.
 */
function stillZoom(payload: Payload, projectDefault: PreviewPlanInputV2["imageMotionDefault"]): { zoom?: NonNullable<PreviewPictureV2["zoom"]>; framingPolicy: PreviewPictureV2["framingPolicy"] } | null {
  const page = payload.pictureKind === "capture";
  if (!page && payload.pictureKind !== "image" && payload.pictureKind !== "graphic") return null;
  // An article presentation moves its own camera.
  if (payload.articlePresentation) return null;
  const implicitPhotoCover = payload.pictureKind === "image" && payload.framingPolicy === undefined;
  const filled = page || implicitPhotoCover;
  const heldPage = page && !payload.imageMotion && payload.pageFraming?.endPercent === 0;
  const motion = heldPage ? undefined : payload.imageMotion ?? projectDefault ?? (filled ? omittedImageFramingMotion : undefined);
  if (motion?.mode !== "native_dynamic_zoom") return implicitPhotoCover ? { framingPolicy: "cover" } : null;
  return { zoom: structuredClone({ start: motion.start, end: motion.end }), framingPolicy: filled ? "cover" : payload.framingPolicy };
}

export function buildPreviewPlanV2(input: PreviewPlanInputV2): PreviewPlanV2 {
  const { document, frameRate } = input;
  if (![frameRate.numerator, frameRate.denominator].every((value) => Number.isSafeInteger(value) && value > 0)) throw new RangeError("frame rate must be positive safe integers");
  const pace = validPace(input.wordsPerMinute)
    ? { wordsPerMinute: input.wordsPerMinute, source: "project" as const }
    : { wordsPerMinute: PREVIEW_DEFAULT_WORDS_PER_MINUTE, source: "default" as const };
  const holdMs = Number.isSafeInteger(input.visualOnlyStillDurationMs) && input.visualOnlyStillDurationMs > 0 ? input.visualOnlyStillDurationMs : 4000;
  const holdFrames = (ms: number): number => sourceFramesForDurationV2(rational(BigInt(ms), 1000n), frameRate);
  const media = new Map((input.media ?? []).map((item) => [item.mediaReferenceId, item.status]));
  const descriptors = new Map((input.sourceDescriptors ?? []).map((item) => [item.payloadId, item]));
  const pictures: PreviewPictureV2[] = [];
  const articlePayloads = new Map<string, Payload>();
  const graphics: PreviewGraphicV2[] = [];
  const sounds: PreviewSoundV2[] = [];
  const unplaced: PreviewUnplacedV2[] = [];
  const credits = new Map<string, string>();
  const planned: PlannedRow[] = [];
  let cursor = 0;
  let section: { id: string; title: string } | null = null;
  const sectionOf = new Map<string, string>();

  function addPicture(entry: Entry, layer: PreviewPictureV2["layer"], payload: Payload, clip: ClipFacts | null): void {
    const descriptor = descriptors.get(payload.payloadId);
    const mediaReferenceId = payload.source.kind === "media_reference" ? payload.source.mediaReferenceId : descriptor?.mediaReferenceId ?? null;
    const name = pictureName(payload);
    const wanted = payload.source.kind === "unresolved_visual" || payload.source.kind === "intentional_placeholder";
    const known = mediaReferenceId ? media.get(mediaReferenceId) : undefined;
    const status: PreviewStatusV2 = wanted ? "missing" : payload.source.kind === "wall_of_text" ? "available"
      : payload.source.kind === "url" && !descriptor ? "unsupported" : known ?? "unchecked";
    const still = stillZoom(payload, input.imageMotionDefault);
    const framingPolicy = still?.framingPolicy ?? payload.framingPolicy;
    const picture: PreviewPictureV2 = {
      ...entry, layer, payloadId: payload.payloadId, kind: payload.pictureKind, name, status,
      card: wanted ? `Need to find: ${name}` : status === "offline" ? `Media offline: ${name}` : status === "unsupported" ? `Page not captured yet: ${name}` : null,
      source: payload.source, mediaReferenceId, ...(framingPolicy ? { framingPolicy } : {}), ...(still?.zoom ? { zoom: still.zoom } : {}),
    };
    if (payload.pictureKind === "clip" && clip) {
      picture.clip = { sourceInFrame: clip.inFrame, sourceOutFrame: clip.outFrame, frameRate: clip.rate };
      if (clip.rate && clip.outFrame !== null) {
        // Rounded up like a complete clip's own row: a frame the clip only partly covers still shows its last picture.
        const playable = clip.outFrame > clip.inFrame ? sourceFramesForDurationV2(seconds(clip.outFrame - clip.inFrame, clip.rate), frameRate) : 0;
        if (entry.startFrame + playable < entry.endFrame) picture.runsOutAtFrame = entry.startFrame + playable;
      }
      if (payload.audioPolicy !== "mute" && !wanted) sounds.push({ ...entry, id: `sound:${entry.id}`, kind: "clip", pictureId: entry.id, name, level: payload.audioPolicy, status,
        card: status === "offline" ? `Media offline: ${name}` : null });
    }
    pictures.push(picture);
    if (payload.articlePresentation) articlePayloads.set(picture.id, payload);
    const credit = "showResearchStillCredit" in payload && payload.showResearchStillCredit === true
      ? (payload as NarratedVisualPayloadV2).researchStill?.credit?.trim() : undefined;
    if (credit) credits.set(entry.id, credit);
  }

  function narratedClip(payload: NarratedVisualPayloadV2, entry: Entry): ClipFacts | null {
    if (payload.pictureKind !== "clip") return null;
    const descriptor = descriptors.get(payload.payloadId);
    const range = payload.selectedSourceRange;
    const rate = descriptor?.logicalSourceBounds.frameRate ?? receiptRate(payload.researchClip, payload.frameBinding);
    const pinnedOut = payload.sourceUsage?.sourceOutFrame;
    if (pinnedOut !== undefined && range && rate && entry.endFrame > entry.startFrame) {
      const duration = seconds(entry.endFrame - entry.startFrame, frameRate);
      return { inFrame: Math.max(range.startFrame, pinnedOut - sourceFramesForDurationV2(duration, rate)), outFrame: pinnedOut, rate };
    }
    return { inFrame: payload.sourceUsage?.sourceInFrame ?? range?.startFrame ?? descriptor?.occurrenceSourceInFrame ?? 0,
      outFrame: range ? range.startFrame + range.durationFrames : descriptor?.logicalSourceBounds.endFrame ?? null, rate };
  }

  function addSlot(entry: Entry, slot: ContentSlot): void {
    const layer = slot.relation.kind === "cutaway" ? "cutaway" : "main";
    const { payload } = slot;
    if (payload.kind === "visual") return addPicture(entry, layer, payload, narratedClip(payload, entry));
    if (payload.kind === "undefined") {
      pictures.push({ ...entry, layer, payloadId: payload.payloadId, kind: "none", name: payload.description, status: "missing",
        card: `Need to find: ${payload.description}`, source: null, mediaReferenceId: null });
      return;
    }
    const takeId = payload.presenterChoiceId;
    pictures.push({ ...entry, layer, payloadId: null, kind: "on_camera", name: "On Camera", status: takeId ? "unchecked" : "missing",
      card: takeId ? null : "On Camera: no footage yet", source: null, mediaReferenceId: null,
      onCamera: { framing: payload.framing ?? "wide", takeId } });
  }

  function noPicture(row: PreviewRowV2, name = "No picture chosen yet"): void {
    if (row.endFrame > row.startFrame) pictures.push({ id: `none:${row.rowId}`, rowId: row.rowId, startFrame: row.startFrame, endFrame: row.endFrame, timing: row.timing,
      layer: "main", payloadId: null, kind: "none", name, status: "missing", card: name, source: null, mediaReferenceId: null });
  }

  /** Pictures an accepted Resolve edit replaced: their media lives in that Resolve project. */
  function addResolveCut(row: PreviewRowV2, cut: NonNullable<NarrationBlockV2["resolveCut"]>): void {
    for (const [index, clip] of cut.clips.entries()) {
      const startFrame = row.startFrame + clip.offset;
      const name = clip.name ?? "Clip from Resolve"; const card = `Only in Resolve: ${name}`;
      // An estimated row can be shorter than the cut that was made for its older narration.
      const endFrame = row.timing === "measured" ? startFrame + clip.durationFrames : Math.min(row.endFrame, startFrame + clip.durationFrames);
      const entry = { id: `resolve:${row.rowId}:${index}`, rowId: row.rowId, timing: row.timing, startFrame, endFrame };
      if (endFrame <= startFrame) { unplaced.push({ id: entry.id, rowId: row.rowId, name, reason: "The Resolve cut is longer than this row's estimated length." }); continue; }
      if (clip.trackKind === "audio") sounds.push({ ...entry, kind: "resolve_clip", mediaId: clip.mediaId, name, status: "unsupported", card });
      else pictures.push({ ...entry, layer: clip.trackIndex === 1 ? "main" : "overlay", payloadId: null, kind: "resolve_clip", name, status: "unsupported", card, source: null, mediaReferenceId: null });
    }
  }

  function planWordless(block: VisualOnlyBlockV2, row: PreviewRowV2): void {
    for (const placement of wordlessPlacementsV2(block)) {
      const { payload, visualOnlyTiming: timing } = placement;
      const descriptor = descriptors.get(payload.payloadId);
      const rate = descriptor?.logicalSourceBounds.frameRate ?? receiptRate(placement.researchClip, placement.frameBinding);
      const selected = timing.selectedSourceRange;
      let frames: number | null = null;
      let measured: PreviewTimingV2 = "measured";
      // Same order of precedence as the compiler's wordless rows.
      try {
        if (timing.matchAudioDuration) {
          const cue = document.rowAudioSpans?.find((span) => span.id === timing.matchAudioDuration!.cueId);
          const { sourceInFrame, sourceOutFrame } = cue?.timing ?? {};
          if (sourceInFrame !== undefined && sourceOutFrame !== undefined && sourceOutFrame > sourceInFrame) frames = sourceOutFrame - sourceInFrame;
        } else if (timing.placementDuration) frames = sourceFramesForDurationV2(timing.placementDuration, frameRate);
        else if (selected) frames = rate ? sourceFramesForDurationV2(seconds(selected.durationFrames, rate), frameRate) : null;
        else frames = holdFrames(timing.durationOverrideMs ?? defaultWordlessHoldV2(block, holdMs));
      } catch { frames = null; }
      if (frames === null) {
        measured = "estimated";
        row.timing = "estimated";
        row.notices.push(`The length of "${pictureName(payload)}" is not known yet; it is held for the default time.`);
        frames = holdFrames(timing.durationOverrideMs && timing.durationOverrideMs > 0 ? timing.durationOverrideMs : defaultWordlessHoldV2(block, holdMs));
      }
      const entry: Entry = { id: payload.payloadId, rowId: block.id, startFrame: cursor, endFrame: cursor + frames, timing: measured };
      if (!block.resolveCut) addPicture(entry, "main", payload, payload.pictureKind !== "clip" ? null : {
        inFrame: selected?.startFrame ?? descriptor?.occurrenceSourceInFrame ?? 0,
        outFrame: selected ? selected.startFrame + selected.durationFrames : descriptor?.logicalSourceBounds.endFrame ?? null, rate });
      if (!block.resolveCut && block.researchGapAudioDefaultPending && payload.payloadId === block.payload.payloadId &&
          pictures.at(-1)?.status === "missing") {
        pictures.at(-1)!.card = "Couldn’t get this clip ready. Open Footage to try again.";
      }
      cursor += frames;
      row.endFrame = cursor;
    }
    if (block.resolveCut) addResolveCut(row, block.resolveCut);
  }

  function planNarration(block: NarrationBlockV2, row: PreviewRowV2, entry: PlannedRow): void {
    const spoken = spokenTokensV2(block);
    const slots = block.primaryVisualSequence?.slots ?? [];
    const content = slots.filter((slot): slot is ContentSlot => slot.kind === "content");
    const leave = (id: string, name: string, reason: string): void => { unplaced.push({ id, rowId: block.id, name, reason }); };
    const slotName = (slot: ContentSlot): string => slot.payload.kind === "visual" ? pictureName(slot.payload) : slot.payload.kind === "undefined" ? slot.payload.description : "On Camera";
    const overlayName = (overlay: OverlayEventV2): string => overlay.lowerThird ? "Lower third" : overlay.quoteBox ? "Quote box" : overlay.table ? "Table" : pictureName(overlay.payload);
    for (const waiting of block.unattachedVisuals ?? []) leave(waiting.slotId, pictureName(waiting.payload), "Not attached to any words.");

    if (!spoken.length) {
      // Nothing is said. A placed picture is still shown; an empty row takes no time, as in the footer's estimate.
      row.narration = "none";
      const placed = content.find((slot) => slot.relation.kind !== "cutaway" && slot.payload.kind !== "on_camera");
      for (const slot of content) if (slot !== placed && slot.payload.kind !== "on_camera") leave(slot.id, slotName(slot), "This row has no spoken words to place it on.");
      for (const overlay of block.overlayEvents) leave(overlay.id, overlayName(overlay), "This row has no spoken words to place it on.");
      row.notices.push(placed ? "Nothing is spoken here; the picture is held for the default time." : "Nothing to see or hear in this row yet.");
      if (!placed) return;
      row.timing = "estimated";
      row.endFrame = cursor + holdFrames(holdMs);
      addSlot({ id: placed.id, rowId: block.id, startFrame: row.startFrame, endFrame: row.endFrame, timing: row.timing }, placed);
      return;
    }

    const textHash = digest(block.text);
    const maps = [...input.timing ?? [], ...input.boundaryEvidence ?? []].filter((map) => map.blockId === block.id);
    const map = maps.length === 1 && maps[0]!.textHash === textHash && maps[0]!.audio ? maps[0]! : null;
    row.narration = !maps.length ? "missing" : map ? "current" : maps.some((item) => item.textHash === textHash) ? "unusable" : "stale";
    let exact: Ranges | null = null;
    let samples = 0; let sampleRate = GRID;
    // A one-picture probe asks the compiler itself whether this narration is usable, and how long it is.
    const probe: ContentSlot = { id: block.id, kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1 };
    const probed: NarrationBlockV2 = { ...block, primaryVisualSequence: { id: block.id, slots: [probe], version: 1 } };
    let frames: number | null = null;
    let head = 0;
    let usableMap: TimingMap | undefined;
    if (map) {
      const wordless = !("verification" in map) && (map.precision === "sentence_only" || map.precision === "estimated");
      const audio = map.audio!;
      const plain = wordless ? spreadMap(block, spreadWords(block, seconds(audio.durationSamples, { numerator: audio.sampleRate, denominator: 1 })), audio.durationSamples, audio.sampleRate) : map;
      frames = compilerRanges(input, probed, [probe], plain, "compiler/v2")?.get(block.id)?.endFrame ?? null;
      if (frames === null) row.narration = "unusable";
      else {
        ({ durationSamples: samples, sampleRate } = audio);
        if (!wordless) usableMap = map;
      }
    }
    if (frames === null) {
      const voice = input.computerVoice?.find((item) => item.blockId === block.id && item.textHash === textHash &&
        [item.durationSamples, item.sampleRate].every((value) => Number.isSafeInteger(value) && value > 0));
      if (voice) ({ durationSamples: samples, sampleRate } = voice);
      else samples = estimatedSamples(spoken.length, pace.wordsPerMinute);
      frames = frameAt(seconds(samples, { numerator: sampleRate, denominator: 1 }), frameRate);
      row.timing = "estimated";
      row.voice = voice ? "computer" : "silent";
      row.notices.push({ missing: "No narration yet", stale: "The words changed after the narration was made", unusable: "The narration's timing cannot be used", current: "", none: "" }[row.narration] +
        (voice ? "; a computer voice stands in and its timing is estimated." : "; the row is silent for its estimated length."));
      if (voice) sounds.push({ id: `narration:${block.id}`, rowId: block.id, startFrame: row.startFrame, endFrame: row.startFrame + frames, timing: "estimated",
        kind: "narration", voice: "computer", audioId: voice.audioId, name: "Computer voice", status: "available", card: null });
    } else {
      row.voice = "generated";
      const audio = map!.audio!;
      const trim = narrationTrimV2(block, audio.audioHash);
      if (trim.ignored) row.notices.push(trim.ignored);
      head = trim.startFrame ?? 0;
      frames = trim.frames ?? frames - head;
      sounds.push({ id: `narration:${block.id}`, rowId: block.id, startFrame: row.startFrame, endFrame: row.startFrame + frames, timing: "measured", kind: "narration", voice: "generated",
        audioId: audio.narrationAssetId, cacheAssetId: audio.cacheAssetId, locator: audio.locator, sourceStartFrame: head, name: "Narration", status: "available", card: null });
    }
    const duration = seconds(samples, { numerator: sampleRate, denominator: 1 });
    const words = spreadWords(block, duration, usableMap);
    const spread = spreadMap(block, words, samples, sampleRate);
    row.endFrame = row.startFrame + frames;
    const inRow = (frame: number): number => Math.min(row.endFrame, Math.max(row.startFrame, row.startFrame + frame - head));
    words.forEach((word, at) => {
      const following = words[at + 1];
      const planWord: PreviewWordV2 = { tokenId: word.tokenId, text: spoken[at]!.value, startFrame: inRow(frameAt(word.start, frameRate)),
        endFrame: following ? inRow(frameAt(following.start, frameRate)) : row.endFrame, timing: word.startKnown ? "measured" : "estimated" };
      row.words.push(planWord);
      entry.starts.set(word.tokenId, planWord);
      entry.pins.set(word.tokenId, { before: row.startFrame + frameAt(word.start, frameRate), after: row.startFrame + frameAt(word.end, frameRate) });
      entry.exactEnds.set(word.tokenId, { frame: inRow(frameAt(word.end, frameRate)), known: word.endKnown });
    });
    row.wordTiming = words.every((word) => word.startKnown) ? "measured" : "estimated";
    if (row.voice === "generated" && row.wordTiming === "estimated") row.notices.push("Some word times are estimated from their position in the narration.");
    if (block.resolveCut) {
      addResolveCut(row, block.resolveCut);
      return;
    }

    if (!slots.length) noPicture(row);
    else {
      if (usableMap) exact = compilerRanges(input, block, slots, usableMap, input.compilerVersion ?? "compiler/v2") ?? compilerRanges(input, block, slots, usableMap, "compiler/v2");
      const whole = exact ?? compilerRanges(input, block, slots, spread, "compiler/v2");
      const { ranges, refused } = whole ? { ranges: whole, refused: new Set<string>() } : rangesOneByOne(input, block, spread);
      if (![...ranges.keys()].length) noPicture(row, "The pictures in this row could not be placed");
      for (const slot of slots) {
        if (slot.kind === "return") {
          if (refused.has(slot.id)) row.notices.push("A cutaway has lost the word it returns on; it is shown to the end of its passage.");
          continue;
        }
        const range = ranges.get(slot.id);
        if (!range) { leave(slot.id, slotName(slot), "The word it starts on has changed or no longer has a place in this row."); continue; }
        addSlot({ id: slot.id, rowId: block.id, startFrame: row.startFrame + range.startFrame, endFrame: row.startFrame + range.endFrame,
          timing: exact || row.timing === "measured" && range.startFrame === 0 && range.endFrame === frames ? "measured" : "estimated" }, slot);
      }
    }
    planOverlays(block, row, words, duration, leave, overlayName);
  }

  function planOverlays(block: NarrationBlockV2, row: PreviewRowV2, words: readonly WordTime[], duration: RationalTime,
    leave: (id: string, name: string, reason: string) => void, overlayName: (overlay: OverlayEventV2) => string): void {
    const times = new Map(words.map((word) => [word.tokenId, word]));
    const blocks = document.activeDraft.blocks;
    const placed = new Map<string, { start: RationalTime; end: RationalTime; known: boolean }>();
    const pointTime = (point: Point): { time: RationalTime; known: boolean } | null => {
      if (point.kind === "word" || point.kind === "audible_word_end") {
        const word = isWordAnchorCurrentV2(point.anchor, block) ? times.get(point.anchor.tokenId) : undefined;
        return !word ? null : point.anchor.affinity === "before" ? { time: word.start, known: word.startKnown } : { time: word.end, known: word.endKnown };
      }
      if (point.kind === "event_edge") {
        const target = placed.get(point.eventId);
        return target ? { time: target[point.edge], known: target.known } : null;
      }
      const at = blocks.indexOf(block);
      if (blocks[at - 1]?.id === point.beforeBlockId && point.afterBlockId === block.id) return { time: ZERO, known: true };
      return point.beforeBlockId === block.id && blocks[at + 1]?.id === point.afterBlockId ? { time: duration, known: true } : null;
    };
    const resolve = (overlay: OverlayEventV2): boolean => {
      const edges = (["start", "end"] as const).flatMap((edge) => {
        const point = overlay.timing[edge]; const found = point ? pointTime(point) : null;
        return point && found ? [{ edge, point, ...found }] : [];
      });
      const anchorTimes = Object.fromEntries(edges.map((item) => [placementAnchorKeyV2(item.point), item.time]));
      const attempt = (timing: TimedPlacement) => resolveTimedPlacementV2(timing, { document, blockId: block.id, rowBounds: { start: ZERO, end: duration }, anchorTimes });
      let known = edges.every((item) => item.known);
      let { interval } = attempt(overlay.timing);
      if (!interval && edges.length && !["start", "end"].some((edge) => overlay.timing[edge as "start"] && !edges.some((item) => item.edge === edge))) {
        // Its own length no longer fits the row: keep the end it is anchored to and trim the other to the row.
        const start = edges.find((item) => item.edge === "start")?.time ?? ZERO;
        const end = edges.find((item) => item.edge === "end")?.time ?? duration;
        if (compare(start, end) < 0) { interval = { start, end, duration: ZERO }; known = false; }
      }
      if (!interval || frameAt(interval.start, frameRate) >= frameAt(interval.end, frameRate)) return false;
      placed.set(overlay.id, { start: interval.start, end: interval.end, known });
      return true;
    };
    // An overlay may be tied to another's edge, so repeat until nothing more can be placed.
    let waiting = block.overlayEvents.slice();
    for (let before = -1; before !== waiting.length;) {
      before = waiting.length;
      waiting = waiting.filter((overlay) => !resolve(overlay));
    }
    for (const overlay of block.overlayEvents) {
      const interval = placed.get(overlay.id);
      const name = overlayName(overlay);
      if (!interval) { leave(overlay.id, name, "The words it was placed on have changed."); continue; }
      const entry: Entry = { id: overlay.id, rowId: block.id, startFrame: row.startFrame + frameAt(interval.start, frameRate), endFrame: row.startFrame + frameAt(interval.end, frameRate),
        timing: row.timing === "measured" && interval.known ? "measured" : "estimated" };
      const { lowerThird, quoteBox, table } = overlay;
      const shown = (empty: boolean, detail: string) => ({ ...entry, name, status: empty ? "missing" as const : "available" as const, card: empty ? `${name}: ${detail}` : null });
      if (lowerThird) {
        const { country, year, topLineOverride, bottomLineOverride } = lowerThird.values;
        const text = input.lowerThirdText;
        const automatic = (field: "top" | "bottom"): string => country === "otis" ? text?.[field].otis ?? ""
          : text?.[field].entries[`${year}|${text.countries[EV24_COUNTRY_IDS.indexOf(country)]}`] ?? "";
        const lines: [string, string] = [topLineOverride || automatic("top"), bottomLineOverride || automatic("bottom")];
        graphics.push({ ...shown(!lines.some((line) => line.trim()), "no text yet"), kind: "lower_third", lines, values: lowerThird.values });
      } else if (quoteBox) {
        graphics.push({ ...shown(!quoteBox.displayText.trim(), "no quote yet"), kind: "quote_box", quote: quoteBox.displayText, speaker: quoteBox.speakerName,
          speakerTitle: quoteBox.speakerTitle, citation: quoteBox.citationText, italicSpan: quoteBox.italicSpan, ...(quoteBox.templateProjectRevisionId !== undefined && { templateProjectRevisionId: quoteBox.templateProjectRevisionId }), ...(overlay.backgroundEffect && { backgroundEffect: structuredClone(overlay.backgroundEffect) }) });
      } else if (table) {
        const word = table.values.highlightWord ? times.get(table.values.highlightWord.tokenId) : undefined;
        graphics.push({ ...shown(!table.values.tableData.flat().some((cell) => cell.trim()), "no rows yet"), kind: "table", table: table.values,
          highlightFrame: word ? row.startFrame + frameAt(word.start, frameRate) : null, ...(overlay.backgroundEffect && { backgroundEffect: structuredClone(overlay.backgroundEffect) }) });
      } else addPicture(entry, "overlay", overlay.payload, narratedClip(overlay.payload, entry));
    }
  }

  for (const block of document.activeDraft.blocks) {
    if (block.type === "section") { section = block; continue; }
    if (block.type !== "visual_only" && !(block.type === "narration" && block.state === "active")) continue;
    if (section) sectionOf.set(block.id, section.id);
    const row: PreviewRowV2 = { rowId: block.id, kind: block.type === "narration" ? "narration" : "wordless", section: section?.title ?? null,
      startFrame: cursor, endFrame: cursor, timing: "measured", wordTiming: null, narration: "none", voice: "silent", words: [], notices: [] };
    const entry: PlannedRow = { row, block, starts: new Map(), exactEnds: new Map(), pins: new Map() };
    const before = [pictures.length, graphics.length, sounds.length, unplaced.length] as const;
    try {
      if (block.type === "visual_only") planWordless(block, row);
      else planNarration(block, row, entry);
    } catch (error) {
      // One damaged row becomes one named card of a sensible length. Its neighbours are untouched.
      pictures.length = before[0]; graphics.length = before[1]; sounds.length = before[2]; unplaced.length = before[3];
      entry.starts.clear(); entry.exactEnds.clear();
      const count = block.type === "narration" && Array.isArray(block.tokens) ? spokenTokensV2(block).length : 0;
      Object.assign(row, { timing: "estimated", wordTiming: null, voice: "silent", words: [], endFrame: row.startFrame + holdFrames(count ? Math.ceil(count * 60_000 / pace.wordsPerMinute) : holdMs) });
      row.notices.push(`This row could not be planned: ${error instanceof Error ? error.message : String(error)}`);
      noPicture(row, "This row could not be previewed");
    }
    cursor = row.endFrame;
    planned.push(entry);
  }

  const programEnd = cursor;
  const byRow = new Map(planned.map((entry) => [entry.row.rowId, entry]));
  /** A point anywhere in the script, so a picture or cue may begin in one row and end in another. */
  const scriptPoint = (point: Point): { frame: number; known: boolean } | null => {
    if (point.kind === "word" || point.kind === "audible_word_end") {
      const entry = byRow.get(point.anchor.blockId);
      const start = entry?.starts.get(point.anchor.tokenId); const end = entry?.exactEnds.get(point.anchor.tokenId);
      if (!start || !end || entry?.block.type !== "narration" || !isWordAnchorCurrentV2(point.anchor, entry.block)) return null;
      return point.anchor.affinity === "before" ? { frame: start.startFrame, known: start.timing === "measured" } : end;
    }
    if (point.kind === "event_edge") {
      const event = pictures.find((item) => item.id === point.eventId) ?? graphics.find((item) => item.id === point.eventId);
      return event ? { frame: point.edge === "start" ? event.startFrame : event.endFrame, known: event.timing === "measured" } : null;
    }
    const blocks = document.activeDraft.blocks;
    const at = blocks.findIndex((block) => block.id === point.beforeBlockId);
    const edge = byRow.get(point.beforeBlockId)?.row;
    return edge && blocks[at + 1]?.id === point.afterBlockId ? { frame: edge.endFrame, known: edge.timing === "measured" } : null;
  };
  const rowAt = (frame: number): PreviewRowV2 | undefined => planned.find(({ row }) => row.startFrame <= frame && frame < row.endFrame)?.row;

  for (const item of document.activeDraft.supportingItems) {
    if (item.role === "picture") planSupportingPicture(item);
    else if (item.role === "audio_cue") unplaced.push({ id: item.id, rowId: null, name: excerpt(item.content), reason: "Older audio cues are not played in the preview." });
  }
  function planSupportingPicture(item: SupportingItemV2): void {
    const { placement } = item;
    const name = excerpt(item.content);
    let start: ReturnType<typeof scriptPoint> = null; let end: ReturnType<typeof scriptPoint> = null;
    if (placement.kind === "range") {
      const { range } = placement;
      const entry = byRow.get(range.blockId);
      const first = entry?.starts.get(range.startTokenId); const last = entry?.starts.get(range.endTokenId);
      if (first && last) { start = { frame: first.startFrame, known: first.timing === "measured" }; end = { frame: last.endFrame, known: last.timing === "measured" }; }
    } else if (placement.kind === "timed") {
      start = placement.start ? scriptPoint(placement.start) : null;
      end = placement.end ? scriptPoint(placement.end) : null;
      const length = placement.durationMs && placement.durationMs > 0 ? holdFrames(placement.durationMs) : null;
      if (start && !placement.end && length) end = { frame: Math.min(programEnd, start.frame + length), known: start.known };
      if (end && !placement.start && length) start = { frame: Math.max(0, end.frame - length), known: end.known };
    }
    const from = start && rowAt(start.frame); const to = end && rowAt(end.frame - 1);
    if (!start || !end || !from || !to || start.frame >= end.frame || !item.source || !item.pictureKind) {
      unplaced.push({ id: item.id, rowId: null, name, reason: placement.kind === "unplaced" ? placement.reason : "The words it was placed on have changed." });
      return;
    }
    const entry: Entry = { id: item.id, rowId: from.rowId, startFrame: start.frame, endFrame: end.frame, timing: start.known && end.known ? "measured" : "estimated" };
    addPicture(entry, "supporting", { kind: "visual", payloadId: item.id, displayName: name, pictureKind: item.pictureKind, source: item.source, sourceUsage: null, audioPolicy: "mute" },
      { inFrame: 0, outFrame: null, rate: null });
    if (to !== from) pictures.at(-1)!.endRowId = to.rowId;
  }

  const shots = flattenShots(pictures, planned.map(({ row }) => row), frameRate);
  for (const picture of pictures) {
    const payload = articlePayloads.get(picture.id);
    if (!payload) continue;
    const owner = byRow.get(picture.rowId);
    const visible = shots.filter(shot => shot.pictureId === picture.id);
    const article = planPreviewArticleShot({
      payload, row: owner?.block.type === "narration" ? owner.block : undefined,
      words: owner?.row.words ?? [], picture: { startFrame: picture.startFrame, endFrame: picture.endFrame },
      rowRange: owner?.row ?? picture, frameRate,
      interrupted: visible.length !== 1 || visible[0]?.startFrame !== picture.startFrame || visible[0]?.endFrame !== picture.endFrame,
    });
    if (typeof article === "string") {
      picture.articleNotice = article;
      owner?.row.notices.push(article);
    } else picture.article = article;
  }
  // Adjacent occurrences can share source pixels but not the article clock or raster request.
  for (const [index, shot] of shots.entries()) {
    if (articlePayloads.has(shot.pictureId ?? "") || articlePayloads.has(shots[index - 1]?.pictureId ?? "")) shot.continuesPrevious = false;
  }
  for (const shot of shots) {
    const text = shot.pictureId ? credits.get(shot.pictureId) : undefined;
    if (text) graphics.push({ id: `credit:${shot.pictureId}:${shot.pictureOffsetFrames}`, rowId: shot.rowId, startFrame: shot.startFrame, endFrame: shot.endFrame,
      timing: pictures.find((picture) => picture.id === shot.pictureId)!.timing, kind: "photo_credit", name: "Photo credit", status: "available", card: null, text, pictureId: shot.pictureId! });
  }
  if (input.countdownAssetFrames) for (const wall of pictures) {
    if (wall.kind !== "wall_of_text" || wall.id !== (byRow.get(wall.rowId)!.block as VisualOnlyBlockV2).payload.payloadId) continue;
    // The countdown covers only the unbroken last stretch of the clip the viewer is watching.
    const last = shots.findLast((shot) => shot.endFrame === wall.startFrame);
    const clip = last && pictures.find((picture) => picture.id === last.pictureId);
    if (!last || clip?.kind !== "clip" || clip.endFrame !== wall.startFrame ||
        (clip.status !== "available" && clip.status !== "unchecked")) continue;
    const placement = countdownPlacementV2({ startFrame: last.startFrame, endFrame: last.endFrame }, wall.startFrame, input.countdownAssetFrames);
    if (placement) graphics.push({ id: `countdown:${wall.id}`, rowId: clip.rowId, ...placement.recordRange, timing: clip.timing, kind: "countdown",
      name: "Countdown", status: "available", card: null, assetRange: placement.sourceRange, pictureId: clip.id });
  }

  // An empty row takes no time, and the music rules accept only rows that do.
  const bounds: MusicRowBounds[] = planned.filter(({ row }) => row.endFrame > row.startFrame).map(({ row }) => ({ id: row.rowId, startFrame: row.startFrame, endFrame: row.endFrame,
    ...(sectionOf.has(row.rowId) ? { sectionId: sectionOf.get(row.rowId)! } : {}) }));
  for (const span of document.rowAudioSpans ?? []) planRowAudio(span);
  function planRowAudio(span: RowAudioSpanIntentV2): void {
    const kind = span.role ?? "music";
    const label = { music: "Music", ambience: "Ambience", effects: "Sound effect", dialogue: "Speech" }[kind];
    const binding = input.musicBindings?.find((item) => item.spanId === span.id && sameAuthoringJsonV2(item.source, span.source));
    const name = binding ? `${label}: ${binding.displayFilename}` : label;
    const first = planned.findIndex(({ row }) => row.rowId === span.startRowId);
    const last = planned.findIndex(({ row }) => row.rowId === span.endRowId);
    const covered = first < 0 || last < first ? [] : planned.slice(first, last + 1).filter(({ row }) => row.endFrame > row.startFrame).map(({ row }) => row);
    if (!covered.length) {
      unplaced.push({ id: span.id, rowId: first < 0 ? null : span.startRowId, name, reason: "The rows it plays across are empty, missing or out of order." });
      return;
    }
    const from = covered[0]!; const to = covered.at(-1)!;
    let range: FrameRangeV2 = { startFrame: from.startFrame, endFrame: to.endFrame };
    let sourceRange: FrameRangeV2 | null = null;
    let problem: string | null = null;
    let known = covered.every((row) => row.timing === "measured") && planned.slice(0, first).every(({ row }) => row.timing === "measured");
    const pin = (point: NonNullable<RowAudioSpanIntentV2["timing"]>["timelineIn"]): number | undefined => {
      if (!point) return undefined;
      if (point.kind === "frame") return point.frame;
      if (point.kind === "row_edge") {
        const row = byRow.get(point.blockId)?.row;
        if (row) return point.edge === "start" ? row.startFrame : row.endFrame;
      } else {
        const found = scriptPoint({ kind: point.anchor.affinity === "before" ? "word" : "audible_word_end", anchor: point.anchor } as Point);
        if (found) { known &&= found.known; return byRow.get(point.anchor.blockId)!.pins.get(point.anchor.tokenId)![point.anchor.affinity]; }
      }
      throw new RangeError("The words this cue is tied to have changed.");
    };
    try {
      const { timing } = span;
      const available = binding?.status === "ready" ? availableMusicFrames(binding.durationSamples, binding.sampleRate, frameRate) : null;
      // With the file's length unknown, place the cue as if the file were long enough and report no source range.
      const length = available ?? Number.MAX_SAFE_INTEGER;
      const matched = pictures.find((picture) => {
        const block = byRow.get(picture.rowId)?.block;
        return block?.type === "visual_only" && wordlessPlacementsV2(block).some((item) => item.payload.payloadId === picture.payloadId && item.visualOnlyTiming.matchAudioDuration?.cueId === span.id);
      });
      let geometry: { recordRange: FrameRangeV2; sourceRange: FrameRangeV2 } | null = null;
      if (!timing) {
        if (binding?.status === "ready") geometry = planMusicSpanFrames(bounds, from.rowId, to.rowId, binding.durationSamples, binding.sampleRate, frameRate);
        else if (sectionOf.get(from.rowId) !== sectionOf.get(to.rowId)) throw new RangeError("The cue crosses a section boundary.");
      } else if (matched) geometry = planAnchoredMusicFrames(timing.sourceInFrame, timing.sourceOutFrame, matched.startFrame, undefined, length, programEnd);
      else {
        const start = pin(timing.timelineIn); const end = pin(timing.timelineOut);
        if (kind !== "music" && covered.some((row) => sectionOf.get(row.rowId) !== sectionOf.get(from.rowId))) throw new RangeError("The cue crosses a section boundary.");
        const all = timing.sourceInFrame !== undefined && start !== undefined && end !== undefined;
        const after = kind === "music" ? undefined : bounds.slice(bounds.findIndex((row) => row.id === to.rowId) + 1).find((row) => row.sectionId !== sectionOf.get(from.rowId));
        const programStart = kind === "music" ? 0 : bounds.find((row) => row.sectionId === sectionOf.get(from.rowId))!.startFrame;
        if (kind === "dialogue" && all && timing.sourceOutFrame !== undefined) geometry = planSpeechSpanFrames(timing.sourceInFrame!, timing.sourceOutFrame, start, end, length);
        else if (kind === "ambience" && all && span.settings.exactEnd === true) geometry = planAmbienceFrames(timing.sourceInFrame!, start, end, length, programEnd, true);
        else {
          const fitted = planRowAudioFrames(timing.sourceInFrame, timing.sourceOutFrame, start, end, length, programStart, after?.startFrame ?? programEnd, ROW_AUDIO_LEGACY_FADE_FRAMES[kind]);
          if (kind === "effects" && after && timing.timelineOut === undefined && fitted.cutOffFrames > 0) throw new RangeError("The sound effect would cross a section boundary.");
          geometry = fitted;
        }
      }
      if (geometry) {
        range = geometry.recordRange;
        if (available !== null) sourceRange = geometry.sourceRange;
      } else if (available !== null) problem = "the file is too short to play";
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
      known = false;
    }
    const gain = rowAudioLevelGainDbV2(span, undefined, input.rowAudioLowAttenuationDb);
    const status: PreviewStatusV2 = binding?.status === "missing" || problem ? "missing" : media.get(span.source.mediaReferenceId) ?? (binding ? "available" : "unchecked");
    sounds.push({ id: span.id, rowId: rowAt(range.startFrame)?.rowId ?? from.rowId, ...range, timing: known ? "measured" : "estimated", kind, name, status,
      card: problem ? `${name}: ${problem}` : binding?.status === "missing" ? `File missing: ${name}` : status === "offline" ? `Media offline: ${name}` : null,
      source: span.source, endRowId: rowAt(range.endFrame - 1)?.rowId ?? to.rowId, sourceRange, gainDb: gain.ok ? gain.offsetDb : null });
  }

  const youtubeNarration: NonNullable<PreviewPlanV2["youtubeNarration"]> = [];
  for (const { block, row } of planned) {
    if (block.type !== "narration") continue;
    for (const slot of block.primaryVisualSequence?.slots ?? []) {
      if (slot.kind !== "content" || slot.payload.kind !== "visual") continue;
      const state = slot.payload.youtubePresentation;
      if (!state || youtubePresentationModeV2(state, true) !== "narration") continue;
      const picture = pictures.find(item => item.id === slot.id && item.rowId === block.id);
      const coverage = youtubeNarrationCoverageV2(document, block.id, slot.id, slot.payload.payloadId);
      const plan: YouTubeNarrationPlan = picture ? planYouTubeNarrationTiming({
        state, row: block, coverage, words: row.words, picture: { startFrame: picture.startFrame, endFrame: picture.endFrame },
        visible: youtubeVisibleRanges(picture, pictures.filter(item => picture.layer === "main" && item.rowId === block.id && item.layer === "cutaway")),
        frameRate, timing: row.wordTiming === "measured" ? picture.timing : "estimated",
      }) : { status: "review", issues: [{ id: "presentation", edge: "picture", reason: "outside" }] };
      youtubeNarration.push({ payloadId: slot.payload.payloadId, pictureId: slot.id, plan });
    }
  }
  const order = (a: Entry, b: Entry): number => a.startFrame - b.startFrame;
  return { schemaVersion: "preview-plan/v2", documentId: document.id, frameRate, durationFrames: programEnd, pace, rows: planned.map(({ row }) => row),
    pictures, shots, graphics: graphics.sort(order), sounds: sounds.sort(order), unplaced,
    ...(youtubeNarration.length ? { youtubeNarration } : {}) };
}

function flattenShots(pictures: readonly PreviewPictureV2[], rows: readonly PreviewRowV2[], frameRate: RationalRate): PreviewShotV2[] {
  const edges = [...new Set([...rows, ...pictures].flatMap((item) => [item.startFrame, item.endFrame]))].sort((a, b) => a - b);
  // Pictures joined in start order; only those still running are compared at each edge.
  const waiting = pictures.map((picture, order) => ({ picture, order })).filter(({ picture }) => picture.endFrame > picture.startFrame).sort((a, b) => a.picture.startFrame - b.picture.startFrame);
  let running: typeof waiting = [];
  let next = 0; let rowIndex = 0;
  const shots: PreviewShotV2[] = [];
  const end = rows.at(-1)?.endFrame ?? 0;
  for (const [index, startFrame] of edges.entries()) {
    const endFrame = Math.min(edges[index + 1] ?? end, end);
    if (startFrame >= endFrame) continue;
    while (rows[rowIndex]!.endFrame <= startFrame) rowIndex += 1;
    running = running.filter(({ picture }) => picture.endFrame > startFrame);
    while (waiting[next] && waiting[next]!.picture.startFrame <= startFrame) running.push(waiting[next++]!);
    const top = running.reduce<(typeof waiting)[number] | null>((best, item) => !best ||
      (PREVIEW_LAYERS[item.picture.layer] - PREVIEW_LAYERS[best.picture.layer] || item.order - best.order) > 0 ? item : best, null)?.picture ?? null;
    const rowId = rows[rowIndex]!.rowId;
    const previous = shots.at(-1);
    if (previous && previous.pictureId === (top?.id ?? null) && previous.endFrame === startFrame && (top || previous.rowId === rowId)) { previous.endFrame = endFrame; continue; }
    const before = previous?.pictureId ? pictures.find((picture) => picture.id === previous.pictureId) : undefined;
    shots.push({ pictureId: top?.id ?? null, rowId, startFrame, endFrame, pictureOffsetFrames: top ? startFrame - top.startFrame : 0,
      continuesPrevious: !!top && !!before && carriesOn(before, top, startFrame, frameRate) });
  }
  return shots;
}

function carriesOn(before: PreviewPictureV2, after: PreviewPictureV2, cut: number, frameRate: RationalRate): boolean {
  if (before.endFrame !== cut || after.startFrame !== cut || before.kind !== after.kind || before.framingPolicy !== after.framingPolicy) return false;
  if (after.kind === "on_camera") return sameAuthoringJsonV2(before.onCamera, after.onCamera) && !after.onCamera!.takeId;
  if (!after.source || !sameAuthoringJsonV2(before.source, after.source) || after.status === "missing") return false;
  if (after.kind !== "clip") return true;
  if (!before.clip?.frameRate || !after.clip) return false;
  const played = sourceFramesForDurationV2(seconds(before.endFrame - before.startFrame, frameRate), before.clip.frameRate);
  // A complete clip's row is rounded up to a whole frame, so also accept a clip that played out exactly where the next begins.
  return before.clip.sourceInFrame + played === after.clip.sourceInFrame ||
    before.clip.sourceOutFrame === after.clip.sourceInFrame && before.clip.sourceInFrame + played >= after.clip.sourceInFrame;
}

/** The plan as plain text for a person to read. */
export function formatPreviewPlanV2(plan: PreviewPlanV2): string {
  const clock = (frame: number): string => {
    const tenths = Math.round(frame * plan.frameRate.denominator * 10 / plan.frameRate.numerator);
    return `${Math.floor(tenths / 600)}:${(tenths % 600 / 10).toFixed(1).padStart(4, "0")}`;
  };
  const line = (item: FrameRangeV2 & { timing: PreviewTimingV2 }, text: string): string =>
    `    ${clock(item.startFrame)}-${clock(item.endFrame)}${item.timing === "estimated" ? "~" : " "} ${text}`;
  const state = (item: { status: PreviewStatusV2; card: string | null; name: string }): string => item.card ? `[${item.card}]` : item.name + (item.status === "unchecked" ? " (file not checked)" : "");
  const output = [`Preview plan: ${clock(plan.durationFrames)} at ${plan.pace.wordsPerMinute} words a minute${plan.pace.source === "default" ? " (default pace)" : ""}. "~" marks an estimated time.`];
  let section: string | null = null;
  plan.rows.forEach((row, index) => {
    if (row.section !== section) { section = row.section; output.push("", `== ${section} ==`); }
    output.push("", `Row ${index + 1}  ${clock(row.startFrame)}-${clock(row.endFrame)}  ${row.kind}, ${row.timing}${row.kind === "narration" ? `, narration ${row.narration}, voice ${row.voice}` : ""}`);
    if (row.words.length) output.push(`    "${row.words.map((word) => word.text).join(" ")}"`);
    for (const notice of row.notices) output.push(`    ! ${notice}`);
    const own = <T extends { rowId: string | null }>(items: readonly T[]): T[] => items.filter((item) => item.rowId === row.rowId);
    for (const item of own(plan.pictures)) output.push(line(item, `see  ${item.layer === "main" ? "" : `${item.layer}: `}${state(item)}${item.endRowId ? " (runs into a later row)" : ""}${item.runsOutAtFrame === undefined ? "" : ` (clip runs out at ${clock(item.runsOutAtFrame)})`}`));
    for (const item of own(plan.graphics)) output.push(line(item, `text ${state(item)}${item.kind === "lower_third" && !item.card ? `: ${item.lines.join(" / ")}` : item.kind === "quote_box" ? `: ${excerpt(item.quote)}` : item.kind === "photo_credit" ? `: ${item.text}` : ""}`));
    for (const item of own(plan.sounds)) output.push(line(item, `hear ${state(item)}`));
    for (const item of own(plan.unplaced)) output.push(`    not placed: ${item.name}. ${item.reason}`);
  });
  const loose = plan.unplaced.filter((item) => item.rowId === null);
  if (loose.length) output.push("", ...loose.map((item) => `Not placed: ${item.name}. ${item.reason}`));
  return output.join("\n");
}
