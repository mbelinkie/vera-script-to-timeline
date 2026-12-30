import type { EvaluationInput, SourceRange } from "@vera/contracts/youtube-presentation-evaluator";
import type { ResearchPresentationTimeBase } from "@vera/contracts/research-presentation-timing";
import type { YouTubePresentationProjection } from "../../src/youtube-presentation-projection.js";
import type { TrimComparison, TrimItem, TrimState } from "./youtube-trim-impact.js";

export type TrimInterval = { min: number; max: number; start: number; end: number };
export type TrimRangeCommand = { edge: "range"; startFrame: number; endFrame: number } | { edge: "reset" };
export function proposedInterval(saved: TrimInterval | null, command: TrimRangeCommand): TrimInterval | null;
export function proposedUse(base: Pick<ResearchPresentationTimeBase, "playerRange" | "duration">,
  saved: TrimInterval, proposed: TrimInterval | null, footage: SourceRange | null): SourceRange | null;
export function normalizedSupport(start: number, end: number, use: SourceRange): TrimState & { visibleSeconds?: number };
export function transitionTrimStatus(from: SourceRange, to: SourceRange, use: SourceRange): "active" | "inactive";
export function trimItems(input: EvaluationInput, use: SourceRange): TrimItem[];
export function trimSnapshot(projection: YouTubePresentationProjection | null, saved?: TrimInterval | null): TrimItem[] | null;
export function previewTrim(projection: YouTubePresentationProjection | null, saved: TrimInterval, command: TrimRangeCommand): TrimComparison | null;
export function compareTrimProjections(before: YouTubePresentationProjection | null, after: YouTubePresentationProjection | null): TrimComparison | null;
