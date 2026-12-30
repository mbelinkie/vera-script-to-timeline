import type { ScriptDocumentV2, YouTubePresentationV2 } from "@vera/contracts/v2";
import type { YouTubePresentationResolutionV2, YouTubePresentationCommandV2 } from "@vera/contracts/authoring-v2";
import type { YouTubePresentationProjection } from "../../src/youtube-presentation-projection.js";
import type { YouTubeViewportSelection } from "./youtube-viewport.js";
import type { TimelineSelection } from "./youtube-timeline-model.js";

type Head = { document: ScriptDocumentV2; revision: number; digest: string };
type Card = { rowId: string; payloadId: string; placementId: string; kind: string };
export type EditorSelection = { kind: "camera"; id: string } | { kind: "highlight"; id: string; boxId: string } | { kind: "transition"; from: string; to: string };
export type CropResolution = { sourceWidth: number; sourceHeight: number; outputWidth: number; outputHeight: number;
  sourcePixelsPerOutputPixel: number; warning: boolean };
export function cropResolution(crop: { width: number; height: number } | null | undefined,
  pageWidth: number, pageHeight: number, capture: { width: number; height: number } | null | undefined,
  outputRaster: { width: number; height: number } | null | undefined): CropResolution | null;
type ReadBody = { timelineProjectId: string; expectedRevision: number; expectedDigest: string;
  expectedRowEditRevision: number; rowId: string; payloadId: string; action: "presentation" };
export const DEFAULT_INSPECTOR_WIDTH: number;
export function preferredInspectorWidth(value: unknown): number;
export function appliedInspectorWidth(preferred: unknown, available: number, minimumCanvas: number, dividerWidth: number): number | null;
export function placementSummary(saved: YouTubePresentationV2 | null | undefined,
  resolution: YouTubePresentationResolutionV2 | null | undefined, durationSeconds: number | null):
  { state: "kept" | "off" | "review"; total: number; duration: string | null } |
  { state: "active" | "empty"; duration: string | null; frames: { active: number; total: number }; groups: { active: number; total: number } };
/** The cut was made before Research timed this clip's words; tonight's run will. */
export function timingPending(projection: Pick<YouTubePresentationProjection, "timing" | "narrationClock"> | null | undefined): boolean;
export function selectionFromViewport(hit: YouTubeViewportSelection | null, saved: YouTubePresentationV2 | null): EditorSelection | null;
export function reconcileSelection(selection: (TimelineSelection & { boxId?: string }) | null,
  saved: YouTubePresentationV2 | null): EditorSelection | null;
export function selectionFromTimeline(hit: TimelineSelection | null, previous: EditorSelection | null,
  saved: YouTubePresentationV2 | null): EditorSelection | null;
export function viewportSelection(selection: EditorSelection | null, saved: YouTubePresentationV2 | null):
  { selectedFrameId: string | null; selectedHighlightId: string | null };
export function presentationReadBody(projectId: string, head: Head, card: Card): ReadBody | null;
export function matchesPresentationProjection(head: Head, card: Card, projection: YouTubePresentationProjection | null): boolean;
export function toggleBody(projectId: string, head: Head, card: Card, projection: YouTubePresentationProjection | null,
  enabled: boolean, clientMutationId: string): Omit<ReadBody, "rowId" | "payloadId" | "action"> &
  { clientMutationId: string; command: YouTubePresentationCommandV2 } | null;

type NarrationCues = NonNullable<YouTubePresentationV2["narration"]>;
type NarrationEdit = Extract<YouTubePresentationCommandV2["edit"], { kind: "set_narration_authored" }>;
type PresentationHistory = { originalMutationId: string; originalCommand: YouTubePresentationCommandV2 };
export function narrationEditorProjection(projection: YouTubePresentationProjection): YouTubePresentationProjection;
export function narrationAuthored(projection: YouTubePresentationProjection, frames: YouTubePresentationV2["frames"],
  groups: YouTubePresentationV2["groups"]): NarrationEdit | null;
export function withAuthoredPresentation(saved: YouTubePresentationV2, edit: Extract<YouTubePresentationCommandV2["edit"], { kind: "set_authored" | "set_narration_authored" }>): YouTubePresentationV2;
export function setAuthoredBody(projectId: string, head: Head, card: Card, projection: YouTubePresentationProjection | null,
  frames: YouTubePresentationV2["frames"] | NarrationCues["frames"], groups: YouTubePresentationV2["groups"] | NarrationCues["groups"], clientMutationId: string, kind?: "set_authored" | "set_narration_authored", history?: PresentationHistory):
  Omit<ReadBody, "rowId" | "payloadId" | "action"> & { clientMutationId: string; command: YouTubePresentationCommandV2; history?: PresentationHistory } | null;
/** The acknowledged state with its measurements put back, to compare with what was saved. */
export function remeasured(prior: YouTubePresentationV2, state: YouTubePresentationV2): YouTubePresentationV2;

export function acquisitionBody(projectId: string, head: Head, card: Card, projection: YouTubePresentationProjection | null,
  clientMutationId: string): NonNullable<ReturnType<typeof toggleBody>> & { acquisition: { kind: "begin" } } | null;
export function captureFailureMessage(reason: unknown): string;
export function captureWarningText(codes: readonly unknown[]): string;
