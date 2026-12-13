export const PAGE_WIDTH = 1280;
export const PAGE_HEIGHT = 2880;

/** All times are absolute source seconds, not elapsed or project time. */
export type SourceRange = Readonly<{ startSeconds: number; endSeconds: number }>;
/** Top-left and width in page units; height is implicitly width * 9 / 16. */
export type CameraCrop = Readonly<{ x: number; y: number; width: number }>;
export type Outgoing = "ease" | "linear" | "cut";
export type ResolvedFrame = Readonly<{
  id: string;
  hold: SourceRange;
  crop: CameraCrop;
  outgoing: Outgoing;
}>;
export type HighlightBox = Readonly<{
  id: string; x: number; y: number; width: number; height: number;
}>;
export type ResolvedHighlight = Readonly<{
  id: string;
  onSeconds: number;
  offSeconds?: number;
  fadeInSeconds?: number;
  fadeOutSeconds?: number;
  boxes: readonly HighlightBox[];
}>;
export type CameraEvaluationInput = Readonly<{
  use: SourceRange;
  frames: readonly ResolvedFrame[];
}>;
export type EvaluationInput = CameraEvaluationInput & Readonly<{
  groups: readonly ResolvedHighlight[];
}>;
export type TrimStatus = "active" | "clipped" | "inactive";
export type TrimProjection = Readonly<{
  id: string;
  status: TrimStatus;
  visible: SourceRange | null;
}>;
export type CameraSample = {
  crop: CameraCrop;
  frames: TrimProjection[];
};

const finite = (...values: number[]): boolean => values.every(Number.isFinite);

function requireValid(ok: boolean, message: string): void {
  if (!ok) throw new RangeError(message);
}

function validRange(range: SourceRange): boolean {
  return finite(range.startSeconds, range.endSeconds) &&
    range.startSeconds >= 0 && range.endSeconds > range.startSeconds;
}

function validRect(x: number, y: number, w: number, h: number): boolean {
  return finite(x, y, w, h) && x >= 0 && y >= 0 && w > 0 && h > 0 &&
    x + w <= PAGE_WIDTH && y + h <= PAGE_HEIGHT;
}

function uniqueIds(ids: readonly string[]): boolean {
  return ids.every((id) => id.trim().length > 0) && new Set(ids).size === ids.length;
}

// Only a positive intersection is visible. Infinity represents no authored end.
function project(id: string, start: number, end: number, use: SourceRange): TrimProjection {
  const a = Math.max(start, use.startSeconds);
  const b = Math.min(end, use.endSeconds);
  if (a >= b) return { id, status: "inactive", visible: null };
  return {
    id,
    status: a > start || (Number.isFinite(end) && b < end) ? "clipped" : "active",
    visible: { startSeconds: a, endSeconds: b },
  };
}

function validateAndOrderFrames(frames: readonly ResolvedFrame[]): ResolvedFrame[] {
  requireValid(uniqueIds(frames.map((frame) => frame.id)), "duplicate/empty frame ID");
  for (const frame of frames) {
    const { x, y, width } = frame.crop;
    requireValid(validRange(frame.hold), "invalid hold: " + frame.id);
    requireValid(width >= 160 && width <= PAGE_WIDTH &&
      validRect(x, y, width, width * 9 / 16), "invalid camera crop: " + frame.id);
    requireValid(frame.outgoing === "ease" || frame.outgoing === "linear" ||
      frame.outgoing === "cut", "invalid outgoing type: " + frame.id);
  }
  const ordered = [...frames].sort((a, b) => a.hold.startSeconds - b.hold.startSeconds);
  let previous: ResolvedFrame | undefined;
  for (const frame of ordered) {
    requireValid(previous === undefined || previous.hold.endSeconds <= frame.hold.startSeconds,
      "overlapping holds: " + frame.id);
    previous = frame;
  }
  return ordered;
}

function mix(a: CameraCrop, b: CameraCrop, p: number): CameraCrop {
  const lerp = (x: number, y: number): number => x + (y - x) * p;
  return { x: lerp(a.x, b.x), y: lerp(a.y, b.y), width: lerp(a.width, b.width) };
}

function cameraAt(ordered: readonly ResolvedFrame[], projected: readonly TrimProjection[],
  t: number): CameraCrop {
  const active = ordered.flatMap((frame, index) =>
    projected[index]?.status === "inactive" ? [] : [{ frame, index }]);
  const first = active[0];
  if (!first) return { x: 0, y: 0, width: PAGE_WIDTH };
  if (t < first.frame.hold.startSeconds) return { ...first.frame.crop };

  let previous = first;
  for (const next of active.slice(1)) {
    const a = previous.frame;
    const b = next.frame;
    if (t < b.hold.startSeconds) {
      if (t < a.hold.endSeconds || a.outgoing === "cut" || next.index !== previous.index + 1) {
        return { ...a.crop };
      }
      // Here a.end <= t < b.start, so the original (untrimmed) gap is positive.
      const p = (t - a.hold.endSeconds) / (b.hold.startSeconds - a.hold.endSeconds);
      return mix(a.crop, b.crop, a.outgoing === "ease" ? p * p * (3 - 2 * p) : p);
    }
    // The destination wins at its exact onset, including touching holds.
    previous = next;
  }
  return { ...previous.frame.crop };
}

/**
 * Pure source-clock camera sample, including every authored frame's trim status.
 * Playback uses [In, Out); inspection may sample Out. Invalid resolved input
 * throws RangeError rather than clamping, dropping IDs or inventing timing.
 */
export function evaluateYouTubeCamera(input: CameraEvaluationInput, sourceSeconds: number): CameraSample {
  const { use } = input;
  requireValid(validRange(use), "invalid use range");
  requireValid(Number.isFinite(sourceSeconds) && sourceSeconds >= use.startSeconds &&
    sourceSeconds <= use.endSeconds, "sample outside use");
  const ordered = validateAndOrderFrames(input.frames);
  const frames = ordered.map((frame) => project(frame.id, frame.hold.startSeconds, frame.hold.endSeconds, use));
  return { crop: cameraAt(ordered, frames, sourceSeconds), frames };
}
