export interface GraphicBackgroundAppearance { blur: number; darken: number }
export interface GraphicBackgroundEffect extends GraphicBackgroundAppearance { enabled: boolean }
export interface GraphicBackgroundRange {
  startFrame: number;
  endFrame: number;
  backgroundEffect?: GraphicBackgroundEffect | undefined;
}
export const DEFAULT_GRAPHIC_BACKGROUND_APPEARANCE: Readonly<GraphicBackgroundAppearance>;
export function graphicBackgroundAt(frame: number, graphics: readonly GraphicBackgroundRange[], rate: { numerator: number; denominator: number }): GraphicBackgroundAppearance;
