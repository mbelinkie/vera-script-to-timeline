import type { YouTubeCameraPreset } from "@vera/contracts/youtube-camera-presets";
import type { TimelineKind, TimelineSelection, TimelineState } from "./youtube-timeline-model.js";

export type HoldEdgeIntent = { id: string; edge: "start" | "end"; position: number;
  pointerId: number; phase: "start" | "move" | "end" | "cancel" };
export interface YoutubeTimelineCallbacks {
  /** Why there is no timeline, when the parent knows. */
  unavailableText?: string;
  onSeek(sourceSeconds: number): void;
  /** Parent owns the real clock and MUST enforce endSourceSeconds even without UI updates. */
  onPlay(startSourceSeconds: number, endSourceSeconds: number): void;
  onPause(): void;
  /** Intent only; parent validates authorization and anchor against current saved data. */
  onAdd(intent: { kind: TimelineKind; wordId: string; preset?: string }): void;
  onSelect(selection: TimelineSelection): void;
  onHoldEdge?(sample: HoldEdgeIntent): void;
  /** Null wordId on the end edge explicitly requests through-end. */
  onHighlightEdge?(intent: { id: string; edge: "start" | "end"; wordId: string | null;
    pointerId?: number; phase?: "start" | "move" | "end" | "cancel" }): void;
}
export interface YoutubeTimelineController {
  /** Replace the controlled snapshot; never mutates the supplied data. */
  update(nextState: TimelineState): void;
  dispose(): void;
}
/** One framing choice with a small picture of the page. */
export function presetButton(doc: Document, preset: YouTubeCameraPreset, src: string): HTMLButtonElement;
/** Mount into a dedicated container. Load youtube-timeline.css as an external
 * stylesheet. All times are explicit source-clock seconds. No media, network,
 * persistence or clock is owned here. Only choice/menu/scroll are local.
 */
export function mountYoutubeTimeline(root: HTMLElement, initialState: TimelineState,
  callbacks: YoutubeTimelineCallbacks): YoutubeTimelineController;
