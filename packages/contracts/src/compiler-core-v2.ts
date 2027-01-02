import { EDGE_WIPE_MENU_ID, SWISH_MENU_ID, swishSettingsProblemV2, transitionMenuAvailabilityV2, transitionMenuDescriptorV2, transitionMenuIdForEffectV2, transitionMenuRequestAvailabilityV2, type TransitionBuildTargetV2 } from "./transition-menu-v2.js";
import type { TransitionChoiceV2 } from "./authoring-v2-rows.js";
import { countdownPlacementV2, type CountdownPlacement } from "./wall-countdown-v2.js";
import { defaultWordlessHoldV2 } from "./authoring-v2-wordless.js";
import { createHash } from "node:crypto";

import { Ajv2020, type ErrorObject } from "ajv/dist/2020.js";
import * as formatsModule from "ajv-formats";

import buildReportSchema from "../../../contracts/build-report-v2.schema.json" with { type: "json" };
import compilerDependenciesSchema from "../../../contracts/compiler-dependencies-v2.schema.json" with { type: "json" };
import timelineManifestSchema from "../../../contracts/timeline-manifest-v2.schema.json" with { type: "json" };
import scriptDocumentSchema from "../../../contracts/script-document-v2.schema.json" with { type: "json" };
import type {
  AuthoringDefaultsV2,
  BoundaryEvidenceV2,
  BuildDiagnosticV2,
  BuildReportV2,
  ContentSlot,
  CompilerDependenciesV2,
  EntityReferenceV2,
  FrameRangeV2,
  FrozenProductionNoteV2,
  MusicCueTimingV2,
  NarratedVisualPayloadV2,
  NarrationBlockV2,
  NarrationTokenTimingMapV2,
  NarrationBoundaryEvidenceV1,
  OccurrenceMediaResolutionV2,
  PreparationTimeMappingV1,
  RequestedPreparationRangeV1,
  PresenterStillReference,
  PointPlacement,
  RationalRate,
  RationalTime,
  ReturnSlot,
  ScriptDocumentV2,
  SectionBlock,
  QuoteBoxV2,
  StandaloneVisualPayloadV2,
  TimelineEventV2,
  TimelineManifestV2,
  TransitionPlanV2,
  VisualOnlyBlockV2,
  VisualOnlyAdditionalV2,
  VisualSequenceResolutionV2,
  YouTubePageInputV1,
} from "./generated/contracts-v2.js";
import { quotePassageEvidence } from "./research-quote-spotlight.js";
import { pageSpotlight, fadeFrames } from "./page-spotlight.js";
import { planArticleShot, type ArticleShotPlan } from "./article-presentation-timing.js";
import { ordinaryPdfComposite, savedPageEnlargement, savedPageSoftMessage } from "./ordinary-pdf-composite.js";
import { youTubePageComposite, youTubeStillFraming } from "./youtube-page-composite.js";
import { youtubeNarrationCoverageV2 } from "./authoring-v2-youtube-presentation.js";
import { planYouTubeNarrationTiming, youtubeVisibleRanges, type YouTubeNarrationPlan, type YouTubeNarrationWordTiming } from "./youtube-narration-timing.js";
import genericTorso from "./assets/generic-torso-v1.json" with { type: "json" };
import { canonicalJson, sha256CanonicalJson } from "./compiler-core.js";
import { placementAnchorKeyV2, resolveTimedPlacementV2 } from "./authoring-v2-placement.js";
import { projectPrimarySequenceV2 } from "./authoring-v2-projection.js";
import type { AuthoringDiagnosticV2, WordBoundaryAnchorV2 } from "./authoring-v2.js";
import { boundaryEvidenceOutputFieldsV2, boundaryEvidenceProblemV2 } from "./narration-boundary-evidence-v2.js";
import { graphicProvenanceJsonProblem, graphicProvenanceSchemaCode, validateGraphicContentsV2 } from "./graphic-provenance-compiler.js";
import { isWordAnchorCurrentV2, validateScriptDocumentV2 } from "./authoring-v2-validation.js";
import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import { selectedPageIdentity } from "./authoring-v2-page.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import { isPlainResearchClipV2, plainResearchClipBuildRefusalV2 } from "./research-plain-clip.js";
import { checkedCrossDissolveEditV2, decideTransitionBoundary, defaultCrossDissolveV2, requestedTransitionFrames, sourceHandleRecordFramesV2, type V2BoundaryGeometry, type V2ExplicitTransitionSettings } from "./transition-boundary-v2.js";
import { introOutroItemV2 } from "./authoring-v2-intro-outro.js";
import { onCameraTransitionSlotV2, transitionRowShapeForEffectV2, rowTransitionConflictsV2, rowTransitionDividerV2 } from "./authoring-v2-row-transitions.js";
import { availableMusicFrames, planAnchoredMusicFrames, planMusicSpanFrames, resolveMusicFadeOutFrames, planRowAudioFrames, resolveRowAudioFadeFrames, fitRowAudioFadeOutFrames, defaultRowAudioFadeFrames, planAmbienceFrames, planSpeechSpanFrames, assignSoundLanes, spareSoundTrack, ROW_AUDIO_LANES } from "./row-audio-music.js";
import { ROW_AUDIO_LEGACY_FADE_FRAMES, rowAudioLevelGainDbV2, rowAudioOverlapProvenanceV2 } from "./row-audio-cue.js";
import { applyRowAudioDucking } from "./row-audio-ducking.js";
import { EV24_SETTING_HASH, EV24_MINIMUM_FRAMES } from "./ev24-identity.ts";
import { EV24_TABLE_SETTING_HASH, EV24_TABLE_MINIMUM_FRAMES } from "./ev24-table.js";
import { editMusicCueV2, type MusicCueEditResultV2 } from "./authoring-v2-music-cues.js";

export interface CompileDiagnosticV2 {
  code: string;
  message: string;
  jsonPath?: string;
  entityId?: string;
}

export type CompileTimelineResultV2 =
  | { ok: false; diagnostics: CompileDiagnosticV2[] }
  | {
      ok: true;
      manifest: TimelineManifestV2;
      report: BuildReportV2;
      manifestJson: string;
      reportJson: string;
    };

export interface WallCountdownPlanEntryV2 extends CountdownPlacement {
  wallRowId: string;
  wallPayloadId: string;
  predecessorEventId: string;
}

export type WallCountdownPlanResultV2 =
  | { ok: false; diagnostics: CompileDiagnosticV2[] }
  | { ok: true; entries: WallCountdownPlanEntryV2[] };

export interface MediaRequirementsInputV2 {
  timing: readonly NarrationTokenTimingMapV2[];
  boundaryEvidence?: readonly NarrationBoundaryEvidenceV1[];
  compilerVersion?: CompilerDependenciesV2["compiler"]["version"];
  missingResolveTransitions?: CompilerDependenciesV2["missingResolveTransitions"];
  quietGapEvidence?: NonNullable<CompilerDependenciesV2["narrationQuietGapEvidence"]>;
  introOutro?: NonNullable<CompilerDependenciesV2["introOutro"]>;
  defaults: AuthoringDefaultsV2;
  sourceDescriptors: readonly OccurrenceMediaResolutionV2[];
  frameRate: RationalRate;
}

type StillBackground = Exclude<NonNullable<AuthoringDefaultsV2["imageBackground"]>, { mode: "black" }>;
type StillFraming = "contain" | "cover" | "native";
type StillPrepIntent = { framingPolicy: "contain"; background: StillBackground }
  | { framingPolicy: "cover" | "native"; background?: never };

export interface MediaRequirementV2 {
  occurrenceKey: string;
  payloadId: string;
  mediaReferenceId: string;
  requirementKey: string | null;
  requestedRange: RequestedPreparationRangeV1;
  sourceRange: FrameRangeV2;
  recordRange: FrameRangeV2;
  requiredSourceRange: FrameRangeV2;
  sourceSufficiency: "sufficient" | "insufficient";
  stillIntent?: StillPrepIntent;
  selectedPage?: NonNullable<OccurrenceMediaResolutionV2["selectedPage"]>;
}

export type MediaRequirementsResultV2 =
  | { ok: false; diagnostics: CompileDiagnosticV2[] }
  | { ok: true; requirements: MediaRequirementV2[]; durationFrames: number };

const ajv = new Ajv2020({ allErrors: true, strict: true });
formatsModule.default.default(ajv);
ajv.addSchema(scriptDocumentSchema);
ajv.addSchema(compilerDependenciesSchema);
ajv.addSchema(timelineManifestSchema);
ajv.addSchema(buildReportSchema);
const validateDependencies = ajv.compile<CompilerDependenciesV2>(compilerDependenciesSchema);
const validateManifest = ajv.getSchema<TimelineManifestV2>(timelineManifestSchema.$id)!;
const validateReport = ajv.getSchema<BuildReportV2>(buildReportSchema.$id)!;

interface Fraction { n: bigint; d: bigint }
type ImageMotionV1 = NonNullable<AuthoringDefaultsV2["imageMotionDefault"]>;
/** The slow zoom a picture gets when neither it nor the project chooses one. */
export const omittedImageFramingMotion = {
  mode: "native_dynamic_zoom",
  start: { focusX: 0.5, focusY: 0.5, scale: 1.05 },
  end: { focusX: 0.5, focusY: 0.5, scale: 1.2 },
  easing: "linear",
} satisfies Extract<ImageMotionV1, { mode: "native_dynamic_zoom" }>;
type CutawaySlot = ContentSlot & { relation: Extract<ContentSlot["relation"], { kind: "cutaway" }> };
interface TimedRow {
  kind: "narration";
  block: NarrationBlockV2;
  map: NarrationTokenTimingMapV2 | NarrationBoundaryEvidenceV1;
  startFrame: number;
  durationFrames: number;
  tokenFrames: Map<string, number>;
  tokenTimes: Map<string, { start: Fraction | null; end: Fraction | null; evidenced: boolean }>;
}
interface VisualOnlyTimedRow {
  kind: "visual_only";
  block: VisualOnlyBlockV2;
  /** Absent for the original first visual, preserving legacy event identities. */
  visual?: VisualOnlyAdditionalV2;
  startFrame: number;
  durationFrames: number;
}
type ProgramRow = TimedRow | VisualOnlyTimedRow;

const compareText = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;
const shaText = (text: string): string => `sha256:${createHash("sha256").update(text, "utf8").digest("hex")}`;
const gcd = (a: bigint, b: bigint): bigint => {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y) [x, y] = [y, x % y];
  return x || 1n;
};
const frac = (n: bigint, d: bigint): Fraction => {
  if (d === 0n) throw new RangeError("zero rational denominator");
  const sign = d < 0n ? -1n : 1n;
  const g = gcd(n, d);
  return { n: n / g * sign, d: d / g * sign };
};
const add = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a: Fraction, b: Fraction): Fraction => frac(a.n * b.d - b.n * a.d, a.d * b.d);
const compare = (a: Fraction, b: Fraction): number => {
  const v = a.n * b.d - b.n * a.d;
  return v < 0n ? -1 : v > 0n ? 1 : 0;
};
const fromWire = (value: RationalTime): Fraction | null => {
  if (!Number.isSafeInteger(value.numerator) || !Number.isSafeInteger(value.denominator) || value.denominator <= 0) return null;
  const n = BigInt(value.numerator); const d = BigInt(value.denominator);
  if (gcd(n, d) !== 1n) return null;
  return frac(n, d);
};
const wire = (value: Fraction): RationalTime | null => {
  const f = frac(value.n, value.d); const n = Number(f.n); const d = Number(f.d);
  return Number.isSafeInteger(n) && Number.isSafeInteger(d) ? { numerator: n, denominator: d } : null;
};
const wireOrThrow = (value: Fraction, label: string): RationalTime => {
  const result = wire(value);
  if (!result) throw new RangeError(`${label} exceeds exact rational wire bounds`);
  return result;
};
const ceil = (n: bigint, d: bigint): bigint => {
  if (n < 0n || d <= 0n) throw new RangeError("ceil requires a nonnegative numerator and positive denominator");
  return (n + d - 1n) / d;
};
const safe = (n: bigint, label: string): number => {
  if (n < 0n || n > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError(`${label} exceeds safe integer bounds`);
  return Number(n);
};
const rateFraction = (rate: RationalRate): Fraction => {
  if (!Number.isSafeInteger(rate.numerator) || !Number.isSafeInteger(rate.denominator) || rate.numerator <= 0 || rate.denominator <= 0) throw new RangeError("frame rate must be positive safe integers");
  return frac(BigInt(rate.numerator), BigInt(rate.denominator));
};
const framesAt = (time: Fraction, rate: Fraction): number => safe(ceil(time.n * rate.n, time.d * rate.d), "record frame");
const durationFramesForSamples = (samples: number, sampleRate: number, rate: RationalRate): number => {
  if (!Number.isSafeInteger(samples) || samples <= 0 || !Number.isSafeInteger(sampleRate) || sampleRate <= 0) throw new RangeError("narration audio duration and sample rate must be positive safe integers");
  return safe(ceil(BigInt(samples) * BigInt(rate.numerator), BigInt(sampleRate) * BigInt(rate.denominator)), "narration frame duration");
};
const recordDurationInSeconds = (recordFrames: number, rate: RationalRate): Fraction => {
  if (!Number.isSafeInteger(recordFrames) || recordFrames <= 0) throw new RangeError("record interval must contain positive safe-integer frames");
  return frac(BigInt(recordFrames) * BigInt(rate.denominator), BigInt(rate.numerator));
};
const sourceDurationInSeconds = (sourceFrames: number, rate: RationalRate): Fraction => {
  if (!Number.isSafeInteger(sourceFrames) || sourceFrames <= 0) throw new RangeError("source interval must contain positive safe-integer frames");
  return frac(BigInt(sourceFrames) * BigInt(rate.denominator), BigInt(rate.numerator));
};

export function sourceDurationV2(frames: number, rate: RationalRate): RationalTime {
  return wireOrThrow(sourceDurationInSeconds(frames, rate), "source duration");
}

/** Smallest whole-frame source interval covering an exact half-open duration. */
export function sourceFramesForDurationV2(duration: RationalTime, rate: RationalRate): number {
  const time = fromWire(duration);
  if (!time || time.n <= 0n) throw new RangeError("A positive exact duration is required.");
  return framesAt(time, rateFraction(rate));
}
interface TransitionHandles { pre: Fraction; post: Fraction }
const preparationRange = (sourceInFrame: number, duration: Fraction, handles?: TransitionHandles): RequestedPreparationRangeV1 => {
  const durationWire = wire(duration);
  if (!durationWire || durationWire.numerator <= 0) throw new RangeError("preparation duration exceeds exact positive rational wire bounds");
  return { sourceInFrame, duration: durationWire as RequestedPreparationRangeV1["duration"], preHandle: handles ? wireOrThrow(handles.pre, "pre-handle") as RequestedPreparationRangeV1["preHandle"] : { numerator: 0, denominator: 1 }, postHandle: handles ? wireOrThrow(handles.post, "post-handle") as RequestedPreparationRangeV1["postHandle"] : { numerator: 0, denominator: 1 } };
};
const entity = (kind: EntityReferenceV2["kind"], id: string | null, path: string | null): EntityReferenceV2 => ({ kind, id, path });
const schemaDiagnostics = (errors: ErrorObject[] | null | undefined, prefix: string): CompileDiagnosticV2[] => (errors ?? []).map((error) => ({
  code: graphicProvenanceSchemaCode(error) ?? `${prefix}_SCHEMA_INVALID`, message: `${error.instancePath || "/"}: ${error.message ?? "schema validation failed"}`, jsonPath: error.instancePath || "/",
}));
const fail = (...diagnostics: CompileDiagnosticV2[]): Extract<CompileTimelineResultV2, { ok: false }> => ({ ok: false, diagnostics: diagnostics.sort((a, b) => compareText(a.code, b.code) || compareText(a.entityId ?? "", b.entityId ?? "")) });
const compareDiagnostic = (a: BuildDiagnosticV2, b: BuildDiagnosticV2): number => compareText(a.code, b.code) || compareText(a.entity.id ?? "", b.entity.id ?? "") || compareText(a.id, b.id);
const stableId = (label: string): string => {
  const hex = createHash("sha256").update(label, "utf8").digest("hex").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`;
};

function diagnostic(code: BuildDiagnosticV2["code"], message: string, target: EntityReferenceV2, evidence?: BuildDiagnosticV2["evidence"], recovery: BuildDiagnosticV2["recoveryActionKinds"] = ["manual_review"], severity: BuildDiagnosticV2["severity"] = "blocking"): BuildDiagnosticV2 {
  return {
    id: stableId(`${code}:${target.kind}:${target.id ?? ""}:${target.path ?? ""}:${message}`), severity, code, message, entity: target,
    evidence: evidence ?? { kind: "details", message }, recoveryActionKinds: recovery,
  };
}

function speechCutTimingWarning(slotId: string, limitedBySource = false): BuildDiagnosticV2 {
  return diagnostic(
    "WORD_TIMING_REQUIRED", limitedBySource
      ? "The incoming clip has too few source frames for the full early cut. The lead was shortened."
      : "No measured pause supports an early picture cut. The cut stays at the incoming word start.",
    entity("slot", slotId, "boundaryBefore"), { kind: "anchor_issue", anchorId: slotId, reason: "word_timing_required" }, [], "warning",
  );
}

function textHashForRow(block: NarrationBlockV2): string { return shaText(block.text); }

/** A binding cannot be substituted for another span, artifact version, or digest. */
function musicBindingProblem(document: ScriptDocumentV2, deps: CompilerDependenciesV2): CompileDiagnosticV2 | null {
  const spans = new Map((document.rowAudioSpans ?? []).map((span) => [span.id, span]));
  const seen = new Set<string>();
  for (const binding of deps.musicBindings ?? []) {
    const span = spans.get(binding.spanId);
    if (seen.has(binding.spanId) || !span || !sameJson(span.source, binding.source)) return {
      code: "MUSIC_BINDING_MISMATCH", message: `Music binding ${binding.spanId} is duplicated, unreferenced or differs from the frozen span source.`, jsonPath: "/musicBindings", entityId: binding.spanId,
    };
    seen.add(binding.spanId);
  }
  return null;
}

function musicSettingsSupported(settings: Record<string, unknown>): boolean {
  return Object.entries(settings).every(([key, value]) => key === "gainDb" && typeof value === "number" && Number.isFinite(value) && value >= -60 && value <= 0 ||
    (key === "fadeInMs" || key === "fadeOutMs") && typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ||
    key === "level" && value === "low" || key === "trimStartFrames" && value === 0 || key === "endpointMode" && value === "row_end" || key === "loop" && value === false ||
    (key === "fadeInFrames" || key === "fadeOutFrames") && value === 6);
}

function compileMusicSpans(document: ScriptDocumentV2, deps: CompilerDependenciesV2, rows: ProgramRow[], anchorReviews: ReadonlyMap<string, string>): {
  sources: TimelineManifestV2["sources"]; events: TimelineEventV2[]; diagnostics: BuildDiagnosticV2[];
  markers: { event: TimelineEventV2; short: boolean; overlap: boolean }[];
  /** Tracks this build adds for overlapping sounds, beyond the frozen ones. */
  tracks: CompilerDependenciesV2["tracks"][number][];
  /** Sounds left out because every track was busy. */
  unplaced: TimelineEventV2[];
  /** Frames each three-pin sound asks for but cannot deliver. */
  shortfalls: Map<string, { uncoveredStartFrames: number; cutOffFrames: number; cutOffAtStart: boolean }>;
} {
  const shortfalls = new Map<string, { uncoveredStartFrames: number; cutOffFrames: number; cutOffAtStart: boolean }>();
  const markers: { event: TimelineEventV2; short: boolean; overlap: boolean }[] = [];
  const sources: TimelineManifestV2["sources"] = [];
  const events: TimelineEventV2[] = [];
  const diagnostics: BuildDiagnosticV2[] = [];
  const bindings = new Map((deps.musicBindings ?? []).map((binding) => [binding.spanId, binding]));
  const matchedVisuals = new Map<string, VisualOnlyTimedRow>();
  for (const row of rows) {
    if (row.kind !== "visual_only") continue;
    const match = (row.visual?.visualOnlyTiming ?? row.block.visualOnlyTiming).matchAudioDuration;
    if (match) matchedVisuals.set(match.cueId, row);
  }
  let section: string | undefined;
  const sections = new Map<string, string | undefined>();
  for (const block of document.activeDraft.blocks) {
    if (block.type === "section") section = block.id;
    else sections.set(block.id, section);
  }
  const bounds: Array<{ id: string; startFrame: number; endFrame: number; sectionId?: string }> = [];
  for (const row of rows) {
    const endFrame = row.startFrame + row.durationFrames;
    const previous = bounds.at(-1);
    if (previous?.id === row.block.id) {
      previous.endFrame = endFrame;
      continue;
    }
    bounds.push({
      id: row.block.id, startFrame: row.startFrame, endFrame,
      ...(sections.get(row.block.id) ? { sectionId: sections.get(row.block.id)! } : {}),
    });
  }
  const timelineLength = bounds.at(-1)?.endFrame ?? 0;
  const fixedFrame = (point: MusicCueTimingV2["timelineIn"], label: string): number | undefined => {
    if (!point) return undefined;
    if (point.kind === "frame") return point.frame;
    if (point.kind === "row_edge") {
      const row = point.edge === "start"
        ? bounds.find((candidate) => candidate.id === point.blockId)
        : bounds.findLast((candidate) => candidate.id === point.blockId);
      if (row) return point.edge === "start" ? row.startFrame : row.endFrame;
    } else {
      const resolved = point.anchor.affinity === "before"
        ? supportingPointFrame({ kind: "word", anchor: point.anchor }, document, rows, [], deps.timeline.frameRate)
        : supportingPointFrame({ kind: "audible_word_end", anchor: point.anchor }, document, rows, [], deps.timeline.frameRate);
      if (resolved) return resolved.frame;
    }
    throw new RangeError(`The audio ${label} pin could not be resolved. Refresh word timing or choose a current timing point.`);
  };
  const treatment = deps.rowAudioTreatment;
  for (const span of document.rowAudioSpans ?? []) {
    const target = entity("block", span.id, `rowAudioSpans/${span.id}`);
    const blockPlacement = (message: string): void => {
      diagnostics.push(diagnostic("MUSIC_SPAN_INVALID", message, target, { kind: "details", message }, ["manual_review"]));
    };
    const warn = (code: "MUSIC_FILE_MISSING" | "MUSIC_SOURCE_SHORTER" | "MUSIC_SPAN_INVALID" | "MUSIC_SETTINGS_UNSUPPORTED" | "SPEECH_OVER_NARRATION", message: string, frame = bounds.find((row) => row.id === span.startRowId)?.startFrame): void => {
      diagnostics.push(diagnostic(code, message, target, { kind: "details", message }, ["none"], "warning"));
      const trackId = deps.roles.markerTrackId;
      if (frame === undefined || frame < 0 || frame >= (bounds.at(-1)?.endFrame ?? 0) || !deps.tracks.some((track) => track.id === trackId)) return;
      markers.push({ short: code === "MUSIC_SOURCE_SHORTER", overlap: code === "SPEECH_OVER_NARRATION", event: { eventId: stableId(`music-warning:${document.id}:${span.id}:${code}`), kind: "script_marker", trackId, trackRole: "marker",
        recordRange: { startFrame: frame, endFrame: frame + 1 },
        provenance: { documentId: document.id, blockId: span.startRowId, sequenceId: null, slotId: null, payloadId: null, overlayEventId: null, sourceId: null,
          originalSourceHash: null, deliveredSourceHash: null, timingMapHash: null, compilerVersion: deps.compiler.version },
        sourceRange: null, sourceTimeMapping: null, preparationBindingHash: null, audio: null,
        marker: { supportingItemId: span.id, text: message } } });
    };
    const anchorReview = anchorReviews.get(span.id);
    if (anchorReview !== undefined) {
      blockPlacement(anchorReview);
      continue;
    }
    const role = span.role ?? "music";
    const point = role === "effects";
    const ambience = role === "ambience";
    const speech = role === "dialogue";
    const settings = span.settings;
    const timing = span.timing;
    const legacySpeech = speech && timing && Object.keys(timing).length === 4;
    const legacyAmbience = ambience && timing?.sourceInFrame !== undefined &&
      timing.timelineIn !== undefined && timing.timelineOut !== undefined;
    const legacyEffect = point && timing?.sourceInFrame !== undefined &&
      timing.sourceOutFrame !== undefined && timing.timelineIn !== undefined;
    const wordPin = (pin: MusicCueTimingV2["timelineIn"], rowId: string, affinity: "before" | "after") =>
      pin === undefined || (pin.kind === "word" && pin.anchor.affinity === affinity && pin.anchor.blockId === rowId);
    if (role !== "music" && (!timing || matchedVisuals.has(span.id) ||
      !wordPin(timing.timelineIn, span.startRowId, "before") || !wordPin(timing.timelineOut, span.endRowId, "after") ||
      (point && (timing.timelineIn === undefined || timing.timelineOut === undefined) && span.startRowId !== span.endRowId))) {
      blockPlacement("Choose current spoken-word pins for the audio cue.");
      continue;
    }
    const provenance = rowAudioOverlapProvenanceV2(span);
    // The frozen treatment warns about an overlap instead of asking for an
    // acknowledgment. Contradictory saved overlap fields still need repair.
    if (speech && (provenance.kind === "conflict" || (!treatment && (provenance.kind === "none" ||
        (legacySpeech && provenance.kind !== "writer_acknowledged"))))) {
      blockPlacement("Speech requires affirmative narration overlap acknowledgement or an explicit logged-clip overlap policy.");
      continue;
    }
    const sharedSettings = ["gainDb", "level", "fadeInMs", "fadeOutMs"];
    const roleSettings = speech ? ["narrationOverlapAcknowledged", "overlapPolicy"] : ambience ? ["exactEnd"] : [];
    if (role !== "music" && (Object.keys(settings).some((key) => !sharedSettings.includes(key) && !roleSettings.includes(key)) ||
        (settings.exactEnd !== undefined && settings.exactEnd !== true))) {
      blockPlacement("The audio cue requests an unsupported treatment.");
      continue;
    }
    const conflictingFade = (["In", "Out"] as const).find((edge) =>
      settings[`fade${edge}Ms`] !== undefined && Object.hasOwn(settings, `fade${edge}Frames`));
    if (conflictingFade) {
      const edge = conflictingFade.toLowerCase();
      blockPlacement(`The audio cue has both an explicit fade-${edge} duration and a legacy fade-${edge}. Set the fade again to replace the legacy value.`);
      continue;
    }
    if (role === "music" && !musicSettingsSupported(settings)) {
      warn("MUSIC_SETTINGS_UNSUPPORTED", `Music span ${span.id} requests an unsupported gain, trim, endpoint, loop or fade; the cue was omitted for review.`);
      continue;
    }
    const gain = rowAudioLevelGainDbV2(span, undefined, deps.rowAudioLowAttenuationDb);
    if (!gain.ok || gain.offsetDb === null) {
      blockPlacement(gain.ok ? "Audio cues must be Full or Low." : gain.message);
      continue;
    }
    const binding = bindings.get(span.id);
    if (!binding || binding.status === "missing") {
      if (point || speech || ambience) { blockPlacement(`The ${speech ? "Speech" : ambience ? "Ambience" : "Effects"} source is missing. Prepare the exact pinned WAV again.`); continue; }
      warn("MUSIC_FILE_MISSING", `Music file ${binding?.displayFilename ?? span.source.artifactId} for span ${span.id} is missing; the cue was omitted.`);
      continue;
    }
    let geometry;
    let shortfall: ReturnType<typeof planRowAudioFrames> | undefined;
    const matchedVisual = matchedVisuals.get(span.id);
    try {
      const available = availableMusicFrames(binding.durationSamples, binding.sampleRate, deps.timeline.frameRate);
      if (!timing) {
        geometry = planMusicSpanFrames(bounds, span.startRowId, span.endRowId, binding.durationSamples, binding.sampleRate, deps.timeline.frameRate);
      } else if (matchedVisual) {
        geometry = planAnchoredMusicFrames(timing.sourceInFrame, timing.sourceOutFrame,
          matchedVisual.startFrame, undefined, available, timelineLength);
      } else {
        let programStart = 0;
        let programEnd = timelineLength;
        if (role !== "music") {
          const from = bounds.findIndex((row) => row.id === span.startRowId);
          const through = bounds.findIndex((row) => row.id === span.endRowId);
          const run = bounds.slice(from, through + 1);
          if (from < 0 || through < from || run.some((row, index) => row.sectionId !== run[0]!.sectionId ||
              (ambience && index > 0 && run[index - 1]!.endFrame !== row.startFrame))) {
            throw new RangeError("Choose ordered measured audio word pins within one section.");
          }
          const section = run[0]!.sectionId;
          programStart = bounds.find((row) => row.sectionId === section)!.startFrame;
          programEnd = bounds.slice(through + 1).find((row) => row.sectionId !== section)?.startFrame ?? timelineLength;
        }
        const start = fixedFrame(timing.timelineIn, "timeline in");
        const end = fixedFrame(timing.timelineOut, "timeline out");
        if (legacySpeech) {
          geometry = planSpeechSpanFrames(timing.sourceInFrame!, timing.sourceOutFrame!, start!, end!, available);
        } else if (legacyAmbience && settings.exactEnd === true) {
          geometry = planAmbienceFrames(timing.sourceInFrame!, start!, end!, available, timelineLength, true);
        } else {
          shortfall = planRowAudioFrames(timing.sourceInFrame, timing.sourceOutFrame,
            start, end, available, programStart, programEnd, ROW_AUDIO_LEGACY_FADE_FRAMES[role]);
          if (legacyEffect && shortfall.cutOffFrames > 0 && programEnd < timelineLength) {
            throw new RangeError("The Effects cue would cross a section boundary. Shorten the source window.");
          }
          geometry = shortfall;
          shortfalls.set(span.id, shortfall);
        }
      }
    } catch (error) {
      if (span.timing) {
        blockPlacement(error instanceof Error ? error.message : String(error));
      } else {
        warn("MUSIC_SPAN_INVALID", `Music span ${span.id} has stale, reversed, inactive or cross-section row endpoints; the cue was omitted.`);
      }
      continue;
    }
    if (!geometry) {
      if (ambience) { blockPlacement("Ambience cannot supply a complete frame after the source trim. Choose a longer source or reduce the trim."); continue; }
      // Only the validated row-span planner can return null here; its endpoints
      // still describe the entire uncovered interval.
      const start = bounds.find((row) => row.id === span.startRowId)!.startFrame;
      const end = bounds.find((row) => row.id === span.endRowId)!.endFrame;
      warn("MUSIC_SOURCE_SHORTER", `Music file ${binding.displayFilename} cannot supply one complete timeline frame; the cue was omitted at timeline frame ${start}; ${end - start} frames are uncovered.`, start);
      continue;
    }
    const cueFrames = geometry.recordRange.endFrame - geometry.recordRange.startFrame;
    let { fadeInFrames, fadeOutFrames } = geometry;
    try {
      if (settings.fadeInMs !== undefined) {
        fadeInFrames = resolveRowAudioFadeFrames(settings.fadeInMs, cueFrames, deps.timeline.frameRate);
      }
      if (settings.fadeOutMs !== undefined) {
        // Earlier Music records saved a fade-out alone and allowed up to the entire cue.
        const resolveFade = role === "music" && settings.fadeInMs === undefined
          ? resolveMusicFadeOutFrames : resolveRowAudioFadeFrames;
        fadeOutFrames = resolveFade(settings.fadeOutMs, cueFrames, deps.timeline.frameRate);
      }
      if (treatment) {
        // Only an unsaved edge takes the default. It never crosses the midpoint
        // or a longer saved fade on the other edge.
        const saved = (edge: "In" | "Out") => settings[`fade${edge}Ms`] !== undefined || Object.hasOwn(settings, `fade${edge}Frames`);
        const half = Math.floor(cueFrames / 2);
        const byDefault = (other: number) => defaultRowAudioFadeFrames(treatment.defaultFadeMs[role], Math.min(half, cueFrames - other), deps.timeline.frameRate);
        const savedIn = saved("In");
        const savedOut = saved("Out");
        if (!savedIn) fadeInFrames = byDefault(savedOut ? fadeOutFrames : 0);
        if (!savedOut) fadeOutFrames = byDefault(savedIn ? fadeInFrames : 0);
      }
      fadeOutFrames = fitRowAudioFadeOutFrames(fadeInFrames, fadeOutFrames, cueFrames);
    } catch (error) {
      blockPlacement(error instanceof Error ? error.message : String(error));
      continue;
    }
    const lane = ROW_AUDIO_LANES[role];
    const trackId = deps.roles[lane.key];
    const track = deps.tracks.find((item) => item.id === trackId);
    if (!trackId || track?.kind !== "audio" || track.index !== lane.index ||
      deps.tracks.some((item) => item.kind === "audio" && item.index === lane.index && item.id !== trackId) ||
      trackId === deps.roles.narrationTrackId || deps.roles.sourceAudioTrackIds.includes(trackId)) {
      throw new RangeError(`ready ${role} requires a dedicated, otherwise unused A${lane.index} audio track`);
    }
    const sourceId = stableId(`music-source:${span.id}:${span.source.artifactId}`);
    const eventId = stableId(`music:${document.id}:${span.id}:${span.source.artifactId}`);
    sources.push({ id: sourceId, musicAudio: binding });
    events.push({ eventId, kind: point || speech || ambience ? "row_audio" : "music", trackId, trackRole: role, recordRange: geometry.recordRange,
      provenance: { documentId: document.id, blockId: matchedVisual?.block.id ?? span.startRowId, sequenceId: null, slotId: null, payloadId: null, overlayEventId: null, sourceId,
        originalSourceHash: span.source.contentHash, deliveredSourceHash: span.source.contentHash, timingMapHash: null, compilerVersion: deps.compiler.version },
      sourceRange: geometry.sourceRange, sourceTimeMapping: null, preparationBindingHash: null, audio: null,
      music: { spanId: span.id, startRowId: span.startRowId, endRowId: span.endRowId, audioHash: span.source.contentHash, gainDb: gain.offsetDb,
        fadeInFrames, fadeOutFrames, requestedEndFrame: geometry.requestedEndFrame } });
    if (speech && treatment) {
      const spoken = rows.find((row) => row.kind === "narration" &&
        row.startFrame < geometry.recordRange.endFrame && row.startFrame + row.durationFrames > geometry.recordRange.startFrame);
      if (spoken) {
        warn("SPEECH_OVER_NARRATION", `Speech ${binding.displayFilename} plays over narration. Both sounds stay on. Move or trim the speech if they compete.`,
          Math.max(spoken.startFrame, geometry.recordRange.startFrame));
      }
    }
    if (shortfall && shortfall.uncoveredStartFrames > 0) {
      warn("MUSIC_SOURCE_SHORTER", `Audio file ${binding.displayFilename} leaves ${shortfall.uncoveredStartFrames} frames uncovered at the start.`,
        geometry.recordRange.startFrame - shortfall.uncoveredStartFrames);
    }
    if (shortfall && shortfall.cutOffFrames > 0) {
      const edge = shortfall.cutOffAtStart ? "start" : "end";
      warn("MUSIC_SOURCE_SHORTER", `Audio file ${binding.displayFilename} is cut off by ${shortfall.cutOffFrames} frames at the ${edge} of the program range.`,
        shortfall.cutOffAtStart ? geometry.recordRange.startFrame : geometry.recordRange.endFrame - 1);
    }
    if (geometry.shorterThanRows) warn("MUSIC_SOURCE_SHORTER", `${speech ? "Speech selection" : ambience ? "Ambience file" : point ? "Effects file" : "Music file"} ${binding.displayFilename} ends early at timeline frame ${geometry.recordRange.endFrame}; ${geometry.requestedEndFrame - geometry.recordRange.endFrame} frames are uncovered.${speech ? " Choose a longer source or shorten the word range if needed." : ambience ? " Choose a longer source or move the end word." : ""}`, geometry.recordRange.endFrame);
  }
  // Pick tracks from the emitted ranges, not the requested row spans: a short
  // source can end before the next cue, and touching ranges never overlap.
  const lanes = Object.values(ROW_AUDIO_LANES).flatMap(({ key, index }) => {
    const spare = spareSoundTrack(index);
    const own = deps.roles[key];
    const track = deps.tracks.find((item) => item.kind === "audio" && item.index === index);
    if (track ? track.id === own && own !== deps.roles.narrationTrackId && !deps.roles.sourceAudioTrackIds.includes(own)
      : own === undefined && !deps.tracks.some((item) => item.id === spare.id)) return [{ index, track: track ?? spare, spare: !track }];
    return [];
  });
  const tracks: CompilerDependenciesV2["tracks"][number][] = [];
  const unplaced: TimelineEventV2[] = [];
  const picked = assignSoundLanes(events.map((event) => ({
    home: ROW_AUDIO_LANES[event.trackRole as keyof typeof ROW_AUDIO_LANES].index, ...event.recordRange })), lanes.map(({ index }) => index));
  for (const [index, event] of events.entries()) {
    const lane = lanes.find((item) => item.index === picked[index]);
    if (!lane) {
      unplaced.push(event);
      const { spanId } = event.music!;
      const file = bindings.get(spanId)!.displayFilename;
      const message = `More than ${lanes.length} sounds play at once at timeline frame ${event.recordRange.startFrame}, so ${file} has no free track. Move, trim or remove one of the sounds there.`;
      diagnostics.push(diagnostic("MUSIC_SPAN_INVALID", message, entity("block", spanId, `rowAudioSpans/${spanId}`), { kind: "details", message }, ["manual_review"]));
      continue;
    }
    event.trackId = lane.track.id;
    if (lane.spare && !tracks.includes(lane.track)) tracks.push(lane.track);
  }
  tracks.sort((x, y) => x.index - y.index);
  const left = new Set(unplaced.map((event) => event.provenance.sourceId));
  return { sources: sources.filter(({ id }) => !left.has(id)), events: events.filter((event) => !unplaced.includes(event)), diagnostics, markers, tracks, unplaced, shortfalls };
}

function hasWallOfText(document: ScriptDocumentV2): boolean {
  return document.activeDraft.blocks.some(block => block.type === "visual_only" && block.payload.pictureKind === "wall_of_text");
}

/** The first clip without transcript evidence that a build would show; waiting visuals are not built. */
function plainClipToBuild(block: ScriptDocumentV2["activeDraft"]["blocks"][number]) {
  const clips = block.type === "visual_only" ? [block, ...block.additionalVisuals ?? []].map((visual) => visual.researchClip)
    : block.type === "narration" && block.state === "active" ? [
      block.attachedFootage?.clip.researchClip,
      ...(block.primaryVisualSequence?.slots ?? []).map((slot) =>
        slot.kind === "content" && slot.payload.kind === "visual" ? slot.payload.researchClip : undefined),
      ...block.overlayEvents.map((event) => event.payload.researchClip),
    ] : [];
  return clips.find(isPlainResearchClipV2);
}

/** Never time an unresolved logged clip as a default still or a preview slate. */
function unresolvedResearchMedia(document: ScriptDocumentV2): CompileDiagnosticV2 | null {
  for (const [index, block] of document.activeDraft.blocks.entries()) {
    const plain = plainClipToBuild(block);
    if (plain) return { code: "RESEARCH_MEDIA_UNRESOLVED", message: plainResearchClipBuildRefusalV2(plain),
      jsonPath: `/activeDraft/blocks/${index}`, entityId: block.id };
    if (block.type === "narration" && block.state === "active" && block.attachedFootage) {
      const clip = block.attachedFootage.clip;
      const slots = block.primaryVisualSequence?.slots;
      const slot = slots?.length === 1 ? slots[0] : undefined;
      const payload = slot?.kind === "content" && slot.payload.kind === "visual" ? slot.payload : undefined;
      const selected = clip.visualOnlyTiming.selectedSourceRange;
      if (!payload || payload.pictureKind !== clip.payload.pictureKind ||
        payload.framingPolicy !== clip.payload.framingPolicy ||
        payload.audioPolicy !== (clip.payload.audioPolicy === "quiet" ? "quiet" : "mute") ||
        !sameAuthoringJsonV2(payload.source, clip.payload.source) ||
        !sameAuthoringJsonV2(payload.researchClip, clip.researchClip) ||
        !sameAuthoringJsonV2(payload.frameBinding, clip.frameBinding) ||
        !sameAuthoringJsonV2(payload.selectedSourceRange, selected) ||
        !sameAuthoringJsonV2(payload.sourceUsage, selected ? { sourceInFrame: selected.startFrame } : null)) {
        return {
          code: "ATTACHED_FOOTAGE_VISUAL_STALE",
          message: "This note's active visual differs from its saved attached footage. Review the authored edit; never substitute or silently reattach the source.",
          jsonPath: `/activeDraft/blocks/${index}/primaryVisualSequence`, entityId: block.id,
        };
      }
    }
    const clips = block.type === "visual_only" ? [block, ...block.additionalVisuals ?? []] :
      block.type === "narration" && block.state === "active" && block.attachedFootage ? [block.attachedFootage.clip] : [];
    for (const clip of clips) if (clip.researchClip && (clip.payload.pictureKind !== "clip" || !clip.frameBinding ||
      !clip.visualOnlyTiming.selectedSourceRange)) {
      return {
        code: "RESEARCH_MEDIA_UNRESOLVED",
        message: "This Research-logged clip has no evidenced Timeline media/frame binding and cannot be timed, prepared or built.",
        jsonPath: `/activeDraft/blocks/${index}`, entityId: block.id,
      };
    }
    if (block.type === "narration" && block.state === "active" &&
      block.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" &&
        slot.payload.kind === "visual" && slot.payload.researchClip &&
        (slot.payload.pictureKind !== "clip" || !slot.payload.frameBinding || !slot.payload.selectedSourceRange))) {
      return {
        code: "RESEARCH_MEDIA_UNRESOLVED",
        message: "An active Research visual has no evidenced frame/media binding; build readiness is blocked.",
        jsonPath: `/activeDraft/blocks/${index}/primaryVisualSequence`, entityId: block.id,
      };
    }
  }
  return null;
}

type AuthoredVisualPayloadV2 = NarratedVisualPayloadV2 | StandaloneVisualPayloadV2;
export const EV24_QUOTE_BOX_TEMPLATE_REVISION = "sha256:b089282e6ccab68426eb5f0b39168cb11c051e6798cbe08230b41bf640ff3754";

function authoredVisualPayloads(document: ScriptDocumentV2): Map<string, AuthoredVisualPayloadV2> {
  const payloads = new Map<string, AuthoredVisualPayloadV2>();
  for (const block of document.activeDraft.blocks) {
    if (block.type === "visual_only") {
      for (const visual of [block, ...block.additionalVisuals ?? []]) payloads.set(visual.payload.payloadId, visual.payload);
      continue;
    }
    if (block.type !== "narration" || block.state !== "active") continue;
    for (const slot of block.primaryVisualSequence?.slots ?? []) {
      if (slot.kind === "content" && slot.payload.kind === "visual") payloads.set(slot.payload.payloadId, slot.payload);
    }
    for (const overlay of block.overlayEvents) payloads.set(overlay.payload.payloadId, overlay.payload);
  }
  return payloads;
}

/** Derive narration-clock cues from the exact compiled picture and verified word marks. */
function youtubeNarrationShotPlans(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2,
  rows: ProgramRow[], events: TimelineEventV2[]): { payloadId: string; eventId: string; plan: YouTubeNarrationPlan }[] {
  const entries: { payloadId: string; eventId: string; plan: YouTubeNarrationPlan }[] = [];
  for (const [payloadId, payload] of authoredVisualPayloads(document)) {
    const state = payload.youtubePresentation;
    if (!state?.enabled || !(state.narration?.frames.length || state.narration?.groups.length)) continue;
    const matches = events.filter(event => event.kind === "primary_visual" && event.provenance.payloadId === payloadId);
    for (const event of matches) {
      const row = rows.find(candidate => candidate.kind === "narration" && candidate.block.id === event.provenance.blockId);
      const slotId = event.provenance.slotId;
      let plan: YouTubeNarrationPlan = { status: "review", issues: [{ id: "presentation", edge: "picture", reason: "outside" }] };
      if (matches.length === 1 && row?.kind === "narration" && slotId) {
        const trim = narrationTrimV2(row.block, row.map.audio!.audioHash).startFrame ?? 0;
        const rowEnd = row.startFrame + row.durationFrames;
        const absolute = (frame: number) => row.startFrame + frame - trim;
        const tokens = spokenTokensV2(row.block);
        const words: YouTubeNarrationWordTiming[] = tokens.flatMap((word, index) => {
          const start = row.tokenFrames.get(word.id);
          const next = tokens[index + 1];
          const end = next ? row.tokenFrames.get(next.id) : undefined;
          if (start === undefined || (next && end === undefined)) return [];
          return [{ tokenId: word.id, text: word.value, startFrame: absolute(start),
            endFrame: next ? Math.min(rowEnd, absolute(end!)) : rowEnd, timing: "measured" as const }];
        });
        const interruptions = events.filter(child => event.trackRole === "primary_root" && child.trackRole === "child" &&
          child.provenance.sequenceId === event.provenance.sequenceId);
        plan = planYouTubeNarrationTiming({ state, row: row.block,
          coverage: youtubeNarrationCoverageV2(document, row.block.id, slotId, payloadId),
          words, picture: event.recordRange, visible: youtubeVisibleRanges(event.recordRange, interruptions.map(child => child.recordRange)),
          frameRate: dependencies.timeline.frameRate, timing: "measured", requireMeasured: true });
      }
      entries.push({ payloadId, eventId: event.eventId, plan });
    }
  }
  return entries;
}

/**
 * Put each enabled clip inside its frozen page. The event keeps its own source,
 * range and sound; an enabled page never quietly builds as plain Footage.
 */
function attachYouTubePages(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, rows: ProgramRow[], events: TimelineEventV2[], diagnostics: BuildDiagnosticV2[]): void {
  const payloads = authoredVisualPayloads(document);
  const narrationPlans = new Map(youtubeNarrationShotPlans(document, dependencies, rows, events).map(entry => [entry.eventId, entry.plan]));
  const pages = new Map<string, YouTubePageInputV1>();
  for (const page of dependencies.youtubePages ?? []) {
    if (pages.has(page.payloadId) || !payloads.get(page.payloadId)?.youtubePresentation?.enabled) {
      diagnostics.push(diagnostic("YOUTUBE_PAGE_UNAVAILABLE", "A prepared YouTube page does not belong to exactly one clip with its page on.", entity("occurrence", page.payloadId, "youtubePages"), undefined, ["prepare_media"]));
    }
    pages.set(page.payloadId, page);
  }
  for (const event of events) {
    if (event.kind !== "primary_visual" && event.kind !== "overlay_visual") continue;
    const payloadId = event.provenance.payloadId ?? "";
    const state = payloads.get(payloadId)?.youtubePresentation;
    if (!state?.enabled) continue;
    const plan = narrationPlans.get(event.eventId);
    const framing = plan?.status === "ready" ? youTubeStillFraming(plan.input) : null;
    const composite = event.kind === "overlay_visual"
      ? "A YouTube page can't be built on an overlay clip. Make it a main picture or turn the page off."
      : youTubePageComposite(state, pages.get(payloadId), framing);
    if (typeof composite === "string") {
      diagnostics.push(diagnostic("YOUTUBE_PAGE_UNAVAILABLE", composite, entity("occurrence", payloadId, "youtubePresentation"), undefined, ["prepare_media"]));
      continue;
    }
    event.youtubePageComposite = composite;
    if (event.encodedBars) event.encodedBars = { mode: "keep", reason: "explicit_framing" };
    if (composite.player.reviewRequired) {
      diagnostics.push(diagnostic("YOUTUBE_PLAYER_REVIEW_REQUIRED", "Check where the clip sits on its YouTube page. The player position was not confirmed for this page version.", entity("occurrence", payloadId, "youtubePresentation"), undefined, ["manual_review"], "warning"));
    }
  }
}

/** Bind the prepared PDF to one actual visual event without altering its
 * original Page source, timing, other tracks or preparation requirements. */
function attachOrdinaryPdfPages(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, events: TimelineEventV2[], diagnostics: BuildDiagnosticV2[]): void {
  const payloads = authoredVisualPayloads(document);
  const seen = new Set<string>();
  for (const delivery of dependencies.ordinaryPdfDeliveries ?? []) {
    const payload = payloads.get(delivery.payloadId);
    const selected = payload && selectedPageIdentity(payload);
    const matches = events.filter(event => event.provenance.payloadId === delivery.payloadId &&
      (event.kind === "primary_visual" || event.kind === "overlay_visual"));
    const descriptors = dependencies.occurrenceResolutions.filter(item => item.payloadId === delivery.payloadId);
    if (seen.has(delivery.payloadId) || !payload || payload.pictureKind !== "capture" || !selected ||
        matches.length !== 1 || descriptors.length !== 1 || !sameJson(descriptors[0]!.selectedPage, selected))
      throw new Error("Ordinary PDF delivery must identify one exact compiled Page occurrence.");
    seen.add(delivery.payloadId);
    const event = matches[0]!;
    event.ordinaryPdfComposite = ordinaryPdfComposite(delivery, selected, document.projectId, dependencies.timeline,
      event.recordRange.endFrame - event.recordRange.startFrame);
    const enlarged = savedPageEnlargement(delivery);
    if (enlarged !== undefined && enlarged > 1 + 1e-9) diagnostics.push(diagnostic("SAVED_PAGE_SHOT_SOFT",
      savedPageSoftMessage(enlarged), entity("occurrence", delivery.payloadId, "pageFraming"), undefined, ["none"], "warning"));
  }
  // The registered overview of a saved page is far too soft to show in its place.
  if (events.some(({ kind, provenance }) => (kind === "primary_visual" || kind === "overlay_visual") &&
      payloads.get(provenance.payloadId ?? "")?.source.kind === "research_saved_page" && !seen.has(provenance.payloadId ?? "")))
    throw new Error("A saved page needs its prepared pictures before it can be built.");
}

/** Resolve the article's exact compiled occurrence, including root/child
 * interruptions. A plan is not a delivery receipt. */
function articleShotPlans(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2,
  rows: ProgramRow[], events: TimelineEventV2[]): {
    entries: { payloadId: string; eventId: string; mediaReferenceId: string; plan: ArticleShotPlan }[];
    diagnostics: BuildDiagnosticV2[];
  } {
  const entries: { payloadId: string; eventId: string; mediaReferenceId: string; plan: ArticleShotPlan }[] = [];
  const diagnostics: BuildDiagnosticV2[] = [];
  for (const [payloadId, payload] of authoredVisualPayloads(document)) {
    if (!payload.articlePresentation) continue;
    const matches = events.filter(event => event.provenance.payloadId === payloadId &&
      (event.kind === "primary_visual" || event.kind === "overlay_visual"));
    if (!matches.length) continue; // Existing compiler diagnostics own missing visual events.
    const event = matches[0]!;
    const row = rows.find(candidate => candidate.block.id === event.provenance.blockId);
    const narration = row?.kind === "narration" ? row : undefined;
    const selected = selectedPageIdentity(payload);
    const descriptors = dependencies.occurrenceResolutions.filter(item => item.payloadId === payloadId);
    if (!selected || descriptors.length !== 1 || !sameJson(descriptors[0]!.selectedPage, selected)) {
      diagnostics.push(spotlightUnavailable(payloadId, "Article presentation needs its exact prepared capture."));
      continue;
    }
    if (!narration || matches.length !== 1) {
      diagnostics.push(spotlightUnavailable(payloadId, "An article presentation needs one uninterrupted shot over its own narration."));
      continue;
    }
    const interrupted = event.trackRole === "primary_root" && events.some(child => child.trackRole === "child" &&
      child.provenance.sequenceId === event.provenance.sequenceId &&
      child.recordRange.startFrame < event.recordRange.endFrame && child.recordRange.endFrame > event.recordRange.startFrame);
    const plan = planArticleShot({ payload, row: narration.block,
      wordFrames: new Map([...narration.tokenFrames].map(([id, frame]) => [id, narration.startFrame + frame])),
      rowRange: { startFrame: narration.startFrame, endFrame: narration.startFrame + narration.durationFrames },
      picture: event.recordRange, frameRate: dependencies.timeline.frameRate, interrupted });
    if (typeof plan === "string") diagnostics.push(spotlightUnavailable(payloadId, plan));
    else entries.push({ payloadId, eventId: event.eventId, mediaReferenceId: descriptors[0]!.mediaReferenceId, plan });
  }
  return { entries, diagnostics };
}

/** Check the derived sequence against the same frozen event clock, never by
 * array position. The trusted host independently verifies the actual files. */
function bindArticleFrames(dependencies: CompilerDependenciesV2, articles: ReturnType<typeof articleShotPlans>,
  events: TimelineEventV2[], diagnostics: BuildDiagnosticV2[]): void {
  const delivery = dependencies.articleFrameDelivery;
  if (!delivery) {
    for (const { payloadId } of articles.entries)
      diagnostics.push(spotlightUnavailable(payloadId, "Article presentation is saved but its Build renderer is not available."));
    return;
  }
  const expected = articles.entries.map(({ payloadId, eventId, mediaReferenceId, plan }) => ({
    payloadId, eventId, mediaReferenceId, ...plan.pin, recordRange: plan.recordRange,
    frameRate: plan.frameRate, frameCount: plan.recordRange.endFrame - plan.recordRange.startFrame,
  }));
  const matches = delivery.shots.length === expected.length &&
    delivery.width === dependencies.timeline.width && delivery.height === dependencies.timeline.height &&
    delivery.shots.reduce((sum, shot) => sum + shot.frameCount, 0) <= 18000 &&
    expected.every(shot => delivery.shots.filter(candidate => sameJson(candidate, shot)).length === 1);
  if (!matches || articles.diagnostics.length) {
    diagnostics.push(spotlightUnavailable(expected[0]?.payloadId ?? delivery.shots[0].payloadId,
      "Article frame delivery differs from its exact capture or recorded shot."));
    return;
  }
  for (const shot of expected) {
    const event = events.find(item => item.eventId === shot.eventId)!;
    event.articleFrameComposite = { inventoryHash: delivery.inventoryHash, shot };
  }
}

/** Give a page with saved cues its timed highlights; it never quietly builds without them. */
const SPOTLIGHT_NEEDS_UNINTERRUPTED_NARRATION = "A page with highlight cues must be one uninterrupted shot over its own narration.";

function spotlightUnavailable(payloadId: string, message: string): BuildDiagnosticV2 {
  return diagnostic("PAGE_SPOTLIGHT_UNAVAILABLE", message, entity("occurrence", payloadId, "pageCues"), undefined, ["prepare_media"]);
}

function standalonePageCueError(item: AuthoringDiagnosticV2): item is AuthoringDiagnosticV2 & { entityId: string } {
  return item.code === "PAGE_CUE_ANCHOR_INVALID" && item.entityId !== undefined &&
    /^\/activeDraft\/blocks\/\d+\/(?:additionalVisuals\/\d+\/)?payload\/pageCues$/u.test(item.jsonPath);
}

function attachPageSpotlights(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, rows: ProgramRow[], events: TimelineEventV2[], diagnostics: BuildDiagnosticV2[], invalidStandalone: ReadonlySet<string>): void {
  const refuse = (payloadId: string, message: string) => diagnostics.push(spotlightUnavailable(payloadId, message));
  const inputs = new Map((dependencies.pageSpotlights ?? []).map(input => [input.payloadId, input]));
  const used = new Set<string>();
  for (const row of document.activeDraft.blocks) {
    if (row.type !== "narration" || row.state !== "active") continue;
    for (const { quoteBox: box } of row.overlayEvents) {
      if (!box?.highlightPassage) continue;
      const payloadId = box.backgroundPayloadId;
      // The quote box can outlive its background. Undo restores the same link.
      if (!row.primaryVisualSequence?.slots.some(slot => slot.kind === "content" &&
          "payloadId" in slot.payload && slot.payload.payloadId === payloadId)) continue;
      used.add(payloadId);
      if (row.overlayEvents.filter(({ quoteBox }) => quoteBox?.backgroundPayloadId === payloadId).length !== 1) {
        refuse(payloadId, "This quote background is shared. Highlighting the passage needs a background for just one quote.");
        continue;
      }
      const passage = quotePassageEvidence(box), input = inputs.get(payloadId);
      if (!passage || !input) {
        refuse(payloadId, "The quote’s saved passage picture and highlight rectangles are unavailable.");
        continue;
      }
      const { groupId, picture: { original }, rectangles } = passage;
      const capture = { rasterDigest: `sha256:${original.sha256}`, width: original.width, height: original.height };
      const revision = { capture, groups: [{ id: groupId, regions: rectangles.map(box => ({ shape: "box", box })) }] };
      const revisionHash = sha256CanonicalJson(revision);
      const pictures = events.filter(event => event.provenance.payloadId === payloadId && event.kind === "primary_visual");
      const event = pictures[0];
      // Still preparation can normalize the picture without moving the marked
      // pixels. The original source hash identifies the raster they came from.
      if (!sameJson({ ...revision, revisionHash }, input.revision) || !event ||
          pictures.length !== 1 || event.provenance.originalSourceHash !== capture.rasterDigest ||
          !event.pictureTreatment || "background" in event.pictureTreatment) {
        refuse(payloadId, "The quote’s saved passage picture and highlight rectangles could not be prepared for this background.");
        continue;
      }
      event.pageSpotlight = { version: 1, revisionHash, appearance: input.appearance,
        fadeFrames: fadeFrames(dependencies.timeline.frameRate),
        cues: [{ cueId: groupId, frame: 0, groupIds: [groupId] }] };
    }
  }
  for (const [payloadId, payload] of authoredVisualPayloads(document)) {
    if (!payload.pageCues?.length) continue;
    // Explicit article intent is the editable successor to legacy cues. Keep
    // the original cue data and its prepared provenance, but do not attach a
    // second mask layer to the article composite. Article delivery still fails
    // closed independently until its sequence is admitted.
    if (payload.articlePresentation) {
      used.add(payloadId);
      continue;
    }
    if (invalidStandalone.has(payloadId)) {
      refuse(payloadId, SPOTLIGHT_NEEDS_UNINTERRUPTED_NARRATION);
      used.add(payloadId);
      continue;
    }
    const matches = events.filter(event => event.provenance.payloadId === payloadId &&
      (event.kind === "primary_visual" || event.kind === "overlay_visual"));
    // The PDF route already carries its own drawn masks.
    if (matches.some(event => event.ordinaryPdfComposite)) continue;
    used.add(payloadId);
    // A page with no event reports its own problem.
    if (matches.length === 0) continue;
    const event = matches[0]!;
    // A cutaway can interrupt a page even when its root clip stays on the lower track.
    if (event.trackRole === "primary_root" && events.some(child => child.trackRole === "child" &&
        child.provenance.sequenceId === event.provenance.sequenceId &&
        child.recordRange.startFrame < event.recordRange.endFrame &&
        child.recordRange.endFrame > event.recordRange.startFrame)) {
      refuse(payloadId, SPOTLIGHT_NEEDS_UNINTERRUPTED_NARRATION);
      continue;
    }
    const row = rows.find(candidate => candidate.block.id === event.provenance.blockId);
    const narration = row?.kind === "narration" ? row : undefined;
    const spotlight = pageSpotlight({ payload, projectId: document.projectId, row: narration?.block,
      wordFrames: new Map(narration && [...narration.tokenFrames].map(([id, frame]) => [id, narration.startFrame + frame])),
      pictures: matches, frameRate: dependencies.timeline.frameRate }, inputs.get(payloadId));
    if (typeof spotlight === "string") refuse(payloadId, spotlight);
    else event.pageSpotlight = spotlight;
  }
  if (inputs.size !== (dependencies.pageSpotlights ?? []).length || [...inputs.keys()].some(id => !used.has(id)))
    throw new Error("Prepared highlights do not belong to exactly one page with cues.");
}

/** Generated credit graphics follow the topmost picture, not the underlying held source. */
function stillCreditEvents(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, pictures: TimelineEventV2[], diagnostics: BuildDiagnosticV2[]): TimelineEventV2[] {
  const payloads = authoredVisualPayloads(document);
  const trackIndex = new Map(dependencies.tracks.filter((track) => track.kind === "video").map((track) => [track.id, track.index]));
  const visualEvents = pictures.filter((event) => ["primary_visual", "overlay_visual", "placeholder"].includes(event.kind));
  const output: TimelineEventV2[] = [];
  for (const picture of visualEvents) {
    const payload = payloads.get(picture.provenance.payloadId ?? "");
    const text = payload && "showResearchStillCredit" in payload && payload.showResearchStillCredit === true
      ? (payload as NarratedVisualPayloadV2).researchStill?.credit?.trim() : undefined;
    if (!text) continue;
    const creditTrack = dependencies.tracks.find((track) => track.id === "still-credit" && track.kind === "video");
    if (!creditTrack || !dependencies.roles.overlayTrackIds.includes(creditTrack.id) ||
        [...trackIndex.values()].some((index) => index > creditTrack.index) ||
        pictures.some((event) => event.trackId === creditTrack.id)) {
      diagnostics.push(diagnostic("TRACK_ROLE_COLLISION", "Still credit needs a dedicated topmost graphic track. Prepare the build again.", entity("slot", picture.provenance.slotId, "roles.overlayTrackIds")));
      continue;
    }
    let ranges = [picture.recordRange];
    for (const above of visualEvents) {
      if ((trackIndex.get(above.trackId) ?? 0) <= (trackIndex.get(picture.trackId) ?? 0)) continue;
      const cut = above.recordRange;
      ranges = ranges.flatMap((range) => cut.endFrame <= range.startFrame || cut.startFrame >= range.endFrame ? [range] : [
        ...(range.startFrame < cut.startFrame ? [{ startFrame: range.startFrame, endFrame: cut.startFrame }] : []),
        ...(cut.endFrame < range.endFrame ? [{ startFrame: cut.endFrame, endFrame: range.endFrame }] : []),
      ]);
    }
    for (const range of ranges) output.push({
      eventId: stableId(`still-credit:${picture.eventId}:${range.startFrame}:${range.endFrame}`),
      kind: "still_credit", trackId: creditTrack.id, trackRole: "overlay", recordRange: range,
      provenance: { ...picture.provenance, payloadId: null, sourceId: null, originalSourceHash: null, deliveredSourceHash: null },
      sourceRange: null, sourceTimeMapping: null, preparationBindingHash: null, audio: null, pictureTreatment: null,
      stillCredit: { pictureEventId: picture.eventId, text },
    });
  }
  return output;
}

function nativeGraphicsTrack(dependencies: CompilerDependenciesV2): CompilerDependenciesV2["tracks"][number] | null {
  const candidates = dependencies.roles.overlayTrackIds
    .map((id) => dependencies.tracks.find((track) => track.id === id))
    .filter((track): track is CompilerDependenciesV2["tracks"][number] => track?.kind === "video" && track.index === 4);
  return candidates.length === 1 ? candidates[0]! : null;
}

function quoteBoxBackgroundProblem(
  quoteBox: QuoteBoxV2,
  overlayId: string,
  payloads: ReadonlyMap<string, AuthoredVisualPayloadV2>,
  descriptors: ReadonlyMap<string, OccurrenceMediaResolutionV2>,
  events: readonly TimelineEventV2[],
  tracks: readonly CompilerDependenciesV2["tracks"][number][],
  graphicsTrack: CompilerDependenciesV2["tracks"][number],
  range: FrameRangeV2,
): BuildDiagnosticV2 | null {
  const target = entity("overlay_event", overlayId, "quoteBox/backgroundPayloadId");
  const background = payloads.get(quoteBox.backgroundPayloadId);
  // Library placements let the writer remove their background card independently.
  if (!background && quoteBox.researchQuoteUseId) return null;
  if (!background) return diagnostic("MISSING_OCCURRENCE_BINDING", `Quote box background ${quoteBox.backgroundPayloadId} is not an authored visual payload.`, target, undefined, ["repair_document"]);
  const quotePlaceholder = background.source.kind === "unresolved_visual" && !!quoteBox.researchQuoteUseId;
  if ((background.source.kind === "unresolved_visual" && !quotePlaceholder) || background.source.kind === "url") {
    return diagnostic("VISUAL_UNDEFINED", "Quote box background has no resolved picture and cannot be built.", target, undefined, ["repair_document"]);
  }
  if (!quotePlaceholder && background.source.kind !== "intentional_placeholder" && !descriptors.has(background.payloadId)) return diagnostic("MISSING_OCCURRENCE_BINDING", `Quote box background ${background.payloadId} has no verified source descriptor.`, target, undefined, ["rebind_media"]);
  const backgroundEvents = events.filter((event) =>
    (event.kind === "primary_visual" || event.kind === "overlay_visual" || event.kind === "placeholder") &&
    event.provenance.payloadId === background.payloadId,
  );
  if (!backgroundEvents.length) return diagnostic("MISSING_OCCURRENCE_BINDING", `Quote box background ${background.payloadId} has no compiled visual occurrence.`, target, undefined, ["rebind_media"]);
  const coveringEvent = backgroundEvents.find((event) =>
    event.recordRange.startFrame <= range.startFrame && event.recordRange.endFrame >= range.endFrame,
  );
  if (!coveringEvent && quoteBox.researchQuoteUseId) return null;
  if (!coveringEvent) return diagnostic("SOURCE_MAPPING_MISMATCH", `Quote box background ${background.payloadId} does not cover the requested quote-box range.`, target, undefined, ["repair_document"]);
  const backgroundTrack = tracks.find((track) => track.id === coveringEvent.trackId);
  if (!backgroundTrack || backgroundTrack.kind !== "video" || backgroundTrack.index >= graphicsTrack.index) {
    return diagnostic("SOURCE_MAPPING_MISMATCH", `Quote box background ${background.payloadId} must stay on a video track below the graphics track for the full quote-box range.`, target, undefined, ["repair_document"]);
  }
  if (quotePlaceholder || background.source.kind === "intentional_placeholder") {
    const message = quotePlaceholder ? "Quote box background still needs a picture." :
      "Quote box background is an intentional Need to Find placeholder.";
    return diagnostic("VISUAL_UNDEFINED", message, target, undefined, ["repair_document"], "warning");
  }
  return null;
}

function quoteBoxTemplateDiagnostics(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2): BuildDiagnosticV2[] {
  const quoteBoxes = document.activeDraft.blocks.flatMap((block) => block.type === "narration" && block.state === "active"
    ? block.overlayEvents.flatMap((overlay) => overlay.quoteBox ? [{ overlay, quoteBox: overlay.quoteBox }] : [])
    : []);
  if (!quoteBoxes.length) return [];
  const diagnostics: BuildDiagnosticV2[] = [];
  for (const { overlay, quoteBox } of quoteBoxes) {
    const target = entity("overlay_event", overlay.id, "quoteBox/templateRevision");
    if (quoteBox.templateProjectRevisionId !== undefined) {
      const bindings = (dependencies.quoteBoxTemplateBindings ?? []).filter(
        (binding) => binding.projectRevisionId === quoteBox.templateProjectRevisionId);
      const binding = bindings[0];
      if (!binding) {
        diagnostics.push(diagnostic("QUOTE_BOX_TEMPLATE_MISSING", `Quote box ${overlay.id} has no verified frozen template for project revision ${quoteBox.templateProjectRevisionId}.`, target, undefined, ["manual_review"]));
      } else if (bindings.length !== 1 || binding.projectId !== document.projectId || binding.settingSha256 !== quoteBox.templateRevision) {
        diagnostics.push(diagnostic("QUOTE_BOX_TEMPLATE_MISMATCH", `Quote box ${overlay.id} has an ambiguous or mismatched frozen project template revision.`, target, undefined, ["manual_review"]));
      }
      continue;
    }
    if (quoteBox.templateRevision !== EV24_QUOTE_BOX_TEMPLATE_REVISION) {
      diagnostics.push(diagnostic("QUOTE_BOX_TEMPLATE_MISMATCH", `Quote box ${overlay.id} requests a nonlegacy template without an exact project revision.`, target, undefined, ["repair_document"]));
    } else if (dependencies.quoteBoxTemplateRevision == null) {
      diagnostics.push(diagnostic("QUOTE_BOX_TEMPLATE_MISSING", "The installed EV24 Quote Box .setting was not frozen for this build; install or verify the pinned template before compiling.", target, undefined, ["manual_review"]));
    } else if (dependencies.quoteBoxTemplateRevision !== EV24_QUOTE_BOX_TEMPLATE_REVISION) {
      diagnostics.push(diagnostic("QUOTE_BOX_TEMPLATE_MISMATCH", "The frozen EV24 Quote Box .setting hash does not match the pinned template revision.", target, undefined, ["manual_review"]));
    }
  }
  return diagnostics;
}

function lowerThirdTemplateMismatch(savedRevision: string, installedRevision: CompilerDependenciesV2["lowerThirdTemplateRevision"]): "saved" | "installed" | null {
  if (savedRevision !== EV24_SETTING_HASH) return "saved";
  if (installedRevision != null && installedRevision !== EV24_SETTING_HASH) return "installed";
  return null;
}

function lowerThirdTemplateDiagnostics(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2): BuildDiagnosticV2[] {
  const diagnostics: BuildDiagnosticV2[] = [];
  for (const block of document.activeDraft.blocks) {
    if (block.type !== "narration" || block.state !== "active") continue;
    for (const { id, lowerThird } of block.overlayEvents) {
      if (!lowerThird) continue;
      const target = entity("overlay_event", id, "lowerThird/templateRevision");
      const mismatch = lowerThirdTemplateMismatch(lowerThird.templateRevision, dependencies.lowerThirdTemplateRevision);
      if (mismatch === "saved") {
        diagnostics.push(diagnostic("LOWER_THIRD_TEMPLATE_MISMATCH", "This lower third uses an unavailable revision. Select the approved EV24 Lower Third.", target, undefined, ["repair_document"]));
      } else if (dependencies.lowerThirdTemplateRevision == null) {
        diagnostics.push(diagnostic("LOWER_THIRD_TEMPLATE_MISSING", "Install the pinned EV24 Lower Third and its built-in badge atlas in Resolve, then build again.", target, undefined, ["manual_review"]));
      } else if (mismatch === "installed") {
        diagnostics.push(diagnostic("LOWER_THIRD_TEMPLATE_MISMATCH", "The installed EV24 Lower Third differs from the pinned revision. Restore the approved template and build again.", target, undefined, ["manual_review"]));
      }
    }
  }
  return diagnostics;
}

function tableTemplateDiagnostics(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2): BuildDiagnosticV2[] {
  const diagnostics: BuildDiagnosticV2[] = [];
  for (const block of document.activeDraft.blocks) {
    if (block.type !== "narration" || block.state !== "active") continue;
    for (const { id, table } of block.overlayEvents) {
      if (!table) continue;
      const target = entity("overlay_event", id, "table/templateRevision");
      if (dependencies.tableTemplateRevision == null) {
        diagnostics.push(diagnostic("TABLE_TEMPLATE_MISSING", "Install the pinned EV24 Table in Resolve, then build again.", target));
      } else if (dependencies.tableTemplateRevision !== EV24_TABLE_SETTING_HASH) {
        diagnostics.push(diagnostic("TABLE_TEMPLATE_MISMATCH", "The installed EV24 Table differs from the pinned revision. Restore the approved template and build again.", target));
      }
    }
  }
  return diagnostics;
}

function introOutroBuildDiagnostics(document: ScriptDocumentV2, prepared?: CompilerDependenciesV2["introOutro"]): BuildDiagnosticV2[] {
  const diagnostics: BuildDiagnosticV2[] = [];
  // Prep Media turns each saved item into clips, Swishes and music.
  for (const kind of ["intro", "outro"] as const) {
    const item = introOutroItemV2(document, kind);
    if (item && !prepared?.items.some((ready) => ready.kind === kind && ready.rowId === item.rowId && sameJson(ready.version, item.version)))
      diagnostics.push(diagnostic("INTRO_OUTRO_BUILD_UNAVAILABLE", `The show's files for the ${kind === "intro" ? "Intro" : "Outro"} (${item.version.name}) are not in this Build. Run Prep Media with the show's files, or remove it to build this script.`, entity("block", item.rowId, "introOutro"), undefined, ["repair_document"]));
  }
  return diagnostics;
}

function introOutroCompileDiagnostics(document: ScriptDocumentV2, prepared?: CompilerDependenciesV2["introOutro"]): CompileDiagnosticV2[] {
  return introOutroBuildDiagnostics(document, prepared).map((item) => ({ code: item.code, message: item.message, jsonPath: "/introOutro", ...(item.entity.id ? { entityId: item.entity.id } : {}) }));
}

function malformedFrozenText(document: ScriptDocumentV2): CompileDiagnosticV2 | null {
  const wellFormed = (text: string): boolean => Buffer.from(text, "utf8").toString("utf8") === text;
  for (const block of document.activeDraft.blocks) {
    if (block.type !== "narration") continue;
    if (!wellFormed(block.text)) return { code: "DOCUMENT_TEXT_INVALID", message: "Narration text contains an unpaired UTF-16 surrogate.", jsonPath: `/activeDraft/blocks/${block.id}/text`, entityId: block.id };
    for (const token of block.tokens) {
      if (!wellFormed(token.value) || block.text.slice(token.startOffset, token.endOffset) !== token.value) {
        return { code: "DOCUMENT_TOKEN_TEXT_INVALID", message: "Frozen narration tokens must be valid Unicode slices at their exact UTF-16 offsets.", jsonPath: `/activeDraft/blocks/${block.id}/tokens`, entityId: token.id };
      }
    }
  }
  return null;
}

function conflictingNarrationAudioBinding(maps: readonly (NarrationTokenTimingMapV2 | NarrationBoundaryEvidenceV1)[]): CompileDiagnosticV2 | null {
  const audioByAsset = new Map<string, NonNullable<NarrationTokenTimingMapV2["audio"]>>();
  for (const map of maps) {
    if (!map.audio) continue;
    const previous = audioByAsset.get(map.narrationAssetId);
    if (previous && !sameJson(previous, map.audio)) return {
      code: "NARRATION_AUDIO_BINDING_MISMATCH",
      message: `Narration asset ${map.narrationAssetId} has conflicting immutable audio bindings across timing maps.`,
      jsonPath: "/narrationTimingMaps",
      entityId: map.narrationAssetId,
    };
    audioByAsset.set(map.narrationAssetId, map.audio);
  }
  return null;
}

/**
 * Resolve an explicit still-to-music match before laying out any program rows.
 * The source trim is independent of the row's eventual record interval; using
 * the latter here would make a matched still and its music cue circular.
 */
function matchedMusicDurationFrames(
  document: ScriptDocumentV2,
  dependencies: CompilerDependenciesV2,
  timing: VisualOnlyBlockV2["visualOnlyTiming"],
  requireVerifiedBinding: boolean,
): number | undefined {
  const match = timing.matchAudioDuration;
  if (!match) return undefined;

  const span = (document.rowAudioSpans ?? []).find((candidate) => candidate.id === match.cueId);
  if (!span || (span.role ?? "music") !== "music") throw new RangeError("The matched music cue does not exist; clear the match or resolve the selected cue.");

  const sourceInFrame = span.timing?.sourceInFrame;
  const sourceOutFrame = span.timing?.sourceOutFrame;
  if (sourceInFrame === undefined || sourceOutFrame === undefined) {
    throw new RangeError("The matched music cue has no independently resolved source duration; both fixed source endpoints are required before building.");
  }
  if (!Number.isSafeInteger(sourceInFrame) || sourceInFrame < 0 ||
      !Number.isSafeInteger(sourceOutFrame) || sourceOutFrame <= sourceInFrame) {
    throw new RangeError("The matched music cue has an invalid independent source duration; sourceOutFrame must be greater than sourceInFrame.");
  }

  const binding = dependencies.musicBindings?.find((candidate) => candidate.spanId === span.id);
  if (requireVerifiedBinding && (!binding || binding.status === "missing")) {
    throw new RangeError("The matched music cue has no verified audio binding; clear the match or resolve the cue before building.");
  }
  if (requireVerifiedBinding && !musicSettingsSupported(span.settings)) {
    throw new RangeError("The matched music cue uses unsupported settings and cannot provide audio for the matched still; clear the match or resolve the cue before building.");
  }
  if (binding?.status === "ready") {
    const available = availableMusicFrames(binding.durationSamples, binding.sampleRate, dependencies.timeline.frameRate);
    if (sourceOutFrame > available) {
      throw new RangeError("The matched music cue's independent source range exceeds the verified audio duration; refresh its source trim.");
    }
  }

  return sourceOutFrame - sourceInFrame;
}

/**
 * The accepted Resolve trim for this recording, or none: bounds measured on
 * another recording, or on one the script does not name, would cut words.
 * A bound that is absent is the recording's own edge.
 */
export function narrationTrimV2(block: NarrationBlockV2, audioHash: string): { startFrame?: number; frames?: number; ignored?: string } {
  const { narrationSourceStartFrame: startFrame, narrationFrames: frames, narrationAudioHash: madeFor } = block.resolveCut ?? {};
  if (startFrame === undefined && frames === undefined) return {};
  if (madeFor === audioHash) return { ...(startFrame === undefined ? {} : { startFrame }), ...(frames === undefined ? {} : { frames }) };
  return { ignored: madeFor === undefined
    ? "The narration trim accepted from Resolve does not say which recording it was made for, so the narration plays in full. Trim it again in Resolve to keep the cut."
    : "The narration trim accepted from Resolve was made for another recording, so the new narration plays in full." };
}

function buildTimedRows(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, requireVerifiedMusicBinding = true): { rows: ProgramRow[]; diagnostics: BuildDiagnosticV2[] } {
  const diagnostics: BuildDiagnosticV2[] = [];
  const active: Array<NarrationBlockV2 | VisualOnlyBlockV2> = [];
  for (const block of document.activeDraft.blocks) if (block.type === "visual_only" || block.type === "narration" && block.state === "active") active.push(block);
  const maps = new Map<string, NarrationTokenTimingMapV2 | NarrationBoundaryEvidenceV1>();
  for (const map of [...dependencies.narrationTimingMaps, ...dependencies.narrationBoundaryEvidence ?? []]) {
    if (maps.has(map.blockId)) diagnostics.push(diagnostic("STALE_TIMING_MAP", "verification" in map || "verification" in maps.get(map.blockId)! ? "Exactly one timing capability must name this narration row; duplicate or combined inputs are forbidden." : "More than one timing map names this narration row.", entity("block", map.blockId, "narrationTimingMaps"), undefined, ["refresh_timing"]));
    maps.set(map.blockId, map);
  }
  let cursor = 0;
  const rows: ProgramRow[] = [];
  const outro = introOutroItemV2(document, "outro");
  const preparedOutro = outro && dependencies.introOutro?.items.find((item) => item.kind === "outro" && item.rowId === outro.rowId && sameJson(item.version, outro.version));
  const minimumFrames = preparedOutro ? dependencies.introOutro?.outroMinimumFrames ?? 0 : 0;
  const rowDuration = (block: NarrationBlockV2, audioFrames: number) =>
    block.id === preparedOutro?.rowId && audioFrames > 0 ? Math.max(audioFrames, minimumFrames) : audioFrames;
  const preserveKnownSpine = (block: NarrationBlockV2, map: NarrationTokenTimingMapV2 | NarrationBoundaryEvidenceV1): void => {
    if (!map.audio) return;
    const durationFrames = durationFramesForSamples(map.audio.durationSamples, map.audio.sampleRate, dependencies.timeline.frameRate);
    rows.push({ kind: "narration", block, map, startFrame: cursor, durationFrames, tokenFrames: new Map(), tokenTimes: new Map() });
    cursor = safe(BigInt(cursor) + BigInt(durationFrames), "timeline duration");
  };
  for (const block of active) {
    if (block.type === "visual_only") {
      const visuals: Array<VisualOnlyAdditionalV2 | undefined> = [undefined, ...block.additionalVisuals ?? []];
      for (const visual of visuals) {
        const timing = visual?.visualOnlyTiming ?? block.visualOnlyTiming;
        const payload = visual?.payload ?? block.payload;
        let durationFrames: number;
        try {
          const matchedDuration = matchedMusicDurationFrames(document, dependencies, timing, requireVerifiedMusicBinding);
          if (matchedDuration !== undefined) {
            durationFrames = matchedDuration;
          } else if (timing.placementDuration) {
            durationFrames = sourceFramesForDurationV2(timing.placementDuration, dependencies.timeline.frameRate);
          } else if (timing.selectedSourceRange) {
            const descriptor = dependencies.occurrenceResolutions.find((item) => item.payloadId === payload.payloadId);
            const sourceRate = descriptor ? rateFraction(descriptor.logicalSourceBounds.frameRate) : null;
            if (!sourceRate) throw new RangeError("visual-only selected source duration has no exact source-rate descriptor");
            const selected = timing.selectedSourceRange;
            if (!Number.isSafeInteger(selected.startFrame) || !Number.isSafeInteger(selected.durationFrames) || selected.durationFrames <= 0) throw new RangeError("visual-only selected source range is invalid");
            const targetRate = rateFraction(dependencies.timeline.frameRate);
            durationFrames = safe(ceil(BigInt(selected.durationFrames) * sourceRate.d * targetRate.n, sourceRate.n * targetRate.d), "visual-only duration");
          } else {
            const durationMs = timing.durationOverrideMs ?? defaultWordlessHoldV2(block, dependencies.authoringDefaults.visualOnlyStillDurationMs);
            if (!Number.isSafeInteger(durationMs) || durationMs <= 0) throw new RangeError("visual-only still duration must be a positive safe integer");
            durationFrames = safe(ceil(BigInt(durationMs) * BigInt(dependencies.timeline.frameRate.numerator), 1000n * BigInt(dependencies.timeline.frameRate.denominator)), "visual-only duration");
          }
          if (durationFrames <= 0) throw new RangeError("visual-only duration collapses to zero frames");
          rows.push({ kind: "visual_only", block, ...(visual ? { visual } : {}), startFrame: cursor, durationFrames });
          cursor = safe(BigInt(cursor) + BigInt(durationFrames), "timeline duration");
        } catch (error) {
          diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", error instanceof Error ? error.message : String(error), entity("block", block.id, "visualOnlyTiming"), undefined, ["repair_document"]));
        }
      }
      continue;
    }
    const target = entity("block", block.id, `/activeDraft/blocks/${block.id}`);
    const map = maps.get(block.id);
    if (!map) {
      diagnostics.push(diagnostic("STALE_TIMING_MAP", "An active narration row has no timing map.", target, undefined, ["refresh_timing"]));
      continue;
    }
    const audio = map.audio;
    if (!audio || audio.narrationAssetId !== map.narrationAssetId || audio.audioHash !== map.audioHash) {
      diagnostics.push(diagnostic("STALE_TIMING_MAP", "Narration timing requires a verified audio binding with matching asset and hash.", target, undefined, ["refresh_timing"]));
      continue;
    }
    if (audio.timingHash !== map.timingHash) {
      diagnostics.push(diagnostic("TIMING_HASH_MISMATCH", "The cached audio binding pins a different narration timing hash.", target, { kind: "reference_mismatch", referenceType: "timing_hash", expected: audio.timingHash, actual: map.timingHash }, ["refresh_timing"]));
      preserveKnownSpine(block, map);
      continue;
    }
    if (map.blockRevision !== block.version || map.textHash !== textHashForRow(block)) {
      diagnostics.push(diagnostic(map.blockRevision !== block.version ? "STALE_TIMING_MAP" : "TEXT_HASH_MISMATCH", "The timing map does not match this frozen narration revision and text.", target, { kind: "reference_mismatch", referenceType: map.blockRevision !== block.version ? "document_revision" : "text_hash", expected: map.blockRevision !== block.version ? String(block.version) : textHashForRow(block), actual: map.blockRevision !== block.version ? String(map.blockRevision) : map.textHash }, ["refresh_timing"]));
      preserveKnownSpine(block, map);
      continue;
    }
    if ("verification" in map) {
      const problem = boundaryEvidenceProblemV2(block, map);
      if (problem) {
        diagnostics.push(diagnostic(problem.code, problem.message, target, undefined, ["refresh_timing", "manual_review"]));
        preserveKnownSpine(block, map);
        continue;
      }
      const tokenTimes: TimedRow["tokenTimes"] = new Map();
      const tokenFrames = new Map<string, number>();
      for (const mark of map.tokens) {
        const start = mark.onset ? fromWire(mark.onset) : null;
        const end = mark.audibleEnd ? fromWire(mark.audibleEnd) : null;
        tokenTimes.set(mark.tokenId, { start, end, evidenced: !!end });
        if (start) tokenFrames.set(mark.tokenId, framesAt(start, rateFraction(dependencies.timeline.frameRate)));
      }
      const trim = narrationTrimV2(block, audio.audioHash);
      const audioFrames = trim.frames ?? durationFramesForSamples(audio.durationSamples, audio.sampleRate, dependencies.timeline.frameRate) - (trim.startFrame ?? 0);
      const durationFrames = rowDuration(block, audioFrames);
      rows.push({ kind: "narration", block, map, startFrame: cursor, durationFrames, tokenFrames, tokenTimes });
      cursor = safe(BigInt(cursor) + BigInt(durationFrames), "timeline duration");
      continue;
    }
    if (map.precision === "sentence_only" || map.precision === "estimated") {
      diagnostics.push(diagnostic("WORD_TIMING_REQUIRED", "Exact spoken-word boundaries require audible word timing.", target, { kind: "anchor_issue", anchorId: block.id, reason: "word_timing_required" }, ["refresh_timing"]));
      preserveKnownSpine(block, map);
      continue;
    }
    if (map.tokenizationVersion !== "script-document/v2-frozen-tokens") {
      diagnostics.push(diagnostic("STALE_TIMING_MAP", "The timing map does not identify the frozen script-document/v2 token sequence.", target, undefined, ["refresh_timing"]));
      preserveKnownSpine(block, map);
      continue;
    }
    const spokenTokens = spokenTokensV2(block);
    if (map.tokens.length !== spokenTokens.length || map.tokens.some((timing, i) => {
      const token = spokenTokens[i];
      return !token || timing.tokenId !== token.id || timing.startOffset !== token.startOffset || timing.endOffset !== token.endOffset || timing.quotedText !== token.value;
    })) {
      diagnostics.push(diagnostic("STALE_TIMING_MAP", "Timing entries must match frozen token IDs, UTF-16 offsets, and exact text.", target, undefined, ["refresh_timing"]));
      preserveKnownSpine(block, map);
      continue;
    }
    try {
      const tokenTimes = new Map<string, { start: Fraction; end: Fraction | null; evidenced: boolean }>();
      const tokenFrames = new Map<string, number>();
      let prior: Fraction | null = null;
      map.tokens.forEach((item, index) => {
        const start = fromWire(item.startTime);
        const next = map.tokens[index + 1] ? fromWire(map.tokens[index + 1]!.startTime) : null;
        const audibleEnd = item.audibleEnd ? fromWire(item.audibleEnd) : null;
        if (!start || prior && compare(start, prior) <= 0 || audibleEnd && compare(audibleEnd, start) <= 0) throw new RangeError("word timing is non-reduced, non-increasing, or has a collapsed audible support");
        if (item.audibleEnd && !audibleEnd) throw new RangeError("audible end is not a reduced rational");
        if (!item.audibleEnd && item.endBasis === "evidenced_audible_end") throw new RangeError("audible end basis has no audible-end evidence");
        const end = audibleEnd ?? next;
        tokenTimes.set(item.tokenId, { start, end, evidenced: !!audibleEnd && item.endBasis === "evidenced_audible_end" });
        tokenFrames.set(item.tokenId, framesAt(start, rateFraction(dependencies.timeline.frameRate)));
        prior = start;
      });
      const trim = narrationTrimV2(block, audio.audioHash);
      const audioFrames = trim.frames ?? durationFramesForSamples(audio.durationSamples, audio.sampleRate, dependencies.timeline.frameRate) - (trim.startFrame ?? 0);
      const durationFrames = rowDuration(block, audioFrames);
      if (durationFrames <= 0) throw new RangeError("narration audio collapses to zero frames");
      const audioDuration = frac(BigInt(audio.durationSamples), BigInt(audio.sampleRate));
      if (map.tokens.some((item) => {
        const start = fromWire(item.startTime);
        const audibleEnd = item.audibleEnd ? fromWire(item.audibleEnd) : null;
        return !start || compare(start, audioDuration) >= 0 || item.audibleEnd !== undefined && (!audibleEnd || compare(audibleEnd, audioDuration) > 0);
      })) throw new RangeError("word timing starts at or beyond, or audible support ends beyond, the exact narration audio duration");
    rows.push({ kind: "narration", block, map, startFrame: cursor, durationFrames, tokenFrames, tokenTimes });
      cursor = safe(BigInt(cursor) + BigInt(durationFrames), "timeline duration");
    } catch (error) {
      diagnostics.push(diagnostic("COLLAPSED_BOUNDARY", error instanceof Error ? error.message : String(error), target, undefined, ["refresh_timing"]));
      preserveKnownSpine(block, map);
    }
  }
  for (const id of maps.keys()) if (!active.some((row) => row.type === "narration" && row.state === "active" && row.id === id)) diagnostics.push(diagnostic("STALE_TIMING_MAP", "A timing map does not identify active narration.", entity("block", id, "narrationTimingMaps"), undefined, ["refresh_timing"]));
  return { rows, diagnostics };
}

interface ResolvedPlan {
  timedRows: ProgramRow[];
  events: TimelineEventV2[];
  requirements: MediaRequirementV2[];
  sequenceResolutions: VisualSequenceResolutionV2[];
  boundaryEvidence: TimelineManifestV2["boundaryEvidence"];
  diagnostics: BuildDiagnosticV2[];
  durationFrames: number;
}

/** One held image can span two row-local quote ranges without restarting its motion. */
function joinAdjacentQuoteBackgrounds(document: ScriptDocumentV2, plan: ResolvedPlan): Set<string> {
  const spans = new Map<string, TimelineEventV2>();
  const joined = new Set<string>();
  const joinedSources = new Set<string>();
  const eventsByPayload = new Map(plan.events.filter((event) =>
    event.kind === "primary_visual" && event.trackRole === "primary_root" &&
    !event.pageSpotlight && event.pictureTreatment?.kind === "still_frame" && event.pictureTreatment.pictureKind === "image" &&
    event.provenance.payloadId && event.provenance.deliveredSourceHash,
  ).map((event) => [event.provenance.payloadId!, event]));
  const transitionRows = new Set((document.rowTransitions ?? [])
    .filter((pair) => pair.state === "active").flatMap(({ fromRowId, toRowId }) => [fromRowId, toRowId]));

  function quoteEdge(block: ScriptDocumentV2["activeDraft"]["blocks"][number] | undefined, edge: "start" | "end") {
    if (block?.type !== "narration" || block.state !== "active") return null;
    const words = spokenTokensV2(block);
    const wordId = words.at(edge === "start" ? 0 : -1)?.id;
    if (!wordId) return null;
    const matches = block.overlayEvents.flatMap((overlay) => {
      const box = overlay.quoteBox;
      const anchor = overlay.timing[edge];
      return box?.researchProjectId && box.researchSourceId &&
        (anchor?.kind === "word" || anchor?.kind === "audible_word_end") &&
        anchor.anchor.tokenId === wordId ? [box] : [];
    });
    const box = matches.length === 1 ? matches[0] : undefined;
    if (!box) return null;
    const slot = block.primaryVisualSequence?.slots.find((candidate) =>
      candidate.kind === "content" && candidate.payload.kind === "visual" &&
      candidate.payload.payloadId === box.backgroundPayloadId);
    if (slot?.kind !== "content" || slot.payload.kind !== "visual" || !slot.payload.researchQuotePicture) return null;
    const event = eventsByPayload.get(box.backgroundPayloadId);
    const { sequenceId, slotId, payloadId } = event?.provenance ?? {};
    if (!event || !sequenceId || !slotId || !payloadId) return null;
    return { event, box, pin: slot.payload.researchQuotePicture, part: {
      blockId: block.id, sequenceId, slotId, payloadId, recordRange: { ...event.recordRange },
    } };
  }

  const blocks = document.activeDraft.blocks;
  for (let index = 1; index < blocks.length; index++) {
    const left = quoteEdge(blocks[index - 1], "end");
    const right = quoteEdge(blocks[index], "start");
    if (!left || !right || transitionRows.has(left.part.blockId) || transitionRows.has(right.part.blockId)) continue;
    const previous = spans.get(left.event.eventId) ?? left.event;
    const next = right.event;
    if (previous.recordRange.endFrame !== next.recordRange.startFrame ||
        left.box.researchProjectId !== right.box.researchProjectId || left.box.researchSourceId !== right.box.researchSourceId ||
        !sameAuthoringJsonV2(left.pin, right.pin) ||
        previous.provenance.deliveredSourceHash !== next.provenance.deliveredSourceHash ||
        !sameAuthoringJsonV2(previous.sourceRange, next.sourceRange) ||
        !sameAuthoringJsonV2(previous.pictureTreatment, next.pictureTreatment) ||
        !sameAuthoringJsonV2(previous.encodedBars, next.encodedBars)) continue;
    // Preserve cuts to child visuals and any explicitly authored transition.
    if (plan.events.some((event) => event.trackRole === "child" &&
        event.recordRange.startFrame < right.part.recordRange.endFrame &&
        event.recordRange.endFrame > left.part.recordRange.startFrame)) continue;

    if (previous.quoteBackgroundParts) previous.quoteBackgroundParts.push(right.part);
    else previous.quoteBackgroundParts = [left.part, right.part];
    previous.recordRange = { startFrame: previous.recordRange.startFrame, endFrame: next.recordRange.endFrame };
    spans.set(next.eventId, previous);
    joined.add(next.eventId);
    if (next.provenance.sourceId) joinedSources.add(next.provenance.sourceId);
  }
  if (joined.size === 0) return joinedSources;
  plan.events = plan.events.filter(({ eventId }) => !joined.has(eventId));
  for (const event of plan.events) if (event.provenance.sourceId) joinedSources.delete(event.provenance.sourceId);
  for (const item of plan.sequenceResolutions) {
    item.eventIds = item.eventIds.map((eventId) => spans.get(eventId)?.eventId ?? eventId);
    for (const appearance of item.topmostAppearances) {
      appearance.eventId = spans.get(appearance.eventId)?.eventId ?? appearance.eventId;
    }
  }
  return joinedSources;
}

interface FrozenTransitionPair {
  pair: NonNullable<ScriptDocumentV2["rowTransitions"]>[number];
  /** A media payload, or the slot of an On Camera row, which has none. */
  fromPayloadId?: string;
  toPayloadId: string;
  boundaryFrame: number;
  durationFrames: number;
  alignment: "left" | "center" | "right";
  disposition: "apply" | "cut_insufficient_handles";
  angle?: 90 | 180;
  reason?: string;
}

/** Bind the native Cross Dissolve explicitly because Fusion has the same display name. */
const qualifiedCrossDissolve: TransitionPlanV2["effectIdentity"] = {
  category: "simple", name: "Cross Dissolve", sourceIdentity: "resolve/native/simple/Cross Dissolve",
  fingerprint: "issue-292/studio-21.1.1.10/native-simple-cross-dissolve",
  resolveBuild: "21.1.1.10", route: "direct_add_transition",
};

const qualifiedEdgeWipe: TransitionPlanV2["effectIdentity"] = {
  category: "simple", name: "Edge Wipe", sourceIdentity: "resolve/native/simple/13",
  fingerprint: "issue-1034/studio-21.2.0.6/native-simple-edge-wipe",
  resolveBuild: "21.2.0.6", route: "seeded_native_otio",
};

const qualifiedSwish: TransitionPlanV2["effectIdentity"] = {
  category: "fusion", name: "Pan Left", sourceIdentity: "resolve/fusion/Pan Left",
  fingerprint: "issue-2557/studio-21.2.1.7/fusion-pan-left-motion-blur",
  resolveBuild: "21.2.1.7", route: "direct_add_transition",
};

/** A Swish must not move the picture under a lower third that is already up. */
class SwishOverlapError extends RangeError {}

type TransitionRootSide = { payloadId: string; startFrame: number; endFrame: number } &
  Partial<Pick<ReturnType<typeof transitionRootClip>, "sourceIn" | "requiredEnd" | "descriptor">>;

/** Either side of a cut. Only Swish may sit beside the temporary On Camera still. */
function transitionRootSide(row: ProgramRow, dependencies: CompilerDependenciesV2, swish: boolean): TransitionRootSide {
  const slot = swish && row.block.type !== "visual_only" ? onCameraTransitionSlotV2(row.block) : null;
  return slot ? { payloadId: slot.id, startFrame: row.startFrame,
    endFrame: safe(BigInt(row.startFrame) + BigInt(row.durationFrames), "row end") } : transitionRootClip(row, dependencies);
}

/** Record frames a side can lend past its cut. A still lasts as long as asked, so its own length is always enough. */
function sideHandle(side: TransitionRootSide, edge: "left" | "right", rate: RationalRate): number {
  const { descriptor, sourceIn, requiredEnd } = side;
  if (!descriptor || sourceIn === undefined || requiredEnd === undefined) return side.endFrame - side.startFrame;
  return sourceHandleRecordFramesV2(edge === "right" ? descriptor.logicalSourceBounds.endFrame - requiredEnd :
    sourceIn - descriptor.logicalSourceBounds.startFrame, descriptor.logicalSourceBounds.frameRate, rate);
}


function transitionRootClip(row: ProgramRow, dependencies: CompilerDependenciesV2): { payloadId: string; sourceIn: number; requiredEnd: number; startFrame: number; endFrame: number; descriptor: OccurrenceMediaResolutionV2 } {
  const rate = dependencies.timeline.frameRate;
  const block = row.block;
  if (block.type === "narration" && block.overlayEvents.length) throw new RangeError(`Row ${block.id} has overlays; its visible transition boundary is not a single primary-root pair`);
  const slot = block.type === "narration" && block.primaryVisualSequence?.slots.length === 1 ? block.primaryVisualSequence.slots[0] : null;
  const payload = block.type === "visual_only" ? (block.additionalVisuals?.length ? null : block.payload) : slot?.kind === "content" && slot.relation.kind === "base" && slot.boundaryBefore.kind === "row_start" && slot.playoutPolicy === "match_structural_interval" ? slot.payload : null;
  if (!payload || payload.kind !== "visual" || payload.pictureKind !== "clip" ||
      (block.type === "visual_only" ? !["mute", "full", "quiet"].includes(payload.audioPolicy) : payload.audioPolicy !== "mute")) {
    throw new RangeError(`Row ${block.id} needs one full-row primary-root video clip (muted under narration) for a native picture transition`);
  }
  const narrated = "sourceUsage" in payload ? payload as NarratedVisualPayloadV2 : undefined;
  const matches = dependencies.occurrenceResolutions.filter((item) => item.payloadId === payload.payloadId);
  const descriptor = matches.length === 1 ? matches[0]! : null;
  if (!descriptor || (block.type === "visual_only" ? descriptor.owner.kind !== "visual_only_block" || descriptor.owner.blockId !== block.id : descriptor.owner.kind !== "primary_slot" || descriptor.owner.sequenceId !== block.primaryVisualSequence!.id || descriptor.owner.slotId !== slot!.id) ||
    (payload.source.kind === "media_reference" && descriptor.mediaReferenceId !== payload.source.mediaReferenceId) ||
    (narrated && !authoredClipPinMatches(narrated, descriptor)) ||
    sourceMappingProblem(descriptor)) throw new RangeError(`Row ${block.id} has no unique, verified source mapping for a transition`);
  const pin = narrated ? structuralSourceWindow(narrated, descriptor, row.durationFrames, rate) : null;
  const sourceIn = pin?.sourceIn ?? descriptor.occurrenceSourceInFrame;
  const requiredEnd = pin ? pin.requiredEnd : requiredSourceEnd(descriptor, row.durationFrames, rate);
  if (requiredEnd === null || pin?.beforeLoggedStart || !Number.isSafeInteger(sourceIn) || sourceIn < descriptor.logicalSourceBounds.startFrame || requiredEnd > descriptor.logicalSourceBounds.endFrame || requiredEnd <= sourceIn) {
    throw new RangeError(`Row ${block.id} has no verifiable complete base clip range for a transition`);
  }
  return { payloadId: payload.payloadId, sourceIn, requiredEnd, startFrame: row.startFrame, endFrame: safe(BigInt(row.startFrame) + BigInt(row.durationFrames), "row end"), descriptor };
}

function transitionPairGeometry(
  id: string, outgoing: TransitionRootSide, incoming: TransitionRootSide, rate: RationalRate,
): V2BoundaryGeometry {
  return {
    boundaryId: id, boundaryFrame: outgoing.endFrame, outgoingEndFrame: outgoing.endFrame, incomingStartFrame: incoming.startFrame,
    outgoingDurationFrames: outgoing.endFrame - outgoing.startFrame, incomingDurationFrames: incoming.endFrame - incoming.startFrame,
    outgoingRightHandleFrames: sideHandle(outgoing, "right", rate),
    incomingLeftHandleFrames: sideHandle(incoming, "left", rate),
  };
}

function freezeRowTransitions(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, requireVerifiedMusicBinding = true): {
  pairs: FrozenTransitionPair[]; handles: Map<string, TransitionHandles>; missing: NonNullable<ScriptDocumentV2["rowTransitions"]>;
} {
  // Document validation accepts an intact pair on either the Draft or one
  // Stash bundle. Only the former participates in this build. Never suppress
  // opening fades or a split pair merely because one endpoint is parked.
  const draftIds = new Set(document.activeDraft.blocks.map((row) => row.id));
  const activePairs = (document.rowTransitions ?? []).filter((pair) =>
    pair.state === "active" && pair.effect !== "cut" &&
    !(pair.fromRowId !== undefined && !draftIds.has(pair.fromRowId) && !draftIds.has(pair.toRowId) &&
      document.stash?.some((bundle) => rowTransitionDividerV2(bundle.rows, pair.fromRowId, pair.toRowId))));
  const missingEffects = new Set<string>(dependencies.missingResolveTransitions);
  const missing = activePairs.filter(pair => missingEffects.has(pair.effect));
  if (missing.length === activePairs.length && !missing.some(pair => pair.effect === "Swish")) return { pairs: [], handles: new Map(), missing };
  const rows = buildTimedRows(document, dependencies, requireVerifiedMusicBinding).rows;
  const pairs: FrozenTransitionPair[] = [];
  const handles = new Map<string, TransitionHandles>();
  /** Where the Swish into a clip ends and the one out of it starts. One clip can have both (#2559). */
  const swishIn = new Map<string, number>(), swishOut = new Map<string, number>();
  const claimedBoundaries = new Set<number>();
  const usedIds = new Set<string>();
  const rate = dependencies.timeline.frameRate;

  for (const pair of activePairs) {
    // A Swish this computer can't build still asks for its spare frames. The same prepared
    // clips then serve either outcome, so the Cut can be chosen after preparation (#2557).
    const spareOnly = missingEffects.has(pair.effect);
    if (spareOnly && pair.effect !== "Swish") continue;
    const { fromRowId } = pair;
    const edgeWipe = pair.effect === "Edge Wipe";
    const swish = pair.effect === "Swish";
    if (!edgeWipe && !swish && pair.effect !== "Cross Dissolve") throw new RangeError(`Unsupported or ambiguous transition effect ${pair.effect} on ${pair.id}`);
    const angle = edgeWipe && (pair.settings.angle === 90 || pair.settings.angle === 180) ? pair.settings.angle : undefined;
    const wipeUnavailable = `Edge Wipe on ${pair.id} is unavailable for this request. Use a centered 24-frame wipe at 24 fps with Angle 90° or 180° at an adjacent picture cut, or change to Cut.`;
    if (edgeWipe && (angle === undefined || fromRowId === undefined ||
      Object.keys(pair.settings).some((key) => !["durationFrames", "durationSeconds", "alignment", "angle"].includes(key)))) {
      throw new RangeError(wipeUnavailable);
    }
    if (swish) {
      // One reading of the length for every rate, then the one measured shape.
      const problem = rate.numerator !== 24 || rate.denominator !== 1 ? "Swish is tested only at 24 fps." :
        Object.keys(pair.settings).some((key) => !["durationFrames", "durationSeconds", "alignment"].includes(key)) ? "Swish has no other settings." :
        swishSettingsProblemV2({ placement: fromRowId === undefined ? "opening" : "adjacent",
          durationFrames: requestedTransitionFrames(pair.settings, rate),
          alignment: (pair.settings.alignment ?? "center") as FrozenTransitionPair["alignment"] });
      if (problem && spareOnly) continue;
      if (problem) throw new RangeError(`Swish on ${pair.id} is unavailable for this request. ${problem} Change it or choose Cut.`);
    }
    if (usedIds.has(pair.id)) throw new RangeError(`Duplicate transition identity ${pair.id}`);
    usedIds.add(pair.id);
    if (fromRowId === undefined) {
      const duration = requestedTransitionFrames(pair.settings, rate);
      if (pair.settings.alignment !== undefined && pair.settings.alignment !== "right") {
        throw new RangeError("An opening fade must extend right from frame zero.");
      }
      const first = rows[0];
      if (!first || first.block.id !== pair.toRowId || first.startFrame !== 0 || first.durationFrames < duration) {
        throw new RangeError("The first picture must start at frame zero and cover the full opening fade.");
      }
      if (rate.numerator !== 24 || rate.denominator !== 1 || duration !== 24) {
        throw new RangeError("Opening fades support 24 frames at 24 fps in Resolve.");
      }
      const incoming = transitionRootClip(first, dependencies);
      if (claimedBoundaries.has(0)) throw new RangeError("Only one opening fade can occupy frame zero.");
      claimedBoundaries.add(0);
      pairs.push({ pair, toPayloadId: incoming.payloadId, boundaryFrame: 0, durationFrames: duration, alignment: "right", disposition: "apply" });
      continue;
    }
    const fromIndex = rows.findIndex((row) => row.block.id === fromRowId);
    if (fromIndex < 0 || rows[fromIndex + 1]?.block.id !== pair.toRowId) throw new RangeError(`Transition ${pair.id} does not name two currently adjacent active picture rows`);
    const outgoing = transitionRootSide(rows[fromIndex]!, dependencies, swish);
    const incoming = transitionRootSide(rows[fromIndex + 1]!, dependencies, swish);
    const boundaryFrame = outgoing.endFrame;
    if (boundaryFrame !== incoming.startFrame || claimedBoundaries.has(boundaryFrame)) throw new RangeError(`Transition ${pair.id} has an ambiguous or non-adjacent video cut`);
    claimedBoundaries.add(boundaryFrame);
    const durationSettings = { ...pair.settings };
    if (edgeWipe) delete durationSettings.angle;
    const durationFrames = requestedTransitionFrames(durationSettings, rate);
    const alignment = pair.settings.alignment === undefined ? "center" : pair.settings.alignment as FrozenTransitionPair["alignment"];
    if (edgeWipe && (rate.numerator !== 24 || rate.denominator !== 1 || alignment !== "center" || durationFrames !== 24)) {
      throw new RangeError(wipeUnavailable);
    }
    const left = alignment === "left" ? durationFrames : alignment === "center" ? durationFrames / 2 : 0;
    const right = durationFrames - left;
    const decision = decideTransitionBoundary(transitionPairGeometry(pair.id, outgoing, incoming, rate), durationFrames, alignment);
    const frozen: FrozenTransitionPair = { pair: { ...pair, fromRowId }, fromPayloadId: outgoing.payloadId, toPayloadId: incoming.payloadId, boundaryFrame, durationFrames, alignment, disposition: decision.kind,
      ...(angle === undefined ? {} : { angle }),
      ...(decision.kind === "cut_insufficient_handles" ? { reason: `${edgeWipe || swish ? pair.effect : "Transition"} ${pair.id} (${pair.fromRowId} -> ${pair.toRowId}) at frame ${boundaryFrame}: ${decision.reason}` } : {}) };
    if (!spareOnly) pairs.push(frozen);
    if (decision.kind === "apply") {
      const out = handles.get(outgoing.payloadId), into = handles.get(incoming.payloadId);
      const clear = !out || swish && (swishIn.get(outgoing.payloadId) ?? Infinity) <= boundaryFrame - left;
      const clearAfter = !into || swish && (swishOut.get(incoming.payloadId) ?? -1) >= boundaryFrame + right;
      if (!clear || !clearAfter || outgoing.payloadId === incoming.payloadId) throw new RangeError(`Transition ${pair.id} overlaps another occurrence handle reservation`);
      if (outgoing.descriptor) handles.set(outgoing.payloadId, { pre: out?.pre ?? frac(0n, 1n), post: right ? recordDurationInSeconds(right, rate) : frac(0n, 1n) });
      if (incoming.descriptor) handles.set(incoming.payloadId, { pre: left ? recordDurationInSeconds(left, rate) : frac(0n, 1n), post: into?.post ?? frac(0n, 1n) });
      if (swish) {
        swishOut.set(outgoing.payloadId, boundaryFrame - left);
        swishIn.set(incoming.payloadId, boundaryFrame + right);
      }
    }
  }
  const opening = pairs.find((item) => item.fromPayloadId === undefined);
  if (opening && pairs.some((item) => item.fromPayloadId !== undefined && item.disposition === "apply" &&
    (item.boundaryFrame <= opening.durationFrames ||
      item.boundaryFrame - (item.alignment === "left" ? item.durationFrames : item.alignment === "center" ? item.durationFrames / 2 : 0) < opening.durationFrames))) {
    throw new RangeError("The opening fade is too close to the next transition. Extend the first row or move the next transition.");
  }
  return { pairs, handles, missing };
}

function emittedTransitionPlans(pairs: FrozenTransitionPair[], resolved: ResolvedPlan, dependencies: CompilerDependenciesV2): TransitionPlanV2[] {
  return pairs.map((frozen) => {
    const { pair, boundaryFrame, durationFrames, alignment } = frozen;
    const swish = pair.effect === "Swish";
    const edge = (payloadId: string, direction: "out" | "in"): TimelineEventV2 => {
      const candidates = resolved.events.filter((event) => event.trackId === dependencies.roles.primaryRootTrackId && event.trackRole === "primary_root" &&
        (event.kind === "primary_visual" ? event.provenance.payloadId === payloadId : swish && event.kind === "placeholder" && event.provenance.slotId === payloadId) && (direction === "out" ? event.recordRange.endFrame === boundaryFrame : event.recordRange.startFrame === boundaryFrame));
      if (candidates.length !== 1 || candidates[0]!.kind === "primary_visual" && !candidates[0]!.sourceRange) throw new RangeError(`Transition ${pair.id} has no single delivered video event at its exact cut`);
      return candidates[0]!;
    };
    const incoming = edge(frozen.toPayloadId, "in");
    const common = { id: pair.id, toRowId: pair.toRowId, trackId: dependencies.roles.primaryRootTrackId, boundaryFrame,
      incomingEventId: incoming.eventId, effectIdentity: qualifiedCrossDissolve, requestedDurationFrames: durationFrames, alignment,
      disposition: frozen.disposition };
    const bindingFor = (payloadId: string) => {
      const descriptor = dependencies.occurrenceResolutions.find((item) => item.payloadId === payloadId);
      return dependencies.preparedMedia.find((item) => item.requirementKey === descriptor?.preparedMediaRequirementKey);
    };
    if (frozen.fromPayloadId === undefined) {
      if (bindingFor(frozen.toPayloadId)?.mode !== "verified_reuse" || incoming.sourceRange!.startFrame < durationFrames || incoming.recordRange.endFrame < durationFrames) {
        throw new RangeError("The opening fade requires a reused 24 fps source with at least 24 frames of delivered source handle before the first picture.");
      }
      return { ...common, startFrame: 0, endFrame: durationFrames };
    }
    const outgoing = edge(frozen.fromPayloadId, "out");
    const left = alignment === "left" ? durationFrames : alignment === "center" ? durationFrames / 2 : 0;
    const right = durationFrames - left;
    if (frozen.disposition === "apply") {
      const outBinding = bindingFor(frozen.fromPayloadId);
      const inBinding = bindingFor(frozen.toPayloadId);
      // Only the On Camera still is a placeholder here. It has no source frames to run short of.
      const outShort = outgoing.kind !== "placeholder" && (!outBinding || !outgoing.sourceRange ||
        outBinding.verification.decodedFrameCount - outgoing.sourceRange.endFrame < right);
      const inShort = incoming.kind !== "placeholder" && (!inBinding || !incoming.sourceRange || incoming.sourceRange.startFrame < left);
      if (outShort || inShort || outgoing.recordRange.endFrame !== incoming.recordRange.startFrame) {
        throw new RangeError(`Transition ${pair.id} lacks independently verified delivered source handles; refusing rather than shortening`);
      }
      if (swish && resolved.events.some((event) => event.kind === "lower_third" &&
        event.recordRange.startFrame < boundaryFrame + right && event.recordRange.endFrame > boundaryFrame - left)) {
        throw new SwishOverlapError(`Swish ${pair.id} overlaps a lower third. Start the lower third after the swish ends, or choose Cut.`);
      }
    }
    return { id: pair.id, fromRowId: pair.fromRowId!, toRowId: pair.toRowId, trackId: dependencies.roles.primaryRootTrackId, boundaryFrame,
      outgoingEventId: outgoing.eventId, incomingEventId: incoming.eventId,
      ...(frozen.angle === undefined ? { effectIdentity: swish ? qualifiedSwish : qualifiedCrossDissolve } : { effectIdentity: qualifiedEdgeWipe, angle: frozen.angle }),
      requestedDurationFrames: durationFrames, alignment,
      // Only a named cut may describe a requested span clipped at frame zero.
      startFrame: frozen.disposition === "cut_insufficient_handles" ? Math.max(0, boundaryFrame - left) : boundaryFrame - left,
      endFrame: safe(BigInt(boundaryFrame) + BigInt(right), "transition endpoint"),
      disposition: frozen.disposition,
      ...(frozen.reason ? { reason: frozen.reason } : {}) };
  });
}

function resolvePlan(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, requirePrepared = true,
  transitionHandles: ReadonlyMap<string, TransitionHandles> = new Map(),
  authoringGeometry?: { rowId: string; ranges: Map<string, FrameRangeV2> },
  wallCountdownPlanning = false,
  attestPreparedAudio = false,
): ResolvedPlan {
  const speechCutCompiler = dependencies.compiler.version === "compiler/v2-speech-cuts";
  const built = buildTimedRows(document, dependencies, requirePrepared);
  const diagnostics = [...built.diagnostics];
  const events: TimelineEventV2[] = [];
  const projection = projectPrimarySequenceV2(document, { narrationTimingMaps: dependencies.narrationTimingMaps, narrationBoundaryEvidence: dependencies.narrationBoundaryEvidence ?? [] });
  const requirements: MediaRequirementV2[] = [];
  const sequenceResolutions: VisualSequenceResolutionV2[] = [];
  const boundaryEvidence: TimelineManifestV2["boundaryEvidence"] = [];
  const descriptorByPayload = new Map(dependencies.occurrenceResolutions.map((descriptor) => [descriptor.payloadId, descriptor]));
  const authoredPayloadById = authoredVisualPayloads(document);
  const graphicsTrack = nativeGraphicsTrack(dependencies);
  const prepared = new Map(dependencies.preparedMedia.map((binding) => [binding.requirementKey, binding]));
  const trackIds = new Set(dependencies.tracks.map((track) => track.id));
  if (requirePrepared) {
    const roleVideoIds = [dependencies.roles.primaryRootTrackId, ...dependencies.roles.childTrackIds, ...dependencies.roles.overlayTrackIds];
    const topologyTracks = roleVideoIds.map((id) => dependencies.tracks.find((track) => track.id === id));
    const duplicateVisualRoles = new Set(roleVideoIds).size !== roleVideoIds.length;
    const ordered = topologyTracks.every((track) => track?.kind === "video") && dependencies.roles.childTrackIds.every((id) => dependencies.tracks.find((track) => track.id === id)!.index > dependencies.tracks.find((track) => track.id === dependencies.roles.primaryRootTrackId)!.index) && dependencies.roles.overlayTrackIds.every((id) => dependencies.tracks.find((track) => track.id === id)!.index > Math.max(dependencies.tracks.find((track) => track.id === dependencies.roles.primaryRootTrackId)!.index, ...dependencies.roles.childTrackIds.map((childId) => dependencies.tracks.find((track) => track.id === childId)!.index)));
    if (duplicateVisualRoles || !ordered) diagnostics.push(diagnostic("TRACK_ROLE_COLLISION", "Primary root, child and overlay roles must be distinct existing video tracks in ascending composition order.", entity("track", dependencies.roles.primaryRootTrackId, "roles")));
    for (const id of [dependencies.roles.presenterTrackId, dependencies.roles.placeholderTrackId, dependencies.roles.markerTrackId, dependencies.roles.narrationTrackId, ...dependencies.roles.sourceAudioTrackIds]) {
      if (!trackIds.has(id)) diagnostics.push(diagnostic("TRACK_ROLE_COLLISION", `Track role ${id} does not identify a configured track.`, entity("track", id, "roles")));
    }
    const narrationTrack = dependencies.tracks.find((track) => track.id === dependencies.roles.narrationTrackId);
    const sourceAudioTracks = dependencies.roles.sourceAudioTrackIds.map((id) => dependencies.tracks.find((track) => track.id === id));
    if (narrationTrack?.kind !== "audio" || new Set(dependencies.roles.sourceAudioTrackIds).size !== dependencies.roles.sourceAudioTrackIds.length || dependencies.roles.sourceAudioTrackIds.includes(dependencies.roles.narrationTrackId) || sourceAudioTracks.some((track) => track?.kind !== "audio")) {
      diagnostics.push(diagnostic("TRACK_ROLE_COLLISION", "Narration and source-audio roles must identify distinct configured audio tracks.", entity("track", dependencies.roles.narrationTrackId, "roles")));
    }
  }
  for (const row of built.rows) {
    const cut = row.block.resolveCut;
    if (cut) {
      // Native media identities are project-local. Never invent a prepared
      // source, verification hash or portable media binding for one.
      for (const [index, clip] of cut.clips.entries()) {
        const track = dependencies.tracks.find(t => t.kind === clip.trackKind && t.index === clip.trackIndex);
        if (!track) throw new RangeError(`Missing Resolve track ${clip.trackKind} ${clip.trackIndex}`);
        const startFrame = safe(BigInt(row.startFrame) + BigInt(clip.offset), "Resolve clip start");
        const endFrame = safe(BigInt(startFrame) + BigInt(clip.durationFrames), "Resolve clip end");
        const sourceRange = clip.sourceStartFrame !== undefined && clip.sourceEndFrame !== undefined
          ? { startFrame: clip.sourceStartFrame, endFrame: clip.sourceEndFrame } : null;
        events.push({
          eventId: stableId(`resolve:${document.id}:${row.block.id}:${index}:${clip.mediaId}`),
          kind: "resolve_clip", resolveClip: clip, trackId: track.id,
          trackRole: clip.trackKind === "audio" ? "music" : clip.trackIndex === 1 ? "primary_root" : "overlay",
          recordRange: { startFrame, endFrame }, sourceRange,
          sourceTimeMapping: null, preparationBindingHash: null, audio: null,
          provenance: {
            documentId: document.id, blockId: row.block.id, sequenceId: null, slotId: null,
            payloadId: null, overlayEventId: null, sourceId: null, originalSourceHash: null,
            deliveredSourceHash: null, timingMapHash: null, compilerVersion: dependencies.compiler.version,
          },
        });
      }
      continue;
    }
    if (row.kind === "visual_only") {
      const rowDiagnosticStart = diagnostics.length;
      const rowEvents: TimelineEventV2[] = [];
      const block = row.block;
      const payload = row.visual?.payload ?? block.payload;
      if (wallCountdownPlanning && payload.pictureKind === "wall_of_text") continue;
      const timing = row.visual?.visualOnlyTiming ?? block.visualOnlyTiming;
      const range = { startFrame: row.startFrame, endFrame: safe(BigInt(row.startFrame) + BigInt(row.durationFrames), "visual-only end") };
      const eventId = stableId(`event:${document.id}:visual_only:${block.id}:${payload.payloadId}`);
      if (payload.source.kind === "wall_of_text") {
        rowEvents.push({
          eventId, kind: "wall_of_text", trackId: dependencies.roles.primaryRootTrackId, trackRole: "primary_root",
          recordRange: range, wallOfText: { text: payload.source.text },
          provenance: { documentId: document.id, blockId: block.id, sequenceId: null, slotId: null,
            payloadId: payload.payloadId, overlayEventId: null, sourceId: null, originalSourceHash: null,
            deliveredSourceHash: null, timingMapHash: null, compilerVersion: dependencies.compiler.version },
          sourceRange: null, sourceTimeMapping: null, preparationBindingHash: null, audio: null,
        });
      } else if (payload.pictureKind === "intentional_placeholder") {
        const text = payload.source.kind === "intentional_placeholder" ? payload.source.text : "";
        rowEvents.push({ eventId, kind: "placeholder", trackId: dependencies.roles.primaryRootTrackId, trackRole: "primary_root", recordRange: range, provenance: { documentId: document.id, blockId: block.id, sequenceId: null, slotId: null, payloadId: payload.payloadId, overlayEventId: null, sourceId: null, originalSourceHash: null, deliveredSourceHash: null, timingMapHash: null, compilerVersion: dependencies.compiler.version }, sourceRange: null, sourceTimeMapping: null, preparationBindingHash: null, audio: null, pictureTreatment: { kind: "slate", purpose: "intentional", text } });
      } else {
        const descriptor = descriptorByPayload.get(payload.payloadId);
        if (!descriptor || descriptor.owner.kind !== "visual_only_block" || descriptor.owner.blockId !== block.id || payload.source.kind === "media_reference" && descriptor.mediaReferenceId !== payload.source.mediaReferenceId || !exactPageDescriptor(payload, descriptor) || !exactWordlessStillDescriptor(payload, descriptor) || authoredSelectionMismatch(timing.selectedSourceRange, descriptor)) {
          diagnostics.push(diagnostic("MISSING_OCCURRENCE_BINDING", "The visual-only source does not have an exact descriptor for this block and payload.", entity("block", block.id, "occurrenceResolutions"), undefined, ["rebind_media"]));
        } else {
          if (payload.audioPolicy !== "mute" && !verifiedSourceAudioStream(descriptor)) diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "Enabled visual-only source audio has no single verified audio stream.", entity("occurrence", descriptor.payloadId, "sourceAudioStreamMappings"), undefined, ["rebind_media"]));
          const requirementKey = descriptor.preparedMediaRequirementKey;
          const binding = requirementKey ? prepared.get(requirementKey) : undefined;
          const authoredSelection = timing.selectedSourceRange;
          const selected: FrameRangeV2 | null = authoredSelection
            ? { startFrame: authoredSelection.startFrame, endFrame: safe(BigInt(authoredSelection.startFrame) + BigInt(authoredSelection.durationFrames), "visual-only selected range end") }
            : null;
          const isClip = payload.pictureKind === "clip";
          if (!isClip && payload.audioPolicy !== "mute") diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "A held still frame cannot carry source audio; use mute or choose a clip.", entity("block", block.id, "audioPolicy"), undefined, ["repair_document"]));
          const sourceIn = selected?.startFrame ?? descriptor.occurrenceSourceInFrame;
          const available = isClip
            ? selected ?? { startFrame: descriptor.logicalSourceBounds.startFrame, endFrame: descriptor.logicalSourceBounds.endFrame }
            : { startFrame: sourceIn, endFrame: safe(BigInt(sourceIn) + 1n, "still source end") };
          const fixedDuration = timing.placementDuration && fromWire(timing.placementDuration);
          const requiredEnd = fixedDuration && timing.placementDuration
            ? safe(BigInt(sourceIn) + BigInt(sourceFramesForDurationV2(timing.placementDuration, descriptor.logicalSourceBounds.frameRate)), "fixed hold source end")
            : available.endFrame;
          const exactDuration = fixedDuration || (isClip && requiredEnd
            ? sourceDurationInSeconds(requiredEnd - sourceIn, descriptor.logicalSourceBounds.frameRate)
            : sourceDurationInSeconds(1, descriptor.logicalSourceBounds.frameRate));
          const deliveredSourceFrames = isClip ? range.endFrame - range.startFrame : 1;
          const p5Range = preparationRange(sourceIn, exactDuration, transitionHandles.get(payload.payloadId));
          const stillIntent = stillPreparationIntent(payload.pictureKind, payload.framingPolicy, payload.articlePresentation ? undefined : dependencies.authoringDefaults.imageBackground);
          if (!requiredEnd || !Number.isSafeInteger(sourceIn) || sourceIn < descriptor.logicalSourceBounds.startFrame || sourceIn >= descriptor.logicalSourceBounds.endFrame || requiredEnd > available.endFrame || requiredEnd > descriptor.logicalSourceBounds.endFrame) {
            const required = { startFrame: sourceIn, endFrame: requiredEnd ?? available.endFrame };
            requirements.push({ occurrenceKey: occurrenceKey(descriptor), payloadId: payload.payloadId, mediaReferenceId: descriptor.mediaReferenceId, requirementKey, requestedRange: p5Range, sourceRange: available, recordRange: range, requiredSourceRange: required, sourceSufficiency: "insufficient", ...(stillIntent ? { stillIntent } : {}), ...(descriptor.selectedPage ? { selectedPage: descriptor.selectedPage } : {}) });
            diagnostics.push(diagnostic("SOURCE_INSUFFICIENT", "The visual-only source does not cover its exact selected duration.", entity("media_reference", descriptor.mediaReferenceId, "sourceSufficiency"), { kind: "source_sufficiency", requiredRange: required, availableRange: available }, ["prepare_media"]));
          } else {
            const required = { startFrame: sourceIn, endFrame: requiredEnd };
            const sufficient = required.startFrame >= available.startFrame && required.endFrame <= available.endFrame;
            requirements.push({ occurrenceKey: occurrenceKey(descriptor), payloadId: payload.payloadId, mediaReferenceId: descriptor.mediaReferenceId, requirementKey, requestedRange: p5Range, sourceRange: available, recordRange: range, requiredSourceRange: required, sourceSufficiency: sufficient ? "sufficient" : "insufficient", ...(stillIntent ? { stillIntent } : {}), ...(descriptor.selectedPage ? { selectedPage: descriptor.selectedPage } : {}) });
            if (!sufficient) diagnostics.push(diagnostic("SOURCE_INSUFFICIENT", "The visual-only source does not cover its exact selected duration.", entity("media_reference", descriptor.mediaReferenceId, "sourceSufficiency"), { kind: "source_sufficiency", requiredRange: required, availableRange: available }, ["prepare_media"]));
            if (!binding) {
              if (requirePrepared) diagnostics.push(diagnostic("PREPARATION_HASH_MISMATCH", "The visual-only occurrence has no verified preparation binding.", entity("occurrence", descriptor.payloadId, requirementKey ?? "preparedMedia"), undefined, ["prepare_media"]));
            } else if (!validPreparedBinding(descriptor, binding, dependencies.timeline.frameRate, p5Range) || !backgroundBindingMatches(binding, stillIntent, dependencies.timeline)) {
              diagnostics.push(diagnostic("PREPARATION_HASH_MISMATCH", "The visual-only preparation binding does not match its source identity, mapping, target rate or decoded samples.", entity("occurrence", descriptor.payloadId, requirementKey ?? "preparedMedia"), undefined, ["prepare_media"]));
            } else {
              try {
                const sourceId = deliveredSourceId(descriptor, binding);
                const delivered = deliveredRangeForOriginalRange(descriptor, binding.timeMapping, sourceIn, deliveredSourceFrames);
                const common = { documentId: document.id, blockId: block.id, sequenceId: null, slotId: null, payloadId: payload.payloadId, overlayEventId: null, sourceId, originalSourceHash: descriptor.sourceSnapshot.contentHash, deliveredSourceHash: binding.verification.deliveredHash, timingMapHash: null, compilerVersion: dependencies.compiler.version };
                const pictureTreatment = mediaStillTreatment(payload.pictureKind, payload.articlePresentation ? "contain" : payload.framingPolicy, dependencies.authoringDefaults.imageMotionDefault, payload.articlePresentation ? { mode: "none" } : payload.imageMotion, stillIntent);
                const bars = encodedBarsIntent(dependencies.authoringDefaults.hideEncodedBars === true, payload.pictureKind, payload.framingPolicy, pictureTreatment);
                rowEvents.push({ eventId, kind: "primary_visual", trackId: dependencies.roles.primaryRootTrackId, trackRole: "primary_root", recordRange: range, provenance: common, sourceRange: delivered, sourceTimeMapping: binding.timeMapping, preparationBindingHash: sha256CanonicalJson(binding), audio: null, ...(pictureTreatment ? { pictureTreatment } : {}), ...(bars ? { encodedBars: bars } : {}) });
                if (payload.audioPolicy !== "mute" && isClip) {
                  const sourceAudioTrack = dependencies.roles.sourceAudioTrackIds[0];
                  if (!sourceAudioTrack || !dependencies.tracks.some((track) => track.id === sourceAudioTrack && track.kind === "audio")) throw new RangeError("enabled source audio requires a configured audio track");
                  rowEvents.push(makeSourceAudioEvent(dependencies, descriptor, binding, payload.audioPolicy, range, sourceIn, exactDuration, common, stableId(`source-audio:${eventId}`), sourceAudioTrack));
                }
              } catch (error) {
                diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", error instanceof Error ? error.message : String(error), entity("occurrence", descriptor.payloadId, "sourceFrameMap"), undefined, ["rebind_media", "prepare_media"]));
              }
            }
          }
        }
      }
      // Planning-only callers do not consume prepared source audio. The transition
      // delivery attestation, however, must retain the independently verified
      // picture AND its base audio; a failed audio binding still blocks the row.
      if (!requirePrepared && !attestPreparedAudio && rowEvents.some((event) => event.kind === "source_audio")) rowEvents.splice(0);
      if (diagnostics.slice(rowDiagnosticStart).some((item) => item.severity === "blocking" || item.severity === "error")) continue;
      events.push(...rowEvents);
      continue;
    }
    const rowDiagnosticStart = diagnostics.length;
    const resolutionStart = sequenceResolutions.length;
    const rowEvents: TimelineEventV2[] = [];
    const block = row.block;
    const sequence = block.primaryVisualSequence;
    if (!sequence) continue;
    const rowProjection = projection.rows.find((item) => item.blockId === block.id);
    const rowStart = row.startFrame;
    const rowEnd = safe(BigInt(rowStart) + BigInt(row.durationFrames), "row end");
    const absoluteToken = (tokenId: string): number | null => {
      const frame = row.tokenFrames.get(tokenId);
      return frame === undefined ? null : safe(BigInt(rowStart) + BigInt(frame), "token frame");
    };
    const evidenceHash = "verification" in row.map ? sha256CanonicalJson(row.map) : null;
    const provenanceEvidence = "verification" in row.map && evidenceHash ? boundaryEvidenceOutputFieldsV2(row.map, evidenceHash) : {};
    const resolvedEdges = new Map<string, { time: Fraction; frame: number; kind: "word_start" | "word_end" | "media_end"; precision: VisualSequenceResolutionV2["alignmentPrecision"] }>();
    const recordEvidence = (entityId: string, kind: BoundaryEvidenceV2["kind"], time: Fraction, frame: number, precision: BoundaryEvidenceV2["precision"], relatedTokenId?: string): void => {
      if (!evidenceHash && kind !== "word_end") return;
      const localFrameTime = frac(BigInt(frame - rowStart) * BigInt(dependencies.timeline.frameRate.denominator), BigInt(dependencies.timeline.frameRate.numerator));
      if (boundaryEvidence.some((item) => item.entityId === entityId && item.kind === kind && item.relatedTokenId === relatedTokenId && item.boundaryEvidenceHash === (evidenceHash ?? undefined) && sameJson(item.inputTime, wireOrThrow(time, "boundary input time")))) return;
      boundaryEvidence.push({ entityId, kind, inputTime: wireOrThrow(time, "boundary input time"), resolvedRecordFrame: frame, delta: wireOrThrow(sub(localFrameTime, time), "boundary delta"), precision, ...provenanceEvidence, ...(relatedTokenId ? { relatedTokenId } : {}) });
    };
    const resolveWord = (anchor: WordBoundaryAnchorV2, ownerId: string, path: string): number | null => {
      const token = row.tokenTimes.get(anchor.tokenId);
      const time = anchor.affinity === "before" ? token?.start : token?.evidenced ? token.end : null;
      if (!time) {
        if (evidenceHash) diagnostics.push(diagnostic("BOUNDARY_EVIDENCE_REQUIRED", `Occurrence ${ownerId} requires token ${anchor.tokenId} ${anchor.affinity === "before" ? "onset (before)" : "audible end (after)"}; no substitute edge is permitted.`, entity("block", block.id, path), undefined, ["refresh_timing", "manual_review"]));
        return null;
      }
      const frame = safe(BigInt(rowStart) + BigInt(framesAt(time, rateFraction(dependencies.timeline.frameRate))), "word boundary frame");
      const kind = anchor.affinity === "after" ? "word_end" as const : "word_start" as const;
      const precision = anchor.affinity === "after" ? "audible_word" as const : "verified_onset" as const;
      resolvedEdges.set(ownerId, { time, frame, kind, precision });
      recordEvidence(ownerId, kind, time, frame, precision, anchor.tokenId);
      return frame;
    };
    if (evidenceHash) {
      recordEvidence(sequence.id, "row_start", frac(0n, 1n), rowStart, "unknown");
      recordEvidence(sequence.id, "row_end", frac(BigInt(row.map.audio!.durationSamples), BigInt(row.map.audio!.sampleRate)), rowEnd, "unknown");
    }
    const explicitAfter = sequence.slots.some((slot) => slot.kind === "return" ? slot.inpoint?.affinity === "after" : slot.boundaryBefore.kind === "audible_word_end");
    if (evidenceHash || explicitAfter) {
      for (const slot of sequence.slots) {
        const anchor = slot.kind === "return" ? slot.inpoint : "anchor" in slot.boundaryBefore ? slot.boundaryBefore.anchor : null;
        if (anchor) resolveWord(anchor, slot.id, `/activeDraft/blocks/${document.activeDraft.blocks.indexOf(block)}/primaryVisualSequence/slots/${sequence.slots.indexOf(slot)}/${slot.kind === "return" ? "inpoint" : "boundaryBefore/anchor"}`);
      }
      for (const overlay of block.overlayEvents) for (const edge of ["start", "end"] as const) {
        const point = overlay.timing[edge];
        if (point?.kind === "word" || point?.kind === "audible_word_end") resolveWord(point.anchor, overlay.id, `/activeDraft/blocks/${document.activeDraft.blocks.indexOf(block)}/overlayEvents/${block.overlayEvents.indexOf(overlay)}/timing/${edge}`);
      }
      for (const item of document.activeDraft.supportingItems) if (item.role === "editor_note" && item.placement.kind === "point") {
        const point = item.placement.anchor;
        if ((point.kind === "word" || point.kind === "audible_word_end") && point.anchor.blockId === block.id) resolveWord(point.anchor, item.id, `/activeDraft/supportingItems/${document.activeDraft.supportingItems.indexOf(item)}/placement/anchor`);
      }
      if (diagnostics.some((item) => item.entity.id === block.id && item.severity === "blocking")) continue;
      const exactOrdered = sequence.slots.flatMap((slot) => resolvedEdges.has(slot.id) ? [resolvedEdges.get(slot.id)!] : []);
      let previousTime = frac(0n, 1n); let previousFrame = rowStart;
      const rowDuration = frac(BigInt(row.map.audio!.durationSamples), BigInt(row.map.audio!.sampleRate));
      for (const edge of exactOrdered) {
        if (compare(edge.time, previousTime) <= 0 || compare(edge.time, rowDuration) >= 0 || edge.frame <= previousFrame || edge.frame >= rowEnd) diagnostics.push(diagnostic("COLLAPSED_BOUNDARY", "Authored structural edges must strictly increase in exact time and frame and precede row end.", entity("block", block.id, "primaryVisualSequence"), undefined, ["refresh_timing", "repair_document"]));
        previousTime = edge.time; previousFrame = edge.frame;
      }
      if (diagnostics.some((item) => item.entity.id === block.id && item.severity === "blocking")) continue;
    }
    const returnFrames = new Map<string, number | null>();
    for (const slot of sequence.slots) if (slot.kind === "return") returnFrames.set(slot.id, slot.inpoint ? resolveWord(slot.inpoint, slot.id, `/activeDraft/blocks/${document.activeDraft.blocks.indexOf(block)}/primaryVisualSequence/slots/${sequence.slots.indexOf(slot)}/inpoint`) : null);
    const unresolvedReturns = sequence.slots.filter((slot): slot is ReturnSlot => slot.kind === "return")
      .filter((returned) => returned.inpoint === null || returnFrames.get(returned.id) === null);
    if (unresolvedReturns.length > 0) {
      for (const returned of unresolvedReturns) if (!evidenceHash || !returned.inpoint) diagnostics.push(diagnostic(
        "STALE_ANCHOR",
        "A structural return requires a current exact word inpoint; the child cannot silently extend to row end.",
        entity("block", block.id, "primaryVisualSequence/returns"),
        { kind: "anchor_issue", anchorId: returned.id, reason: "stale" },
        ["repair_document", "refresh_timing"],
      ));
      continue;
    }
    const gapRows = speechCutCompiler ? dependencies.narrationQuietGapEvidence?.filter((item) => item.blockId === block.id) : undefined;
    const gapRow = gapRows?.length === 1 ? gapRows[0] : undefined;
    const gapAudio = row.map.audio;
    const quietPairs = gapRow && gapAudio && gapRow.audioHash === row.map.audioHash && gapRow.timingHash === row.map.timingHash &&
      gapRow.audio.sampleRate === gapAudio.sampleRate && gapRow.audio.channels === gapAudio.channels &&
      gapRow.audio.durationSamples === gapAudio.durationSamples ? gapRow.tokenPairs : [];
    const slotStarts = new Map<string, number>();
    for (const slot of sequence.slots) {
      if (slot.kind === "return") continue;
      let start: number | null = slot.boundaryBefore.kind === "row_start" ? rowStart
        : slot.boundaryBefore.kind === "spoken_word" || slot.boundaryBefore.kind === "audible_word_end" ? resolveWord(slot.boundaryBefore.anchor, slot.id, `/activeDraft/blocks/${document.activeDraft.blocks.indexOf(block)}/primaryVisualSequence/slots/${sequence.slots.indexOf(slot)}/boundaryBefore`)
          : null;
      if (speechCutCompiler && start !== null && slot.boundaryBefore.kind === "spoken_word" && slot.relation.kind === "sequential" && slot.payload.kind === "visual" && slot.playoutPolicy === "match_structural_interval") {
        const previous = sequence.slots[sequence.slots.indexOf(slot) - 1];
        const previousRoot = previous?.kind === "return"
          ? sequence.slots.find((candidate) => candidate.kind === "content" && candidate.id === previous.parentSlotId)
          : previous;
        const returnFrame = previous?.kind === "return" ? returnFrames.get(previous.id) : undefined;
        if (previousRoot?.kind === "content" && previousRoot.relation.kind !== "cutaway" && previousRoot.payload.kind === "visual" && previousRoot.playoutPolicy === "match_structural_interval") {
          const spoken = spokenTokensV2(block);
          const anchorId = slot.boundaryBefore.anchor.tokenId;
          const index = spoken.findIndex((token) => token.id === anchorId);
          const priorId = index > 0 ? spoken[index - 1]!.id : null;
          const prior = priorId ? row.tokenTimes.get(priorId) : null;
          const incoming = row.tokenTimes.get(anchorId)?.start;
          const rate = rateFraction(dependencies.timeline.frameRate);
          const previousVisualFrame = Math.max(resolvedEdges.get(previousRoot.id)?.frame ?? slotStarts.get(previousRoot.id) ?? rowStart, returnFrame ?? rowStart);
          const earliestCut = Math.min(start, previousVisualFrame + 1);
          if (returnFrame != null && returnFrame > start) {
            diagnostics.push(diagnostic("COLLAPSED_BOUNDARY", "The authored return follows the incoming picture boundary.", entity("block", block.id, "primaryVisualSequence"), undefined, ["repair_document", "refresh_timing"]));
          } else if (prior?.evidenced && prior.end) {
            const uncertainty = "verification" in row.map && row.map.verification.method === "measured_audio_boundaries/v1" ? fromWire(row.map.verification.audibleEndUncertainty) : null;
            const safeEnd = uncertainty ? add(prior.end, uncertainty) : prior.end;
            const priorEnd = safe(BigInt(rowStart) + BigInt(framesAt(safeEnd, rateFraction(dependencies.timeline.frameRate))), "previous word end frame");
            if (!incoming || compare(safeEnd, incoming) > 0 || priorEnd > start ||
                (uncertainty && uncertainty.n > 0n && compare(safeEnd, incoming) === 0)) {
              diagnostics.push(speechCutTimingWarning(slot.id));
            } else {
              const candidate = Math.max(start - 3, priorEnd, earliestCut);
              if (candidate === start) diagnostics.push(speechCutTimingWarning(slot.id));
              start = candidate;
            }
          } else if (index > 0) {
            const pairs = quietPairs.filter((pair) => pair.afterTokenId === anchorId);
            const pair = pairs.length === 1 ? pairs[0] : undefined;
            const window = pair?.status === "detected" && pair.reason === "unique_terminal_quiet_run" ? pair.quietWindow : null;
            if (window && pair && gapAudio && prior?.start && incoming && pair.beforeTokenId === priorId) {
              const sampleRate = BigInt(gapAudio.sampleRate);
              const onsetSample = (time: Fraction) => ceil(time.n * sampleRate, time.d);
              const duration = window.endSample - window.startSample;
              if (BigInt(pair.onsetWindow.startSample) === onsetSample(prior.start) &&
                  BigInt(pair.onsetWindow.endSample) === onsetSample(incoming) &&
                  window.startSample > pair.onsetWindow.startSample && window.endSample === pair.onsetWindow.endSample &&
                  window.endSample < gapAudio.durationSamples && duration === window.durationSamples &&
                  duration === pair.gapDurationSamples && BigInt(duration) * 1000n >= 30n * sampleRate) {
                const lower = rowStart + framesAt(frac(BigInt(window.startSample), sampleRate), rate);
                // Stay strictly inside the half-open quiet sample interval.
                const upper = rowStart + framesAt(frac(BigInt(window.endSample), sampleRate), rate) - 1;
                const candidate = Math.max(start - 3, lower, earliestCut);
                if (candidate <= upper && candidate < start) start = candidate;
              }
            }
            if (start === resolvedEdges.get(slot.id)?.frame) {
              diagnostics.push(speechCutTimingWarning(slot.id));
            }
          }
        }
      }
      if (slot.boundaryBefore.kind === "previous_media_end") {
        const controllingSlotId = slot.boundaryBefore.controllingSlotId;
        const controlled = sequence.slots.find((candidate) => candidate.kind === "content" && candidate.id === controllingSlotId);
        if (controlled?.kind === "content" && controlled.payload.kind === "visual" && controlled.payload.pictureKind === "clip" && controlled.playoutPolicy === "complete_logged_clip") {
          const desc = descriptorByPayload.get(controlled.payload.payloadId);
          const authoredSourceIn = controlled.payload.sourceUsage?.sourceInFrame;
          if (desc && authoredSourceIn === desc.occurrenceSourceInFrame) {
            const sourceRate = rateFraction(desc.logicalSourceBounds.frameRate);
            const targetRate = rateFraction(dependencies.timeline.frameRate);
            const selection = controlled.payload.selectedSourceRange;
            const endFrame = selection ? selection.startFrame + selection.durationFrames : desc.logicalSourceBounds.endFrame;
            const remaining = BigInt(endFrame - desc.occurrenceSourceInFrame);
            if (remaining > 0n) {
              const duration = frac(remaining * sourceRate.d, sourceRate.n);
              const frames = safe(ceil(duration.n * targetRate.n, duration.d * targetRate.d), "complete clip frames");
              const priorStart = slotStarts.get(controlled.id);
              if (priorStart !== undefined) {
                start = safe(BigInt(priorStart) + BigInt(frames), "media-end boundary");
                const exactAbsoluteTime = add(frac(BigInt(priorStart) * BigInt(targetRate.d), targetRate.n), duration);
                const exactRowTime = frac(BigInt(rowStart) * BigInt(targetRate.d), targetRate.n);
                const exactLocalTime = sub(exactAbsoluteTime, exactRowTime);
                const relation = wordRelationAt(row, exactLocalTime);
                const resolvedLocalTime = frac(BigInt(start - rowStart) * BigInt(targetRate.d), targetRate.n);
                const precision = relation.wordRelation === "between_words" ? "between_words" : "verification" in row.map ? relation.wordRelation === "at_word_start" ? "verified_onset" : relation.wordRelation === "at_word_end" || relation.wordRelation === "inside_word" ? "audible_word" : "unknown" : relation.wordRelation === "at_word_start" || relation.wordRelation === "inside_word" ? row.map.precision === "audible_word_marks" ? "audible_word" : "next_word_derived" : "unknown";
                if (evidenceHash) resolvedEdges.set(slot.id, { time: exactLocalTime, frame: start, kind: "media_end", precision });
                boundaryEvidence.push({
                  entityId: slot.id,
                  kind: "media_end",
                  ...provenanceEvidence,
                  inputTime: wireOrThrow(exactLocalTime, "media-end input time"),
                  resolvedRecordFrame: start,
                  delta: wireOrThrow(sub(resolvedLocalTime, exactLocalTime), "media-end boundary delta"),
                  precision,
                  wordRelation: relation.wordRelation,
                  relatedTokenId: relation.relatedTokenId,
                });
              }
            }
          } else diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "A media-end boundary requires its exact source-in and complete logged-clip descriptor.", entity("slot", slot.id, "boundaryBefore"), undefined, ["rebind_media"]));
        } else {
          diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "A media-end boundary must follow a complete logged clip.", entity("slot", slot.id, "boundaryBefore"), undefined, ["repair_document"]));
        }
      }
      if (start === null) {
        diagnostics.push(diagnostic("STALE_ANCHOR", "A structural boundary has no current exact timing.", entity("slot", slot.id, `/activeDraft/blocks/${block.id}/primaryVisualSequence`), { kind: "anchor_issue", anchorId: slot.id, reason: "stale" }, ["repair_document", "refresh_timing"]));
      } else slotStarts.set(slot.id, start);
    }
    const content = sequence.slots.filter((slot): slot is ContentSlot => slot.kind === "content");
    const roots = content.filter((slot) => slot.relation.kind === "base" || slot.relation.kind === "sequential");
    let unresolvedSourceCut = false;
    // Work backwards so a later shot's final start determines the earlier shot's duration.
    if (speechCutCompiler) for (let index = roots.length - 1; index >= 0; index--) {
      const slot = roots[index]!;
      const edge = resolvedEdges.get(slot.id);
      const candidate = slotStarts.get(slot.id);
      if (edge?.kind !== "word_start" || candidate === undefined || candidate >= edge.frame) continue;
      let start = candidate;
      if (slot.payload.kind === "visual" && slot.payload.pictureKind === "clip") {
        const descriptor = descriptorByPayload.get(slot.payload.payloadId);
        if (!descriptor) unresolvedSourceCut = true;
        const next = roots[index + 1];
        const end = next ? slotStarts.get(next.id) : rowEnd;
        if (descriptor && end !== undefined) {
          const selection = slot.payload.selectedSourceRange;
          const logicalEnd = descriptor.logicalSourceBounds.endFrame;
          const availableEnd = selection ? Math.min(selection.startFrame + selection.durationFrames, logicalEnd) : logicalEnd;
          while (start < edge.frame) {
            const requiredEnd = requiredSourceEnd(descriptor, end - start, dependencies.timeline.frameRate);
            if (requiredEnd !== null && requiredEnd <= availableEnd) break;
            start++;
          }
          if (start !== candidate) diagnostics.push(speechCutTimingWarning(slot.id, true));
        }
      }
      slotStarts.set(slot.id, start);
      if (start === edge.frame) continue;
      edge.precision = "between_words";
      const evidence = boundaryEvidence.find((item) => item.entityId === slot.id && item.kind === "word_start");
      if (evidence) {
        evidence.resolvedRecordFrame = start;
        const local = frac(BigInt(start - rowStart) * BigInt(dependencies.timeline.frameRate.denominator), BigInt(dependencies.timeline.frameRate.numerator));
        evidence.delta = wireOrThrow(sub(local, edge.time), "boundary delta");
        evidence.precision = "between_words";
      }
    }
    const children = content.filter((slot): slot is CutawaySlot => slot.relation.kind === "cutaway");
    const rangeBySlot = new Map<string, FrameRangeV2>();
    roots.forEach((slot, index) => {
      const start = slotStarts.get(slot.id);
      const next = roots[index + 1] ? slotStarts.get(roots[index + 1]!.id) : rowEnd;
      if (start !== undefined && next !== undefined) rangeBySlot.set(slot.id, { startFrame: start, endFrame: next });
    });
    for (const child of children) {
      const start = slotStarts.get(child.id);
      const siblings = children.filter((candidate) => candidate.relation.parentSlotId === child.relation.parentSlotId);
      const childIndex = siblings.findIndex((candidate) => candidate.id === child.id);
      const returnSlot = sequence.slots.find((candidate): candidate is ReturnSlot => candidate.kind === "return" && candidate.parentSlotId === child.relation.parentSlotId);
      const next = siblings[childIndex + 1] ? slotStarts.get(siblings[childIndex + 1]!.id)
        : returnSlot?.inpoint ? returnFrames.get(returnSlot.id) : null;
      const rowEndFallback = returnSlot?.inpoint === null ? null : rowEnd;
      const end = next ?? rowEndFallback;
      if (start !== undefined && end !== null && end !== undefined) rangeBySlot.set(child.id, { startFrame: start, endFrame: end });
    }
    for (const range of rangeBySlot.values()) if (range.startFrame >= range.endFrame) diagnostics.push(diagnostic("COLLAPSED_BOUNDARY", "Two authored boundaries collapse to the same or reversed record frame.", entity("block", block.id, "primaryVisualSequence"), { kind: "anchor_issue", anchorId: block.id, reason: "collapsed" }, ["repair_document", "refresh_timing"]));
    const badRow = diagnostics.some((item) => item.entity.id === block.id && item.severity === "blocking");
    if (badRow) continue;
    if (authoringGeometry?.rowId === block.id && !unresolvedSourceCut &&
        content.every((slot) => rangeBySlot.has(slot.id))) {
      for (const [id, range] of rangeBySlot) authoringGeometry.ranges.set(id, {
        startFrame: range.startFrame - rowStart, endFrame: range.endFrame - rowStart,
      });
    }
    for (const slot of content) {
      const range = rangeBySlot.get(slot.id);
      if (!range) continue;
      const isChild = slot.relation.kind === "cutaway";
      const trackId = isChild ? dependencies.roles.childTrackIds[0] : dependencies.roles.primaryRootTrackId;
      if (!trackId && requirePrepared) {
        diagnostics.push(diagnostic("TRACK_ROLE_COLLISION", "A content slot requires a configured track for its structural role.", entity("slot", slot.id, "roles")));
        continue;
      }
      const structuralTrack = trackId ?? "media-needs";
      const structuralRole = isChild ? "child" as const : "primary_root" as const;
      const payload = slot.payload;
      const payloadId = payload.kind === "on_camera" ? null : payload.payloadId;
      const descriptor = payloadId ? descriptorByPayload.get(payloadId) : undefined;
      const still = payload.kind === "on_camera" ? effectivePresenterStill(document, dependencies) : null;
      const common: TimelineEventV2["provenance"] = {
        documentId: document.id,
        blockId: block.id,
        sequenceId: sequence.id,
        slotId: slot.id,
        payloadId,
        overlayEventId: null,
        sourceId: descriptor?.mediaReferenceId ?? null,
        originalSourceHash: descriptor?.sourceSnapshot.contentHash ?? still?.contentHash ?? null,
        deliveredSourceHash: null,
        timingMapHash: row.map.timingHash, ...provenanceEvidence,
        compilerVersion: dependencies.compiler.version,
      };
      const eventId = stableId(`event:${document.id}:${block.id}:${slot.id}:${payloadId ?? "presenter"}`);
      let emittedEvent: TimelineEventV2 | null = null;
      let occurrenceRange: FrameRangeV2 | null = null;
      let mapping: PreparationTimeMappingV1 | null = null;
      let requirementKey: string | null = null;
      let presenterChoice: VisualSequenceResolutionV2["presenterChoice"] = "not_applicable";
      if (payload.kind === "on_camera") {
        if (payload.presenterChoiceId !== null) {
          presenterChoice = "recorded";
          const alignment = dependencies.presenterAlignmentResolutions.find((item) => item.slotId === slot.id && item.takeId === payload.presenterChoiceId);
          diagnostics.push(diagnostic(
            "MIGRATION_REVIEW_REQUIRED",
            alignment
              ? "A recorded presenter alignment is present, but this compiler has no qualified recorded-media provider; the generic still fallback is suppressed."
              : "The selected recorded presenter take has no matching verified alignment; the generic still fallback is suppressed.",
            entity("slot", slot.id, "presenterChoiceId"),
            undefined,
            ["manual_review"],
          ));
        } else {
          presenterChoice = "temporary_still";
          const profile = dependencies.authoringDefaults.presenterFraming;
          const framing = payload.framing ?? "wide";
          const presenterCrop = profile && (!profile.stillContentHash || profile.stillContentHash === still?.contentHash)
            ? { framing, ...profile[framing] }
            : undefined;
          emittedEvent = { eventId, kind: "placeholder", trackId: structuralTrack, trackRole: structuralRole, recordRange: range, provenance: common, sourceRange: null, sourceTimeMapping: null, preparationBindingHash: null, audio: null, pictureTreatment: { kind: "still", reference: still!, composition: { framingPolicy: "contain", horizontalAlignment: "center", verticalAlignment: "center", backgroundColor: "#000000", motionPreset: "none", ...(presenterCrop ? { presenterCrop } : {}) } } };
          diagnostics.push(diagnostic("TEMPORARY_PRESENTER_STILL", "On Camera uses the effective temporary presenter still.", entity("slot", slot.id, "presenterStill"), undefined, ["REPLACE_TEMPORARY_PRESENTER"], "warning"));
        }
      } else if (payload.kind === "undefined" || payload.kind === "visual" && (payload.pictureKind === "intentional_placeholder" || payload.pictureKind === "unresolved_visual")) {
        const intentional = payload.kind === "visual" && payload.pictureKind === "intentional_placeholder";
        const quotePlaceholder = payload.kind === "visual" && payload.pictureKind === "unresolved_visual" &&
          block.overlayEvents.some(({ quoteBox }) => quoteBox?.researchQuoteUseId && quoteBox.backgroundPayloadId === payload.payloadId);
        const forced = dependencies.build.forcePreviewVisuals === true && dependencies.build.buildClass === "preview";
        const pictureTreatment = payload.kind === "undefined"
          ? { kind: "slate" as const, purpose: "undefined" as const, text: payload.description }
          : { kind: "slate" as const, purpose: intentional ? "intentional" as const : "unresolved" as const, text: payload.source.kind === "intentional_placeholder" ? payload.source.text : payload.source.kind === "unresolved_visual" ? payload.source.description : "Visual request unresolved" };
        if (intentional || quotePlaceholder || forced) emittedEvent = { eventId, kind: "placeholder", trackId: structuralTrack, trackRole: structuralRole, recordRange: range, provenance: common, sourceRange: null, sourceTimeMapping: null, preparationBindingHash: null, audio: null, pictureTreatment };
        if (!intentional && !quotePlaceholder) diagnostics.push(diagnostic("VISUAL_UNDEFINED", "A requested visual remains undefined for this build.", entity("slot", slot.id, "payload"), undefined, ["repair_document"], "blocking"));
      } else if (!descriptor || descriptor.owner.kind !== "primary_slot" || descriptor.owner.sequenceId !== sequence.id || descriptor.owner.slotId !== slot.id || payload.source.kind === "media_reference" && descriptor.mediaReferenceId !== payload.source.mediaReferenceId || !exactPageDescriptor(payload, descriptor) || payload.pictureKind === "clip" && !authoredClipPinMatches(payload, descriptor) ||
        payload.kind === "visual" && payload.selectedSourceRange !== undefined && (
          payload.selectedSourceRange.startFrame !== descriptor.occurrenceSourceInFrame ||
          payload.selectedSourceRange.startFrame < descriptor.logicalSourceBounds.startFrame ||
          payload.selectedSourceRange.startFrame + payload.selectedSourceRange.durationFrames > descriptor.logicalSourceBounds.endFrame)) {
        diagnostics.push(diagnostic("MISSING_OCCURRENCE_BINDING", "The visual occurrence has no exact descriptor for this sequence slot and source snapshot.", entity("slot", slot.id, "occurrenceResolutions"), undefined, ["rebind_media"]));
      } else {
        requirementKey = descriptor.preparedMediaRequirementKey;
        if (payload.kind === "visual" && payload.audioPolicy === "quiet" && !verifiedSourceAudioStream(descriptor)) diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "Quiet narration source audio has no single verified audio stream.", entity("occurrence", descriptor.payloadId, "sourceAudioStreamMappings"), undefined, ["rebind_media"]));
        const binding = requirementKey ? prepared.get(requirementKey) : undefined;
        const sourceWindow = structuralSourceWindow(payload, descriptor, range.endFrame - range.startFrame, dependencies.timeline.frameRate);
        const sourceIn = sourceWindow.sourceIn;
        const authored = payload.kind === "visual" ? payload.selectedSourceRange : undefined;
        const available = authored
          ? { startFrame: authored.startFrame, endFrame: authored.startFrame + authored.durationFrames }
          : { startFrame: descriptor.logicalSourceBounds.startFrame, endFrame: descriptor.logicalSourceBounds.endFrame };
        const isClip = payload.pictureKind === "clip";
        const complete = slot.playoutPolicy === "complete_logged_clip" && isClip;
        if (!isClip && payload.audioPolicy === "quiet") diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "A held still frame cannot carry source audio; use mute or choose a clip.", entity("slot", slot.id, "audioPolicy"), undefined, ["repair_document"]));
        const requiredEnd = complete ? available.endFrame : isClip ? sourceWindow.requiredEnd : safe(BigInt(sourceIn) + 1n, "still source end");
        const required = { startFrame: sourceIn, endFrame: requiredEnd ?? available.endFrame };
        const exactDuration = complete && requiredEnd
          ? sourceDurationInSeconds(requiredEnd - sourceIn, descriptor.logicalSourceBounds.frameRate)
          : isClip ? recordDurationInSeconds(range.endFrame - range.startFrame, dependencies.timeline.frameRate) : sourceDurationInSeconds(1, descriptor.logicalSourceBounds.frameRate);
        const deliveredSourceFrames = isClip ? range.endFrame - range.startFrame : 1;
        const p5Range = preparationRange(sourceIn, exactDuration, transitionHandles.get(payloadId!));
        const stillIntent = stillPreparationIntent(payload.pictureKind, payload.framingPolicy, payload.articlePresentation ? undefined : dependencies.authoringDefaults.imageBackground);
        const sufficient = !sourceWindow.beforeLoggedStart && !!requiredEnd && sourceIn >= available.startFrame && sourceIn < available.endFrame && sourceIn >= descriptor.logicalSourceBounds.startFrame && sourceIn < descriptor.logicalSourceBounds.endFrame && requiredEnd <= available.endFrame && requiredEnd <= descriptor.logicalSourceBounds.endFrame;
        requirements.push({ occurrenceKey: occurrenceKey(descriptor), payloadId: payloadId!, mediaReferenceId: descriptor.mediaReferenceId, requirementKey, requestedRange: p5Range, sourceRange: available, recordRange: range, requiredSourceRange: required, sourceSufficiency: sufficient ? "sufficient" : "insufficient", ...(stillIntent ? { stillIntent } : {}), ...(descriptor.selectedPage ? { selectedPage: descriptor.selectedPage } : {}) });
        if (!requiredEnd) diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "The logical source rate or requested source range is invalid.", entity("occurrence", descriptor.payloadId, "sourceFrameMap"), undefined, ["rebind_media"]));
        else if (!sufficient) diagnostics.push(diagnostic("SOURCE_INSUFFICIENT", "The source does not cover the exact requested record duration.", entity("media_reference", descriptor.mediaReferenceId, "sourceSufficiency"), { kind: "source_sufficiency", requiredRange: required, availableRange: available }, ["prepare_media"]));
        if (complete && requiredEnd) {
          const sourceRate = rateFraction(descriptor.logicalSourceBounds.frameRate);
          const exactDuration = frac(BigInt(requiredEnd - sourceIn) * sourceRate.d, sourceRate.n);
          const expectedRecordFrames = safe(ceil(exactDuration.n * BigInt(dependencies.timeline.frameRate.numerator), exactDuration.d * BigInt(dependencies.timeline.frameRate.denominator)), "complete logged clip frames");
          if (range.endFrame - range.startFrame !== expectedRecordFrames) diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "A complete logged clip must use its exact terminal-quantized source duration.", entity("slot", slot.id, "playoutPolicy"), undefined, ["repair_document"]));
        }
        if (!binding) {
          if (requirePrepared) diagnostics.push(diagnostic("PREPARATION_HASH_MISMATCH", "The source descriptor has no matching verified preparation binding.", entity("occurrence", descriptor.payloadId, requirementKey ?? "preparedMedia"), undefined, ["prepare_media"]));
        } else if (!validPreparedBinding(descriptor, binding, dependencies.timeline.frameRate, p5Range) || !backgroundBindingMatches(binding, stillIntent, dependencies.timeline)) {
          diagnostics.push(diagnostic("PREPARATION_HASH_MISMATCH", "The verified preparation binding does not match its source identity, mapping, target rate or decoded samples.", entity("occurrence", descriptor.payloadId, requirementKey ?? "preparedMedia"), undefined, ["prepare_media"]));
        } else if (sufficient && requiredEnd) {
          try {
            occurrenceRange = deliveredRangeForOriginalRange(descriptor, binding.timeMapping, sourceIn, deliveredSourceFrames);
            mapping = binding.timeMapping;
            const pictureTreatment = mediaStillTreatment(payload.pictureKind, payload.articlePresentation ? "contain" : payload.framingPolicy, dependencies.authoringDefaults.imageMotionDefault, payload.articlePresentation ? { mode: "none" } : payload.imageMotion, stillIntent);
            const bars = encodedBarsIntent(dependencies.authoringDefaults.hideEncodedBars === true, payload.pictureKind, payload.framingPolicy, pictureTreatment);
            emittedEvent = { eventId, kind: "primary_visual", trackId: structuralTrack, trackRole: structuralRole, recordRange: range, provenance: { ...common, sourceId: deliveredSourceId(descriptor, binding), deliveredSourceHash: binding.verification.deliveredHash }, sourceRange: occurrenceRange, sourceTimeMapping: binding.timeMapping, preparationBindingHash: sha256CanonicalJson(binding), audio: null, ...(pictureTreatment ? { pictureTreatment } : {}), ...(bars ? { encodedBars: bars } : {}) };
            if (payload.audioPolicy === "quiet" && isClip) {
              const audioTrack = dependencies.roles.sourceAudioTrackIds[0];
              if (!audioTrack || !dependencies.tracks.some((track) => track.id === audioTrack && track.kind === "audio")) throw new RangeError("Quiet source audio requires a configured audio track");
              rowEvents.push(makeSourceAudioEvent(dependencies, descriptor, binding, "quiet", range, sourceIn, exactDuration, common, stableId(`source-audio:${eventId}`), audioTrack));
            }
          } catch (error) {
            diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", error instanceof Error ? error.message : String(error), entity("occurrence", descriptor.payloadId, "sourceFrameMap"), undefined, ["rebind_media", "prepare_media"]));
          }
        }
      }
      if (emittedEvent) rowEvents.push(emittedEvent);
      if (emittedEvent || payload.kind === "on_camera" && payload.presenterChoiceId !== null) {
        const startTime = (evidenceHash || slot.boundaryBefore.kind === "audible_word_end" || speechCutCompiler && slot.boundaryBefore.kind === "spoken_word" ? resolvedEdges.get(slot.id)?.time : null) ?? row.tokenTimes.get(block.tokens.find((token) => row.tokenFrames.get(token.id) === range.startFrame - rowStart)?.id ?? "")?.start ?? frac(BigInt(range.startFrame - rowStart) * BigInt(dependencies.timeline.frameRate.denominator), BigInt(dependencies.timeline.frameRate.numerator));
        const delta = sub(frac(BigInt(range.startFrame - rowStart) * BigInt(dependencies.timeline.frameRate.denominator), BigInt(dependencies.timeline.frameRate.numerator)), startTime);
        sequenceResolutions.push({ documentId: document.id, blockId: block.id, blockRevision: block.version, sequenceId: sequence.id, sequenceVersion: sequence.version, structuralSlotIndex: sequence.slots.findIndex((item) => item.id === slot.id), relation: isChild ? "child" : "root", slotId: slot.id, payloadId, returnSlotId: null, boundaryKind: slot.boundaryBefore.kind === "previous_media_end" ? "media_end" : slot.boundaryBefore.kind === "audible_word_end" ? "word_end" : "word_start", resolvedRecordFrame: range.startFrame, boundaryDelta: wireOrThrow(delta, "sequence boundary delta"), rootRanges: isChild ? [] : [range], childRanges: isChild ? [range] : [], topmostAppearances: emittedEvent ? [{ eventId, recordRange: range }] : [], hostState: payload.kind === "on_camera" ? "on_camera" : "voiceover", visualOrdinal: rowProjection?.slots.find((item) => item.slotId === slot.id)?.humanOrdinal ?? null, eventIds: emittedEvent ? [eventId] : [], sourceRange: occurrenceRange, sourceTimeMapping: mapping, preparationRequirementKey: requirementKey, presenterChoice, ...provenanceEvidence, alignmentPrecision: resolvedEdges.get(slot.id)?.precision === "between_words" ? "between_words" : "verification" in row.map ? resolvedEdges.get(slot.id)?.precision ?? "unknown" : slot.boundaryBefore.kind === "audible_word_end" || row.map.precision === "audible_word_marks" ? "audible_word" : "next_word_derived" });
      }
    }
    for (const returned of sequence.slots.filter((slot) => slot.kind === "return")) {
      const frame = returnFrames.get(returned.id) ?? null;
      const root = roots.find((slot) => slot.id === returned.parentSlotId);
      if (!root) {
        diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "A return must name an existing root slot in this sequence.", entity("slot", returned.id, "primaryVisualSequence"), undefined, ["repair_document"]));
        continue;
      }
      if (frame === null) {
        diagnostics.push(diagnostic("STALE_ANCHOR", "A return requires a current word inpoint; the row cannot safely fall through to its end.", entity("slot", returned.id, "primaryVisualSequence"), { kind: "anchor_issue", anchorId: returned.id, reason: returned.inpoint ? "stale" : "missing" }, ["repair_document", "refresh_timing"]));
        continue;
      }
      sequenceResolutions.push({ documentId: document.id, blockId: block.id, blockRevision: block.version, sequenceId: sequence.id, sequenceVersion: sequence.version, structuralSlotIndex: sequence.slots.findIndex((item) => item.id === returned.id), relation: "return", slotId: null, payloadId: null, returnSlotId: returned.id, boundaryKind: returned.inpoint?.affinity === "after" ? "word_end" : "word_start", resolvedRecordFrame: frame, boundaryDelta: evidenceHash || returned.inpoint?.affinity === "after" ? wireOrThrow(sub(frac(BigInt(frame - rowStart) * BigInt(dependencies.timeline.frameRate.denominator), BigInt(dependencies.timeline.frameRate.numerator)), resolvedEdges.get(returned.id)!.time), "return delta") : { numerator: 0, denominator: 1 }, rootRanges: [], childRanges: [], topmostAppearances: [], hostState: "voiceover", visualOrdinal: null, eventIds: [], sourceRange: null, sourceTimeMapping: null, preparationRequirementKey: null, presenterChoice: "not_applicable", ...provenanceEvidence, alignmentPrecision: evidenceHash ? resolvedEdges.get(returned.id)!.precision : "audible_word" });
    }
    const overlayPlacements = new Map<string, ReturnType<typeof resolveTimedPlacementV2>>();
    const resolveOverlay = (overlay: NarrationBlockV2["overlayEvents"][number], visiting: Set<string>): ReturnType<typeof resolveTimedPlacementV2> => {
      const prior = overlayPlacements.get(overlay.id);
      if (prior) return prior;
      const anchorTimes: Record<string, RationalTime> = {};
      for (const [tokenId, value] of row.tokenTimes) {
        const token = block.tokens.find((item) => item.id === tokenId);
        if (!token) continue;
        const anchor = { blockId: block.id, tokenId, affinity: "before" as const, quotedWord: token.value, anchorVersion: block.version };
        const before = value.start ? wire(value.start) : null;
        if (value.start && before) anchorTimes[placementAnchorKeyV2({ kind: "word", anchor })] = before;
        if (value.evidenced && value.end) anchorTimes[placementAnchorKeyV2({ kind: "audible_word_end", anchor: { ...anchor, affinity: "after" } })] = wireOrThrow(value.end, "overlay audible end");
      }
      for (const edge of ["start", "end"] as const) {
        const point = overlay.timing[edge];
        if ((point?.kind === "word" || point?.kind === "audible_word_end") && isWordAnchorCurrentV2(point.anchor, block)) {
          const observation = row.tokenTimes.get(point.anchor.tokenId);
          const observed = point.anchor.affinity === "before" ? observation?.start : observation?.evidenced ? observation.end : null;
          if (observed) anchorTimes[placementAnchorKeyV2(point)] = wireOrThrow(observed, "authored overlay edge");
        }
      }
      if (evidenceHash) {
        for (const edge of ["start", "end"] as const) {
          const point = overlay.timing[edge];
          if (!point) continue;
          if (point.kind === "between_blocks") {
            const beforeIndex = document.activeDraft.blocks.findIndex((item) => item.id === point.beforeBlockId);
            const afterIndex = document.activeDraft.blocks.findIndex((item) => item.id === point.afterBlockId);
            const rowIndex = document.activeDraft.blocks.indexOf(block);
            if (afterIndex === beforeIndex + 1 && beforeIndex === rowIndex - 1 && afterIndex === rowIndex) anchorTimes[placementAnchorKeyV2(point)] = { numerator: 0, denominator: 1 };
            if (afterIndex === beforeIndex + 1 && beforeIndex === rowIndex && afterIndex === rowIndex + 1) anchorTimes[placementAnchorKeyV2(point)] = audioDurationWire(row.map.audio!);
          } else if (point.kind === "event_edge" && !visiting.has(point.eventId)) {
            const target = block.overlayEvents.find((item) => item.id === point.eventId);
            if (target) {
              const resolved = overlayPlacements.get(target.id) ?? resolveOverlay(target, new Set([...visiting, overlay.id]));
              if (resolved.interval) anchorTimes[placementAnchorKeyV2(point)] = resolved.interval[point.edge];
            }
          }
        }
      }
      const result = resolveTimedPlacementV2(overlay.timing, { document, blockId: block.id, rowBounds: { start: { numerator: 0, denominator: 1 }, end: audioDurationWire(row.map.audio!) }, anchorTimes });
      overlayPlacements.set(overlay.id, result);
      return result;
    };
    // Resolve picture overlays first for background checks and V4 collisions.
    const pictureOverlays = block.overlayEvents.filter((overlay) => !overlay.quoteBox && !overlay.lowerThird && !overlay.table);
    const titleOverlays = block.overlayEvents.filter((overlay) => overlay.quoteBox || overlay.lowerThird || overlay.table);
    const overlays = [...pictureOverlays, ...titleOverlays];
    // Resolve an overlay's event-edge dependencies first, depth first in resolveOverlay's own order and with the same
    // visiting set, so its recursion meets only cached results and a long chain cannot overflow the stack.
    const overlaysById = new Map(block.overlayEvents.map((overlay) => [overlay.id, overlay]));
    const resolveWithDependencies = (root: NarrationBlockV2["overlayEvents"][number]): ReturnType<typeof resolveTimedPlacementV2> => {
      const path = new Set([root.id]);
      const stack = [{ overlay: root, edge: 0 }];
      while (stack.length) {
        const frame = stack[stack.length - 1]!;
        const point = frame.edge < 2 ? frame.overlay.timing[frame.edge === 0 ? "start" : "end"] : undefined;
        if (frame.edge < 2) {
          frame.edge += 1;
          const target = evidenceHash && point?.kind === "event_edge" && !path.has(point.eventId) ? overlaysById.get(point.eventId) : undefined;
          if (target && !overlayPlacements.has(target.id)) {
            path.add(target.id);
            stack.push({ overlay: target, edge: 0 });
          }
          continue;
        }
        stack.pop();
        if (stack.length) path.delete(frame.overlay.id);
        resolveOverlay(frame.overlay, path);
      }
      return overlayPlacements.get(root.id)!;
    };
    for (const overlay of overlays) {
      const placement = resolveWithDependencies(overlay);
      if (placement.status !== "resolved" || !placement.interval) {
        diagnostics.push(diagnostic("STALE_ANCHOR", placement.diagnostics[0]?.message ?? "Overlay has no exact interval.", entity("overlay_event", overlay.id, "overlayEvents"), { kind: "anchor_issue", anchorId: overlay.id, reason: "stale" }, ["repair_document", "refresh_timing"]));
        continue;
      }
      const start = safe(BigInt(rowStart) + BigInt(framesAt(fromWire(placement.interval.start)!, rateFraction(dependencies.timeline.frameRate))), "overlay start");
      const end = safe(BigInt(rowStart) + BigInt(framesAt(fromWire(placement.interval.end)!, rateFraction(dependencies.timeline.frameRate))), "overlay end");
      if (start >= end) {
        diagnostics.push(diagnostic("COLLAPSED_BOUNDARY", "Overlay boundaries collapse after frame quantization.", entity("overlay_event", overlay.id, "overlayEvents"), { kind: "anchor_issue", anchorId: overlay.id, reason: "collapsed" }, ["repair_document"]));
        continue;
      }
      recordEvidence(overlay.id, "independent_timing", fromWire(placement.interval.start)!, start, "unknown");
      recordEvidence(overlay.id, "independent_timing", fromWire(placement.interval.end)!, end, "unknown");
      const range = { startFrame: start, endFrame: end };
      if (overlay.quoteBox || overlay.lowerThird || overlay.table) {
        const lowerThird = overlay.lowerThird;
        const table = overlay.table;
        const name = table ? "EV24 Table" : lowerThird ? "EV24 Lower Third" : "Quote box";
        if (lowerThird && lowerThird.values.badgeOverrideAssetId !== null) {
          if (requirePrepared) diagnostics.push(diagnostic("LOWER_THIRD_CUSTOM_BADGE_UNAVAILABLE", "Custom badges are unavailable. Choose the built-in badge before building.", entity("overlay_event", overlay.id, "lowerThird/values/badgeOverrideAssetId"), undefined, ["repair_document"]));
          continue;
        }
        if (lowerThird && end - start < EV24_MINIMUM_FRAMES) {
          if (requirePrepared) diagnostics.push(diagnostic("LOWER_THIRD_TOO_SHORT", `EV24 Lower Third spans ${end - start} frames. Select at least ${EV24_MINIMUM_FRAMES} frames of narration.`, entity("overlay_event", overlay.id, "timing"), undefined, ["repair_document"]));
          continue;
        }
        if (table && end - start < EV24_TABLE_MINIMUM_FRAMES) {
          if (requirePrepared) diagnostics.push(diagnostic("TABLE_TOO_SHORT", `EV24 Table spans ${end - start} frames. Select at least ${EV24_TABLE_MINIMUM_FRAMES} frames of narration.`, entity("overlay_event", overlay.id, "timing"), undefined, ["repair_document"]));
          continue;
        }
        if (!graphicsTrack) {
          if (requirePrepared) diagnostics.push(diagnostic("TRACK_ROLE_COLLISION", `${name} requires one configured V4 video track in overlayTrackIds.`, entity("overlay_event", overlay.id, "roles.overlayTrackIds")));
          continue;
        }
        if (lowerThird && requirePrepared && !wallCountdownPlanning &&
          lowerThirdTemplateMismatch(lowerThird.templateRevision, dependencies.lowerThirdTemplateRevision)) continue;
        if (table && requirePrepared && !wallCountdownPlanning &&
          dependencies.tableTemplateRevision !== EV24_TABLE_SETTING_HASH) continue;
        const placedEvents = [...events, ...rowEvents];
        const backgroundProblem = overlay.quoteBox
          ? quoteBoxBackgroundProblem(overlay.quoteBox, overlay.id, authoredPayloadById, descriptorByPayload, placedEvents, dependencies.tracks, graphicsTrack, range)
          : null;
        if (backgroundProblem) {
          diagnostics.push(backgroundProblem);
          if (backgroundProblem.severity === "blocking" || backgroundProblem.severity === "error") continue;
        }
        if (placedEvents.some((event) => event.trackId === graphicsTrack.id &&
          event.recordRange.startFrame < end && start < event.recordRange.endFrame)) {
          diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", `This ${name.toLowerCase()} overlaps another graphic on V4. Adjust the graphic range.`, entity("overlay_event", overlay.id, "timing"), undefined, ["repair_document"]));
          continue;
        }
        const eventId = stableId(`event:${document.id}:${block.id}:${overlay.id}:${overlay.payload.payloadId}`);
        const provenance: TimelineEventV2["provenance"] = {
          documentId: document.id,
          blockId: block.id,
          sequenceId: null,
          slotId: null,
          payloadId: null,
          overlayEventId: overlay.id,
          sourceId: null,
          originalSourceHash: null,
          deliveredSourceHash: null,
          timingMapHash: row.map.timingHash,
          ...provenanceEvidence,
          compilerVersion: dependencies.compiler.version,
        };
        rowEvents.push({
          eventId,
          kind: table ? "table" : lowerThird ? "lower_third" : "quote_box",
          trackId: graphicsTrack.id,
          trackRole: "overlay",
          recordRange: range,
          provenance,
          sourceRange: null,
          sourceTimeMapping: null,
          preparationBindingHash: null,
          audio: null,
          pictureTreatment: null,
          ...(table ? { table: structuredClone(table) } : lowerThird ? { lowerThird: structuredClone(lowerThird) } : { quoteBox: structuredClone(overlay.quoteBox!) }),
          ...(overlay.quoteBox && overlay.backgroundEffect?.enabled
            ? { backgroundEffect: structuredClone(overlay.backgroundEffect) } : {}),
        });
        if (table?.values.highlightWord && requirePrepared && !wallCountdownPlanning) {
          diagnostics.push(diagnostic("TABLE_HIGHLIGHT_WORD_UNAPPLIED", "The Table highlight word is not applied yet. Highlighted rows remain lit for the whole clip.", entity("overlay_event", overlay.id, "table/values/highlightWord"), undefined, ["none"], "warning"));
        }
        continue;
      }
      const descriptor = descriptorByPayload.get(overlay.payload.payloadId);
      if (!descriptor || descriptor.owner.kind !== "overlay_event" || descriptor.owner.blockId !== block.id || descriptor.owner.overlayEventId !== overlay.id || overlay.payload.source.kind === "media_reference" && descriptor.mediaReferenceId !== overlay.payload.source.mediaReferenceId || !exactPageDescriptor(overlay.payload, descriptor) || overlay.payload.pictureKind === "clip" && !authoredClipPinMatches(overlay.payload, descriptor)) {
        diagnostics.push(diagnostic("MISSING_OCCURRENCE_BINDING", "The overlay has no verified source descriptor.", entity("overlay_event", overlay.id, "occurrenceResolutions"), undefined, ["rebind_media"]));
        continue;
      }
      const binding = descriptor.preparedMediaRequirementKey ? prepared.get(descriptor.preparedMediaRequirementKey) : undefined;
      if (overlay.payload.audioPolicy === "quiet" && !verifiedSourceAudioStream(descriptor)) diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "Quiet overlay source audio has no single verified audio stream.", entity("overlay_event", overlay.id, "sourceAudioStreamMappings"), undefined, ["rebind_media"]));
      const selected = overlay.payload.sourceUsage?.sourceOutFrame !== undefined ? overlay.payload.selectedSourceRange : undefined;
      const available = selected ? { startFrame: selected.startFrame, endFrame: selected.startFrame + selected.durationFrames } :
        { startFrame: descriptor.logicalSourceBounds.startFrame, endFrame: descriptor.logicalSourceBounds.endFrame };
      const sourceWindow = structuralSourceWindow(overlay.payload, descriptor, end - start, dependencies.timeline.frameRate);
      const sourceIn = sourceWindow.sourceIn;
      const isClip = overlay.payload.pictureKind === "clip";
      if (!isClip && overlay.payload.audioPolicy === "quiet") {
        diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "A held still frame cannot carry source audio; use mute or choose a clip.", entity("overlay_event", overlay.id, "audioPolicy"), undefined, ["repair_document"]));
        continue;
      }
      const requiredEnd = isClip ? sourceWindow.requiredEnd : safe(BigInt(sourceIn) + 1n, "still source end");
      const required = { startFrame: sourceIn, endFrame: requiredEnd ?? available.endFrame };
      const exactDuration = isClip ? recordDurationInSeconds(end - start, dependencies.timeline.frameRate) : sourceDurationInSeconds(1, descriptor.logicalSourceBounds.frameRate);
      const deliveredSourceFrames = isClip ? end - start : 1;
      const p5Range = preparationRange(sourceIn, exactDuration);
      const stillIntent = stillPreparationIntent(overlay.payload.pictureKind, overlay.payload.framingPolicy, overlay.payload.articlePresentation ? undefined : dependencies.authoringDefaults.imageBackground);
      const sufficient = !sourceWindow.beforeLoggedStart && !!requiredEnd && sourceIn >= available.startFrame && sourceIn < available.endFrame && sourceIn >= descriptor.logicalSourceBounds.startFrame && sourceIn < descriptor.logicalSourceBounds.endFrame && requiredEnd <= available.endFrame && requiredEnd <= descriptor.logicalSourceBounds.endFrame;
      requirements.push({ occurrenceKey: occurrenceKey(descriptor), payloadId: overlay.payload.payloadId, mediaReferenceId: descriptor.mediaReferenceId, requirementKey: descriptor.preparedMediaRequirementKey, requestedRange: p5Range, sourceRange: available, recordRange: range, requiredSourceRange: required, sourceSufficiency: sufficient ? "sufficient" : "insufficient", ...(stillIntent ? { stillIntent } : {}), ...(descriptor.selectedPage ? { selectedPage: descriptor.selectedPage } : {}) });
      if (!requiredEnd) {
        diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "The overlay source mapping cannot resolve its exact interval.", entity("overlay_event", overlay.id, "sourceFrameMap"), undefined, ["rebind_media"]));
        continue;
      }
      if (!sufficient) {
        diagnostics.push(diagnostic("SOURCE_INSUFFICIENT", "The overlay source does not cover its exact record interval.", entity("media_reference", descriptor.mediaReferenceId, "sourceSufficiency"), { kind: "source_sufficiency", requiredRange: required, availableRange: available }, ["prepare_media"]));
        continue;
      }
      if (!binding) {
        if (requirePrepared) diagnostics.push(diagnostic("PREPARATION_HASH_MISMATCH", "The overlay has no verified preparation binding.", entity("overlay_event", overlay.id, "preparedMedia"), undefined, ["prepare_media"]));
        continue;
      }
      if (!validPreparedBinding(descriptor, binding, dependencies.timeline.frameRate, p5Range) || !backgroundBindingMatches(binding, stillIntent, dependencies.timeline)) {
        diagnostics.push(diagnostic("PREPARATION_HASH_MISMATCH", "The overlay preparation binding does not match its source identity, mapping, target rate or decoded samples.", entity("occurrence", descriptor.payloadId, descriptor.preparedMediaRequirementKey ?? "preparedMedia"), undefined, ["prepare_media"]));
        continue;
      }
      const delivered = deliveredRangeForOriginalRange(descriptor, binding.timeMapping, sourceIn, deliveredSourceFrames);
      if (requirePrepared && overlay.payload.audioPolicy === "quiet" && !dependencies.roles.sourceAudioTrackIds[0]) {
        diagnostics.push(diagnostic("TRACK_ROLE_COLLISION", "Quiet overlay source audio requires a configured source-audio track.", entity("overlay_event", overlay.id, "roles")));
        continue;
      }
      const eventId = stableId(`event:${document.id}:${block.id}:${overlay.id}:${overlay.payload.payloadId}`);
      const provenance: TimelineEventV2["provenance"] = { documentId: document.id, blockId: block.id, sequenceId: null, slotId: null, payloadId: overlay.payload.payloadId, overlayEventId: overlay.id, sourceId: deliveredSourceId(descriptor, binding), originalSourceHash: descriptor.sourceSnapshot.contentHash, deliveredSourceHash: binding.verification.deliveredHash, timingMapHash: row.map.timingHash, ...provenanceEvidence, compilerVersion: dependencies.compiler.version };
      let pictureTreatment: TimelineEventV2["pictureTreatment"];
      try {
        pictureTreatment = mediaStillTreatment(overlay.payload.pictureKind, overlay.payload.articlePresentation ? "contain" : overlay.payload.framingPolicy, dependencies.authoringDefaults.imageMotionDefault, overlay.payload.articlePresentation ? { mode: "none" } : overlay.payload.imageMotion, stillIntent);
      } catch (error) {
        diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", error instanceof Error ? error.message : String(error), entity("overlay_event", overlay.id, "pictureTreatment"), undefined, ["repair_document"]));
        continue;
      }
      const bars = encodedBarsIntent(dependencies.authoringDefaults.hideEncodedBars === true, overlay.payload.pictureKind, overlay.payload.framingPolicy, pictureTreatment);
      rowEvents.push({ eventId, kind: "overlay_visual", trackId: dependencies.roles.overlayTrackIds[0] ?? "media-needs", trackRole: "overlay", recordRange: range, provenance, sourceRange: delivered, sourceTimeMapping: binding.timeMapping, preparationBindingHash: sha256CanonicalJson(binding), audio: null, ...(pictureTreatment ? { pictureTreatment } : {}), ...(bars ? { encodedBars: bars } : {}) });
      if (overlay.payload.audioPolicy === "quiet" && requirePrepared) {
        const audioTrack = dependencies.roles.sourceAudioTrackIds[0];
        if (!audioTrack || !dependencies.tracks.some((track) => track.id === audioTrack && track.kind === "audio")) diagnostics.push(diagnostic("TRACK_ROLE_COLLISION", "Quiet overlay source audio requires a configured audio track.", entity("overlay_event", overlay.id, "roles")));
        else {
          try { rowEvents.push(makeSourceAudioEvent(dependencies, descriptor, binding, "quiet", range, sourceIn, exactDuration, provenance, stableId(`source-audio:${eventId}`), audioTrack)); }
          catch (error) { diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", error instanceof Error ? error.message : String(error), entity("overlay_event", overlay.id, "sourceAudio"), undefined, ["rebind_media", "prepare_media"])); }
        }
      }
    }
    for (const evidence of "verification" in row.map ? [] : row.map.tokens) {
      const frame = absoluteToken(evidence.tokenId);
      const time = fromWire(evidence.startTime);
      if (frame === null || !time) continue;
      const exactRecordTime = frac(BigInt(frame) * BigInt(dependencies.timeline.frameRate.denominator), BigInt(dependencies.timeline.frameRate.numerator));
      const exactTokenRecordTime = add(frac(BigInt(rowStart) * BigInt(dependencies.timeline.frameRate.denominator), BigInt(dependencies.timeline.frameRate.numerator)), time);
      boundaryEvidence.push({
        entityId: evidence.tokenId,
        kind: "word_start",
        inputTime: wireOrThrow(time, "word-start input time"),
        resolvedRecordFrame: frame,
        delta: wireOrThrow(sub(exactRecordTime, exactTokenRecordTime), "word-start boundary delta"),
        precision: !("verification" in row.map) && row.map.precision === "audible_word_marks" ? "audible_word" : evidence.endBasis === "next_word_derived" ? "next_word_derived" : "unknown",
      });
    }
    if (diagnostics.slice(rowDiagnosticStart).some((item) => (item.severity === "blocking" || item.severity === "error") && item.code !== "VISUAL_UNDEFINED")) {
      const recordedResolutions = sequenceResolutions.slice(resolutionStart).filter((item) => item.presenterChoice === "recorded");
      sequenceResolutions.splice(resolutionStart);
      sequenceResolutions.push(...recordedResolutions);
    } else events.push(...rowEvents);
  }
  const expectedPayloadIds = new Set<string>();
  for (const block of document.activeDraft.blocks) {
    if ("resolveCut" in block && block.resolveCut) continue;
    if (block.type === "visual_only") for (const visual of [block, ...block.additionalVisuals ?? []]) {
      if (visual.payload.pictureKind === "wall_of_text") continue;
      if (visual.payload.source.kind !== "intentional_placeholder" && visual.payload.source.kind !== "unresolved_visual") expectedPayloadIds.add(visual.payload.payloadId);
    }
    if (block.type === "narration" && block.state === "active") {
      for (const slot of block.primaryVisualSequence?.slots ?? []) if (slot.kind === "content" && slot.payload.kind === "visual" && slot.payload.pictureKind !== "intentional_placeholder" && slot.payload.pictureKind !== "unresolved_visual") expectedPayloadIds.add(slot.payload.payloadId);
      for (const overlay of block.overlayEvents) if (!overlay.quoteBox && !overlay.lowerThird && !overlay.table && overlay.payload.source.kind !== "intentional_placeholder" && overlay.payload.source.kind !== "unresolved_visual") expectedPayloadIds.add(overlay.payload.payloadId);
    }
  }
  const actual = new Set(dependencies.occurrenceResolutions.map((item) => item.payloadId));
  const duplicateDescriptors = dependencies.occurrenceResolutions.map((item) => item.payloadId).filter((id, index, all) => all.indexOf(id) !== index).sort(compareText);
  const missing = [...expectedPayloadIds].filter((id) => !actual.has(id)).sort(compareText);
  const extra = [...actual].filter((id) => !expectedPayloadIds.has(id)).sort(compareText);
  if (duplicateDescriptors.length) diagnostics.push(diagnostic("MISSING_OCCURRENCE_BINDING", "An occurrence payload has more than one source descriptor.", entity("document", document.id, "occurrenceResolutions"), { kind: "occurrence_set_mismatch", missingKeys: [], extraKeys: [...new Set(duplicateDescriptors)] }, ["rebind_media"]));
  if (missing.length || extra.length) diagnostics.push(diagnostic(missing.length ? "MISSING_OCCURRENCE_BINDING" : "EXTRA_OCCURRENCE_BINDING", "Occurrence resolutions do not exactly match required visual payloads.", entity("document", document.id, "occurrenceResolutions"), { kind: "occurrence_set_mismatch", missingKeys: missing, extraKeys: extra }, ["rebind_media"]));
  const firstByRequirementKey = new Map<string, { item: MediaRequirementV2; descriptor: OccurrenceMediaResolutionV2 }>();
  for (const item of requirements) {
    if (!item.requirementKey) continue;
    const descriptor = descriptorByPayload.get(item.payloadId);
    if (!descriptor) continue;
    const first = firstByRequirementKey.get(item.requirementKey);
    if (first && !sameJson(descriptor.selectedPage, first.descriptor.selectedPage)) {
      diagnostics.push(diagnostic("MISSING_OCCURRENCE_BINDING", "Occurrences sharing a preparation requirement must select the same exact Page revision.", entity("occurrence", item.payloadId, item.requirementKey), undefined, ["rebind_media"]));
    } else if (first && (!sameJson(item.requestedRange, first.item.requestedRange)
      || descriptor.mediaReferenceId !== first.descriptor.mediaReferenceId
      || !sameJson(descriptor.sourceSnapshot, first.descriptor.sourceSnapshot)
      || !sameJson(descriptor.sourceFrameMap, first.descriptor.sourceFrameMap))) {
      diagnostics.push(diagnostic("PREPARATION_HASH_MISMATCH", "Occurrences sharing a preparation requirement must agree on source identity, mapping, and requested range.", entity("occurrence", item.payloadId, item.requirementKey), undefined, ["prepare_media"]));
    } else if (!first) firstByRequirementKey.set(item.requirementKey, { item, descriptor });
  }
  validateSourceAudioOverlap(events, diagnostics);
  return { timedRows: built.rows, events, requirements, sequenceResolutions, boundaryEvidence, diagnostics: diagnostics.sort(compareDiagnostic), durationFrames: built.rows.reduce((max, row) => Math.max(max, row.startFrame + row.durationFrames), 0) };
}

function audioDurationWire(audio: NonNullable<NarrationTokenTimingMapV2["audio"]>): RationalTime {
  const reduced = frac(BigInt(audio.durationSamples), BigInt(audio.sampleRate));
  const result = wire(reduced);
  if (!result) throw new RangeError("narration audio duration exceeds rational wire bounds");
  return result;
}
/** Identity equality, not a new source qualification or authorization.
 * The trusted preparer must supply the verified pin and independent source facts.
 */
function exactPageDescriptor(payload: NarratedVisualPayloadV2 | StandaloneVisualPayloadV2, descriptor: OccurrenceMediaResolutionV2): boolean {
  const selected = selectedPageIdentity(payload);
  if (!selected) return descriptor.selectedPage === undefined;
  return descriptor.payloadId === payload.payloadId && descriptor.selectedPage !== undefined &&
    sameJson(selected, descriptor.selectedPage) &&
    descriptor.sourceSnapshot.contentHash === selected.rasterDigest &&
    (descriptor.sourceSnapshot.system === "captured_frame" || descriptor.sourceSnapshot.system === "local_import") &&
    descriptor.sourceFrameMap.decodedPackageFrameCount === 1 &&
    descriptor.logicalSourceBounds.startFrame === 0 && descriptor.logicalSourceBounds.endFrame === 1 &&
    descriptor.occurrenceSourceInFrame === 0 && descriptor.sourceFrameMap.sourceAudioStreamMappings.length === 0;
}

function exactWordlessStillDescriptor(payload: StandaloneVisualPayloadV2, descriptor: OccurrenceMediaResolutionV2): boolean {
  const still = payload.researchStill;
  if (!still) return descriptor.researchStill === undefined;
  const source = descriptor.sourceSnapshot;
  return descriptor.researchStill !== undefined && sameJson(still, descriptor.researchStill) &&
    source.system === "local_import" && source.packageId === descriptor.mediaReferenceId &&
    source.snapshotId.toLowerCase() === still.itemId.toLowerCase() && source.version === still.itemVersion &&
    descriptor.sourceFrameMap.decodedPackageFrameCount === 1 &&
    descriptor.logicalSourceBounds.startFrame === 0 && descriptor.logicalSourceBounds.endFrame === 1 &&
    descriptor.occurrenceSourceInFrame === 0 && descriptor.sourceFrameMap.sourceAudioStreamMappings.length === 0;
}

function occurrenceKey(descriptor: OccurrenceMediaResolutionV2): string { return `${descriptor.owner.kind}:${descriptor.payloadId}`; }
function deliveredSourceId(descriptor: OccurrenceMediaResolutionV2, binding: CompilerDependenciesV2["preparedMedia"][number]): string {
  return stableId(`delivered-source:${descriptor.mediaReferenceId}:${sha256CanonicalJson(binding)}${descriptor.selectedPage ? `:${sha256CanonicalJson(descriptor.selectedPage)}` : ""}`);
}

function sameJson(left: unknown, right: unknown): boolean { return canonicalJson(left) === canonicalJson(right); }
function sameRate(left: RationalRate, right: RationalRate): boolean {
  try { return compare(rateFraction(left), rateFraction(right)) === 0; } catch { return false; }
}
function exactLogicalTimeAtFrame(descriptor: OccurrenceMediaResolutionV2, frame: number): Fraction {
  const rate = rateFraction(descriptor.logicalSourceBounds.frameRate);
  const zero = descriptor.sourceFrameMap.packageFrameZeroLogicalFrame;
  const logged = fromWire(descriptor.sourceFrameMap.loggedTimeAtPackageFrameZero);
  if (!logged || !Number.isSafeInteger(zero) || !Number.isSafeInteger(frame)) throw new RangeError("source logical frame mapping is invalid");
  return add(logged, frac(BigInt(frame - zero) * rate.d, rate.n));
}

function authoredSelectionMismatch(
  selection: VisualOnlyBlockV2["visualOnlyTiming"]["selectedSourceRange"],
  descriptor: OccurrenceMediaResolutionV2 | undefined,
): boolean {
  if (!descriptor) return false;
  if (!selection) return descriptor.selectedSourceRange !== null;
  if (!descriptor.selectedSourceRange) return true;
  const endFrame = selection.startFrame + selection.durationFrames;
  return descriptor.occurrenceSourceInFrame !== selection.startFrame || descriptor.selectedSourceRange.startFrame !== selection.startFrame || descriptor.selectedSourceRange.endFrame !== endFrame;
}

function wordRelationAt(
  row: TimedRow,
  time: Fraction,
): { wordRelation: NonNullable<BoundaryEvidenceV2["wordRelation"]>; relatedTokenId: string | null } {
  const spokenTokens = spokenTokensV2(row.block);
  const words = spokenTokens.flatMap((token) => {
    const timing = row.tokenTimes.get(token.id);
    return timing ? [{ tokenId: token.id, ...timing }] : [];
  });
  const atStart = words.find((word) => word.start && compare(time, word.start) === 0);
  if (atStart) return { wordRelation: "at_word_start", relatedTokenId: atStart.tokenId };
  if ("verification" in row.map) {
    const atEnd = words.find((word) => word.evidenced && word.end && compare(time, word.end) === 0);
    if (atEnd) return { wordRelation: "at_word_end", relatedTokenId: atEnd.tokenId };
  }
  const inside = words.find((word) => word.evidenced && word.end && word.start && compare(time, word.start) > 0 && compare(time, word.end) < 0);
  if (inside) return { wordRelation: "inside_word", relatedTokenId: inside.tokenId };
  for (let index = 0; index + 1 < words.length; index += 1) {
    const previous = words[index]!;
    const next = words[index + 1]!;
    if (next.start && (!("verification" in row.map) || spokenTokens.findIndex((token) => token.id === next.tokenId) === spokenTokens.findIndex((token) => token.id === previous.tokenId) + 1) && previous.evidenced && previous.end && compare(previous.end, time) <= 0 && compare(time, next.start) < 0 && compare(previous.end, next.start) < 0) {
      return { wordRelation: "between_words", relatedTokenId: null };
    }
  }
  return { wordRelation: "derived_or_unknown", relatedTokenId: null };
}

function deliveredRangeForOriginalRange(
  descriptor: OccurrenceMediaResolutionV2,
  mapping: PreparationTimeMappingV1,
  sourceStartFrame: number,
  recordFrames: number,
): FrameRangeV2 {
  const sourceOrigin = fromWire(mapping.sourceOrigin);
  const deliveredOrigin = fromWire(mapping.deliveredOrigin);
  if (!sourceOrigin || !deliveredOrigin) throw new RangeError("preparation origins are not reduced nonnegative rationals");
  const deliveredRate = rateFraction(mapping.deliveredRate);
  const sourceTime = exactLogicalTimeAtFrame(descriptor, sourceStartFrame);
  const deliveredTime = add(deliveredOrigin, sub(sourceTime, sourceOrigin));
  if (compare(deliveredTime, frac(0n, 1n)) < 0) throw new RangeError("mapped delivered source time is negative");
  const startFrame = framesAt(deliveredTime, deliveredRate);
  const endFrame = safe(BigInt(startFrame) + BigInt(recordFrames), "delivered event end frame");
  if (startFrame >= endFrame) throw new RangeError("delivered source interval collapses");
  return { startFrame, endFrame };
}

function effectivePresenterStill(document: ScriptDocumentV2, dependencies: CompilerDependenciesV2): PresenterStillReference {
  return document.scriptSettings?.presenterStillOverride ?? dependencies.authoringDefaults.presenterStill ?? (genericTorso as PresenterStillReference);
}

// Resolve framing once for both pre-preparation intent and emitted treatment.
function stillFramingPolicy(pictureKind: string, framingPolicy: string | undefined): StillFraming | undefined {
  if (pictureKind !== "image" && pictureKind !== "capture" && pictureKind !== "graphic") return undefined;
  const resolved = pictureKind === "image" && framingPolicy === undefined ? "cover" : framingPolicy;
  if (resolved !== "contain" && resolved !== "cover" && resolved !== "native") throw new RangeError("Media-backed still frames require a supported framing policy.");
  return resolved;
}

function stillPreparationIntent(
  pictureKind: string,
  framingPolicy: string | undefined,
  background: AuthoringDefaultsV2["imageBackground"],
): StillPrepIntent | undefined {
  // Historical black needs stay byte-identical, including absence of this field.
  if (background === undefined || background.mode === "black") return undefined;
  const framing = stillFramingPolicy(pictureKind, framingPolicy);
  if (!framing) return undefined;
  return framing === "contain" ? { framingPolicy: framing, background: structuredClone(background) }
    : { framingPolicy: framing };
}

function backgroundBindingMatches(
  binding: CompilerDependenciesV2["preparedMedia"][number],
  intent: StillPrepIntent | undefined,
  timeline: Pick<CompilerDependenciesV2["timeline"], "width" | "height">,
): boolean {
  const expected = intent?.background
    ? { ...intent.background, width: timeline.width, height: timeline.height }
    : undefined;
  return expected === undefined
    ? binding.stillBackground === undefined
    : binding.mode === "derived_cfr" && binding.stillBackground !== undefined
      && sameJson(binding.stillBackground, expected);
}

function mediaStillTreatment(
  pictureKind: string,
  framingPolicy: string | undefined,
  projectDefault: ImageMotionV1 | undefined,
  occurrenceOverride: ImageMotionV1 | undefined,
  intent: StillPrepIntent | undefined,
): TimelineEventV2["pictureTreatment"] {
  if (pictureKind !== "image" && pictureKind !== "capture" && pictureKind !== "graphic") return undefined;
  const resolvedFramingPolicy = stillFramingPolicy(pictureKind, framingPolicy)!;
  const omittedImageFraming = pictureKind === "image" && framingPolicy === undefined;
  const imageMotion = occurrenceOverride ?? projectDefault ?? (omittedImageFraming ? omittedImageFramingMotion : undefined);
  return { kind: "still_frame", pictureKind, framingPolicy: resolvedFramingPolicy, ...(imageMotion ? { imageMotion: structuredClone(imageMotion) } : {}), ...(intent?.background ? { background: intent.background } : {}) };
}

function encodedBarsIntent(
  enabled: boolean,
  pictureKind: string,
  framingPolicy: string | undefined,
  pictureTreatment: TimelineEventV2["pictureTreatment"],
): TimelineEventV2["encodedBars"] {
  if (!enabled) return undefined;
  if (framingPolicy === "cover" || framingPolicy === "native") {
    return { mode: "keep", reason: "explicit_framing" };
  }
  if (pictureKind === "clip") {
    if (framingPolicy === undefined) return { mode: "detect_and_fill" };
    return {
      mode: "keep",
      reason: framingPolicy === "contain" ? "framing_ambiguous" : "explicit_framing",
    };
  }
  if (framingPolicy === "contain") {
    return { mode: "keep", reason: "explicit_framing" };
  }
  if (pictureKind === "image") {
    const motion = pictureTreatment?.kind === "still_frame"
      ? pictureTreatment.imageMotion
      : undefined;
    return {
      mode: "keep",
      reason: motion?.mode === "native_dynamic_zoom"
        ? "motion_route_unproven"
        : "still_route_unproven",
    };
  }
  if (pictureKind === "capture" || pictureKind === "graphic") {
    return { mode: "keep", reason: "unsupported_picture_kind" };
  }
  return undefined;
}

function sourceMappingProblem(descriptor: OccurrenceMediaResolutionV2): string | null {
  try {
    const { startFrame, endFrame, frameRate } = descriptor.logicalSourceBounds;
    const map = descriptor.sourceFrameMap;
    const origin = map.packageFrameZeroLogicalFrame;
    if (!Number.isSafeInteger(startFrame) || !Number.isSafeInteger(endFrame) || startFrame < 0 || endFrame <= startFrame) return "Logical source bounds must be a positive half-open frame interval.";
    if (!Number.isSafeInteger(descriptor.occurrenceSourceInFrame) || descriptor.occurrenceSourceInFrame < startFrame || descriptor.occurrenceSourceInFrame >= endFrame) return "The occurrence source inpoint is outside its logical source bounds.";
    if (!Number.isSafeInteger(origin) || origin < 0 || origin > startFrame) return "The inspected package frame origin does not cover the logical source start.";
    if (!Number.isSafeInteger(map.decodedPackageFrameCount) || map.decodedPackageFrameCount <= 0 || endFrame - origin > map.decodedPackageFrameCount) return "The inspected package frame count does not cover the logical source bounds.";
    if (!sameRate(frameRate, map.decodedPackageFrameRate)) return "The inspected package rate differs from the logical source frame rate.";
    const packagePtsOrigin = fromWire(map.packageVideoPtsOrigin);
    const loggedTimeOrigin = fromWire(map.loggedTimeAtPackageFrameZero);
    if (!packagePtsOrigin || !loggedTimeOrigin || packagePtsOrigin.n < 0n || loggedTimeOrigin.n < 0n) return "Package and logged PTS origins must be exact non-negative rational times.";
    rateFraction(map.packageVideoTimeBase);
    // Sound may open up to one source frame early: Research cuts sound at the exact
    // millisecond and picture at the next frame. Events below trim it to the picture.
    // Measured evidence: sound_starts_too_early in media_preparation_support.py.
    const rate = rateFraction(frameRate);
    for (const stream of map.sourceAudioStreamMappings) {
      const audioOrigin = fromWire(stream.loggedTimeAtPackageOrigin);
      if (audioOrigin && audioOrigin.n < 0n && compare(sub(loggedTimeOrigin, audioOrigin), frac(rate.d, rate.n)) > 0) return "The source sound starts more than one source frame before the first picture.";
    }
    if (!/^sha256:[0-9a-f]{64}$/.test(map.descriptorHash) || !/^sha256:[0-9a-f]{64}$/.test(map.probeHash) || map.probeHash !== descriptor.sourceSnapshot.probeHash) return "The source frame map does not bind the inspected source descriptor and probe.";
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "The source frame map is invalid.";
  }
}

function validPreparedBinding(
  descriptor: OccurrenceMediaResolutionV2,
  binding: CompilerDependenciesV2["preparedMedia"][number],
  targetRate: RationalRate,
  expectedRange: RequestedPreparationRangeV1,
): boolean {
  try {
    const requested = binding.requestedRange;
    const mapping = binding.timeMapping;
    const verification = binding.verification;
    const duration = fromWire(requested.duration);
    const pre = fromWire(requested.preHandle);
    const post = fromWire(requested.postHandle);
    const sourceOrigin = fromWire(mapping.sourceOrigin);
    const deliveredOrigin = fromWire(mapping.deliveredOrigin);
    if (!duration || !pre || !post || !sourceOrigin || !deliveredOrigin || sourceMappingProblem(descriptor)) return false;
    if (!sameJson(requested, expectedRange) || !sameJson(binding.selectedPage, descriptor.selectedPage)) return false;
    if (binding.originalSource.mediaReferenceId !== descriptor.mediaReferenceId || binding.originalSource.contentHash !== descriptor.sourceSnapshot.contentHash || binding.originalSource.probeHash !== descriptor.sourceSnapshot.probeHash) return false;
    if (!sameJson(mapping.sourceFrameMap, descriptor.sourceFrameMap) || !sameRate(mapping.sourceRate, descriptor.logicalSourceBounds.frameRate) || !sameRate(mapping.deliveredRate, targetRate) || !sameRate(binding.targetRate, targetRate) || !sameRate(verification.decodedFrameRate, targetRate)) return false;
    if (!/^sha256:[0-9a-f]{64}$/.test(mapping.mappingHash) || !/^sha256:[0-9a-f]{64}$/.test(verification.deliveredHash) || !/^sha256:[0-9a-f]{64}$/.test(verification.probeHash)) return false;
    const sourceIn = expectedRange.sourceInFrame;
    if (!Number.isSafeInteger(requested.sourceInFrame) || requested.sourceInFrame !== sourceIn) return false;
    const expectedSourceTime = exactLogicalTimeAtFrame(descriptor, requested.sourceInFrame);
    const expectedOrigin = binding.mode === "verified_reuse"
      ? fromWire(descriptor.sourceFrameMap.loggedTimeAtPackageFrameZero)
      : sub(expectedSourceTime, pre);
    if (!expectedOrigin) return false;
    if (compare(expectedOrigin, sourceOrigin) !== 0) return false;
    const preparedDuration = add(add(duration, pre), post);
    const expectedFrames = binding.mode === "verified_reuse"
      ? descriptor.sourceFrameMap.decodedPackageFrameCount
      : safe(ceil(preparedDuration.n * BigInt(targetRate.numerator), preparedDuration.d * BigInt(targetRate.denominator)), "prepared decoded frame count");
    if (!Number.isSafeInteger(verification.decodedFrameCount) || verification.decodedFrameCount !== expectedFrames) return false;
    const deliveredStartTime = add(deliveredOrigin, sub(expectedSourceTime, sourceOrigin));
    if (deliveredStartTime.n < 0n) return false;
    const deliveredStartFrame = framesAt(deliveredStartTime, rateFraction(targetRate));
    const deliveredRecordFrames = safe(ceil(duration.n * BigInt(targetRate.numerator), duration.d * BigInt(targetRate.denominator)), "prepared record frame count");
    if (deliveredStartFrame < 0 || BigInt(deliveredStartFrame) + BigInt(deliveredRecordFrames) > BigInt(verification.decodedFrameCount)) return false;
    if (!Number.isSafeInteger(verification.videoTimeBase.numerator) || !Number.isSafeInteger(verification.videoTimeBase.denominator) || verification.videoTimeBase.numerator <= 0 || verification.videoTimeBase.denominator <= 0) return false;
    if (binding.mode === "derived_cfr") {
      if (deliveredOrigin.n !== 0n || !binding.derivation || binding.derivation.sourceHash !== descriptor.sourceSnapshot.contentHash || binding.derivation.outputHash !== verification.deliveredHash || binding.derivation.toolHash !== binding.profile.toolHash || binding.derivation.profileHash !== binding.profile.profileHash) return false;
    }
    if (binding.mode === "verified_reuse" && (
      !sameRate(mapping.sourceRate, targetRate) ||
      deliveredOrigin.n !== 0n ||
      !sameRate(verification.videoTimeBase, descriptor.sourceFrameMap.packageVideoTimeBase) ||
      verification.deliveredHash !== descriptor.sourceSnapshot.contentHash ||
      verification.probeHash !== descriptor.sourceSnapshot.probeHash ||
      binding.derivation !== undefined
    )) return false;
    return true;
  } catch { return false; }
}

function sourceAudioSamplesForRange(
  descriptor: OccurrenceMediaResolutionV2,
  stream: OccurrenceMediaResolutionV2["sourceFrameMap"]["sourceAudioStreamMappings"][number],
  sourceStartFrame: number,
  exactDuration: Fraction,
): FrameRangeV2 {
  const rate = BigInt(stream.sampleRate);
  if (!Number.isSafeInteger(stream.sampleRate) || stream.sampleRate <= 0) throw new RangeError("source audio sample rate is invalid");
  const origin = fromWire(stream.loggedTimeAtPackageOrigin);
  if (!origin || !fromWire(stream.packagePtsOrigin)) throw new RangeError("source audio PTS origin is invalid");
  const toSample = (time: Fraction): number => {
    const relative = sub(time, origin);
    if (relative.n < 0n) throw new RangeError("requested source audio begins before the verified audio stream origin");
    return safe(ceil(relative.n * rate, relative.d), "source audio sample endpoint");
  };
  const sourceStart = exactLogicalTimeAtFrame(descriptor, sourceStartFrame);
  const startFrame = toSample(sourceStart);
  const endFrame = toSample(add(sourceStart, exactDuration));
  if (startFrame >= endFrame) throw new RangeError("source audio range collapses at exact sample endpoints");
  return { startFrame, endFrame };
}

function verifiedSourceAudioStream(descriptor: OccurrenceMediaResolutionV2): OccurrenceMediaResolutionV2["sourceFrameMap"]["sourceAudioStreamMappings"][number] | null {
  const streams = descriptor.sourceFrameMap.sourceAudioStreamMappings;
  if (streams.length !== 1) return null;
  const stream = streams[0]!;
  return stream.probeHash === descriptor.sourceSnapshot.probeHash && /^sha256:[0-9a-f]{64}$/.test(stream.audioHash) && Number.isSafeInteger(stream.sampleRate) && stream.sampleRate > 0 ? stream : null;
}

function makeSourceAudioEvent(
  dependencies: CompilerDependenciesV2,
  descriptor: OccurrenceMediaResolutionV2,
  binding: CompilerDependenciesV2["preparedMedia"][number],
  policy: "quiet" | "full",
  recordRange: FrameRangeV2,
  sourceStartFrame: number,
  exactDuration: Fraction,
  provenance: TimelineEventV2["provenance"],
  eventId: string,
  trackId: string,
): TimelineEventV2 {
  const stream = verifiedSourceAudioStream(descriptor);
  if (!stream) throw new RangeError("enabled source audio requires exactly one probe-bound source audio stream");
  const verification = binding.verification.sourceAudio;
  const offset = verification.offset ? fromWire(verification.offset) : null;
  const drift = verification.maxDrift ? fromWire(verification.maxDrift) : null;
  if (verification.status !== "aligned" || verification.sampleRate !== stream.sampleRate || !offset || !drift || compare(offset.n < 0n ? frac(-offset.n, offset.d) : offset, frac(1n, 100n)) > 0 || compare(drift, frac(1n, 200n)) > 0) {
    throw new RangeError("enabled source audio lacks exact aligned-stream sample-rate and sync-drift verification");
  }
  const sourceAudio = sourceAudioSamplesForRange(descriptor, stream, sourceStartFrame, exactDuration);
  const gainDb = policy === "quiet" ? dependencies.authoringDefaults.sourceAudioLevelPolicy.quietGainDb : dependencies.authoringDefaults.sourceAudioLevelPolicy.fullGainDb;
  return {
    eventId,
    kind: "source_audio",
    trackId,
    trackRole: "source_audio",
    recordRange,
    provenance: { ...provenance, sourceId: deliveredSourceId(descriptor, binding), originalSourceHash: stream.audioHash, deliveredSourceHash: binding.verification.deliveredHash },
    sourceRange: null,
    sourceTimeMapping: binding.timeMapping,
    preparationBindingHash: sha256CanonicalJson(binding),
    audio: { audioPolicy: policy, levelPolicyVersion: dependencies.authoringDefaults.sourceAudioLevelPolicy.version, gainDb, streamIndex: stream.streamIndex, audioHash: stream.audioHash, sampleRange: sourceAudio },
  };
}

function supportingPointFrame(
  anchor: PointPlacement["anchor"],
  document: ScriptDocumentV2,
  rows: ProgramRow[],
  events: TimelineEventV2[],
  targetRate: RationalRate,
): { frame: number; blockId: string | null; overlayEventId: string | null } | null {
  if (anchor.kind === "word" || anchor.kind === "audible_word_end") {
    const row = rows.find((candidate): candidate is TimedRow => candidate.kind === "narration" && candidate.block.id === anchor.anchor.blockId);
    if (!row || !isWordAnchorCurrentV2(anchor.anchor, row.block)) return null;
    const localFrame = row.tokenFrames.get(anchor.anchor.tokenId);
    if (anchor.anchor.affinity === "before" && localFrame === undefined) return null;
    if (anchor.anchor.affinity === "before") return { frame: safe(BigInt(row.startFrame) + BigInt(localFrame!), "supporting marker frame"), blockId: row.block.id, overlayEventId: null };
    const timing = row.tokenTimes.get(anchor.anchor.tokenId);
    if (!timing?.evidenced || !timing.end) return null;
    const afterFrame = safe(BigInt(row.startFrame) + ceil(timing.end.n * BigInt(targetRate.numerator), timing.end.d * BigInt(targetRate.denominator)), "supporting marker frame");
    return { frame: afterFrame, blockId: row.block.id, overlayEventId: null };
  }
  if (anchor.kind === "event_edge") {
    const event = events.find((candidate) => candidate.provenance.overlayEventId === anchor.eventId && candidate.kind === "overlay_visual");
    if (!event) return null;
    return { frame: anchor.edge === "start" ? event.recordRange.startFrame : event.recordRange.endFrame, blockId: event.provenance.blockId, overlayEventId: anchor.eventId };
  }
  const blocks = document.activeDraft.blocks;
  const beforeIndex = blocks.findIndex((block) => block.id === anchor.beforeBlockId);
  const afterIndex = blocks.findIndex((block) => block.id === anchor.afterBlockId);
  if (beforeIndex < 0 || afterIndex !== beforeIndex + 1) return null;
  const before = rows.find((candidate) => candidate.block.id === anchor.beforeBlockId);
  const after = rows.find((candidate) => candidate.block.id === anchor.afterBlockId);
  if (!before || !after) return null;
  const beforeFrame = before.startFrame + before.durationFrames;
  const afterFrame = after.startFrame;
  if (beforeFrame !== afterFrame) return null;
  return { frame: beforeFrame, blockId: null, overlayEventId: null };
}

function compileSupportingItems(
  document: ScriptDocumentV2,
  dependencies: CompilerDependenciesV2,
  rows: ProgramRow[],
  existingEvents: TimelineEventV2[],
): { items: BuildReportV2["itemResults"]; events: TimelineEventV2[]; diagnostics: BuildDiagnosticV2[] } {
  const items: BuildReportV2["itemResults"] = [];
  const events: TimelineEventV2[] = [];
  const diagnostics: BuildDiagnosticV2[] = [];
  const programmeEnd = rows.reduce((end, row) => Math.max(end, row.startFrame + row.durationFrames), 0);
  // A visual waiting for Attach to words has no place in the programme: leave it out and say so.
  for (const block of document.activeDraft.blocks) {
    if (block.type !== "narration" || block.state !== "active") continue;
    for (const waiting of block.unattachedVisuals ?? []) {
      diagnostics.push(diagnostic(
        "UNATTACHED_VISUAL",
        "A visual in this row is not attached to any words, so it is left out of the build. Use Attach to words to place it.",
        entity("slot", waiting.slotId, `/activeDraft/blocks/${block.id}/unattachedVisuals`),
        { kind: "anchor_issue", anchorId: waiting.slotId, reason: "unplaced" },
        ["reattach_unplaced_item"],
        "warning",
      ));
    }
  }
  for (const item of document.activeDraft.supportingItems) {
    if (item.role === "picture") {
      const reason = item.placement.kind === "unplaced" ? item.placement.reason : "Supporting pictures must be promoted into the primary visual sequence before compilation.";
      items.push({ itemId: item.id, version: item.version, role: item.role, disposition: item.placement.kind === "unplaced" ? "unplaced" : "blocked", recordRange: null, reason });
      diagnostics.push(diagnostic(
        item.placement.kind === "unplaced" ? "UNPLACED_SUPPORTING_ITEM" : "MIGRATION_REVIEW_REQUIRED",
        item.placement.kind === "unplaced" ? "An unplaced active picture blocks ordinary build readiness." : reason,
        entity("supporting_item", item.id, "supportingItems"),
        item.placement.kind === "unplaced" ? { kind: "anchor_issue", anchorId: item.id, reason: "unplaced" } : undefined,
        item.placement.kind === "unplaced" ? ["reattach_unplaced_item"] : ["repair_document"],
      ));
      continue;
    }
    if (item.role === "audio_cue") {
      const reason = "Audio-cue execution is unavailable in this compiler slice; the cue is retained without mixing.";
      items.push({ itemId: item.id, version: item.version, role: item.role, disposition: "blocked", recordRange: null, reason });
      diagnostics.push(diagnostic("MIGRATION_REVIEW_REQUIRED", reason, entity("supporting_item", item.id, "supportingItems"), undefined, ["manual_review"]));
      continue;
    }
    if (item.role === "editor_note") {
      if (item.placement.kind !== "point") {
        const reason = item.placement.kind === "unplaced" ? item.placement.reason : "Editor notes compile only from an exact point anchor.";
        items.push({ itemId: item.id, version: item.version, role: item.role, disposition: "unplaced", recordRange: null, reason });
        diagnostics.push(diagnostic("UNPLACED_SUPPORTING_ITEM", reason, entity("supporting_item", item.id, "supportingItems"), { kind: "anchor_issue", anchorId: item.id, reason: "unplaced" }, ["repair_document"], "warning"));
        continue;
      }
      const point = supportingPointFrame(item.placement.anchor, document, rows, existingEvents, dependencies.timeline.frameRate);
      if (!point) {
        const reason = "The editor-note point is stale or has no exact timeline time; reattach it to a current anchor.";
        items.push({ itemId: item.id, version: item.version, role: item.role, disposition: "unplaced", recordRange: null, reason });
        diagnostics.push(diagnostic("UNPLACED_SUPPORTING_ITEM", reason, entity("supporting_item", item.id, "supportingItems"), { kind: "anchor_issue", anchorId: item.id, reason: "stale" }, ["repair_document", "refresh_timing"], "warning"));
        continue;
      }
      if (point.frame < 0 || point.frame >= programmeEnd) {
        const reason = "This point is at or beyond the exclusive programme end, which cannot be represented without extending playback.";
        items.push({ itemId: item.id, version: item.version, role: item.role, disposition: "unplaced", recordRange: null, reason });
        diagnostics.push(diagnostic("UNPLACED_SUPPORTING_ITEM", reason, entity("supporting_item", item.id, "supportingItems"), { kind: "anchor_issue", anchorId: item.id, reason: "unplaced" }, ["repair_document"], "warning"));
        continue;
      }
      const trackId = dependencies.roles.markerTrackId;
      if (!dependencies.tracks.some((track) => track.id === trackId)) {
        const reason = "No configured marker track can carry this editor note.";
        items.push({ itemId: item.id, version: item.version, role: item.role, disposition: "blocked", recordRange: null, reason });
        diagnostics.push(diagnostic("TRACK_ROLE_COLLISION", reason, entity("track", trackId, "roles.markerTrackId")));
        continue;
      }
      const recordRange = { startFrame: point.frame, endFrame: safe(BigInt(point.frame) + 1n, "editor marker endpoint") };
      const eventId = stableId(`script-marker:${document.id}:${item.id}:${item.version}`);
      const pointRow = rows.find((row): row is TimedRow => row.kind === "narration" && row.block.id === point.blockId);
      events.push({
        eventId,
        kind: "script_marker",
        trackId,
        trackRole: "marker",
        recordRange,
        provenance: {
          documentId: document.id,
          blockId: point.blockId,
          sequenceId: null,
          slotId: null,
          payloadId: null,
          overlayEventId: point.overlayEventId,
          sourceId: null,
          originalSourceHash: null,
          deliveredSourceHash: null,
          timingMapHash: pointRow?.map.timingHash ?? null,
          ...(pointRow && "verification" in pointRow.map ? boundaryEvidenceOutputFieldsV2(pointRow.map, sha256CanonicalJson(pointRow.map)) : {}),
          compilerVersion: dependencies.compiler.version,
        },
        sourceRange: null,
        sourceTimeMapping: null,
        preparationBindingHash: null,
        audio: null,
        marker: { supportingItemId: item.id, text: item.content },
      });
      items.push({ itemId: item.id, version: item.version, role: item.role, disposition: "placed", recordRange, reason: null });
      continue;
    }
    const reason = item.placement.kind === "unplaced" ? item.placement.reason : null;
    // Under dependencies frozen with the report-citation-text marker, an active citation keeps its readable author-entered row in the build report.
    // It is evidence only: no event, source or speech. Earlier frozen builds keep their original report rows byte for byte.
    const retainsCitationText = item.role === "citation" && dependencies.compiler.reportCitationText === "report-citation-text/v1";
    items.push({ itemId: item.id, version: item.version, role: item.role, disposition: item.placement.kind === "unplaced" ? "unplaced" : "omitted", recordRange: null, reason, ...(retainsCitationText ? { content: item.content } : {}) });
  }
  // Retain the exact candidate markers in the blocked build evidence. Resolve
  // cannot deliver two markers on one frame, and neither authored note wins.
  const notesByFrame = new Map<number, BuildReportV2["itemResults"]>();
  for (const item of items) {
    if (item.role !== "editor_note" || item.disposition !== "placed" || !item.recordRange) continue;
    const frame = item.recordRange.startFrame;
    const group = notesByFrame.get(frame);
    if (group) group.push(item);
    else notesByFrame.set(frame, [item]);
  }
  for (const [frame, group] of notesByFrame) {
    if (group.length < 2) continue;
    const ids = group.map((item) => item.itemId).sort(compareText);
    const reason = `Authored editor notes ${ids.join(", ")} conflict at exact frame ${frame}: only one timeline marker can be delivered per frame. Reattach or remove a conflicting note.`;
    diagnostics.push(diagnostic("COLLAPSED_BOUNDARY", reason, entity("supporting_item", ids[0]!, "supportingItems"), undefined, ["manual_review"]));
    for (const item of group) {
      item.disposition = "blocked";
      item.reason = reason;
    }
  }
  return { items, events, diagnostics };
}

/** Project the active Draft's section breaks onto exact programme boundaries.
 * The existing marker envelope carries the authored origin ID (here a section
 * block, not a synthetic supporting item). Keep the event ID stable across edits.
 */
function compileSectionMarkers(
  document: ScriptDocumentV2,
  dependencies: CompilerDependenciesV2,
  rows: ProgramRow[],
  existingEvents: TimelineEventV2[],
): { events: TimelineEventV2[]; diagnostics: BuildDiagnosticV2[] } {
  const events: TimelineEventV2[] = [];
  const diagnostics: BuildDiagnosticV2[] = [];
  const occupied = new Set(existingEvents.filter((event) => event.kind === "script_marker").map((event) => event.recordRange.startFrame));
  const rowsByBlock = new Map<string, ProgramRow[]>();
  for (const row of rows) {
    const group = rowsByBlock.get(row.block.id);
    if (group) group.push(row);
    else rowsByBlock.set(row.block.id, [row]);
  }
  let pending: SectionBlock | undefined;
  let exactSpine = true;
  const target = (section: SectionBlock): EntityReferenceV2 => entity("block", section.id, `/activeDraft/blocks/${section.id}`);
  const unavailable = (section: SectionBlock, message: string, severity: BuildDiagnosticV2["severity"]): void => {
    diagnostics.push(diagnostic("STALE_ANCHOR", message, target(section), undefined, ["manual_review"], severity));
  };
  const empty = (section: SectionBlock): void => unavailable(section, `Section “${section.title}” has no duration-bearing Draft row; its marker was omitted.`, "warning");
  for (const block of document.activeDraft.blocks) {
    if (block.type === "section") {
      if (pending) empty(pending);
      pending = block;
      continue;
    }
    if (block.type !== "visual_only" && !(block.type === "narration" && block.state === "active")) continue;
    const timed = rowsByBlock.get(block.id) ?? [];
    const first = timed[0];
    // A missing primary visual or earlier duration invalidates the start; a
    // later successful row/visual must never stand in for that missing time.
    const exactStart = exactSpine && first && (first.kind !== "visual_only" || !first.visual);
    if (pending) {
      const section = pending;
      pending = undefined;
      if (!section.title.trim()) {
        unavailable(section, "A blank section title cannot name a timeline marker; its marker was omitted.", "warning");
      } else if (!exactStart) {
        unavailable(section, `Section “${section.title}” has no exact timed Draft row start; its marker was omitted.`, "blocking");
      } else if (occupied.has(first.startFrame)) {
        diagnostics.push(diagnostic("COLLAPSED_BOUNDARY", `Section “${section.title}” cannot be marked at exact frame ${first.startFrame}: another timeline marker occupies that frame. Its section marker was omitted.`, target(section), undefined, ["manual_review"]));
      } else {
        occupied.add(first.startFrame);
        events.push({
          eventId: stableId(`section-marker:${document.id}:${section.id}`),
          kind: "script_marker", trackId: dependencies.roles.markerTrackId, trackRole: "marker",
          recordRange: { startFrame: first.startFrame, endFrame: safe(BigInt(first.startFrame) + 1n, "section marker endpoint") },
          provenance: { documentId: document.id, blockId: section.id, sequenceId: null, slotId: null, payloadId: null,
            overlayEventId: null, sourceId: null, originalSourceHash: null, deliveredSourceHash: null, timingMapHash: null,
            compilerVersion: dependencies.compiler.version },
          sourceRange: null, sourceTimeMapping: null, preparationBindingHash: null, audio: null,
          marker: { supportingItemId: section.id, text: section.title },
        });
      }
    }
    if (timed.length !== (block.type === "visual_only" ? 1 + (block.additionalVisuals?.length ?? 0) : 1)) exactSpine = false;
  }
  if (pending) empty(pending);
  return { events, diagnostics };
}

/** The first programme frame of a production note's own target, or null when the target is not in the programme. */
function productionNoteFrame(
  anchor: FrozenProductionNoteV2["anchor"], document: ScriptDocumentV2, rows: ProgramRow[], events: TimelineEventV2[],
): number | null {
  const blocks = document.activeDraft.blocks;
  const rowStart = (blockId: string): number | null => rows.find((row) => row.block.id === blockId)?.startFrame ?? null;
  // A section break or a gap has no time of its own: it is where the next timed row starts.
  const nextStart = (index: number): number | null =>
    blocks.slice(index).map((block) => rowStart(block.id)).find((frame) => frame !== null) ?? null;
  if (anchor.kind === "between_blocks") {
    const index = blocks.findIndex((block) => block.id === anchor.beforeBlockId);
    return index > 0 && blocks[index - 1]!.id === anchor.afterBlockId ? nextStart(index) : null;
  }
  if (anchor.kind === "block") {
    const index = blocks.findIndex((block) => block.id === anchor.blockId);
    return blocks[index]?.type === "section" ? nextStart(index) : rowStart(anchor.blockId);
  }
  if (anchor.kind === "card") {
    const block = blocks.find(candidate => candidate.id === anchor.blockId);
    const overlay = block?.type === "narration" && block.overlayEvents.some(event =>
      event.id === anchor.cardId && event.payload.kind === "visual" && event.payload.pictureKind === "graphic");
    const starts = events.filter(({ provenance }) => provenance.blockId === anchor.blockId &&
      (overlay ? provenance.overlayEventId === anchor.cardId :
        provenance.slotId === anchor.cardId || provenance.overlayEventId === null && provenance.payloadId === anchor.cardId))
      .map((event) => event.recordRange.startFrame);
    return starts.length ? Math.min(...starts) : null;
  }
  const row = rows.find((candidate): candidate is TimedRow => candidate.kind === "narration" && candidate.block.id === anchor.blockId);
  if (!row) return null;
  const start = row.block.tokens.findIndex((token) => token.id === anchor.startTokenId);
  if (start < 0) return null;
  const end = row.block.tokens.findIndex((token) => token.id === anchor.endTokenId);
  // Words are timed on the whole recording. An accepted Resolve trim starts it later and can end it sooner.
  const head = narrationTrimV2(row.block, row.map.audio!.audioHash).startFrame ?? 0;
  const timed = row.block.tokens.flatMap((token, index) => {
    const frame = row.tokenFrames.get(token.id);
    return frame === undefined ? [] : [{ index, frame: frame - head }];
  });
  if (end < start) return null;
  const heard = timed.filter(({ frame }, n) => frame < row.durationFrames && (timed[n + 1]?.frame ?? row.durationFrames) > 0);
  const own = heard.find(({ index }) => index >= start && index <= end);
  if (own) return row.startFrame + Math.max(own.frame, 0);
  if (timed.some(({ index }) => index >= start && index <= end)) return null; // Its words were trimmed away.
  // A stage direction is not spoken, so its note goes to the next spoken word, or to the row's end.
  const next = heard.find(({ index }) => index > end);
  return row.startFrame + (next ? Math.max(next.frame, 0) : row.durationFrames - 1);
}

/** One point marker for each frozen production note, on frames no other marker uses.
 * The event ID holds only the document and the thread, so a rebuild finds the same marker. */
function compileProductionNotes(
  document: ScriptDocumentV2, dependencies: CompilerDependenciesV2, rows: ProgramRow[], existing: TimelineEventV2[], programmeEnd: number,
): { events: TimelineEventV2[]; diagnostics: BuildDiagnosticV2[] } {
  const events: TimelineEventV2[] = [];
  const diagnostics: BuildDiagnosticV2[] = [];
  const taken = new Set(existing.filter((event) => event.kind === "script_marker").map((event) => event.recordRange.startFrame));
  const omit = (note: FrozenProductionNoteV2, reason: string): void => {
    const title = note.note.split(/[\r\n]+/u).map((line) => line.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim()).find(Boolean) ?? "Untitled";
    diagnostics.push(diagnostic("PRODUCTION_NOTE_OMITTED",
      `Production note “${title.slice(0, 80).replace(/\p{Surrogate}/gu, "")}” ${reason}`,
      entity("supporting_item", note.threadId, `productionNotes/${note.threadId}`), undefined, ["none"], "warning"));
  };
  const placed: { note: FrozenProductionNoteV2; frame: number }[] = [];
  for (const note of dependencies.productionNotes ?? []) {
    const frame = note.status === "attached" ? productionNoteFrame(note.anchor, document, rows, existing) : null;
    if (note.status === "stale") omit(note, "has lost its place in the script, so it has no marker. Reattach or resolve it.");
    else if (frame === null || frame < 0 || frame >= programmeEnd) omit(note, "is on something that is not in the built video, so it has no marker.");
    else placed.push({ note, frame });
  }
  for (const { note, frame: wanted } of placed.sort((a, b) => a.frame - b.frame)) {
    let frame = wanted;
    while (frame < programmeEnd && taken.has(frame)) frame++;
    if (frame >= programmeEnd) for (frame = wanted; taken.has(frame);) frame--;
    if (frame < 0) { omit(note, "has no free frame, so it has no marker."); continue; }
    taken.add(frame);
    events.push({
      eventId: stableId(`production-note:${document.id}:${note.threadId}`),
      kind: "script_marker", trackId: dependencies.roles.markerTrackId, trackRole: "marker",
      recordRange: { startFrame: frame, endFrame: safe(BigInt(frame) + 1n, "production note endpoint") },
      provenance: { documentId: document.id, blockId: null, sequenceId: null, slotId: null, payloadId: null,
        overlayEventId: null, sourceId: null, originalSourceHash: null, deliveredSourceHash: null, timingMapHash: null,
        compilerVersion: dependencies.compiler.version },
      sourceRange: null, sourceTimeMapping: null, preparationBindingHash: null, audio: null,
      marker: { supportingItemId: note.threadId, text: note.note },
    });
  }
  return { events, diagnostics };
}

function authoredClipPinMatches(payload: NarratedVisualPayloadV2, descriptor: OccurrenceMediaResolutionV2): boolean {
  if (payload.sourceUsage?.sourceOutFrame !== undefined) {
    const selected = payload.selectedSourceRange;
    return !!selected && selected.startFrame === descriptor.logicalSourceBounds.startFrame &&
      selected.startFrame + selected.durationFrames === payload.sourceUsage.sourceOutFrame &&
      payload.sourceUsage.sourceOutFrame <= descriptor.logicalSourceBounds.endFrame &&
      !authoredSelectionMismatch(selected, descriptor);
  }
  return payload.sourceUsage?.sourceInFrame === descriptor.occurrenceSourceInFrame;
}

/** Resolve the authored point against the exact, current structural duration.
 * Out is exclusive. Round the source duration up so the requested interval
 * covers the record duration, never stretching or silently crossing the pin.
 */
function structuralSourceWindow(payload: NarratedVisualPayloadV2, descriptor: OccurrenceMediaResolutionV2,
  recordFrames: number, targetRate: RationalRate): { sourceIn: number; requiredEnd: number | null; beforeLoggedStart: boolean } {
  const forwardEnd = requiredSourceEnd(descriptor, recordFrames, targetRate);
  const out = payload.sourceUsage?.sourceOutFrame;
  if (out === undefined) return { sourceIn: payload.sourceUsage?.sourceInFrame ?? descriptor.occurrenceSourceInFrame,
    requiredEnd: forwardEnd, beforeLoggedStart: false };
  if (forwardEnd === null) return { sourceIn: descriptor.occurrenceSourceInFrame, requiredEnd: null, beforeLoggedStart: false };
  const derived = out - (forwardEnd - descriptor.occurrenceSourceInFrame);
  return { sourceIn: Math.max(0, derived), requiredEnd: out, beforeLoggedStart: derived < descriptor.logicalSourceBounds.startFrame };
}

function requiredSourceEnd(descriptor: OccurrenceMediaResolutionV2, recordFrames: number, targetRateWire: RationalRate): number | null {
  try {
    const fs = rateFraction(descriptor.logicalSourceBounds.frameRate); const target = rateFraction(targetRateWire);
    const start = BigInt(descriptor.occurrenceSourceInFrame); const origin = BigInt(descriptor.sourceFrameMap.packageFrameZeroLogicalFrame);
    if (!Number.isSafeInteger(descriptor.occurrenceSourceInFrame) || descriptor.occurrenceSourceInFrame < descriptor.logicalSourceBounds.startFrame) return null;
    const sourceStart = frac((start - origin) * fs.d, fs.n);
    const recordDuration = frac(BigInt(recordFrames) * target.d, target.n);
    const end = add(sourceStart, recordDuration);
    const frameEnd = BigInt(origin) + ceil(end.n * fs.n, end.d * fs.d);
    return safe(frameEnd, "required source end");
  } catch { return null; }
}

function validateSourceAudioOverlap(eventsIn: TimelineEventV2[], diagnostics: BuildDiagnosticV2[]): void {
  const enabled = eventsIn.filter((event) => event.kind === "source_audio" && event.audio !== null).sort((a, b) => a.recordRange.startFrame - b.recordRange.startFrame);
  let furthestPriorEnd = -1;
  for (const current of enabled) {
    if (current.recordRange.startFrame < furthestPriorEnd) diagnostics.push(diagnostic("SOURCE_AUDIO_OVERLAP", "Two enabled source-audio events overlap in record time.", entity("occurrence", current.eventId, "events"), undefined, ["repair_document"]));
    furthestPriorEnd = Math.max(furthestPriorEnd, current.recordRange.endFrame);
  }
}

function makeReport(diagnostics: BuildDiagnosticV2[], manifest: TimelineManifestV2, dependencies: CompilerDependenciesV2, requirements: MediaRequirementV2[], eventResults: BuildReportV2["eventResults"], itemResults: BuildReportV2["itemResults"]): BuildReportV2 {
  const sorted = [...diagnostics].sort(compareDiagnostic);
  const blocked = sorted.some((item) => item.severity === "blocking" || item.severity === "error");
  const recoveryActions: BuildReportV2["recoveryActions"] = [];
  for (const kind of [...new Set(sorted.flatMap((item) => item.recoveryActionKinds))]) {
    if (kind === "repair_document") recoveryActions.push({ kind, documentId: manifest.document.documentId, entity: entity("document", manifest.document.documentId, "document"), instruction: "Repair the authored source and compile again." });
    else if (kind === "refresh_timing") recoveryActions.push({ kind, blockId: sorted.find((item) => item.recoveryActionKinds.includes(kind))?.entity.id ?? manifest.document.documentId, expectedRevision: manifest.document.revision, instruction: "Refresh narration timing for the frozen text." });
    else if (kind === "rebind_media") recoveryActions.push({ kind, occurrenceKey: sorted.find((item) => item.recoveryActionKinds.includes(kind))?.entity.id ?? "unknown", mediaReferenceId: sorted.find((item) => item.recoveryActionKinds.includes(kind))?.entity.id ?? "unknown", instruction: "Bind the exact source snapshot and verify it again." });
    else if (kind === "prepare_media") recoveryActions.push({ kind, requirementKey: requirements.find((item) => item.requirementKey)?.requirementKey ?? "unresolved", instruction: "Prepare the source with the approved profile and verify its bytes." });
    else if (kind === "reattach_unplaced_item") recoveryActions.push({ kind, supportingItemId: sorted.find((item) => item.recoveryActionKinds.includes(kind))?.entity.id ?? manifest.document.documentId, instruction: "Place the supporting picture before building." });
    else if (kind === "select_supported_profile") recoveryActions.push({ kind, profileHash: dependencies.compiler.profileHash, instruction: "Choose a supported media preparation profile." });
    else if (kind === "retry_stage") recoveryActions.push({ kind, stage: "compilation", instruction: "Retry the failed deterministic compilation stage." });
    else if (kind === "REPLACE_TEMPORARY_PRESENTER") recoveryActions.push({ kind, documentId: manifest.document.documentId, slotId: sorted.find((item) => item.recoveryActionKinds.includes(kind))?.entity.id ?? manifest.document.documentId, instruction: "Replace the temporary still with an accepted presenter source when available." });
    else if (kind === "none") recoveryActions.push({ kind, instruction: "No repair action is required." });
    else recoveryActions.push({ kind: "manual_review", entity: entity("document", manifest.document.documentId, "document"), instruction: "Review the compiler diagnostic." });
  }
  const manualCompletionItems: BuildReportV2["manualCompletionItems"] = sorted
    .filter((item) => item.code === "TEMPORARY_PRESENTER_STILL")
    .map((item) => ({ id: stableId(`manual-completion:${manifest.document.documentId}:${item.entity.id ?? "presenter"}`), kind: "placeholder", message: "Replace the temporary presenter still when an accepted presenter source is available.", entity: item.entity }));
  const groupedRequirements = new Map<string, MediaRequirementV2[]>();
  for (const item of requirements) {
    const key = item.requirementKey ?? `missing:${item.payloadId}`;
    const group = groupedRequirements.get(key);
    if (group) group.push(item);
    else groupedRequirements.set(key, [item]);
  }
  const mediaRequirements: BuildReportV2["mediaPreparation"]["requirements"] = [...groupedRequirements].map(([key, items]) => {
    const descriptors = items.map((item) => {
      const descriptor = dependencies.occurrenceResolutions.find((candidate) => candidate.payloadId === item.payloadId);
      if (!descriptor) throw new Error(`Media requirement ${item.requirementKey ?? item.payloadId} has no source descriptor for its original hash.`);
      return descriptor;
    });
    const binding = items[0]?.requirementKey
      ? dependencies.preparedMedia.find((candidate) => candidate.requirementKey === items[0]!.requirementKey)
      : undefined;
    const firstDescriptor = descriptors[0]!;
    const sameSource = descriptors.every((descriptor) => descriptor.mediaReferenceId === firstDescriptor.mediaReferenceId
      && sameJson(descriptor.sourceSnapshot, firstDescriptor.sourceSnapshot)
      && sameJson(descriptor.sourceFrameMap, firstDescriptor.sourceFrameMap));
    const validBinding = !!binding && sameSource && items.every((item, index) => item.sourceSufficiency === "sufficient"
      && validPreparedBinding(descriptors[index]!, binding, manifest.timeline.frameRate, item.requestedRange)
      && backgroundBindingMatches(binding, item.stillIntent, manifest.timeline));
    // How a page is framed, or where a clip sits on it, says nothing about its prepared file.
    const diagnosticIds = sorted.filter((item) => item.code !== "SAVED_PAGE_SHOT_SOFT" && item.code !== "YOUTUBE_PLAYER_REVIEW_REQUIRED")
      .filter((diagnostic) => items.some((item) => diagnostic.entity.id === item.payloadId || diagnostic.entity.id === item.mediaReferenceId))
      .map((diagnostic) => diagnostic.id);
    return {
      requirementKey: key,
      status: !validBinding ? "blocked" : binding.mode === "verified_reuse" ? "reused" : "prepared",
      originalHash: firstDescriptor.sourceSnapshot.contentHash,
      deliveredHash: validBinding ? binding.verification.deliveredHash : null,
      bindingHash: validBinding ? sha256CanonicalJson(binding) : null,
      diagnosticIds,
    };
  });
  const mediaStatus: BuildReportV2["mediaPreparation"]["status"] = requirements.length === 0 ? "not_required" : mediaRequirements.some((item) => item.status === "blocked") ? "blocked" : "complete";
  return {
    schemaVersion: "build-report/v2", id: dependencies.build.reportId, buildId: dependencies.build.buildId, buildClass: dependencies.build.buildClass,
    status: blocked ? "blocked" : "ready", document: dependencies.document, compiler: dependencies.compiler,
    dependenciesHash: sha256CanonicalJson(dependencies), manifest: { id: manifest.id, contentHash: sha256CanonicalJson(manifest) }, timeline: manifest.timeline,
    summary: { sourceCount: manifest.sources.length, eventCount: manifest.events.length, placedCount: eventResults.filter((item) => item.disposition === "placed").length, placeholderCount: eventResults.filter((item) => item.disposition === "placeholder").length, blockedCount: eventResults.filter((item) => item.disposition === "blocked").length + itemResults.filter((item) => item.disposition === "blocked").length, supportingItemCount: itemResults.length, diagnosticCount: sorted.length, recoveryActionCount: recoveryActions.length, manualCompletionCount: manualCompletionItems.length },
    eventResults, itemResults, diagnostics: sorted, recoveryActions,
    mediaPreparation: { status: mediaStatus, requirements: mediaRequirements },
    sourceSufficiency: requirements.map((item) => ({ requirementKey: item.requirementKey ?? `missing:${item.payloadId}`, status: item.sourceSufficiency, requiredRange: item.requiredSourceRange, availableRange: item.sourceRange, diagnosticId: sorted.find((d) => d.code === "SOURCE_INSUFFICIENT" && d.entity.id === item.mediaReferenceId)?.id ?? null })),
    migrationIssues: manifest.supportingItemResults.filter((item) => item.disposition === "unplaced" && (item.role === "picture" || item.role === "editor_note")).map((item) => ({ kind: "unplaced_item", severity: "warning", entity: entity("supporting_item", item.itemId, "supportingItems"), message: item.reason ?? "Unplaced item", recoveryActionKind: "reattach_unplaced_item" })),
    readiness: { preview: blocked ? "blocked" : "ready", release: blocked ? "blocked" : "ready", blockingIssueIds: sorted.filter((item) => item.severity === "blocking" || item.severity === "error").map((item) => item.id) },
    manualCompletionItems,
  };
}

/** One completed panel gesture. The host supplies trusted timing dependencies,
 * never geometry or source length supplied by the browser command. */
export type MusicCueSettingsCommandV2 = {
  cueId: string;
  expectedRevision: number;
} & ({ kind: "set_music_cue_source_trim"; sourceInFrame: number } |
  { kind: "set_music_cue_fade_out"; fadeOutMs: number });

/** Exact values for the panel, from the same verified compiler geometry as edits. */
export function projectVerifiedRowAudioGeometryV2(document: ScriptDocumentV2, cueId: string, input: unknown) {
  if (!validateDependencies(input) || input.document.projectId !== document.projectId ||
      input.document.documentId !== document.id || musicBindingProblem(document, input)) return null;
  const matches = (document.rowAudioSpans ?? []).filter(item => item.id === cueId);
  const span = matches[0];
  const binding = input.musicBindings?.find(item => item.spanId === cueId);
  if (matches.length !== 1 || !span || binding?.status !== "ready") return null;
  try {
    const validation = validateScriptDocumentV2(document);
    if (!validation.valid) return null;
    const built = buildTimedRows(document, input);
    if (built.diagnostics.length) return null;
    const reviews = new Map(validation.diagnostics.flatMap(item => item.code === "MUSIC_CUE_ANCHOR_REVIEW" && item.entityId
      ? [[item.entityId, item.message] as const] : []));
    let music = compileMusicSpans(document, input, built.rows, reviews);
    let cue = music.events.find(item => item.music?.spanId === cueId);
    // Words or the source can shorten a cue under fades that used to fit. The build
    // still refuses it, but the writer must be able to open it and shorten them.
    if (!cue && (span.settings.fadeInMs !== undefined || span.settings.fadeOutMs !== undefined)) {
      const unfaded = structuredClone(document);
      const { settings } = unfaded.rowAudioSpans!.find(item => item.id === cueId)!;
      delete settings.fadeInMs;
      delete settings.fadeOutMs;
      music = compileMusicSpans(unfaded, input, built.rows, reviews);
      cue = music.events.find(item => item.music?.spanId === cueId);
    }
    if (!cue?.music || !cue.sourceRange) return null;
    const rate = input.timeline.frameRate;
    const playableFrames = cue.recordRange.endFrame - cue.recordRange.startFrame;
    const maxFadeMs = Math.min(8000, Number(BigInt(playableFrames) * 1000n * BigInt(rate.denominator) / (2n * BigInt(rate.numerator))));
    const savedFades = [span.settings.fadeInMs, span.settings.fadeOutMs];
    const fadeFrames = (saved: number | undefined, delivered: number) => saved === undefined ? delivered
      : Number((BigInt(saved) * BigInt(rate.numerator) + 1000n * BigInt(rate.denominator) - 1n) / (1000n * BigInt(rate.denominator)));
    const shortfall = music.shortfalls.get(cueId);
    // Mode changes need actual measured word boundaries, not guessed frame pins.
    // Preserve a current word pin. A pin on a row's edge means that row's first or
    // last word. Otherwise choose the word covering the delivered edge, refusing
    // gaps rather than jumping to another section.
    const onWordEdge = { before: false, after: false };
    const modePoint = (affinity: "before" | "after", frame: number) => {
      const before = affinity === "before";
      const saved = before ? span.timing?.timelineIn : span.timing?.timelineOut;
      if (saved?.kind === "word" && saved.anchor.affinity === affinity &&
          document.activeDraft.blocks.some(block => block.id === saved.anchor.blockId && block.version === saved.anchor.anchorVersion)) return saved;
      const rowEdge = saved?.kind === "row_edge" && saved.edge === (before ? "start" : "end") ? saved.blockId
        : span.timing ? null : before ? span.startRowId : span.endRowId;
      for (const row of built.rows) {
        if (row.kind !== "narration") continue;
        const tokens = spokenTokensV2(row.block);
        const edge = row.block.id === rowEdge ? before ? tokens[0] : tokens.at(-1) : undefined;
        if (!edge && (frame < row.startFrame || frame > row.startFrame + row.durationFrames)) continue;
        for (const token of edge ? [edge] : tokens) {
          const timing = row.tokenTimes.get(token.id);
          if (!timing?.evidenced || !timing.end) continue;
          const start = row.tokenFrames.get(token.id);
          if (start === undefined) continue;
          const first = row.startFrame + start;
          const last = safe(BigInt(row.startFrame) + ceil(timing.end.n * BigInt(rate.numerator), timing.end.d * BigInt(rate.denominator)), "audio mode word end");
          onWordEdge[affinity] = frame === (before ? first : last);
          if (!edge && (before ? frame < first || frame >= last : frame <= first || frame > last)) continue;
          return { kind: "word" as const, anchor: { blockId: row.block.id, tokenId: token.id,
            quotedWord: token.value, anchorVersion: row.block.version, affinity } };
        }
      }
      return null;
    };
    const { startFrame, endFrame } = cue.recordRange;
    // What the pins ask for, before the source or the video runs out.
    const scriptRange = {
      startFrame: startFrame - (shortfall ? shortfall.uncoveredStartFrames + (shortfall.cutOffAtStart ? shortfall.cutOffFrames : 0) : 0),
      endFrame: shortfall && !shortfall.cutOffAtStart && shortfall.cutOffFrames ? endFrame + shortfall.cutOffFrames : Math.max(endFrame, cue.music.requestedEndFrame),
    };
    const lastRow = built.rows.at(-1)!;
    return {
      modeTimelineIn: modePoint("before", startFrame),
      modeTimelineOut: modePoint("after", endFrame), onWordEdge,
      sourceRange: cue.sourceRange, recordRange: cue.recordRange, scriptRange, frameRate: rate,
      programEndFrame: lastRow.startFrame + lastRow.durationFrames,
      shortfall: shortfall ? { uncoveredStartFrames: shortfall.uncoveredStartFrames, cutOffFrames: shortfall.cutOffFrames, cutOffAtStart: shortfall.cutOffAtStart } : null,
      displayFilename: binding.displayFilename,
      sourceFrames: availableMusicFrames(binding.durationSamples, binding.sampleRate, rate),
      sourceDurationMs: Math.floor(binding.durationSamples * 1000 / binding.sampleRate),
      fadeInFrames: fadeFrames(savedFades[0], cue.music.fadeInFrames), fadeOutFrames: fadeFrames(savedFades[1], cue.music.fadeOutFrames),
      gainDb: cue.music.gainDb, maxFadeMs, fadesTooLong: savedFades.some(value => value !== undefined && value > maxFadeMs),
      overlaps: music.events.some(other => other !== cue && other.trackId === cue.trackId &&
        other.recordRange.startFrame < endFrame && other.recordRange.endFrame > startFrame),
      warnings: music.diagnostics.filter(item => item.entity.id === cueId && item.severity === "warning").map(item => item.message),
    };
  } catch { return null; }
}

/** The S17 editor admits only a candidate that the same role-aware compiler can
 * deliver. Explicit fades must fit the clipped interval, even when the older
 * Music-only editing path would allow a single fade over half its cue. */
export function verifiedRowAudioCandidateProblemV2(document: ScriptDocumentV2, cueId: string, input: unknown): string | null {
  const geometry = projectVerifiedRowAudioGeometryV2(document, cueId, input);
  if (!geometry) return "Current verified audio timing is required; the timing or fades cannot be delivered.";
  if (geometry.fadesTooLong) {
    return `Each audio fade can be at most half the playable cue or eight seconds: ${geometry.maxFadeMs / 1000} s here. Shorten the fades first.`;
  }
  if (geometry.overlaps) return "This adjustment overlaps another cue on the same audio track.";
  return null;
}

/** Exact values for the older Music-only panel. Its single-fade policy remains unchanged. */
export function projectMusicCueSettingsV2(document: ScriptDocumentV2, cueId: string, input: unknown) {
  if (!validateDependencies(input) || input.document.projectId !== document.projectId ||
      input.document.documentId !== document.id || musicBindingProblem(document, input)) return null;
  const span = document.rowAudioSpans?.find((item) => item.id === cueId && (item.role ?? "music") === "music");
  const binding = input.musicBindings?.find((item) => item.spanId === cueId);
  if (!span || binding?.status !== "ready") return null;
  try {
    const built = buildTimedRows(document, input);
    if (built.diagnostics.length) return null;
    const validation = validateScriptDocumentV2(document);
    if (!validation.valid) return null;
    const reviews = new Map(validation.diagnostics.flatMap((item) => item.code === "MUSIC_CUE_ANCHOR_REVIEW" && item.entityId
      ? [[item.entityId, item.message] as const] : []));
    const music = compileMusicSpans(document, input, built.rows, reviews);
    const cue = music.events.find((item) => item.music?.spanId === cueId);
    if (!cue?.music || !cue.sourceRange) return null;
    const rate = input.timeline.frameRate;
    const sourceFrames = availableMusicFrames(binding.durationSamples, binding.sampleRate, rate);
    return {
      sourceInFrame: cue.sourceRange.startFrame,
      sourceFrames,
      trimDerived: span.timing !== undefined && span.timing.sourceInFrame === undefined,
      fadeOutMs: span.settings.fadeOutMs ?? null,
      defaultFadeFrames: cue.music.fadeOutFrames,
      defaultFadeMs: Math.floor(cue.music.fadeOutFrames * 1000 * rate.denominator / rate.numerator),
      sourceDurationMs: Math.floor(binding.durationSamples * 1000 / binding.sampleRate),
    };
  } catch { return null; }
}

export function editMusicCueSettingsV2(
  document: ScriptDocumentV2, expectedRevision: number, command: MusicCueSettingsCommandV2,
  dependenciesInput: unknown,
): MusicCueEditResultV2 {
  const refuse = (code: string, message: string): MusicCueEditResultV2 => ({ ok: false, document,
    diagnostics: [{ code, message, jsonPath: "/rowAudioSpans", ...(typeof command?.cueId === "string" ? { entityId: command.cueId } : {}) }] });
  if (!command || typeof command !== "object" || Array.isArray(command)) {
    return refuse("ROW_COMMAND_INVALID", "Provide exactly one music cue trim or fade adjustment.");
  }
  const trim = command.kind === "set_music_cue_source_trim";
  const keys = ["kind", "cueId", "expectedRevision", trim ? "sourceInFrame" : "fadeOutMs"];
  if ((command.kind !== "set_music_cue_fade_out" && !trim) ||
      Object.keys(command).length !== keys.length || !keys.every((key) => Object.hasOwn(command, key)) ||
      typeof command.cueId !== "string" || !command.cueId) {
    return refuse("ROW_COMMAND_INVALID", "Provide exactly one music cue trim or fade adjustment.");
  }
  if (command.expectedRevision !== expectedRevision || expectedRevision !== (document.rowEditRevision ?? 0) ||
      !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision === Number.MAX_SAFE_INTEGER) {
    return refuse("ROW_REVISION_STALE", "The script changed during the music adjustment. Select the cue again.");
  }
  const span = document.rowAudioSpans?.find((item) => item.id === command.cueId);
  if (!span || (span.role ?? "music") !== "music") return refuse("MUSIC_CUE_MISSING", "Select an existing music cue.");
  const value = trim ? command.sourceInFrame : command.fadeOutMs;
  if (!Number.isSafeInteger(value) || value < 0) {
    return refuse("MUSIC_CUE_SETTINGS_INVALID", trim ? "Choose a nonnegative whole source frame." : "Choose a nonnegative whole number of milliseconds for the fade.");
  }
  let timing: MusicCueTimingV2 | undefined;
  if (trim) {
    const previous: MusicCueTimingV2 = span.timing ?? { sourceInFrame: 0,
      timelineIn: { kind: "row_edge", blockId: span.startRowId, edge: "start" },
      timelineOut: { kind: "row_edge", blockId: span.endRowId, edge: "end" } };
    if (previous.sourceInFrame === undefined) return refuse("MUSIC_CUE_DERIVED_ENDPOINT",
      "The source start is derived from the other three pins. Change the pin selection before adjusting source trim.");
    if (previous.sourceInFrame === command.sourceInFrame) return refuse("MUSIC_CUE_NO_CHANGE", "The music cue already has this source trim.");
    timing = { ...previous, sourceInFrame: command.sourceInFrame };
  }
  const edit = editMusicCueV2(document, expectedRevision, trim
    ? { cueId: command.cueId, timing: timing! } : { cueId: command.cueId, fadeOutMs: command.fadeOutMs });
  if (!edit.ok) return edit;
  if (!validateDependencies(dependenciesInput) || dependenciesInput.document.projectId !== document.projectId ||
      dependenciesInput.document.documentId !== document.id || musicBindingProblem(document, dependenciesInput)) {
    return refuse("MUSIC_CUE_TIMING_UNAVAILABLE", "Current verified source and timeline timing are required. Refresh timing before adjusting this cue.");
  }
  const deps = dependenciesInput;
  try {
    // Use the same timed rows, anchor resolution, source bounds and fade checks
    // as compilation. Unmeasured rows must not silently shorten a cue.
    const built = buildTimedRows(edit.document, deps);
    if (built.diagnostics.length) return refuse("MUSIC_CUE_TIMING_UNAVAILABLE", "Refresh the exact row timing before adjusting this cue.");
    const reviews = new Map(edit.diagnostics.flatMap((item) => item.code === "MUSIC_CUE_ANCHOR_REVIEW" && item.entityId
      ? [[item.entityId, item.message] as const] : []));
    const music = compileMusicSpans(edit.document, deps, built.rows, reviews);
    const cue = music.events.find((event) => event.music?.spanId === command.cueId);
    const problem = music.diagnostics.find((item) => item.entity.id === command.cueId && item.code !== "MUSIC_SOURCE_SHORTER" && item.code !== "SPEECH_OVER_NARRATION");
    if (problem || !cue) return refuse("MUSIC_CUE_SETTINGS_INVALID", problem?.message ?? "Refresh the verified music source before adjusting this cue.");
    if (music.unplaced.some((other) =>
        other.recordRange.startFrame < cue.recordRange.endFrame && other.recordRange.endFrame > cue.recordRange.startFrame)) {
      return refuse("MUSIC_CUE_SETTINGS_INVALID", "This adjustment leaves another sound without a free track. Move or trim one of the sounds there first.");
    }
  } catch (error) {
    return refuse("MUSIC_CUE_SETTINGS_INVALID", error instanceof Error ? error.message : "The music timing could not be verified.");
  }
  return { ...edit, undoLabel: trim ? "Change source trim" : "Change fade" };
}

/** Shared frozen input validation for builds and standalone countdown planning. */
function validateFrozenCompilerInputs(documentInput: unknown, dependenciesInput: unknown, wallCountdownPlanning = false):
  | Extract<CompileTimelineResultV2, { ok: false }>
  | { ok: true; document: ScriptDocumentV2; dependencies: CompilerDependenciesV2; documentDiagnostics: AuthoringDiagnosticV2[] } {
  const provenanceJsonProblem = graphicProvenanceJsonProblem(dependenciesInput);
  if (provenanceJsonProblem) return fail(provenanceJsonProblem);
  const validDocument = validateScriptDocumentV2(documentInput);
  // A cue on an active standalone picture is structurally readable. Keep
  // authoring validation strict and carry this refusal into the build report.
  const errors = validDocument.diagnostics.filter(item => wallCountdownPlanning || !standalonePageCueError(item));
  if (!validDocument.valid && errors.some(item => item.severity !== "warning"))
    return fail(...errors.map((item) => ({ code: item.code, message: item.message, jsonPath: item.jsonPath, ...(item.entityId ? { entityId: item.entityId } : {}) })));
  if (!validateDependencies(dependenciesInput)) return fail(...schemaDiagnostics(validateDependencies.errors, "DEPENDENCIES"));
  const document = documentInput as ScriptDocumentV2;
  const dependencies = dependenciesInput;
  const musicProblem = musicBindingProblem(document, dependencies);
  if (musicProblem) return fail(musicProblem);
  const unresolved = unresolvedResearchMedia(document);
  if (unresolved) return fail(unresolved);
  const audioBindingProblem = conflictingNarrationAudioBinding([...dependencies.narrationTimingMaps, ...dependencies.narrationBoundaryEvidence ?? []]);
  if (audioBindingProblem) return fail(audioBindingProblem);
  const seenTrackIds = new Set<string>();
  for (const track of dependencies.tracks) {
    if (seenTrackIds.has(track.id)) return fail({ code: "TRACK_ROLE_COLLISION", message: `Timeline track ID ${track.id} is duplicated.`, jsonPath: "/tracks", entityId: track.id });
    seenTrackIds.add(track.id);
  }
  const seenRequirementKeys = new Set<string>();
  for (const binding of dependencies.preparedMedia) {
    if (seenRequirementKeys.has(binding.requirementKey)) return fail({ code: "PREPARATION_HASH_MISMATCH", message: `Prepared media requirement key ${binding.requirementKey} is duplicated.`, jsonPath: "/preparedMedia", entityId: binding.requirementKey });
    seenRequirementKeys.add(binding.requirementKey);
  }
  for (const descriptor of dependencies.occurrenceResolutions) {
    const mappingProblem = sourceMappingProblem(descriptor);
    if (mappingProblem) return fail({ code: "SOURCE_MAPPING_MISMATCH", message: mappingProblem, jsonPath: `/occurrenceResolutions/${descriptor.payloadId}/sourceFrameMap`, entityId: descriptor.payloadId });
  }
  const noteIds = new Set<string>();
  for (const { threadId } of dependencies.productionNotes ?? []) {
    if (noteIds.has(threadId)) return fail({ code: "INVALID_DOCUMENT", message: `Production note ${threadId} is duplicated.`, jsonPath: "/productionNotes", entityId: threadId });
    noteIds.add(threadId);
  }
  const malformedText = malformedFrozenText(document);
  if (malformedText) return fail(malformedText);
  const documentTextHash = shaText(document.activeDraft.blocks.filter((item): item is NarrationBlockV2 => item.type === "narration").map((item) => item.text).join("\n"));
  if (dependencies.document.textHash !== documentTextHash) return fail({ code: "DOCUMENT_BINDING_MISMATCH", message: "Compiler dependencies do not bind the exact frozen narration text hash.", jsonPath: "/document/textHash", entityId: document.id });
  for (const block of document.activeDraft.blocks) if (block.type === "narration" && block.state === "active") {
    const map = [...dependencies.narrationTimingMaps, ...dependencies.narrationBoundaryEvidence ?? []].find((candidate) => candidate.blockId === block.id);
    if (!map?.audio || map.audio.narrationAssetId !== map.narrationAssetId || map.audio.audioHash !== map.audioHash) return fail({ code: "NARRATION_DURATION_UNKNOWN", message: `Active narration ${block.id} has no verified exact audio duration.`, jsonPath: `/narrationTimingMaps/${block.id}/audio`, entityId: block.id });
  }
  if (dependencies.document.documentId !== document.id || dependencies.document.projectId !== document.projectId || dependencies.document.liveHeadSequence !== document.liveHeadSequence || dependencies.document.contentHash !== document.liveContentHash) return fail({ code: "DOCUMENT_BINDING_MISMATCH", message: "Compiler dependencies do not bind to the exact frozen document identity and live head.", jsonPath: "/document" });
  if (dependencies.document.settingsHash !== dependencies.authoringDefaults.settingsHash) return fail({ code: "SETTINGS_BINDING_MISMATCH", message: "Compiler dependencies do not bind the exact frozen authoring-default settings hash.", jsonPath: "/authoringDefaults/settingsHash" });
  if (!wallCountdownPlanning && !document.activeDraft.blocks.some((block) => block.type === "visual_only" || block.type === "narration" && block.state === "active")) return fail({ code: "EMPTY_PROGRAM", message: "The frozen draft has no active duration-bearing blocks.", jsonPath: "/activeDraft/blocks", entityId: document.id });
  const graphicProblems = validateGraphicContentsV2(document, dependencies);
  if (graphicProblems.length) return fail(...graphicProblems);
  return { ok: true, document, dependencies, documentDiagnostics: validDocument.diagnostics };
}

function countdownPictureBlockers({ events, diagnostics }: Pick<ReturnType<typeof resolvePlan>, "events" | "diagnostics">) {
  // The compiler tolerates VISUAL_UNDEFINED only for a slot that emitted a forced-Preview slate.
  const slatedSlots = new Set(events.filter(event => event.kind === "placeholder").map(event => event.provenance.slotId));
  return diagnostics.filter(item => (item.severity === "blocking" || item.severity === "error")
    && !(item.code === "VISUAL_UNDEFINED" && item.entity.id && slatedSlots.has(item.entity.id)));
}

/** Derive countdown placements from the frozen visible picture order. */
export function planWallCountdownsV2(documentInput: unknown, dependenciesInput: unknown, countdownAssetFrames: number): WallCountdownPlanResultV2 {
  const validated = validateFrozenCompilerInputs(documentInput, dependenciesInput, true);
  if (!validated.ok) return validated;
  const { document, dependencies } = validated;
  if (!Number.isSafeInteger(countdownAssetFrames) || countdownAssetFrames <= 0) {
    return fail({ code: "INVALID_COUNTDOWN_ASSET_DURATION", message: "Countdown asset duration must be a positive safe integer in project frames." });
  }
  if (!hasWallOfText(document)) return { ok: true, entries: [] };
  try {
    const frozenTransitions = freezeRowTransitions(document, dependencies);
    const resolved = resolvePlan(document, dependencies, true, frozenTransitions.handles, undefined, true);
    const blocking = countdownPictureBlockers(resolved);
    if (blocking.length) return fail(...blocking.map(item => ({
      code: item.code, message: item.message, ...(item.entity.id ? { entityId: item.entity.id } : {}),
    })));
    // Validate every delivered transition exactly as the compiler does, so a clip it would refuse is never offered a countdown.
    emittedTransitionPlans(frozenTransitions.pairs, resolved, dependencies);
    const payloads = authoredVisualPayloads(document);
    const trackIndices = new Map(dependencies.tracks.filter(track => track.kind === "video").map(track => [track.id, track.index]));
    const pictures = resolved.events.filter(event =>
      event.kind === "primary_visual" || event.kind === "overlay_visual" || event.kind === "placeholder");
    // Never silently discard a picture whose track could not be resolved:
    // doing so could select a covered lower clip as the apparent predecessor.
    const missingPictureTrack = pictures.find(event => !trackIndices.has(event.trackId)
      || (event.trackRole === "overlay" && !dependencies.roles.overlayTrackIds.includes(event.trackId))
      || (event.trackRole === "child" && !dependencies.roles.childTrackIds.includes(event.trackId))
      || (event.trackRole === "primary_root" && event.trackId !== dependencies.roles.primaryRootTrackId));
    if (missingPictureTrack) {
      return fail({ code: "TRACK_ROLE_COLLISION", message: "A picture event has no configured video track.", entityId: missingPictureTrack.eventId });
    }
    const entries: WallCountdownPlanEntryV2[] = [];
    for (const row of resolved.timedRows) {
      if (row.kind !== "visual_only" || row.block.payload.pictureKind !== "wall_of_text") continue;
      const cut = row.startFrame;
      const visible = pictures.filter(event => event.recordRange.startFrame < cut && event.recordRange.endFrame >= cut)
        .sort((a, b) => trackIndices.get(b.trackId)! - trackIndices.get(a.trackId)!);
      const predecessor = visible[0];
      if (!predecessor) continue;
      const trackIndex = trackIndices.get(predecessor.trackId)!;
      if (visible[1] && trackIndices.get(visible[1].trackId) === trackIndex) {
        return fail({ code: "TRACK_ROLE_COLLISION", message: "The visible picture at the wall cut is ambiguous.", entityId: row.block.id });
      }
      if (predecessor.recordRange.endFrame !== cut || predecessor.kind === "placeholder" || !predecessor.sourceRange
          || payloads.get(predecessor.provenance.payloadId ?? "")?.pictureKind !== "clip") continue;
      // Limit the interval to the uninterrupted visible suffix of this clip.
      const startFrame = pictures.reduce((start, event) =>
        trackIndices.get(event.trackId)! > trackIndex && event.recordRange.endFrame <= cut
          ? Math.max(start, event.recordRange.endFrame) : start, predecessor.recordRange.startFrame);
      // Another picture on the same track inside the range makes the visible composition ambiguous.
      if (pictures.some(event => event !== predecessor && trackIndices.get(event.trackId) === trackIndex
          && event.recordRange.startFrame < cut && event.recordRange.endFrame > startFrame)) {
        return fail({ code: "TRACK_ROLE_COLLISION", message: "Overlapping pictures on one track make the countdown range ambiguous.", entityId: row.block.id });
      }
      const placement = countdownPlacementV2({ startFrame, endFrame: cut }, cut, countdownAssetFrames);
      if (placement) entries.push({ wallRowId: row.block.id, wallPayloadId: row.block.payload.payloadId,
        predecessorEventId: predecessor.eventId, ...placement });
    }
    return { ok: true, entries };
  } catch (error) {
    return fail({ code: "COMPILATION_PRECONDITION_FAILED", message: error instanceof Error ? error.message : String(error) });
  }
}

/** Plan article composites only after exact source preparation. This is not
 * a delivery receipt: the ordinary compiler still refuses an unrendered shot. */
export function planArticleShotsV2(documentInput: unknown, dependenciesInput: unknown):
  | Extract<CompileTimelineResultV2, { ok: false }>
  | { ok: true; entries: ReturnType<typeof articleShotPlans>["entries"] } {
  const validated = validateFrozenCompilerInputs(documentInput, dependenciesInput);
  if (!validated.ok) return validated;
  const { document, dependencies } = validated;
  if (![...authoredVisualPayloads(document).values()].some(payload => payload.articlePresentation))
    return { ok: true, entries: [] };
  try {
    const frozenTransitions = freezeRowTransitions(document, dependencies);
    const resolved = resolvePlan(document, dependencies, true, frozenTransitions.handles);
    const articles = articleShotPlans(document, dependencies, resolved.timedRows, resolved.events);
    const blocking = [...countdownPictureBlockers(resolved), ...articles.diagnostics];
    if (blocking.length) return fail(...blocking.map(item => ({
      code: item.code, message: item.message, ...(item.entity.id ? { entityId: item.entity.id } : {}),
    })));
    emittedTransitionPlans(frozenTransitions.pairs, resolved, dependencies);
    return { ok: true, entries: articles.entries };
  } catch (error) {
    return fail({ code: "COMPILATION_PRECONDITION_FAILED", message: error instanceof Error ? error.message : String(error) });
  }
}

/** Measured timing only; a ready plan is not proof of dynamic rendering. */
export function planYouTubeNarrationShotsV2(documentInput: unknown, dependenciesInput: unknown):
  | Extract<CompileTimelineResultV2, { ok: false }>
  | { ok: true; entries: ReturnType<typeof youtubeNarrationShotPlans> } {
  const validated = validateFrozenCompilerInputs(documentInput, dependenciesInput);
  if (!validated.ok) return validated;
  const { document, dependencies } = validated;
  try {
    const frozenTransitions = freezeRowTransitions(document, dependencies);
    const resolved = resolvePlan(document, dependencies, true, frozenTransitions.handles);
    const blocking = countdownPictureBlockers(resolved);
    if (blocking.length) return fail(...blocking.map(item => ({
      code: item.code, message: item.message, ...(item.entity.id ? { entityId: item.entity.id } : {}),
    })));
    return { ok: true, entries: youtubeNarrationShotPlans(document, dependencies, resolved.timedRows, resolved.events) };
  } catch (error) {
    return fail({ code: "COMPILATION_PRECONDITION_FAILED", message: error instanceof Error ? error.message : String(error) });
  }
}

/** Table backgrounds still need Resolve delivery (#2553). */
function graphicBackgroundWarnings(document: ScriptDocumentV2): BuildDiagnosticV2[] {
  const count = document.activeDraft.blocks.reduce((total, block) => total + (block.type === "narration" && block.state === "active"
    ? block.overlayEvents.filter(event => event.table && event.backgroundEffect?.enabled).length : 0), 0);
  return count ? [diagnostic("GRAPHIC_BACKGROUND_RESOLVE_UNAVAILABLE",
    `The blurred and darkened background behind ${count === 1 ? "1 graphic" : `${count} graphics`} is not available in Resolve yet. The build leaves the background as it is.`,
    entity("document", document.id, "backgroundEffect"), undefined, ["none"], "warning")] : [];
}

export function compileTimelineV2(documentInput: unknown, dependenciesInput: unknown): CompileTimelineResultV2 {
  const validated = validateFrozenCompilerInputs(documentInput, dependenciesInput);
  // A saved Intro or Outro stays visible beside any input precondition that stops the build first.
  if (!validated.ok) return fail(...validated.diagnostics, ...(validateScriptDocumentV2(documentInput).valid ? introOutroCompileDiagnostics(documentInput as ScriptDocumentV2) : []));
  const { document, dependencies, documentDiagnostics } = validated;
  const refuse = (...diagnostics: CompileDiagnosticV2[]) => fail(...diagnostics, ...tableTemplateDiagnostics(document, dependencies).map(item => ({
    code: item.code, message: item.message, jsonPath: `/overlayEvents/${item.entity.id ?? ""}/table/templateRevision`,
    ...(item.entity.id ? { entityId: item.entity.id } : {}),
  })), ...introOutroCompileDiagnostics(document, dependencies.introOutro));
  try {
    const frozenTransitions = freezeRowTransitions(document, dependencies);
    const resolved = resolvePlan(document, dependencies, true, frozenTransitions.handles);
    const walls = document.activeDraft.blocks.filter(block => block.type === "visual_only" && block.payload.pictureKind === "wall_of_text");
    const pictureBlocked = walls.length > 0 && dependencies.wallOfTextCountdown && countdownPictureBlockers(resolved).length > 0;
    resolved.diagnostics.push(...quoteBoxTemplateDiagnostics(document, dependencies), ...lowerThirdTemplateDiagnostics(document, dependencies), ...tableTemplateDiagnostics(document, dependencies), ...introOutroBuildDiagnostics(document, dependencies.introOutro), ...graphicBackgroundWarnings(document));
    resolved.events.push(...stillCreditEvents(document, dependencies, resolved.events, resolved.diagnostics));
    const bubble = dependencies.introOutro?.bubble;
    const opening = bubble && resolved.events.find((event) => event.kind === "primary_visual" && event.provenance.blockId === bubble.blockId);
    if (bubble && !opening) return refuse({ code: "SOURCE_MAPPING_MISMATCH", message: "The Intro's first shot is not in this Build.", entityId: bubble.blockId });
    if (opening) opening.introBubble = bubble;
    attachYouTubePages(document, dependencies, resolved.timedRows, resolved.events, resolved.diagnostics);
    attachOrdinaryPdfPages(document, dependencies, resolved.events, resolved.diagnostics);
    // Resolve authored anchors against the same recorded clock that owns the
    // visual event. Never substitute older motion/cues for new article intent.
    const articles = articleShotPlans(document, dependencies, resolved.timedRows, resolved.events);
    resolved.diagnostics.push(...articles.diagnostics);
    bindArticleFrames(dependencies, articles, resolved.events, resolved.diagnostics);
    const standaloneCueErrors = new Set(documentDiagnostics.filter(standalonePageCueError).map(item => item.entityId));
    attachPageSpotlights(document, dependencies, resolved.timedRows, resolved.events, resolved.diagnostics, standaloneCueErrors);
    const invalidTopology = resolved.diagnostics.find((item) => item.code === "TRACK_ROLE_COLLISION");
    if (invalidTopology) return refuse({ code: invalidTopology.code, message: invalidTopology.message, ...(invalidTopology.entity.id ? { entityId: invalidTopology.entity.id } : {}) });
    if (walls.length) {
      const asset = dependencies.wallOfTextCountdown;
      if (asset) {
        // Keep the ordinary build report when picture resolution has already
        // explained why the predecessor cannot be trusted.
        if (!pictureBlocked) {
          const countdowns = planWallCountdownsV2(document, dependencies, asset.frameCount);
          const placementIssue = (rowId: string, message: string, code: BuildDiagnosticV2["code"]) =>
            resolved.diagnostics.push(diagnostic(code, message, entity("block", rowId, "wallOfTextCountdown")));
          if (!countdowns.ok) {
            for (const issue of countdowns.diagnostics) {
              const affected = walls.filter(row => row.id === issue.entityId);
              for (const row of affected.length ? affected : walls) {
                placementIssue(row.id, "Wall of Text countdown: " + issue.message,
                  issue.code === "TRACK_ROLE_COLLISION" ? issue.code : "SOURCE_MAPPING_MISMATCH");
              }
            }
          } else {
            const trackIndex = Math.max(0, ...dependencies.tracks.filter(track => track.kind === "video").map(track => track.index)) + 1;
            for (const { wallRowId, wallPayloadId, predecessorEventId, recordRange, sourceRange } of countdowns.entries) {
              const title = resolved.events.find(event => event.kind === "wall_of_text" && event.provenance.payloadId === wallPayloadId)?.wallOfText;
              if (title) title.countdown = { predecessorEventId, recordRange, sourceRange, trackIndex };
              else placementIssue(wallRowId, "A countdown placement has no compiled Wall of Text title.", "SOURCE_MAPPING_MISMATCH");
            }
          }
        }
      } else {
        resolved.diagnostics.push(diagnostic("WALL_COUNTDOWN_NOT_SET",
          "No Wall of Text countdown is set in Project settings. The build omits the countdown.",
          entity("document", document.id, "wallOfTextCountdown"), undefined, ["none"], "warning"));
      }
    }
    const sourcesById = new Map<string, TimelineManifestV2["sources"][number]>();
    for (const map of [...dependencies.narrationTimingMaps, ...dependencies.narrationBoundaryEvidence ?? []]) if (map.audio) sourcesById.set(map.audio.narrationAssetId, { id: map.audio.narrationAssetId, narrationAudio: map.audio });
    for (const descriptor of dependencies.occurrenceResolutions) {
      const binding = descriptor.preparedMediaRequirementKey ? dependencies.preparedMedia.find((item) => item.requirementKey === descriptor.preparedMediaRequirementKey) : undefined;
      if (binding) {
        const id = deliveredSourceId(descriptor, binding);
        sourcesById.set(id, { id, mediaReferenceId: descriptor.mediaReferenceId, ...(descriptor.selectedPage ? { selectedPage: descriptor.selectedPage } : {}), originalHash: descriptor.sourceSnapshot.contentHash, originalProbeHash: descriptor.sourceSnapshot.probeHash, deliveredHash: binding.verification.deliveredHash, deliveredProbeHash: binding.verification.probeHash, sourceFrameMap: descriptor.sourceFrameMap, sourceTimeMapping: binding.timeMapping, preparationRequirementKey: descriptor.preparedMediaRequirementKey });
      }
    }
    for (const row of resolved.timedRows) {
      if (row.kind !== "narration") continue;
      const provenanceEvidence = "verification" in row.map ? boundaryEvidenceOutputFieldsV2(row.map, sha256CanonicalJson(row.map)) : {};
      const audio = row.map.audio!;
      // The Outro picture may outlast its narration. The audio stays at its measured length.
      const { startFrame: head, frames: trimFrames, ignored } = narrationTrimV2(row.block, audio.audioHash);
      const audioFrames = trimFrames ?? durationFramesForSamples(audio.durationSamples, audio.sampleRate, dependencies.timeline.frameRate) - (head ?? 0);
      const start = row.startFrame; const end = start + audioFrames;
      if (ignored) resolved.diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", ignored, entity("block", row.block.id, "resolveCut"), undefined, ["none"], "warning"));
      const narrationSource = head === undefined ? null : { startFrame: head, endFrame: head + audioFrames };
      const eventId = stableId(`narration:${document.id}:${row.block.id}:${row.map.audio!.narrationAssetId}`);
      resolved.events.push({ eventId, kind: "narration", trackId: dependencies.roles.narrationTrackId, trackRole: "narration", recordRange: { startFrame: start, endFrame: end }, provenance: { documentId: document.id, blockId: row.block.id, sequenceId: null, slotId: null, payloadId: null, overlayEventId: null, sourceId: row.map.audio!.narrationAssetId, originalSourceHash: row.map.audio!.audioHash, deliveredSourceHash: row.map.audio!.audioHash, timingMapHash: row.map.timingHash, ...provenanceEvidence, compilerVersion: dependencies.compiler.version }, sourceRange: narrationSource, sourceTimeMapping: null, preparationBindingHash: null, audio: null });
    }
    const musicAnchorReviews = new Map(documentDiagnostics.flatMap((item) =>
      item.code === "MUSIC_CUE_ANCHOR_REVIEW" && item.entityId ? [[item.entityId, item.message] as const] : []));
    const music = compileMusicSpans(document, dependencies, resolved.timedRows, musicAnchorReviews);
    for (const row of resolved.timedRows) {
      if (row.kind !== "visual_only") continue;
      const match = (row.visual?.visualOnlyTiming ?? row.block.visualOnlyTiming).matchAudioDuration;
      if (!match) continue;
      const cue = music.events.find((event) => event.music?.spanId === match.cueId);
      if (!cue || cue.recordRange.startFrame !== row.startFrame || cue.recordRange.endFrame !== row.startFrame + row.durationFrames) {
        resolved.diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "The matched music cue must start and end with this visual. Review its timing or clear the match.", entity("block", row.block.id, "visualOnlyTiming"), undefined, ["repair_document"]));
      }
    }
    for (const source of music.sources) sourcesById.set(source.id, source);
    resolved.events.push(...music.events);
    if (dependencies.rowAudioDucking === "speech-v1") applyRowAudioDucking(resolved.events, dependencies.timeline.frameRate);
    resolved.diagnostics.push(...music.diagnostics);
    const supporting = compileSupportingItems(document, dependencies, resolved.timedRows, resolved.events);
    resolved.events.push(...supporting.events);
    // Resolve supports one timeline marker per frame. Keep authored notes and
    // prefer short-cue markers over other music warnings at the same frame.
    const markerFrames = new Set(supporting.events.filter((event) => event.kind === "script_marker").map((event) => event.recordRange.startFrame));
    for (const { event: marker } of music.markers.filter((item) => !item.overlap).sort((a, b) =>
      Number(b.short) - Number(a.short) || compareText(a.event.eventId, b.event.eventId))) {
      const frame = marker.recordRange.startFrame;
      if (markerFrames.has(frame)) continue;
      markerFrames.add(frame);
      resolved.events.push(marker);
    }
    // Section markers are additive: preserve the existing note/music marker
    // priorities, and report a collision instead of moving either marker.
    const sections = compileSectionMarkers(document, dependencies, resolved.timedRows, resolved.events);
    resolved.events.push(...sections.events);
    resolved.diagnostics.push(...sections.diagnostics);
    // Speech often starts with its section. Its overlap marker takes only a free
    // frame, so a warning can never block the section marker and the Build.
    const taken = new Set(resolved.events.filter((event) => event.kind === "script_marker").map((event) => event.recordRange.startFrame));
    for (const { event: marker } of music.markers.filter((item) => item.overlap)) {
      if (taken.has(marker.recordRange.startFrame)) continue;
      taken.add(marker.recordRange.startFrame);
      resolved.events.push(marker);
    }
    // Production notes come last: they take only free frames, so no other marker changes.
    const productionNotes = compileProductionNotes(document, dependencies, resolved.timedRows, resolved.events, resolved.durationFrames);
    resolved.events.push(...productionNotes.events);
    resolved.diagnostics.push(...productionNotes.diagnostics);
    for (const event of resolved.events) {
      const descriptor = dependencies.occurrenceResolutions.find((item) => item.payloadId === event.provenance.payloadId);
      if (descriptor?.graphicContentClass === "derived" && descriptor.graphicContentBinding) {
        event.provenance.graphicProvenanceHash = descriptor.graphicContentBinding.provenanceHash;
      }
    }
    resolved.diagnostics.push(...supporting.diagnostics);
    const transitionPlans = emittedTransitionPlans(frozenTransitions.pairs, resolved, dependencies);
    for (const sourceId of joinAdjacentQuoteBackgrounds(document, resolved)) sourcesById.delete(sourceId);
    for (const pair of frozenTransitions.missing) {
      const boundary = pair.fromRowId === undefined ? `opening -> ${pair.toRowId}` : `${pair.fromRowId} -> ${pair.toRowId}`;
      const message = pair.effect === "Swish"
        ? `Swish (${boundary}): this computer's last Resolve check didn't find it in Studio 21.2.1 build 7, the version it is tested in. Built as Cut.`
        : `${pair.effect} (${boundary}): missing from this computer's last Resolve check. Built as Cut.`;
      resolved.diagnostics.push(diagnostic("ROW_TRANSITION_CUT_MISSING_EFFECT", message,
        entity("row_transition", pair.id, `rowTransitions/${pair.id}`), { kind: "details", message }, ["none"], "warning"));
    }
    for (const plan of transitionPlans) if (plan.disposition === "cut_insufficient_handles") {
      resolved.diagnostics.push(diagnostic("ROW_TRANSITION_CUT_SHORT_HANDLES", plan.reason!, entity("row_transition", plan.id, `rowTransitions/${plan.id}`),
        { kind: "details", message: plan.reason! }, ["none"], "warning"));
    }
    const reportItemResults = supporting.items;
    // The manifest keeps its original item-result shape; readable citation text is report-only evidence.
    const supportingItemResults: TimelineManifestV2["supportingItemResults"] = reportItemResults.map(({ itemId, version, role, disposition, recordRange, reason }) => ({ itemId, version, role, disposition, recordRange, reason }));
    const blockedMarkerItemIds = new Set(supportingItemResults.filter((item) => item.role === "editor_note" && item.disposition === "blocked").map((item) => item.itemId));
    const firstNarration = resolved.timedRows.find((item): item is TimedRow => item.kind === "narration");
    const onlyVisualOnly = resolved.timedRows.length === 1 && resolved.timedRows[0]?.kind === "visual_only" ? resolved.timedRows[0] : null;
    const standaloneDescriptor = onlyVisualOnly?.block.additionalVisuals === undefined && onlyVisualOnly?.block.payload.pictureKind === "clip"
      ? dependencies.occurrenceResolutions.find((item) => item.payloadId === onlyVisualOnly.block.payload.payloadId)
      : undefined;
    const durationKind: TimelineManifestV2["durationBasis"]["kind"] = firstNarration ? "narration_spine" : standaloneDescriptor ? "standalone_clip" : "visual_only_duration";
    const effectiveDefaults = document.activeDraft.blocks.some((item) => item.type === "narration" && item.state === "active" && item.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" && slot.payload.kind === "on_camera"))
      ? { ...dependencies.authoringDefaults, presenterStill: effectivePresenterStill(document, dependencies) }
      : dependencies.authoringDefaults;
    const returnResolutions: TimelineManifestV2["composition"]["returns"] = [];
    for (const resolution of resolved.sequenceResolutions.filter((item) => item.relation === "return")) {
      const row = document.activeDraft.blocks.find((item): item is NarrationBlockV2 => item.type === "narration" && item.id === resolution.blockId);
      const returnSlot = row?.primaryVisualSequence?.slots.find((item): item is ReturnSlot => item.kind === "return" && item.id === resolution.returnSlotId);
      const rootEvent = returnSlot ? resolved.events.find((event) => event.provenance.blockId === resolution.blockId && event.provenance.slotId === returnSlot.parentSlotId && (event.kind === "primary_visual" || event.kind === "placeholder")) : undefined;
      if (!rootEvent) {
        resolved.diagnostics.push(diagnostic("SOURCE_MAPPING_MISMATCH", "A return boundary must reveal its existing advancing root event.", entity("slot", resolution.returnSlotId, "composition.returns"), undefined, ["repair_document"]));
        continue;
      }
      returnResolutions.push({ returnSlotId: resolution.returnSlotId!, rootEventId: rootEvent.eventId, recordFrame: resolution.resolvedRecordFrame, emitsNewSourceEvent: false });
    }
    const manifest: TimelineManifestV2 = {
      schemaVersion: "timeline-manifest/v2", id: dependencies.build.manifestId, buildId: dependencies.build.buildId, buildClass: dependencies.build.buildClass,
      document: dependencies.document, compiler: dependencies.compiler, authoringDefaults: effectiveDefaults, timeline: { ...dependencies.timeline, durationFrames: resolved.durationFrames }, tracks: music.tracks.length ? [...dependencies.tracks, ...music.tracks] : dependencies.tracks, roles: dependencies.roles,
      sources: [...sourcesById.values()].sort((a, b) => compareText(a.id, b.id)), events: [...resolved.events].sort((a, b) => a.recordRange.startFrame - b.recordRange.startFrame || compareText(a.eventId, b.eventId)),
      ...(transitionPlans.length ? { transitions: transitionPlans } : {}),
      visualSequenceResolutions: resolved.sequenceResolutions.sort((a, b) => a.resolvedRecordFrame - b.resolvedRecordFrame || compareText(a.sequenceId, b.sequenceId)), supportingItemResults, preparationBindings: dependencies.preparedMedia,
      durationBasis: { kind: durationKind, entityId: resolved.timedRows[0]?.block.id ?? document.id, recordFrames: resolved.durationFrames, sourceRange: durationKind === "standalone_clip" && standaloneDescriptor ? onlyVisualOnly?.block.visualOnlyTiming.selectedSourceRange
        ? { startFrame: onlyVisualOnly.block.visualOnlyTiming.selectedSourceRange.startFrame, endFrame: safe(BigInt(onlyVisualOnly.block.visualOnlyTiming.selectedSourceRange.startFrame) + BigInt(onlyVisualOnly.block.visualOnlyTiming.selectedSourceRange.durationFrames), "standalone selected range end") }
        : { startFrame: standaloneDescriptor.occurrenceSourceInFrame, endFrame: standaloneDescriptor.logicalSourceBounds.endFrame }
        : null, narrationTimingMapHash: firstNarration?.map.timingHash ?? null },
      composition: { topology: "primary_root_child_overlay", primaryRootTrackId: dependencies.roles.primaryRootTrackId, childTrackIds: dependencies.roles.childTrackIds, overlayTrackIds: dependencies.roles.overlayTrackIds, rootContinuous: true, returns: returnResolutions },
      boundaryEvidence: resolved.boundaryEvidence.sort((a, b) => a.resolvedRecordFrame - b.resolvedRecordFrame || compareText(a.entityId, b.entityId)),
    };
    const report = makeReport(resolved.diagnostics, manifest, dependencies, resolved.requirements, manifest.events.map((event) => {
      const blocked = (event.kind === "script_marker" && event.marker && blockedMarkerItemIds.has(event.marker.supportingItemId)) || resolved.diagnostics.some((item) => (item.severity === "blocking" || item.severity === "error") && (item.entity.id === event.provenance.blockId || item.entity.id === event.eventId || item.entity.id === event.provenance.slotId));
      const temporaryPresenter = event.kind === "placeholder" && resolved.diagnostics.some((item) => item.code === "TEMPORARY_PRESENTER_STILL" && item.entity.id === event.provenance.slotId);
      const intentionalSlate = event.kind === "placeholder" && event.pictureTreatment?.kind === "slate" && event.pictureTreatment.purpose === "intentional";
      const disposition = blocked ? "blocked" as const : temporaryPresenter || event.resolveClip ? "manual_completion" as const : event.kind === "placeholder" && !intentionalSlate ? "placeholder" as const : "placed" as const;
      const markerItem = event.marker ? document.activeDraft.supportingItems.find((item) => item.id === event.marker!.supportingItemId) : undefined;
      const markerSection = event.marker ? document.activeDraft.blocks.find((block): block is SectionBlock => block.type === "section" && block.id === event.marker!.supportingItemId) : undefined;
      const slate = event.pictureTreatment?.kind === "slate" ? event.pictureTreatment : null;
      const message = event.resolveClip ? "Native Resolve media requires project-local binding." : markerItem ? markerItem.content : markerSection ? markerSection.title
        : temporaryPresenter ? "Temporary presenter still requires manual replacement when an accepted presenter source is available."
          : event.kind === "placeholder" && intentionalSlate ? `Intentional picture slate: ${slate?.text ?? ""}`
            : event.kind === "placeholder" ? `Blocked ${slate?.purpose === "undefined" ? "undefined visual" : "unresolved visual request"}; the preview slate is explicit and does not make this row build-ready.`
              : event.kind === "wall_of_text" ? "Saved copy and reading hold packaged for editable Text+ placement in Studio."
                : "Compiled from frozen source bindings.";
      return { eventId: event.eventId, kind: event.kind, disposition, sourceId: event.provenance.sourceId, trackId: event.trackId, recordRange: event.recordRange, message };
    }), reportItemResults);
    if (!validateManifest(manifest)) return refuse(...schemaDiagnostics(validateManifest.errors, "MANIFEST"));
    if (!validateReport(report)) return refuse(...schemaDiagnostics(validateReport.errors, "REPORT"));
    const manifestJson = canonicalJson(manifest); const reportJson = canonicalJson(report);
    return { ok: true, manifest, report, manifestJson, reportJson };
  } catch (error) {
    return refuse({ code: "COMPILATION_PRECONDITION_FAILED", message: error instanceof Error ? error.message : String(error) });
  }
}

/** A frozen, matching source binding supplies the authoring source-frame ceiling. */
export function resolveSavedRowAudioSourceFramesV2(
  document: ScriptDocumentV2, input: unknown, cueId: string,
): number | undefined {
  if (!validateDependencies(input) || input.document.projectId !== document.projectId ||
      input.document.documentId !== document.id) return undefined;
  const span = document.rowAudioSpans?.find(item => item.id === cueId);
  const matches = input.musicBindings?.filter(item => item.spanId === cueId) ?? [];
  const binding = matches[0];
  if (!span || matches.length !== 1 || binding?.status !== "ready" || !sameJson(binding.source, span.source)) return undefined;
  try {
    return availableMusicFrames(binding.durationSamples, binding.sampleRate, input.timeline.frameRate);
  } catch { return undefined; }
}

/** Uses the compiler's exact word, return and row-end boundaries without preparing media. */
export function resolveAuthoringRecordGeometryV2(
  document: ScriptDocumentV2, input: unknown, rowId: string, timingBasis: ScriptDocumentV2,
): { dependencies: CompilerDependenciesV2; ranges: ReadonlyMap<string, FrameRangeV2> } | null {
  if (!validateDependencies(input) || input.document.projectId !== document.projectId ||
      input.document.documentId !== document.id || conflictingNarrationAudioBinding(
        [...input.narrationTimingMaps, ...input.narrationBoundaryEvidence ?? []])) return null;
  const row = document.activeDraft.blocks.find((item) => item.id === rowId);
  const basis = timingBasis.activeDraft.blocks.find((item) => item.id === rowId);
  if (timingBasis.id !== document.id || timingBasis.projectId !== document.projectId ||
      row?.type !== "narration" || basis?.type !== "narration" || row.text !== basis.text ||
      row.state !== basis.state || row.plainDirection !== basis.plainDirection ||
      row.timingPolicy !== basis.timingPolicy || !sameJson(row.tokens, basis.tokens)) return null;
  const dependencies = structuredClone(input);
  const maps = [...dependencies.narrationTimingMaps, ...dependencies.narrationBoundaryEvidence ?? []]
    .filter((item) => item.blockId === rowId);
  if (maps.length !== 1 || maps[0]!.blockRevision !== basis.version) return null;
  // Only picture edits may move a row revision without invalidating its narration observations.
  maps[0]!.blockRevision = row.version;
  const sequence = row.primaryVisualSequence;
  dependencies.occurrenceResolutions = dependencies.occurrenceResolutions.filter((item) => {
    if (item.owner.kind !== "primary_slot" || item.owner.sequenceId !== sequence?.id) return true;
    const owner = item.owner;
    const slot = sequence.slots.find((candidate) => candidate.id === owner.slotId);
    return slot?.kind === "content" && slot.payload.kind === "visual" &&
      slot.payload.payloadId === item.payloadId && slot.payload.source.kind === "media_reference" &&
      slot.payload.source.mediaReferenceId === item.mediaReferenceId &&
      authoredClipPinMatches(slot.payload, item) &&
      !authoredSelectionMismatch(slot.payload.selectedSourceRange, item) && !sourceMappingProblem(item);
  });
  const ranges = new Map<string, FrameRangeV2>();
  try {
    const plan = resolvePlan(document, { ...dependencies, preparedMedia: [] }, false, undefined, { rowId, ranges });
    if (!ranges.size || plan.diagnostics.some((item) => item.entity.id === rowId &&
        item.severity !== "warning")) return null;
    return { dependencies, ranges };
  } catch {
    return null;
  }
}

/**
 * Authoring-only geometry from trusted current compiler evidence. A logical
 * fit permits saving intent, not native delivery. The host must supply
 * project-scoped frozen evidence, never browser-provided handle capacity.
 */
export function resolveAuthoringTransitionSettingsV2(
  document: ScriptDocumentV2, input: unknown,
  divider: { transitionId: string; fromRowId?: string; toRowId: string },
  settings?: V2ExplicitTransitionSettings,
) {
  // Exact settings name an occurrence already in this document. Edge Wipe has no timing-only route.
  const swish = settings && document.rowTransitions?.some((item) => item.id === divider.transitionId && item.effect === "Swish");
  return resolveEffectTransitionSettingsV2(document, input, divider, settings, swish ? "Swish" : "Cross Dissolve");
}

function resolveEffectTransitionSettingsV2(
  document: ScriptDocumentV2, input: unknown,
  divider: { transitionId: string; fromRowId?: string; toRowId: string },
  settings?: V2ExplicitTransitionSettings,
  effect: "Cross Dissolve" | "Edge Wipe" | "Swish" = "Cross Dissolve",
): { ok: true; settings: V2ExplicitTransitionSettings; mediaQualification: "verified_delivered" | "requires_preparation" } |
   { ok: false; reason: string } {
  const unavailable = (reason: string) => ({ ok: false as const, reason });
  if (!validateDependencies(input) || !validateScriptDocumentV2(document).valid ||
      input.document.projectId !== document.projectId || input.document.documentId !== document.id ||
      input.document.liveHeadSequence !== document.liveHeadSequence || input.document.contentHash !== document.liveContentHash ||
      input.document.settingsHash !== input.authoringDefaults.settingsHash ||
      input.document.textHash !== shaText(document.activeDraft.blocks.filter((item): item is NarrationBlockV2 => item.type === "narration").map((item) => item.text).join("\n"))) {
    return unavailable("Prepare current project timing and source evidence before choosing a transition.");
  }
  try {
    const { transitionId, fromRowId, toRowId } = divider;
    const exact = rowTransitionDividerV2(document.activeDraft.blocks, fromRowId, toRowId);
    if (!exact || !transitionRowShapeForEffectV2(exact.to, effect) || exact.from && !transitionRowShapeForEffectV2(exact.from, effect)) {
      return unavailable(effect === "Swish" ? "Choose an adjacent divider between full-row clips (muted under narration) or On Camera rows." :
        "Choose an adjacent divider between qualified full-row clips (muted under narration).");
    }
    const existing = document.rowTransitions ?? [];
    const selected = existing.find((item) => item.id === transitionId);
    if (settings ? !selected || selected.state !== "active" || selected.effect !== effect ||
      selected.fromRowId !== fromRowId || selected.toRowId !== toRowId : !!selected) {
      return unavailable("The selected transition occurrence is not current.");
    }
    const neighbors = existing.filter((item) => item.id !== transitionId);
    if (rowTransitionConflictsV2(neighbors, fromRowId, toRowId)) return unavailable("This divider is occupied by another transition.");
    const built = buildTimedRows(document, input);
    // Absolute frame positions depend on the preceding spine; never use a
    // partially timed prefix or one whose narration observations are stale.
    if (built.diagnostics.some((item) => item.severity !== "warning")) {
      return unavailable("Refresh the current picture and narration timing before choosing a transition.");
    }
    const rate = input.timeline.frameRate;
    const index = built.rows.findIndex((row) => row.block.id === toRowId);
    const incomingRow = built.rows[index];
    const outgoingRow = fromRowId === undefined ? undefined : built.rows[index - 1];
    if (!incomingRow || (fromRowId === undefined ? index !== 0 : outgoingRow?.block.id !== fromRowId)) {
      return unavailable("The selected picture rows are not adjacent in current timing.");
    }
    const currentClip = (row: ProgramRow): TransitionRootSide => {
      const side = transitionRootSide(row, input, effect === "Swish");
      if (!side.descriptor) return side;
      const clip = transitionRootClip(row, input);
      const block = row.block;
      const slot = block.type === "narration" ? block.primaryVisualSequence?.slots[0] : undefined;
      const payload = block.type === "visual_only" ? block.payload : slot?.kind === "content" ? slot.payload : undefined;
      const selection = block.type === "visual_only" ? block.visualOnlyTiming.selectedSourceRange :
        slot?.kind === "content" && slot.payload.kind === "visual" ? slot.payload.selectedSourceRange : undefined;
      if (payload?.kind !== "visual" || payload.source.kind !== "media_reference" ||
          authoredSelectionMismatch(selection, clip.descriptor) ||
          clip.descriptor.selectedSourceRange && clip.requiredEnd > clip.descriptor.selectedSourceRange.endFrame) {
        throw new RangeError("The selected clip does not match current verified source evidence.");
      }
      return clip;
    };
    const incoming = currentClip(incomingRow);
    const outgoing = outgoingRow ? currentClip(outgoingRow) : undefined;
    const withoutSelected = { ...document, rowTransitions: neighbors };
    const frozenNeighbors = freezeRowTransitions(withoutSelected, input);
    const opening = frozenNeighbors.pairs.find((item) => item.fromPayloadId === undefined);
    const clearsOpening = (decision: { startFrame: number }) => !opening ||
      !!outgoing && outgoing.endFrame > opening.durationFrames && decision.startFrame >= opening.durationFrames;
    let effective: V2ExplicitTransitionSettings;
    if (outgoing) {
      const geometry = transitionPairGeometry(transitionId, outgoing, incoming, rate);
      if (settings) {
        const frames = requestedTransitionFrames(settings, rate);
        const decision = decideTransitionBoundary(geometry, frames, settings.alignment);
        if (decision.kind !== "apply") {
          const left = settings.alignment === "left" ? frames : settings.alignment === "center" ? frames / 2 : 0;
          const right = frames - left;
          return unavailable(`Insufficient source handles or adjacent clip duration: incoming lead-in needs ${left} frames (available ${geometry.incomingLeftHandleFrames}); outgoing tail needs ${right} frames (available ${geometry.outgoingRightHandleFrames}); each adjacent clip needs ${frames} frames (available ${geometry.outgoingDurationFrames} and ${geometry.incomingDurationFrames}). Shorten, change alignment, or choose Cut where qualified.`);
        }
        checkedCrossDissolveEditV2(geometry, settings, rate);
        if (!clearsOpening(decision)) return unavailable("The requested transition overlaps the opening fade.");
        effective = { ...settings };
      } else {
        const decision = defaultCrossDissolveV2(geometry, clearsOpening);
        if (!decision) return unavailable("No legal even centered dissolve fits the adjacent clips and available handles.");
        effective = { durationFrames: decision.durationFrames, alignment: "center" };
      }
    } else {
      effective = settings ?? { durationFrames: 24, alignment: "right" };
      if (effective.durationFrames !== 24 || effective.alignment !== "right" ||
          Object.keys(effective).length !== 2) return unavailable("Opening fades support only 24 frames aligned right.");
      // The qualified opening route cannot use a derived CFR rendition.
      if (!incoming.descriptor || incoming.sourceIn === undefined ||
          !sameRate(incoming.descriptor.logicalSourceBounds.frameRate, rate) ||
          incoming.sourceIn - incoming.descriptor.sourceFrameMap.packageFrameZeroLogicalFrame < 24) {
        return unavailable("An opening fade needs a reusable 24 fps source with at least 24 frames of lead-in.");
      }
    }
    const candidate: ScriptDocumentV2 = { ...document, rowTransitions: [...neighbors, {
      id: transitionId, ...(fromRowId === undefined ? {} : { fromRowId }), toRowId,
      effect, state: "active", settings: { ...effective, ...(effect === "Edge Wipe" ? { angle: 180 } : {}) },
    }] };
    const frozen = freezeRowTransitions(candidate, input);
    if (frozen.pairs.find((item) => item.pair.id === transitionId)?.disposition !== "apply") {
      return unavailable("The requested transition does not fit the current verified source range.");
    }
    // Only the independent delivery path may attest a prepared rendition.
    // Missing or outdated preparation does not shrink a logically legal default.
    let mediaQualification: "verified_delivered" | "requires_preparation" = "requires_preparation";
    try {
      if (new Set(input.preparedMedia.map((binding) => binding.requirementKey)).size !== input.preparedMedia.length) {
        throw new RangeError("Ambiguous prepared-media bindings");
      }
      const resolved = resolvePlan(candidate, input, false, frozen.handles, undefined, false, true);
      const plans = emittedTransitionPlans(frozen.pairs, resolved, input);
      if (plans.some((item) => item.id === transitionId && item.disposition === "apply")) mediaQualification = "verified_delivered";
    } catch (error) {
      if (error instanceof SwishOverlapError) return unavailable(error.message);
      /* A new preparation is needed; no native qualification implied. */
    }
    return { ok: true, settings: effective, mediaQualification };
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : "Current transition geometry is unavailable.");
  }
}

/** Verify exact selected intents against one frozen head and the final candidate,
 * not a sequence of intermediate document revisions. Native delivery remains
 * independently qualified by the native build path. */
export function validateTransitionMenuCandidateV2(
  original: ScriptDocumentV2, candidate: ScriptDocumentV2, input: unknown,
  target: TransitionBuildTargetV2 | undefined,
  choices: readonly { transitionId: string; choice: TransitionChoiceV2 }[],
): { ok: true } | { ok: false; reason: string } {
  const unavailable = (reason: string) => ({ ok: false as const, reason });
  if (!validateDependencies(input) || !target ||
      input.document.projectId !== original.projectId || input.document.documentId !== original.id ||
      input.document.liveHeadSequence !== original.liveHeadSequence || input.document.contentHash !== original.liveContentHash ||
      input.timeline.frameRate.numerator !== target.frameRate.numerator ||
      input.timeline.frameRate.denominator !== target.frameRate.denominator) {
    return unavailable("Prepare current project timing and qualified Resolve Build evidence.");
  }
  try {
    const frozen = freezeRowTransitions(candidate, input);
    const applied = frozen.pairs.filter(item => item.disposition === "apply");
    // Qualification is a property of the entire proposed Build, not just
    // the changed effect. Use the compiler's exact normalized frame settings
    // for historical occurrences (including durationSeconds).
    for (const item of applied) {
      const id = transitionMenuIdForEffectV2(item.pair.effect);
      if (!id) return unavailable("Unknown or ambiguous verified transition identity.");
      const availability = transitionMenuRequestAvailabilityV2(id, target, {
        placement: item.fromPayloadId === undefined ? "opening" : "adjacent",
        durationFrames: item.durationFrames, alignment: item.alignment,
        // Native Angle 90 is qualified for retained Edge Wipe intent;
        // newly selected Angle remains restricted to 180 by the chooser.
        ...(item.angle === undefined ? {} : { angle: item.angle }),
      }, applied.filter(other => other !== item).map(other => other.pair.effect),
      !choices.some(choice => choice.transitionId === item.pair.id));
      if (!availability.available) return unavailable(availability.reason);
    }
    // Native Build checks runtime for every emitted Edge Wipe plan, including
    // one that falls back to Cut; mixing considers only applied plans above.
    if (frozen.pairs.some(item => item.disposition !== "apply" && item.pair.effect === "Edge Wipe")) {
      const support = transitionMenuAvailabilityV2(EDGE_WIPE_MENU_ID, target);
      if (!support.available) return unavailable(support.reason);
    }
    if (frozen.pairs.some(item => item.disposition !== "apply" && item.pair.effect === "Swish")) {
      const support = transitionMenuAvailabilityV2(SWISH_MENU_ID, target);
      if (!support.available) return unavailable(support.reason);
    }
    for (const { transitionId, choice } of choices) {
      const descriptor = transitionMenuDescriptorV2(choice.menuId);
      const selected = candidate.rowTransitions?.find(item => item.id === transitionId);
      if (!descriptor || !selected || selected.state !== "active" || selected.effect !== descriptor.effect || !sameAuthoringJsonV2(selected.settings, choice.settings)) {
        return unavailable("The requested transition does not match the current saved occurrence.");
      }
      const pair = frozen.pairs.find(item => item.pair.id === transitionId);
      const availability = transitionMenuRequestAvailabilityV2(choice.menuId, target, {
        placement: selected.fromRowId === undefined ? "opening" : "adjacent", ...choice.settings,
      }, frozen.pairs.filter(item => item.pair.id !== transitionId && item.disposition === "apply").map(item => item.pair.effect));
      if (!availability.available) return unavailable(availability.reason);
      const { durationFrames, alignment } = choice.settings;
      const geometry = resolveEffectTransitionSettingsV2(candidate, input, {
        transitionId, ...(selected.fromRowId === undefined ? {} : { fromRowId: selected.fromRowId }), toRowId: selected.toRowId,
      }, { durationFrames, alignment }, descriptor.effect);
      if (!geometry.ok) return geometry;
      if (pair?.disposition !== "apply") return unavailable(pair?.reason ?? "The requested transition does not fit the current verified source range.");
    }
    return { ok: true };
  } catch (error) {
    return unavailable(error instanceof Error ? error.message : "Current transition geometry is unavailable.");
  }
}

export function resolveMediaRequirementsV2(documentInput: unknown, input: MediaRequirementsInputV2): MediaRequirementsResultV2 {
  const validation = validateScriptDocumentV2(documentInput);
  if (!validation.valid) return { ok: false, diagnostics: validation.diagnostics.map((item) => ({ code: item.code, message: item.message, jsonPath: item.jsonPath, ...(item.entityId ? { entityId: item.entityId } : {}) })) };
  try {
    const document = documentInput as ScriptDocumentV2;
    const unresolved = unresolvedResearchMedia(document);
    if (unresolved) return { ok: false, diagnostics: [unresolved] };
    const malformedText = malformedFrozenText(document);
    if (malformedText) return { ok: false, diagnostics: [malformedText] };
    const audioBindingProblem = conflictingNarrationAudioBinding([...input.timing, ...input.boundaryEvidence ?? []]);
    if (audioBindingProblem) return { ok: false, diagnostics: [audioBindingProblem] };
    for (const descriptor of input.sourceDescriptors) {
      const mappingProblem = sourceMappingProblem(descriptor);
      if (mappingProblem) return { ok: false, diagnostics: [{ code: "SOURCE_MAPPING_MISMATCH", message: mappingProblem, entityId: descriptor.payloadId }] };
    }
    // Build the same temporal plan as compilation; source preparation consumes these exact intervals.
    const synthetic: CompilerDependenciesV2 = {
      schemaVersion: "compiler-dependencies/v2", build: { buildId: document.id, manifestId: document.id, reportId: document.id, buildClass: "preview" },
      document: { documentId: document.id, projectId: document.projectId, revision: 1, liveHeadSequence: document.liveHeadSequence, contentHash: document.liveContentHash, textHash: shaText(document.activeDraft.blocks.filter((item): item is NarrationBlockV2 => item.type === "narration").map((item) => item.text).join("\n")), settingsHash: input.defaults.settingsHash },
      ...(input.introOutro ? { introOutro: input.introOutro } : {}),
      compiler: { version: input.compilerVersion ?? "compiler/v2", sourceHash: `sha256:${"0".repeat(64)}`, profileHash: `sha256:${"0".repeat(64)}` }, authoringDefaults: input.defaults,
      timeline: { frameRate: input.frameRate, width: 1, height: 1, audioSampleRate: 48000, startFrame: 0, durationFrames: 1 }, tracks: [{ id: "video", kind: "video", index: 1, name: "video" }],
      roles: { primaryRootTrackId: "video", childTrackIds: [], overlayTrackIds: [], presenterTrackId: "video", placeholderTrackId: "video", narrationTrackId: "video", sourceAudioTrackIds: [], markerTrackId: "video" }, narrationTimingMaps: [...input.timing], ...(input.boundaryEvidence ? { narrationBoundaryEvidence: [...input.boundaryEvidence] } : {}), ...(input.quietGapEvidence ? { narrationQuietGapEvidence: input.quietGapEvidence } : {}), occurrenceResolutions: [...input.sourceDescriptors], preparedMedia: [], presenterAlignmentResolutions: [],
    };
    if (!validateDependencies(synthetic)) return { ok: false, diagnostics: schemaDiagnostics(validateDependencies.errors, "DEPENDENCIES") };
      const validRows = buildTimedRows(document, synthetic, false);
      if (validRows.diagnostics.length) return { ok: false, diagnostics: validRows.diagnostics.map((item) => ({ code: item.code, message: item.message, ...(item.entity.id ? { entityId: item.entity.id } : {}) })) };
    if (input.missingResolveTransitions) synthetic.missingResolveTransitions = input.missingResolveTransitions;
    const frozenTransitions = freezeRowTransitions(document, synthetic, false);
    const plan = resolvePlan(document, synthetic, false, frozenTransitions.handles);
    const hardRefusal = plan.diagnostics.find((item) => ["BOUNDARY_EVIDENCE_REQUIRED", "STALE_ANCHOR", "COLLAPSED_BOUNDARY", "SOURCE_MAPPING_MISMATCH", "SOURCE_INSUFFICIENT", "TRACK_ROLE_COLLISION", "MISSING_OCCURRENCE_BINDING"].includes(item.code));
    if (hardRefusal) return { ok: false, diagnostics: [{ code: hardRefusal.code, message: hardRefusal.message, ...(hardRefusal.entity.id ? { entityId: hardRefusal.entity.id } : {}), ...(hardRefusal.code === "BOUNDARY_EVIDENCE_REQUIRED" && hardRefusal.entity.path ? { jsonPath: hardRefusal.entity.path } : {}) }] };
    return { ok: true, requirements: plan.requirements, durationFrames: plan.durationFrames };
  } catch (error) {
    return { ok: false, diagnostics: [{ code: "MEDIA_NEEDS_FAILED", message: error instanceof Error ? error.message : String(error) }] };
  }
}
