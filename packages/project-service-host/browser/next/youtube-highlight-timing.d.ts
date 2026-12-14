export interface HighlightTiming {
  readonly start: number;
  readonly end: number | null;
  readonly fadeIn?: number;
  readonly fadeOut?: number;
}
export type FadeField = "fadeIn" | "fadeOut";
export type StepDirection = -1 | 1;
export type EndTarget = number | "beyond";
// Preserve caller metadata without promising unchanged literal anchor types.
export type TimingProposal<T extends HighlightTiming> = Omit<T, keyof HighlightTiming> & HighlightTiming;

export const DEFAULT_FADE_SECONDS: 0.3;
export function proposeStart<T extends HighlightTiming>(group: T, count: number, target: number): TimingProposal<T> | null;
export function proposeEnd<T extends HighlightTiming>(group: T, count: number, target: EndTarget): TimingProposal<T> | null;
export function fadeSeconds(group: HighlightTiming, field: FadeField): number;
export function step<T extends HighlightTiming>(group: T, field: FadeField, direction: StepDirection): TimingProposal<T> | null;
