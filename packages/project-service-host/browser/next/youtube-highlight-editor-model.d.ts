import type { YouTubePresentationV2, YouTubePresentationWordV2, YouTubePresentationHighlightV2 } from "@vera/contracts/v2";
import type { ResearchPresentationTimeBase } from "@vera/contracts/research-presentation-timing";
import type { DrawDrag, Drag, Rect, Corner } from "./youtube-highlight-box.js";
import type { HighlightTiming, EndTarget, FadeField, StepDirection } from "./youtube-highlight-timing.js";
type Saved = YouTubePresentationV2 | null;
type Proposal = { groups: YouTubePresentationV2["groups"]; selection: { kind: "highlight"; id: string; boxId: string } | null };
type Target = { kind: "new"; anchor: YouTubePresentationWordV2 } | { kind: "existing"; id: string };
type GeometryDrag = Drag & { scale: number };
export type HighlightTimingAction = { kind: "start"; target: number } | { kind: "end"; target: EndTarget } |
  { kind: "fade"; field: FadeField; direction: StepDirection };
export function anchorAt(base: ResearchPresentationTimeBase, ordinal: number): YouTubePresentationWordV2 | null;
export function anchorIndex(base: ResearchPresentationTimeBase, anchor: YouTubePresentationWordV2): number | null;
export function drawHighlight(saved: Saved, base: ResearchPresentationTimeBase, target: Target, drag: DrawDrag, boxId: string, groupId?: string): Proposal | null;
export function highlightGeometry(saved: Saved, groupId: string, boxId: string, drag: GeometryDrag, corner?: Corner): Rect | null;
export function reviseHighlightBox(saved: Saved, groupId: string, boxId: string, drag: GeometryDrag, corner?: Corner): Proposal | null;
export function removeHighlight(saved: Saved, groupId: string, boxId?: string): Proposal | null;
export function highlightTiming(base: ResearchPresentationTimeBase, group: YouTubePresentationHighlightV2): HighlightTiming | null;
export function reviseHighlightTiming(saved: Saved, base: ResearchPresentationTimeBase, groupId: string, action: HighlightTimingAction, boxId?: string): Proposal | null;
