/**
 * S17 r10 single audio cue (#1035). One user-facing ♪ cue over the saved,
 * role-routed `rowAudioSpans`. Pure functions only: no saved format changes,
 * and `place_row_audio` / the compiler keep their current behaviour.
 */
import type { MusicCueTimingV2, RowAudioSourceV2, RowAudioSpanIntentV2 } from "./generated/contracts-v2.js";
import type { PlaceRowAudioV2 } from "./authoring-v2-rows.js";

export type RowAudioRoleV2 = NonNullable<RowAudioSpanIntentV2["role"]>;
/** Saved cue source kind. Footage that plays its own audio is a picture, not a cue. */
export type RowAudioSourceKindV2 = "audio_file" | "footage_audio";

export function rowAudioRoleV2(span: Pick<RowAudioSpanIntentV2, "role">): RowAudioRoleV2 {
  return span.role ?? "music";
}

/** A logged clip's cut audio carries `researchClipAudio`; everything else is a supplied audio file. */
export function rowAudioSourceKindV2(source: RowAudioSourceV2): RowAudioSourceKindV2 {
  return source.researchClipAudio ? "footage_audio" : "audio_file";
}

/** Nominal (Full) gain the compiler already applies when `gainDb` is absent. */
export const ROW_AUDIO_NOMINAL_GAIN_DB = { music: -12, effects: -12, ambience: -18, dialogue: -6 } as const;

/**
 * Footage audio has no target of its own. Full is the normal mix level, which
 * is whatever the compiler already applies to its routed role (Dialogue). A
 * new `allow_overlap` use saves no `gainDb`; the writer-acknowledged use saves
 * exactly what the unchanged `place_row_audio` saves (its role nominal). `kind` is kept so callers state what they
 * mean; both kinds read the same role table.
 */
export function nominalRowAudioGainDb(role: RowAudioRoleV2, kind: RowAudioSourceKindV2): number {
  void kind;
  return ROW_AUDIO_NOMINAL_GAIN_DB[role];
}

/** Writer-facing level. Off applies only to pictured Footage, never to a ♪ cue. */
export type RowAudioLevelV2 = "full" | "low" | "off";

/**
 * Low is a relative attenuation below Full, in dB, the same for audio cues and
 * footage audio. Producer decision (#1035, 2026-12-03): -15 dB by default; the
 * user changes it in the gear (settings) menu. Allowed range -60..0 dB, which
 * matches the saved `gainDb` bounds; 0 makes Low equal to Full.
 */
export const ROW_AUDIO_LOW_ATTENUATION_DB_DEFAULT = -15;
export const ROW_AUDIO_LOW_ATTENUATION_DB_MIN = -60;
export const ROW_AUDIO_LOW_ATTENUATION_DB_MAX = 0;

/** A problem message for an invalid Low setting, or null when it is valid. */
export function validateRowAudioLowAttenuationDb(value: unknown): string | null {
  if (typeof value !== "number" || !Number.isFinite(value) ||
      value < ROW_AUDIO_LOW_ATTENUATION_DB_MIN || value > ROW_AUDIO_LOW_ATTENUATION_DB_MAX) {
    return `The Low level must be a number of dB between ${ROW_AUDIO_LOW_ATTENUATION_DB_MIN} and ${ROW_AUDIO_LOW_ATTENUATION_DB_MAX}.`;
  }
  return null;
}

export type RowAudioLevelOffsetV2 =
  | { ok: true; offsetDb: number | null }
  | { ok: false; message: string };

/**
 * Offset from the normal (Full) level: Full = 0 dB, Low = the setting
 * (default -15 dB), Off = null (silent, footage only). An invalid setting is
 * refused, never clamped.
 */
export function rowAudioLevelOffsetV2(level: RowAudioLevelV2, lowAttenuationDb: number = ROW_AUDIO_LOW_ATTENUATION_DB_DEFAULT,
  surface: "cue" | "footage" = "cue"): RowAudioLevelOffsetV2 {
  if (level === "full") return { ok: true, offsetDb: 0 };
  if (level === "off") {
    // r10: a ♪ cue offers Full / Low only. Off belongs to pictured Footage.
    return surface === "footage" ? { ok: true, offsetDb: null } : { ok: false, message: "An audio cue is Full or Low. Remove the cue to silence it." };
  }
  if (level !== "low") return { ok: false, message: "Level must be Full, Low or Off." };
  const problem = validateRowAudioLowAttenuationDb(lowAttenuationDb);
  return problem ? { ok: false, message: problem } : { ok: true, offsetDb: lowAttenuationDb };
}

/**
 * Effective gain for a level, relative to a cue's own Full: a saved `gainDb`
 * if the record carries one (it loads unchanged), otherwise the role nominal.
 * Without an explicit level, use the cue's saved choice, defaulting to Full.
 * An audio cue is never Off. A result outside the saved -60..0 dB range is
 * refused, not clamped. Pictured Footage Low is delivered by its own fixed
 * Quiet policy today, not by this function (see the doc, package 2b).
 */
export function rowAudioLevelGainDbV2(span: Pick<RowAudioSpanIntentV2, "role" | "settings" | "source">,
  level: RowAudioLevelV2 = span.settings.level ?? "full",
  lowAttenuationDb: number = ROW_AUDIO_LOW_ATTENUATION_DB_DEFAULT): RowAudioLevelOffsetV2 {
  const offset = rowAudioLevelOffsetV2(level, lowAttenuationDb, "cue");
  if (!offset.ok || offset.offsetDb === null) return offset;
  const full = span.settings.gainDb ?? nominalRowAudioGainDb(rowAudioRoleV2(span), rowAudioSourceKindV2(span.source));
  const gain = full + offset.offsetDb;
  if (gain < ROW_AUDIO_LOW_ATTENUATION_DB_MIN) {
    return { ok: false, message: `Low would play at ${gain} dB, below the ${ROW_AUDIO_LOW_ATTENUATION_DB_MIN} dB floor. Raise this cue's level or the Low setting.` };
  }
  return { ok: true, offsetDb: gain };
}

/**
 * Fade support the compiler delivers today. Fades are off by default in S17
 * r8, but the compiler still applies the fixed legacy ramp. Only Music accepts
 * a saved `fadeOutMs`; a fade-in is never saved.
 */
export const ROW_AUDIO_FADE_SUPPORT: Readonly<Record<RowAudioRoleV2, { fixedFrames: number; fadeOutMs: boolean; fadeInMs: false }>> = {
  music: { fixedFrames: 6, fadeOutMs: true, fadeInMs: false },
  ambience: { fixedFrames: 6, fadeOutMs: false, fadeInMs: false },
  effects: { fixedFrames: 1, fadeOutMs: false, fadeInMs: false },
  dialogue: { fixedFrames: 2, fadeOutMs: false, fadeInMs: false },
};

/** Where an overlap with narration came from. Only `writer_acknowledged` is a writer's act. */
export type RowAudioOverlapProvenanceV2 =
  | { kind: "writer_acknowledged" }
  | { kind: "policy_allow_overlap" }
  /**
   * The saved cue breaks the contract (a bad gain or fade, both overlap fields, an unknown
   * policy, a non-true acknowledgment, a non-Dialogue role or a policy on a
   * plain file), so none of them can be trusted. `problems` are the reasons.
   */
  | { kind: "conflict"; problems: string[] }
  | { kind: "none" };

/** The overlap checks shared by the provenance reader and `validateRowAudioCueV2`. */
function rowAudioOverlapProblemsV2(span: Pick<RowAudioSpanIntentV2, "role" | "settings" | "source">): string[] {
  const problems: string[] = [];
  const { narrationOverlapAcknowledged: ack, overlapPolicy: policy } = span.settings;
  if (ack !== undefined && ack !== true) problems.push("narrationOverlapAcknowledged is only ever saved as true.");
  if (policy !== undefined && policy !== "allow_overlap") problems.push("overlapPolicy must be allow_overlap.");
  if (ack === true && policy !== undefined) problems.push("An overlap policy cannot carry a writer acknowledgment it did not receive.");
  if ((ack !== undefined || policy !== undefined) && rowAudioRoleV2(span) !== "dialogue") problems.push("Only Dialogue routing carries narration overlap.");
  if (policy !== undefined && span.source.researchClipAudio === undefined) problems.push("An overlap policy is only defined for logged clip audio.");
  return problems;
}

/** Reads provenance only from a record `validateRowAudioCueV2` accepts; anything it rejects is a `conflict`. */
export function rowAudioOverlapProvenanceV2(span: Pick<RowAudioSpanIntentV2, "role" | "settings" | "source">): RowAudioOverlapProvenanceV2 {
  const problems = rowAudioCueProblemsV2(span);
  if (problems.length > 0) return { kind: "conflict", problems };
  if (span.settings.narrationOverlapAcknowledged === true) return { kind: "writer_acknowledged" };
  if (span.settings.overlapPolicy === "allow_overlap") return { kind: "policy_allow_overlap" };
  return { kind: "none" };
}

/** What the writer chose about narration overlap. There is no default. */
export type DirectClipAudioOverlapV2 =
  | { kind: "refuse" }
  /** The writer confirmed the overlap. Saved exactly like today's Dialogue. */
  | { kind: "writer_acknowledged" }
  /** An explicit placement policy. Saved as `overlapPolicy`; no acknowledgment is written. */
  | { kind: "allow_overlap" };

/** Authoring command shape. Source identity is supplied by the trusted host, never by the caller. */
export interface PlaceDirectClipAudioV2 {
  kind: "place_direct_clip_audio";
  cueId: string;
  expectedRevision: number;
  point: Extract<NonNullable<MusicCueTimingV2["timelineIn"]>, { kind: "word" }>;
  endPoint: Extract<NonNullable<MusicCueTimingV2["timelineOut"]>, { kind: "word" }>;
  sourceInFrame: number;
  /**
   * Omit for the r10 default: Source In plus the two Script pins, with Source
   * Out calculated at build. Give it for the legacy four-pin fixed window.
   */
  sourceOutFrame?: number;
  overlap: DirectClipAudioOverlapV2;
}

export type DirectClipAudioPlanV2 =
  | { ok: true; span: RowAudioSpanIntentV2; command: PlaceRowAudioV2 | null }
  | { ok: false; code: "ROW_COMMAND_INVALID" | "SPEECH_NARRATION_OVERLAP"; message: string };

const refuse = (code: "ROW_COMMAND_INVALID" | "SPEECH_NARRATION_OVERLAP", message: string): DirectClipAudioPlanV2 => ({ ok: false, code, message });

/**
 * Plan a new audio-only use of a logged clip. The source is the trusted
 * host's verified pin and must be a logged clip's cut audio. The span is the
 * record a save would write. `command` is the existing `place_row_audio` only
 * for a writer-acknowledged four-pin overlap; a three-pin use and an `allow_overlap` policy has no saved
 * command yet (see row-audio-single-cue.md).
 */
export function planDirectClipAudioV2(trusted: RowAudioSourceV2, request: PlaceDirectClipAudioV2): DirectClipAudioPlanV2 {
  if (!trusted.researchClipAudio) return refuse("ROW_COMMAND_INVALID", "A direct audio-only use needs a verified logged clip source.");
  const overlap = request.overlap?.kind;
  if (overlap !== "refuse" && overlap !== "writer_acknowledged" && overlap !== "allow_overlap") {
    return refuse("ROW_COMMAND_INVALID", "Choose how this audio overlaps the narration.");
  }
  if (overlap === "refuse") return refuse("SPEECH_NARRATION_OVERLAP", "This audio will play over the existing narration. Confirm the overlap to place it without changing narration.");
  const { point, endPoint, sourceInFrame: from, sourceOutFrame: out } = request;
  if (point?.kind !== "word" || point.anchor?.affinity !== "before" || endPoint?.kind !== "word" || endPoint.anchor?.affinity !== "after" ||
      !Number.isSafeInteger(from) || from < 0 || (out !== undefined && (!Number.isSafeInteger(out) || out <= from))) {
    return refuse("ROW_COMMAND_INVALID", "Choose a spoken-word start, an audible word end and a whole-frame source start, with an optional later source end.");
  }
  const span: RowAudioSpanIntentV2 = {
    id: request.cueId, role: "dialogue",
    startRowId: request.point.anchor.blockId, endRowId: request.endPoint.anchor.blockId,
    source: structuredClone(trusted),
    settings: overlap === "writer_acknowledged" ? { gainDb: ROW_AUDIO_NOMINAL_GAIN_DB.dialogue, narrationOverlapAcknowledged: true } : { overlapPolicy: "allow_overlap" },
    timing: { sourceInFrame: request.sourceInFrame, ...(out === undefined ? {} : { sourceOutFrame: out }),
      timelineIn: structuredClone(request.point), timelineOut: structuredClone(request.endPoint) },
  };
  // The unchanged command needs the four-pin window; a three-pin use has no command yet.
  const command: PlaceRowAudioV2 | null = overlap === "writer_acknowledged" && out !== undefined ? {
    kind: "place_row_audio", role: "dialogue", cueId: request.cueId, expectedRevision: request.expectedRevision,
    point: request.point, endPoint: request.endPoint, sourceInFrame: request.sourceInFrame,
    sourceOutFrame: out, acknowledgeNarrationOverlap: true,
  } : null;
  return { ok: true, span, command };
}

/** Every S17 shape check, shared by the validator and the provenance reader. */
function rowAudioCueProblemsV2(span: Pick<RowAudioSpanIntentV2, "role" | "settings" | "source">): string[] {
  const problems = rowAudioOverlapProblemsV2(span);
  const role = rowAudioRoleV2(span);
  if (span.settings.gainDb !== undefined && !(Number.isFinite(span.settings.gainDb) && span.settings.gainDb >= -60 && span.settings.gainDb <= 0)) {
    problems.push("gainDb must be between -60 and 0.");
  }
  if (span.settings.fadeOutMs !== undefined && !ROW_AUDIO_FADE_SUPPORT[role].fadeOutMs) problems.push(`${role} cannot save a fade-out duration yet.`);
  if (Object.hasOwn(span.settings, "fadeInMs")) problems.push("A fade-in duration is not part of the saved contract yet.");
  return problems;
}

/** Problems with one saved cue's S17 shape. Legacy records stay valid; this never rewrites them. */
export function validateRowAudioCueV2(span: RowAudioSpanIntentV2): string[] {
  return rowAudioCueProblemsV2(span);
}
