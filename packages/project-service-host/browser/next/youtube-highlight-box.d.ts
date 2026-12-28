export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Rect extends Point {
  readonly width: number;
  readonly height: number;
}
export type DragPhase = "start" | "move" | "end" | "cancel";
export type Corner = "nw" | "ne" | "sw" | "se";
export interface Drag {
  readonly pageWidth?: number;
  readonly pageHeight?: number;
  readonly phase: DragPhase;
  readonly start: Point;
  readonly point: Point;
}
export interface DrawDrag extends Drag {
  readonly startScreen: Point;
  readonly screenPoint: Point;
}
export interface MoveDrag extends Drag {
  readonly box: Rect;
}
export interface ResizeDrag extends MoveDrag {
  readonly corner: Corner;
  /** CSS pixels per logical page unit. */
  readonly scale: number;
}
/** Null means no effective proposal; keep the original state. */
export function drawBox(drag: DrawDrag): Rect | null;
export function moveBox(drag: MoveDrag): Rect | null;
export function resizeBox(drag: ResizeDrag): Rect | null;
