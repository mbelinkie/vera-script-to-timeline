import type { YouTubePresentationProjection } from "../../src/youtube-presentation-projection.js";
import type { YouTubePresentationV2 } from "@vera/contracts/v2";
import type { PresentationWordRef } from "@vera/contracts/research-presentation-timing";
import type { YouTubeViewportProps, YouTubeViewportCallbacks, YouTubeViewportEditIntent } from "./youtube-viewport.js";
import type { CameraHoldPair, CameraTransition, CameraHoldEdge } from "./youtube-camera-holds.js";
import type { YoutubeTimelineCallbacks } from "./youtube-timeline.js";
import type { TimelineKind, TimelineState } from "./youtube-timeline-model.js";
import type { HighlightTimingAction } from "./youtube-highlight-editor-model.js";
import type { EditorSelection } from "./youtube-presentation-model.js";
import type { CropResolution } from "./youtube-presentation-model.js";

type Anchor = { ref: PresentationWordRef; text: string; ordinal: number };
type Pending = { kind: TimelineKind; anchor: Anchor };
type DraftPending = Pending | { kind: "highlight"; draw: { kind: "existing"; id: string }; anchor?: undefined };
type Direction = "undo" | "redo";
type RefreshResult = { ok: true; projection: YouTubePresentationProjection } | { ok: false; message?: string };
type Editing = {
  commit?: (before: YouTubePresentationProjection, frames: YouTubePresentationV2["frames"], groups: YouTubePresentationV2["groups"], label: string) => Promise<RefreshResult>;
  history?: (before: YouTubePresentationProjection, direction: Direction) => Promise<RefreshResult>;
  historyAvailable?: (direction: Direction) => boolean;
};
/** Ephemeral intent only. The downstream writer must verify identity/anchors
 * at the acknowledged saved head and use the trusted presentation command. */
export type PresentationEditorIntent = { identity: YouTubePresentationProjection["identity"] } & (
  { type: "add" | "cancel-add" } & Pending |
  { type: "geometry"; selection: EditorSelection; sample: YouTubeViewportEditIntent }
);
type Snapshot = {
  selection: EditorSelection | null;
  item: YouTubePresentationV2["frames"][number] | YouTubePresentationV2["groups"][number] | null;
  pending: DraftPending | null;
  busy: boolean;
  locked: boolean;
  message: string;
  canUndo: boolean;
  canRedo: boolean;
  preferredWidth: number;
  cropResolution: CropResolution | null;
  /** Explicit connector, or selected camera incoming (first camera outgoing). */
  transition: (CameraHoldPair & { fromLabel?: string; toLabel?: string; status: "active" | "inactive"; duration: number }) | null;
  /** Authored editable edges; excludes display-only outer endpoints. */
  edgeControls: { id: string; edge: CameraHoldEdge; position: number; min: number; max: number; label?: string; word: string }[];
  /** The page's framings; one without a crop is unavailable and says why. */
  framings: YouTubePresentationProjection["framings"];
  selectedLabel: { label: string; status: string } | null | undefined;
  viewport: YouTubeViewportProps;
  timeline: TimelineState | null;
};
export function createPresentationEditorController(args: {
  projection: YouTubePresentationProjection;
  current: () => boolean;
  publish: (snapshot: Snapshot) => void;
  intent: (intent: PresentationEditorIntent) => void;
  close: () => void;
  leave?: () => void;
  preferred?: number;
  newId?: () => string;
} & Editing): {
  snapshot(): Snapshot;
  capture(src: string | null): void;
  viewportCallbacks: Required<YouTubeViewportCallbacks>;
  timelineCallbacks: YoutubeTimelineCallbacks;
  setEdge(id: string, edge: CameraHoldEdge, position: number): void;
  setTransition(outgoing: CameraTransition): void;
  setPreset(key: string): void;
  repairNarrationCue(id: string, firstOrdinal: number, lastOrdinal: number | null): void;
  deleteCamera(): void;
  timingEdit(groupId: string, action: HighlightTimingAction): void;
  addBox(): void;
  remove(boxOnly: boolean): void;
  history(direction: Direction): void;
  hasDraft(): boolean;
  cancel(): void;
  resize(available: number): number | null;
  setWidth(value: unknown): number;
  done(): void;
  leave(): void;
  dispose(): void;
};
export function mountYouTubePresentationEditor(args: {
  frame: HTMLElement;
  card: { title: string };
  projection: YouTubePresentationProjection;
  current: () => boolean;
  onDone: () => void;
  /** Escape. Leaves without finishing; the same as onDone when absent. */
  onLeave?: () => void;
  /** Supplied only by the article card: its estimated, silent preview. */
  articlePreview?: {
    createClock: (use: { startSeconds: number; endSeconds: number } | undefined) => {
      readonly time: number; readonly playing: boolean;
      pause(): void; seek(value: number): void; play(start: number, stop: number): void; advance(at: number): void;
    } | null;
    paint: (ctx: CanvasRenderingContext2D, image: HTMLImageElement, input: unknown, t: number, width: number, height: number) => void;
  };
} & Editing): () => void;
