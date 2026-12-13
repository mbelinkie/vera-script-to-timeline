import type { ResearchSourceTrackRole, ResearchWordEvidence } from "./research-clip-client.js";

/** Reduced rational seconds on the wire; signed values are allowed for offsets/onsets. */
export interface PresentationTime { numerator: number; denominator: number }
export interface PresentationInterval { start: PresentationTime; end: PresentationTime }
export interface PresentationWordRef {
  transcriptVersionId: string;
  trackId: string;
  trackVersion: number;
  tokenId: string;
}
export interface PresentationWordHold {
  ref: PresentationWordRef;
  segmentId: string;
  text: string;
  acousticOnsetMs: number;
  acousticEndMs: number;
  playerOnset: PresentationTime;
  loggedHold: PresentationInterval;
  visibleElapsed: PresentationInterval | null;
}
export interface ResearchPresentationTimeBase {
  /** Source track, not the project narration. */
  track: { transcriptVersionId: string; trackId: string; trackVersion: number };
  alignmentRange: PresentationInterval;
  playerRange: PresentationInterval;
  duration: PresentationTime;
  holds: PresentationWordHold[];
}

/** Ephemeral saved-occurrence description; never a persisted presentation or compiler input by itself. */
export type ResearchPresentationTiming =
  | { status: "unavailable"; reason: "unbound_range" | "missing_clock" | "missing_offset" | "unmatched_transcript" | "invalid_range" }
  | { status: "cue_only" }
  | ({ sourceTrackRole: ResearchSourceTrackRole; sourceBasis: ResearchPresentationTimeBase } & (
    | { status: "word" }
    | { status: "needs_choice"; reason: "narrated_placement" | "source_audio_not_full" | "independent_playout_duration" | "distinct_original_track" }
  ));

type Q = readonly [bigint, bigint];
const zero: Q = [0n, 1n];
function q(t: PresentationTime): Q {
  if (!t || !Number.isSafeInteger(t.numerator) ||
      !Number.isSafeInteger(t.denominator) || t.denominator <= 0) {
    throw new RangeError("Invalid timing evidence");
  }
  return [BigInt(t.numerator), BigInt(t.denominator)];
}
const add = (a: Q, b: Q): Q => [a[0] * b[1] + b[0] * a[1], a[1] * b[1]];
const sub = (a: Q, b: Q): Q => add(a, [-b[0], b[1]]);
const times = (a: Q, n: bigint): Q => [a[0] * n, a[1]];
const cmp = (a: Q, b: Q) => a[0] * b[1] - b[0] * a[1];
const min = (a: Q, b: Q) => cmp(a, b) <= 0n ? a : b;
const max = (a: Q, b: Q) => cmp(a, b) >= 0n ? a : b;
const ms = (n: number): Q => [BigInt(n), 1000n];
function wire([n, d]: Q): PresentationTime {
  let a = n < 0n ? -n : n, b = d;
  while (b !== 0n) [a, b] = [b, a % b];
  n /= a; d /= a;
  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  if (n < -limit || n > limit || d > limit) throw new RangeError("Timing overflow");
  return { numerator: Number(n), denominator: Number(d) };
}
const bounds = (start: Q, end: Q): PresentationInterval => ({ start: wire(start), end: wire(end) });

/**
 * Project matched word evidence through an independently verified signed player offset.
 * The caller must verify that the offset and saved range belong to this exact cut.
 * Never infer precision from a cue-only or absent transcript.
 */
export function presentationTimeBase(
  evidence: ResearchWordEvidence, offset: PresentationTime,
  range: { startFrame: number; durationFrames: number },
): ResearchPresentationTimeBase {
  const { transcriptVersionId, trackId, trackVersion, frameCount, words } = evidence;
  const first = q(evidence.firstFrame), step = q(evidence.frameDuration), shift = q(offset);
  if (typeof transcriptVersionId !== "string" || !transcriptVersionId.trim() ||
      typeof trackId !== "string" || !trackId.trim() ||
      !Number.isSafeInteger(trackVersion) || trackVersion < 1 ||
      cmp(first, zero) < 0n || cmp(step, zero) <= 0n ||
      !Number.isSafeInteger(frameCount) || frameCount < 2 ||
      !Number.isSafeInteger(range.startFrame) || range.startFrame < 0 ||
      !Number.isSafeInteger(range.durationFrames) || range.durationFrames <= 0 ||
      !Array.isArray(words) || words.length === 0 || words.length > 3000) {
    throw new RangeError("Invalid cut or selected range");
  }
  const start = BigInt(range.startFrame), end = start + BigInt(range.durationFrames);
  if (end > BigInt(frameCount) || cmp(add(first, shift), zero) < 0n) {
    throw new RangeError("Invalid cut or selected range");
  }
  const cutEnd = add(first, times(step, BigInt(frameCount)));
  const useStart = add(first, times(step, start)), useEnd = add(first, times(step, end));

  const seen = new Set<string>();
  let previousEnd = -1;
  for (const word of words) {
    if (typeof word.tokenId !== "string" || !word.tokenId.trim() || seen.has(word.tokenId) ||
        typeof word.segmentId !== "string" || !word.segmentId.trim() ||
        typeof word.text !== "string" || !word.text.trim() ||
        !Number.isSafeInteger(word.startMs) || !Number.isSafeInteger(word.endMs) ||
        word.startMs < 0 || word.endMs <= word.startMs || word.startMs < previousEnd ||
        cmp(ms(word.endMs), first) <= 0n || cmp(ms(word.startMs), cutEnd) >= 0n) {
      throw new RangeError("Invalid word evidence");
    }
    seen.add(word.tokenId);
    previousEnd = word.endMs;
  }
  const track = { transcriptVersionId, trackId, trackVersion };
  const holds = words.map((word, index): PresentationWordHold => {
    const onset = ms(word.startMs);
    const next = words[index + 1];
    const holdEnd = min(next ? ms(next.startMs) : cutEnd, cutEnd);
    const loggedStart = max(onset, first);
    const a = max(loggedStart, useStart), b = min(holdEnd, useEnd);
    return {
      ref: { ...track, tokenId: word.tokenId },
      segmentId: word.segmentId, text: word.text,
      acousticOnsetMs: word.startMs, acousticEndMs: word.endMs,
      playerOnset: wire(add(onset, shift)),
      loggedHold: bounds(add(loggedStart, shift), add(holdEnd, shift)),
      visibleElapsed: cmp(a, b) < 0n ? bounds(sub(a, useStart), sub(b, useStart)) : null,
    };
  });
  return { track, alignmentRange: bounds(useStart, useEnd),
    playerRange: bounds(add(useStart, shift), add(useEnd, shift)),
    duration: wire(sub(useEnd, useStart)), holds };
}

/** Closed endpoints for conversion; a hold is active only on its half-open interval. */
export function sourceToElapsed(source: PresentationTime, range: PresentationInterval): PresentationTime | null {
  const s = q(source), a = q(range.start), b = q(range.end);
  return cmp(a, zero) < 0n || cmp(a, b) >= 0n || cmp(s, a) < 0n || cmp(s, b) > 0n
    ? null : wire(sub(s, a));
}

export function elapsedToSource(elapsed: PresentationTime, range: PresentationInterval): PresentationTime | null {
  const e = q(elapsed), a = q(range.start), b = q(range.end);
  return cmp(a, zero) < 0n || cmp(a, b) >= 0n || cmp(e, zero) < 0n || cmp(e, sub(b, a)) > 0n
    ? null : wire(add(a, e));
}
