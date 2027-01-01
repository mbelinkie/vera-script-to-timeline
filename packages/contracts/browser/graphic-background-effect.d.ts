export interface GraphicBackgroundAppearance { blur: number; darken: number }
export interface GraphicBackgroundEffect extends GraphicBackgroundAppearance { enabled: boolean }
export interface GraphicBackgroundRange {
  startFrame: number;
  endFrame: number;
  backgroundEffect?: GraphicBackgroundEffect | undefined;
}
export const DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE: Readonly<GraphicBackgroundAppearance>;
export function graphicBackgroundAt(frame: number, graphics: readonly GraphicBackgroundRange[], rate: { numerator: number; denominator: number }): GraphicBackgroundAppearance;
export function graphicPartProgress(t: number, u: number, start: number, length: number, outStart: number, outLength: number): number;
export function quotePanelProgress(t: number, u: number): number;
