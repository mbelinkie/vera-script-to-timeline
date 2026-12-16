import type { YouTubePresentationProjection } from "../../src/youtube-presentation-projection.js";
import type { YouTubePresentationV2 } from "@vera/contracts/v2";
import type { PresentationWordRef } from "@vera/contracts/research-presentation-timing";
import type { YouTubeViewportProps, YouTubeViewportCallbacks, YouTubeViewportEditIntent } from "./youtube-viewport.js";
import type { CameraHoldPair, CameraTransition, CameraHoldEdge } from "./youtube-camera-holds.js";
import type { YoutubeTimelineCallbacks } from "./youtube-timeline.js";
import type { TimelineKind, TimelineState } from "./youtube-timeline-model.js";
import type { EditorSelection } from "./youtube-presentation-model.js";

type Anchor = { ref: PresentationWordRef; text: string; ordinal: number };
type Pending = { kind: TimelineKind; anchor: Anchor };
/** Ephemeral intent only. The downstream writer must verify identity/anchors
 * at the acknowledged saved head and use the trusted presentation command. */
export type PresentationEditorIntent = { identity: YouTubePresentationProjection["identity"] } & (
  { type: "add" | "cancel-add" } & Pending |
  { type: "geometry"; selection: EditorSelection; sample: YouTubeViewportEditIntent }
);
type Authored = Pick<YouTubePresentationV2, "frames" | "groups">;
type Commit = (projection: YouTubePresentationProjection, authored: Authored, label: string, desired: EditorSelection | null) => void;
type Snapshot = {
  selection: EditorSelection | null;
  item: YouTubePresentationV2["frames"][number] | YouTubePresentationV2["groups"][number] | null;
  pending: Pending | null;
  busy: boolean;
  message: string;
  preferredWidth: number;
  transition: (CameraHoldPair & { fromLabel?: string; toLabel?: string; duration: number }) | null;
  edgeControls: { id: string; edge: CameraHoldEdge; position: number; min: number; max: number; label?: string; word: string }[];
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
  commit: Commit;
  preferred?: number;
}): {
  snapshot(): Snapshot;
  begin(): boolean;
  refresh(next: YouTubePresentationProjection, desired?: EditorSelection | null): boolean;
  resume(reason?: string): void;
  setEdge(id: string, edge: CameraHoldEdge, position: number): void;
  setTransition(outgoing: CameraTransition): void;
  deleteCamera(): void;
  capture(src: string | null): void;
  viewportCallbacks: Required<YouTubeViewportCallbacks>;
  timelineCallbacks: Required<YoutubeTimelineCallbacks>;
  cancel(): void;
  resize(available: number): number | null;
  setWidth(value: unknown): number;
  done(): void;
  dispose(): void;
};
export function mountYouTubePresentationEditor(args: {
  frame: HTMLElement;
  card: { title: string };
  projection: YouTubePresentationProjection;
  current: () => boolean;
  onDone: () => void;
  commit: Commit;
}): (() => void) & {
  begin(): boolean;
  refresh(next: YouTubePresentationProjection, desired?: EditorSelection | null): boolean;
  resume(reason?: string): void;
};
