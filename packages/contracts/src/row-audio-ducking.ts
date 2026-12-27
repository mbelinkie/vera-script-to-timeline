import type { FrameRangeV2, RationalRate, RowAudioLevelPointV2, TimelineEventV2 } from "./generated/contracts-v2.js";

const DUCKED_GAIN_MILLI_DB = { music: -18_000, ambience: -24_000 } as const;
type DuckingEvent = Pick<TimelineEventV2, "kind" | "trackRole" | "recordRange" | "music">;

export function applyRowAudioDucking(events: readonly DuckingEvent[], rate: RationalRate): void {
  const numerator = BigInt(rate.numerator);
  const denominator = BigInt(rate.denominator);
  // Round a half second to the nearest frame, with ties down so two ramps fit a one-second gap.
  const ramp = Math.max(1, Number((numerator + denominator - 1n) / (2n * denominator)));
  const voices = events.filter((event) => event.kind === "narration" ||
    (event.kind === "row_audio" && event.trackRole === "dialogue"))
    .map((event) => event.recordRange)
    .sort((a, b) => a.startFrame - b.startFrame);

  const holds: FrameRangeV2[] = [];
  for (const voice of voices) {
    const last = holds.at(-1);
    const gap = last ? voice.startFrame - last.endFrame : 0;
    if (last && (BigInt(gap) * denominator < numerator || gap < 2 * ramp)) {
      last.endFrame = Math.max(last.endFrame, voice.endFrame);
    } else {
      holds.push({ ...voice });
    }
  }

  for (const { trackRole, music, recordRange } of events) {
    if (!music || (trackRole !== "music" && trackRole !== "ambience")) continue;
    const target = DUCKED_GAIN_MILLI_DB[trackRole];
    const base = Math.round(music.gainDb * 1_000);
    if (base <= target) continue;
    const [first, second, ...rest] = levelPoints(recordRange, base, target, holds, ramp);
    if (first && second) music.levelPoints = [first, second, ...rest];
  }
}

function levelPoints(
  cue: FrameRangeV2, base: number, target: number, holds: readonly FrameRangeV2[], ramp: number,
): RowAudioLevelPointV2[] {
  const points: RowAudioLevelPointV2[] = [];
  for (const { startFrame, endFrame } of holds) {
    const first = Math.max(cue.startFrame, startFrame - ramp);
    const last = Math.min(cue.endFrame, endFrame + ramp);
    if (first >= last) continue;
    for (const frame of [first, startFrame, endFrame, last]) {
      const frameOffset = frame - cue.startFrame;
      if (frame < first || frame > last || points.at(-1)?.frameOffset === frameOffset) continue;
      const distance = Math.max(startFrame - frame, frame - endFrame, 0);
      const gainMilliDb = target + Math.round((base - target) * distance / ramp);
      points.push({ frameOffset, gainMilliDb });
    }
  }
  return points;
}
