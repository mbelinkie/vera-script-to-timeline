export interface Point { readonly x: number; readonly y: number }
export interface Page { readonly width: number; readonly height: number }
export interface Rect extends Point, Page {}
export interface Bounds { readonly left: number; readonly top: number; readonly right: number; readonly bottom: number }
export interface Transform { readonly scale: number; readonly tx: number; readonly ty: number }
export const MIN_SCALE: number;
export const MAX_SCALE: number;
export const REACH: number;
export function overlayAppearance(overlay: { inactive?: boolean; trimStatus?: "active" | "clipped" | "inactive" },
  selected: boolean, hideInactive: boolean): {
    state: "selected" | "active" | "inactive"; trimStatus: "active" | "clipped" | "inactive" | "unknown"; visible: boolean;
  };
export function validPage(page: Page | null | undefined): page is Page;
export function textPageScale(logical: Page | null | undefined, page: Page | null | undefined): number | null;
export function stackedHighlightLabels(boxes: readonly (Rect & { id: string })[]): Set<string>;
export function validRect(rect: Rect | null | undefined): rect is Rect;
export function rectOnPage(rect: Rect | null | undefined, page: Page | null | undefined): rect is Rect;
export function rectReachesPage(rect: Rect | null | undefined, page: Page | null | undefined): rect is Rect;
export function validTransform(transform: Transform | null | undefined): transform is Transform;
export function safeBounds(width: number, height: number, top?: number): Bounds | null;
export function project(t: Transform | null, p: Point | null): Point | null;
export function unproject(t: Transform | null, p: Point | null): Point | null;
export function clientPoint(client: Point | null, viewportRect: Pick<Bounds, "left" | "top"> | null): Point | null;
export function center(b: Bounds | null): Point | null;
export function rectCenter(r: Rect | null): Point | null;
export function clampView(t: Transform, page: Page, b: Bounds | null): Transform | null;
export function anchorAt(pagePoint: Point | null, screenPoint: Point | null, requestedScale: number,
  page: Page, b: Bounds | null): Transform | null;
export function zoomAt(t: Transform, screenPoint: Point, requestedScale: number,
  page: Page, b: Bounds | null): Transform | null;
export function panBy(t: Transform, delta: Point, page: Page, b: Bounds | null): Transform | null;
export function resizeView(t: Transform, before: Bounds | null, after: Bounds | null, page: Page): Transform | null;
export function fitHorizontal(page: Page, b: Bounds | null): Transform | null;
export function rectUnion(rects: readonly Rect[]): Rect | null;
export function fitRects(rects: readonly Rect[], page: Page, b: Bounds | null, padding?: number): Transform | null;
export function revealRect(t: Transform, r: Rect, page: Page, b: Bounds | null, padding?: number): Transform | null;
export function wheelPixels(dx: number, dy: number, mode: number, shift: boolean,
  viewportHeight: number): Point | null;
export function pinchMetrics(a: Point | null, b: Point | null): { midpoint: Point; distance: number } | null;
