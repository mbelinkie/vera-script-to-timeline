import {
  DEFAULT_HIGHLIGHT_APPEARANCE, resolveHighlightAppearance, type HighlightAppearance,
} from "./highlight-appearance.js";

export const PAGE_WIDTH = 1280;
export const PAGE_HEIGHT = 2880;
/** Camera framings are 160 to 2560 page units wide and may reach past the page, which is white there. */
export const MIN_CAMERA_WIDTH = 160;
export const MAX_CAMERA_WIDTH = 2560;
export const DEFAULT_FADE_SECONDS = 0.3;
export const DIM_OPACITY = DEFAULT_HIGHLIGHT_APPEARANCE.dimPercent / 100;
export const FEATHER_PAGE_UNITS = DEFAULT_HIGHLIGHT_APPEARANCE.featherPageUnits;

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
export type PresentationPage = Readonly<{ width: number; height: number; maxCameraWidth?: number }>;
const YOUTUBE_PAGE: PresentationPage = { width: PAGE_WIDTH, height: PAGE_HEIGHT };

export type CameraEvaluationInput = Readonly<{
  page?: PresentationPage;
  use: SourceRange;
  frames: readonly ResolvedFrame[];
}>;
export type EvaluationInput = CameraEvaluationInput & Readonly<{
  groups: readonly ResolvedHighlight[];
  appearance?: HighlightAppearance;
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
export type HighlightSample = TrimProjection & {
  opacity: number;
  boxes: (HighlightBox & { strength: number })[];
};
export type ShotSample = CameraSample & {
  dimOpacity: number;
  groups: HighlightSample[];
};

const finite = (...values: number[]): boolean => values.every(Number.isFinite);

function requireValid(ok: boolean, message: string): void {
  if (!ok) throw new RangeError(message);
}

function validRange(range: SourceRange): boolean {
  return finite(range.startSeconds, range.endSeconds) &&
    range.startSeconds >= 0 && range.endSeconds > range.startSeconds;
}

function validRect(x: number, y: number, w: number, h: number, page: PresentationPage): boolean {
  return finite(x, y, w, h) && x >= 0 && y >= 0 && w > 0 && h > 0 &&
    x + w <= page.width && y + h <= page.height;
}

/** Any 16:9 framing that still shows some of the page. */
export function validCameraCrop({ x, y, width }: CameraCrop, page: PresentationPage = YOUTUBE_PAGE): boolean {
  return finite(x, y, width) && width >= MIN_CAMERA_WIDTH && width <= (page.maxCameraWidth ?? MAX_CAMERA_WIDTH) &&
    x < page.width && x + width > 0 && y < page.height && y + width * 9 / 16 > 0;
}

function uniqueIds(ids: readonly string[]): boolean {
  return ids.every((id) => id.trim().length > 0) && new Set(ids).size === ids.length;
}

function validFade(seconds: number): boolean {
  return Number.isFinite(seconds) && seconds >= 0.1 && seconds <= 2;
}

function validateGroups(groups: readonly ResolvedHighlight[], page: PresentationPage): void {
  requireValid(uniqueIds(groups.map((group) => group.id)), "duplicate/empty group ID");
  requireValid(uniqueIds(groups.flatMap((group) => group.boxes.map((box) => box.id))),
    "duplicate/empty box ID");
  for (const group of groups) {
    const rise = group.fadeInSeconds ?? DEFAULT_FADE_SECONDS;
    const fall = group.fadeOutSeconds ?? DEFAULT_FADE_SECONDS;
    requireValid(finite(group.onSeconds) && group.onSeconds >= 0, "invalid highlight start: " + group.id);
    requireValid(validFade(rise) && validFade(fall), "invalid fade: " + group.id);
    if (group.offSeconds !== undefined) {
      requireValid(finite(group.offSeconds, group.offSeconds + fall) &&
        group.offSeconds >= group.onSeconds, "invalid fade-out onset: " + group.id);
    }
    requireValid(group.boxes.length > 0, "empty highlight group: " + group.id);
    for (const box of group.boxes) {
      requireValid(validRect(box.x, box.y, box.width, box.height, page), "invalid highlight box: " + box.id);
    }
  }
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

function validateAndOrderFrames(frames: readonly ResolvedFrame[], page: PresentationPage): ResolvedFrame[] {
  requireValid(uniqueIds(frames.map((frame) => frame.id)), "duplicate/empty frame ID");
  for (const frame of frames) {
    requireValid(validRange(frame.hold), "invalid hold: " + frame.id);
    requireValid(validCameraCrop(frame.crop, page), "invalid camera crop: " + frame.id);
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
  t: number, page: PresentationPage): CameraCrop {
  const active = ordered.flatMap((frame, index) =>
    projected[index]?.status === "inactive" ? [] : [{ frame, index }]);
  const first = active[0];
  if (!first) return { x: 0, y: 0, width: page.width };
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
  const { use, page = YOUTUBE_PAGE } = input;
  requireValid(finite(page.width, page.height, page.maxCameraWidth ?? MAX_CAMERA_WIDTH) &&
    page.width > 0 && page.height > 0 && (page.maxCameraWidth ?? MAX_CAMERA_WIDTH) >= MIN_CAMERA_WIDTH, "invalid page bounds");
  requireValid(validRange(use), "invalid use range");
  requireValid(Number.isFinite(sourceSeconds) && sourceSeconds >= use.startSeconds &&
    sourceSeconds <= use.endSeconds, "sample outside use");
  const ordered = validateAndOrderFrames(input.frames, page);
  const frames = ordered.map((frame) => project(frame.id, frame.hold.startSeconds, frame.hold.endSeconds, use));
  return { crop: cameraAt(ordered, frames, sourceSeconds, page), frames };
}

function opacityAt(group: ResolvedHighlight, t: number): number {
  const { onSeconds: on, offSeconds: off } = group;
  const rise = group.fadeInSeconds ?? DEFAULT_FADE_SECONDS;
  const fall = group.fadeOutSeconds ?? DEFAULT_FADE_SECONDS;
  const rising = (at: number): number =>
    at <= on ? 0 : at >= on + rise ? 1 : (at - on) / rise;
  if (off === undefined || t < off) return rising(t);
  if (t >= off + fall) return 0;
  // An early fade-out starts from the level already attained, not full light.
  return rising(off) * Math.max(0, 1 - (t - off) / fall);
}

/**
 * Evaluate camera and independent highlights on the original source clock.
 * Trim only changes visibility/status; it never restarts a fade or edits anchors.
 * The single dim layer and relative box strengths are renderer-independent.
 */
export function evaluateYouTubePresentation(input: EvaluationInput, sourceSeconds: number): ShotSample {
  const camera = evaluateYouTubeCamera(input, sourceSeconds);
  validateGroups(input.groups, input.page ?? YOUTUBE_PAGE);
  const appearance = resolveHighlightAppearance(input.appearance);
  const values = input.groups.map((group) => {
    // A simultaneous On/Off never lights; treat its support as empty.
    const end = group.offSeconds === undefined ? Infinity :
      group.offSeconds === group.onSeconds ? group.onSeconds :
        group.offSeconds + (group.fadeOutSeconds ?? DEFAULT_FADE_SECONDS);
    const trim = project(group.id, group.onSeconds, end, input.use);
    return { group, trim, opacity: trim.status === "inactive" ? 0 : opacityAt(group, sourceSeconds) };
  });
  const max = values.reduce((strongest, value) => Math.max(strongest, value.opacity), 0);
  return {
    ...camera,
    dimOpacity: (appearance.dimPercent / 100) * max,
    groups: values.map(({ group, trim, opacity }) => ({
      ...trim,
      opacity,
      boxes: group.boxes.map((box) => ({ ...box, strength: max === 0 ? 0 : opacity / max })),
    })),
  };
}
