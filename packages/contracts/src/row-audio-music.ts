import type { RationalRate } from "./generated/contracts-v2.js";

/** One duration-bearing, active program row in compiled timeline order. */
export interface MusicRowBounds {
  id: string;
  startFrame: number;
  endFrame: number;
  /** Optional independent guards when the caller retains authoring metadata. */
  sectionId?: string;
  active?: boolean;
}

export interface MusicSpanFrames {
  recordRange: { startFrame: number; endFrame: number };
  sourceRange: { startFrame: number; endFrame: number };
  requestedEndFrame: number;
  shorterThanRows: boolean;
  fadeInFrames: number;
  fadeOutFrames: number;
}

/** Fit three pins, clipping only the calculated edge against the program or source. */
export function planRowAudioFrames(
  sourceIn: number | undefined, sourceOut: number | undefined,
  scriptIn: number | undefined, scriptOut: number | undefined,
  sourceLength: number, programStart: number, programEnd: number,
  fixedFade: number,
): MusicSpanFrames & { uncoveredStartFrames: number; cutOffFrames: number; cutOffAtStart: boolean } {
  const pins = [sourceIn, sourceOut, scriptIn, scriptOut].filter((value) => value !== undefined);
  if (pins.length !== 3 || !pins.every(Number.isSafeInteger)) {
    throw new RangeError("Set exactly three source or script timing points.");
  }
  if (sourceIn !== undefined && (sourceIn < 0 || sourceIn >= sourceLength) ||
      sourceOut !== undefined && (sourceOut <= 0 || sourceOut > sourceLength)) {
    throw new RangeError("A pinned audio point falls outside the source. Adjust a source trim.");
  }
  if (scriptIn !== undefined && (scriptIn < programStart || scriptIn >= programEnd) ||
      scriptOut !== undefined && (scriptOut <= programStart || scriptOut > programEnd)) {
    throw new RangeError("A pinned audio point falls outside the program. Move a script pin.");
  }
  const fixedLength = sourceIn !== undefined && sourceOut !== undefined;
  const duration = fixedLength ? sourceOut - sourceIn : scriptOut! - scriptIn!;
  const available = fixedLength
    ? scriptIn === undefined ? scriptOut! - programStart : programEnd - scriptIn
    : sourceIn === undefined ? sourceOut! : sourceLength - sourceIn;
  const play = Math.min(duration, available);
  if (play <= 0) throw new RangeError("Choose ordered audio timing points with at least one playable frame.");
  const from = scriptIn === undefined || sourceIn === undefined ? scriptOut! - play : scriptIn;
  const through = from + play;
  const trim = scriptIn === undefined || sourceIn === undefined ? sourceOut! - play : sourceIn;
  const fade = Math.min(fixedFade, Math.floor(play / 2));
  return {
    recordRange: { startFrame: from, endFrame: through },
    sourceRange: { startFrame: trim, endFrame: trim + play },
    requestedEndFrame: scriptOut ?? through,
    shorterThanRows: !fixedLength && sourceIn !== undefined && play < duration,
    uncoveredStartFrames: !fixedLength && sourceIn === undefined ? duration - play : 0,
    cutOffFrames: fixedLength ? duration - play : 0,
    cutOffAtStart: scriptIn === undefined,
    fadeInFrames: fade,
    fadeOutFrames: fade,
  };
}

/** The S17 cap applies before rounding, and a rounded ramp cannot cross the midpoint. */
export function resolveRowAudioFadeFrames(milliseconds: number, cueFrames: number, rate: RationalRate): number {
  const frames = resolveMusicFadeOutFrames(milliseconds, cueFrames, rate);
  if (milliseconds > 8000 || BigInt(milliseconds) * 2n * BigInt(rate.numerator) > BigInt(cueFrames) * 1000n * BigInt(rate.denominator)) {
    throw new RangeError("Each audio fade can be at most half the playable cue or eight seconds.");
  }
  return Math.min(frames, Math.floor(cueFrames / 2));
}

export function availableMusicFrames(
  sourceSamples: number,
  sampleRate: number,
  timelineRate: { numerator: number; denominator: number },
): number {
  if (![sourceSamples, sampleRate, timelineRate.numerator, timelineRate.denominator]
    .every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError("music requires verified positive sample/rate integers");
  }
  const available = BigInt(sourceSamples) * BigInt(timelineRate.numerator)
    / (BigInt(sampleRate) * BigInt(timelineRate.denominator));
  if (available > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new RangeError("music duration exceeds safe frame range");
  }
  return Number(available);
}

/** Quantize an explicit fade upward to whole frames within the delivered cue. */
export function resolveMusicFadeOutFrames(fadeOutMs: number, cueFrames: number, rate: RationalRate): number {
  if (!Number.isSafeInteger(fadeOutMs) || fadeOutMs < 0) {
    throw new RangeError("Music fade-out must be a nonnegative whole number of milliseconds.");
  }
  if (![cueFrames, rate.numerator, rate.denominator].every((value) => Number.isSafeInteger(value) && value > 0)) {
    throw new RangeError("Music fade-out needs a positive exact cue duration and frame rate.");
  }
  const units = 1000n * BigInt(rate.denominator);
  const requested = BigInt(fadeOutMs) * BigInt(rate.numerator);
  if (requested > BigInt(cueFrames) * units) {
    throw new RangeError("Music fade-out is longer than the cue. Shorten the fade or extend the cue.");
  }
  return Number((requested + units - 1n) / units);
}

/**
 * Resolve keeps at most cue length - 1 frames of fade-in plus fade-out, and
 * silently shortens the rest (measured on Studio 21.2.0 build 6, #1194). Ask
 * for no more than it will hold, taking the frame from the fade-out.
 * `fit_fade_out_frames` in v2_package.py recomputes this for the package check.
 */
export function fitRowAudioFadeOutFrames(fadeInFrames: number, fadeOutFrames: number, cueFrames: number): number {
  return Math.max(0, Math.min(fadeOutFrames, cueFrames - 1 - fadeInFrames));
}

/** A default fade rounds up to whole frames, then shortens to the room the cue has. */
export function defaultRowAudioFadeFrames(milliseconds: number, roomFrames: number, rate: RationalRate): number {
  const units = 1000n * BigInt(rate.denominator);
  const requested = (BigInt(milliseconds) * BigInt(rate.numerator) + units - 1n) / units;
  return Math.min(Number(requested), roomFrames);
}

export function planAnchoredMusicFrames(
  sourceIn: number | undefined,
  sourceOut: number | undefined,
  timelineIn: number | undefined,
  timelineOut: number | undefined,
  sourceLength: number,
  timelineLength: number,
): MusicSpanFrames {
  const points = [sourceIn, sourceOut, timelineIn, timelineOut];
  if (points.filter((point) => point !== undefined).length !== 3) {
    throw new RangeError("Fix exactly three of the four music timing points.");
  }
  // Do the arithmetic exactly even when intermediate sums exceed safe integers.
  const [si, so, ti, to] = points.map((point) => BigInt(point ?? 0)) as [bigint, bigint, bigint, bigint];
  const sourceStart = Number(sourceIn === undefined ? so - (to - ti) : si);
  const sourceEnd = Number(sourceOut === undefined ? si + (to - ti) : so);
  const recordStart = Number(timelineIn === undefined ? to - (so - si) : ti);
  const recordEnd = Number(timelineOut === undefined ? ti + (so - si) : to);
  if (sourceStart < 0 || sourceEnd > sourceLength || sourceEnd <= sourceStart) {
    throw new RangeError("The music window falls outside the source or has no duration. Adjust a source trim or move a timeline pin.");
  }
  if (recordStart < 0 || recordEnd > timelineLength || recordEnd <= recordStart) {
    throw new RangeError("The music cue falls outside the built timeline or has no duration. Move a timeline pin or shorten the source window.");
  }
  const fade = Math.min(6, Math.floor((recordEnd - recordStart) / 2));
  return {
    recordRange: { startFrame: recordStart, endFrame: recordEnd },
    sourceRange: { startFrame: sourceStart, endFrame: sourceEnd },
    requestedEndFrame: recordEnd,
    shorterThanRows: false,
    fadeInFrames: fade,
    fadeOutFrames: fade,
  };
}

/**
 * Project one verified PCM source onto consecutive active rows. Frame ranges
 * are half-open; a partial last audio frame is never passed to Resolve.
 *
 * The compiler selects program rows and validates section membership before
 * calling this pure helper. If supplied, active and sectionId are checked here
 * too. Source metadata must already have passed the local hash/WAV verifier.
 */
export function planMusicSpanFrames(
  rows: readonly MusicRowBounds[],
  startRowId: string,
  endRowId: string,
  sourceSamples: number,
  sampleRate: number,
  timelineRate: { numerator: number; denominator: number },
): MusicSpanFrames | null {
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row.id || ids.has(row.id)) {
      throw new RangeError("music rows need unique, nonempty identities");
    }
    ids.add(row.id);
  }
  const from = rows.findIndex((row) => row.id === startRowId);
  const through = rows.findIndex((row) => row.id === endRowId);
  if (from < 0 || through < from) {
    throw new RangeError("music span endpoints are not ordered active rows");
  }

  const section = rows[from]!.sectionId;
  for (let i = from; i <= through; i++) {
    const row = rows[i]!;
    if (
      row.active === false || row.sectionId !== section ||
      !Number.isSafeInteger(row.startFrame) || !Number.isSafeInteger(row.endFrame) ||
      row.startFrame < 0 || row.endFrame <= row.startFrame ||
      (i > from && rows[i - 1]!.endFrame !== row.startFrame)
    ) {
      throw new RangeError("music span has inactive, cross-section, or noncontiguous row geometry");
    }
  }

  const available = availableMusicFrames(sourceSamples, sampleRate, timelineRate);
  const first = rows[from]!.startFrame;
  const desiredEnd = rows[through]!.endFrame;
  const emittedFrames = Math.min(desiredEnd - first, available);
  if (emittedFrames <= 0) return null;
  const last = first + emittedFrames;
  if (!Number.isSafeInteger(last)) {
    throw new RangeError("music endpoint exceeds safe frame range");
  }
  const fade = Math.min(6, Math.floor(emittedFrames / 2));
  return {
    recordRange: { startFrame: first, endFrame: last },
    sourceRange: { startFrame: 0, endFrame: emittedFrames },
    requestedEndFrame: desiredEnd,
    shorterThanRows: last < desiredEnd,
    fadeInFrames: fade,
    fadeOutFrames: fade,
  };
}

/** Each saved role's first-choice track. A sound that overlaps takes another of these four (#1194). */
export const ROW_AUDIO_LANES = {
  music: { key: "musicTrackId", index: 5 },
  ambience: { key: "ambienceTrackId", index: 6 },
  effects: { key: "effectsTrackId", index: 7 },
  dialogue: { key: "dialogueTrackId", index: 8 },
} as const;

/** The track added when an overlapping sound needs one that no saved role uses in this build. */
export const spareSoundTrack = (index: number) => ({ id: `sound-a${index}`, kind: "audio" as const, index, name: `A${index} Sound` });

/**
 * Pick a track for every sound, in start order (saved order on a tie). A sound
 * keeps its role's own track when that is free, otherwise takes the lowest free
 * one. Half-open ranges may touch. Null means every track is busy at its start,
 * which only happens when more sounds play at once than there are tracks.
 * `assign_sound_lanes` in music_input.py recomputes this for the package check.
 */
export function assignSoundLanes(
  sounds: readonly { home: number; startFrame: number; endFrame: number }[], lanes: readonly number[],
): (number | null)[] {
  const busyUntil = new Map(lanes.map((lane) => [lane, 0]));
  const picked: (number | null)[] = sounds.map(() => null);
  const order = sounds.map((_, index) => index).sort((a, b) => sounds[a]!.startFrame - sounds[b]!.startFrame || a - b);
  for (const index of order) {
    const { home, startFrame, endFrame } = sounds[index]!;
    const free = lanes.filter((lane) => busyUntil.get(lane)! <= startFrame);
    const lane = free.includes(home) ? home : free[0];
    if (lane === undefined) continue;
    busyUntil.set(lane, endFrame);
    picked[index] = lane;
  }
  return picked;
}

/** A fixed one-shot source window starts at the measured word, never extends the program. */
export function planPointAudioFrames(
  sourceIn: number, sourceOut: number, wordFrame: number, sourceLength: number, sectionEnd: number,
): MusicSpanFrames {
  const geometry = planAnchoredMusicFrames(sourceIn, sourceOut, wordFrame, undefined, sourceLength, sectionEnd);
  const fade = Math.min(1, Math.floor((geometry.recordRange.endFrame - geometry.recordRange.startFrame) / 2));
  return { ...geometry, fadeInFrames: fade, fadeOutFrames: fade };
}

/** A fixed Speech excerpt fits inside the selected audible word range at 1x. */
export function planSpeechSpanFrames(
  sourceIn: number, sourceOut: number, start: number, requestedEnd: number, sourceLength: number,
): MusicSpanFrames {
  if (![sourceIn, sourceOut, start, requestedEnd, sourceLength].every(Number.isSafeInteger) ||
      sourceIn < 0 || sourceOut <= sourceIn || sourceOut > sourceLength || start < 0 || requestedEnd <= start) {
    throw new RangeError("Choose a verified Speech source window and measured, ordered spoken words.");
  }
  if (sourceOut - sourceIn > requestedEnd - start) {
    throw new RangeError("The Speech selection is longer than the word range. Explicitly trim the source or select a longer word range.");
  }
  const geometry = planAnchoredMusicFrames(sourceIn, sourceOut, start, undefined, sourceLength, requestedEnd);
  const fade = Math.min(2, Math.floor((sourceOut - sourceIn) / 2));
  return { ...geometry, requestedEndFrame: requestedEnd, shorterThanRows: geometry.recordRange.endFrame < requestedEnd,
    fadeInFrames: fade, fadeOutFrames: fade };
}

/** A measured Ambience range uses only whole supplied frames; exact ends never truncate. */
export function planAmbienceFrames(
  sourceIn: number, start: number, end: number, available: number, timelineLength: number, exactEnd: boolean,
): MusicSpanFrames | null {
  if (![sourceIn, start, end, available, timelineLength].every(Number.isSafeInteger) ||
      sourceIn < 0 || start < 0 || end <= start || end > timelineLength) {
    throw new RangeError("Choose an ordered measured Ambience range within the program.");
  }
  const length = Math.min(end - start, available - sourceIn);
  if (exactEnd && length < end - start) throw new RangeError("The exact Ambience end pin cannot be met. Choose a longer source or move the end pin.");
  if (length <= 0) return null;
  const geometry = planAnchoredMusicFrames(sourceIn, undefined, start, start + length, available, timelineLength);
  return { ...geometry, requestedEndFrame: end, shorterThanRows: start + length < end };
}
