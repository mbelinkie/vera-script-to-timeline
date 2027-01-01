import type { YouTubeCameraPreset } from "@vera/contracts/youtube-camera-presets";
/** Explicit half-open source-clock seconds (not project or cut-relative time). */
export interface SourceSpan {
  readonly startSeconds: number;
  readonly endSeconds: number;
}
export interface TimelineWord extends SourceSpan {
  readonly id: string;
  readonly text: string;
  /** Acoustic player onset, which can precede the first clipped logged hold. */
  readonly onsetSeconds?: number;
}
export type TimelineTrimStatus = "active" | "clipped" | "inactive";
export interface TimelineLaneItem extends SourceSpan {
  readonly id: string;
  readonly label?: string;
  /** Exact resolver status, when supplied; inactive highlights may have empty support. */
  readonly status?: TimelineTrimStatus;
  readonly edges?: { readonly startWordId: string; readonly endWordId: string | null; readonly fadeOutSeconds?: number };
}
export type TimelineKind = "camera" | "highlight";
import type { CameraHoldPair, CameraHoldEdge } from "./youtube-camera-holds.js";
export type TimelineSelection = { readonly kind: TimelineKind; readonly id: string } |
  { readonly kind: "transition"; readonly from: string; readonly to: string };
/** Parent supplies version-matched evidence. Empty words = unavailable timing.
 * Preserve original word/hold spans when use is trimmed. IDs are lane-local.
 * Holds are the actual camera holds, not connectors. Highlight overlap is legal.
 */
export interface TimelineInput {
  readonly clock?: "narration";
  readonly footage: SourceSpan;
  readonly use: SourceSpan;
  readonly words: readonly TimelineWord[];
  readonly holds: readonly TimelineLaneItem[];
  readonly highlights?: readonly TimelineLaneItem[];
}
export interface TimelineModel extends TimelineInput {
  readonly highlights: readonly TimelineLaneItem[];
}
/** Controlled mount/update input. Parent owns authorization and the media clock.
 * No source clock is null; clockAvailable explicitly permits transport.
 * Only editable === true permits edit intents. The parent must reauthorize.
 * Selection is separate from current word and may refer to a removed item.
 */
export interface TimelineState extends TimelineInput {
  readonly sourceTimeSeconds: number | null;
  readonly playing: boolean;
  readonly clockAvailable: boolean;
  readonly editable?: boolean;
  readonly selected?: TimelineSelection | null;
  readonly pairs?: readonly CameraHoldPair[];
  /** The framings "Add camera frame" offers, with the page picture they are drawn from. */
  readonly framings?: TimelineFramings | null;
}
export interface TimelineFramings {
  readonly src: string;
  readonly choices: readonly YouTubeCameraPreset[];
}
export interface ValidatedTimelineState extends TimelineModel {
  readonly sourceTimeSeconds: number | null;
  readonly playing: boolean;
  readonly clockAvailable: boolean;
  readonly editable: boolean;
  readonly selected: TimelineSelection | null;
  readonly pairs: readonly CameraHoldPair[];
}
/** All helpers below take a validated model; revalidate on parent updates. */
export function validateTimeline(input: unknown): TimelineModel | null;
export function validateTimelineState(input: unknown): ValidatedTimelineState | null;
export function overlaps(a: SourceSpan, b: SourceSpan): boolean;
export function clampSource(use: SourceSpan, sourceSeconds: number): number | null;
export function wordAt(words: readonly TimelineWord[], sourceSeconds: number, use: SourceSpan): TimelineWord | null;
export function wordAction(model: TimelineModel | null, wordId: string, kind: TimelineKind, editable: boolean): boolean;
export function wordSeek(model: TimelineModel | null, wordId: string): number | null;
export function stepWord(model: TimelineModel | null, sourceSeconds: number, direction: -1 | 1): number | null;
export function playbackRange(model: TimelineModel | null, sourceSeconds: number): SourceSpan | null;
export function timeDisplay(use: SourceSpan, sourceSeconds: number): { elapsed: string; duration: string; source: string } | null;
export interface TimelineGeometry {
  readonly pieces: readonly { readonly t0: number; readonly t1: number; readonly x0: number; readonly x1: number }[];
  readonly width: number;
}
/** Word width includes spacing; the gap width covers each explicit silent span. */
export function buildGeometry(model: TimelineModel | null, widthForWord: (word: TimelineWord) => number,
  gapWidth?: number): TimelineGeometry | null;
export function timeToX(geometry: TimelineGeometry | null, time: number): number | null;
export function xToTime(geometry: TimelineGeometry | null, x: number): number | null;
export function edgeTarget(model: TimelineModel | null, geometry: TimelineGeometry | null,
  edge: "start" | "end", x: number): { wordId: string | null } | null;
export function edgePosition(model: TimelineModel | null, geometry: TimelineGeometry | null,
  target: string | null): number | null;
/** Display-only spans; excluded items remain at their authored location. */
export function layoutLane(items: readonly TimelineLaneItem[], use: SourceSpan):
  { item: TimelineLaneItem; status: TimelineTrimStatus; startSeconds: number; endSeconds: number; row: number }[];
/** Paint-only outer camera extension; authored item/status stay unchanged. */
export function cameraDisplayLane(holds: readonly TimelineLaneItem[], use: SourceSpan):
  (ReturnType<typeof layoutLane>[number] & { startEditable: boolean; endEditable: boolean })[];
/** Latch resets only on an observed paused state, never on a noisy clock tick. */
export function endStopTransition(latched: boolean, state: ValidatedTimelineState | null):
  { latched: boolean; pause: boolean };

export function nearestWordEdge(words: readonly TimelineWord[], geometry: TimelineGeometry | null,
  x: number, edge: CameraHoldEdge): number | null;

export interface BlockEdgeGeometry { id: string; edge: "start" | "end"; left: number; right: number; top: number; x: number }
export function blockEdgeHit<T extends BlockEdgeGeometry>(entries: readonly T[], x: number, y: number, selectedId?: string): T | null;
export function highlightSupportTarget(model: TimelineModel | null, geometry: TimelineGeometry | null,
  edge: "start" | "end", x: number, fadeOut: number): { wordId: string | null } | null;
