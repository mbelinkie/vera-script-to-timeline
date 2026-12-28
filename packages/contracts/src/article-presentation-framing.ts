import { PAGE_WIDTH, MAX_CAMERA_WIDTH, type CameraCrop, type PresentationPage } from "./youtube-presentation-evaluator.js";

/** Article coordinates preserve the saved image aspect at the common logical width. */
export function articlePage(raster: { width: number; height: number }): PresentationPage {
  if (!Number.isSafeInteger(raster.width) || !Number.isSafeInteger(raster.height) ||
      raster.width <= 0 || raster.height <= 0) throw new RangeError("Invalid article raster");
  const height = raster.height * PAGE_WIDTH / raster.width;
  return { width: PAGE_WIDTH, height, maxCameraWidth: Math.max(MAX_CAMERA_WIDTH, height * 1.5 * 16 / 9) };
}

export type ArticlePresetKey = "wide" | "top_center";
export function articleCameraPresets(page: PresentationPage): { key: ArticlePresetKey; name: string; crop: CameraCrop }[] {
  const centered = (ratio: number): CameraCrop => ({ x: page.width * (1 - ratio) / 2, y: 0, width: page.width * ratio });
  return [{ key: "wide", name: "Wide", crop: centered(1.27) },
    { key: "top_center", name: "Top center", crop: centered(0.873) }];
}

/** Word ordinals describe the initial holds; the caller pins actual word identities. */
export function initialArticleHolds(wordCount: number): { first: number; last: number; preset: ArticlePresetKey }[] {
  if (!Number.isSafeInteger(wordCount) || wordCount < 1) return [];
  if (wordCount === 1) return [{ first: 0, last: 0, preset: "wide" }];
  // Preserve a real transition gap whenever there are at least three words.
  // Two words can only support adjacent holds; a one-word shot stays wide.
  const last = Math.min(wordCount - 1, Math.max(2, wordCount - 3));
  return [{ first: 0, last: Math.max(0, Math.min(1, last - 2)), preset: "wide" },
    { first: last, last, preset: "top_center" }];
}

/** Fit the union, without losing any selected box or pretending low-resolution
 * saved pixels become sharper. Coordinates are on the common logical canvas. */
export function matchArticleFraming(page: PresentationPage, rasterWidth: number, outputWidth: number,
  boxes: readonly { x: number; y: number; width: number; height: number }[]): CameraCrop | null {
  if (!Number.isFinite(rasterWidth) || rasterWidth <= 0 || !Number.isFinite(outputWidth) || outputWidth <= 0 ||
      !boxes.length || boxes.some(b => ![b.x, b.y, b.width, b.height].every(Number.isFinite) ||
        b.x < 0 || b.y < 0 || b.width <= 0 || b.height <= 0 ||
        b.x + b.width > page.width || b.y + b.height > page.height)) return null;
  const left = Math.min(...boxes.map(b => b.x)), right = Math.max(...boxes.map(b => b.x + b.width));
  const top = Math.min(...boxes.map(b => b.y)), bottom = Math.max(...boxes.map(b => b.y + b.height));
  const width = Math.max((right - left) * 1.3, (bottom - top) * 1.5 * 16 / 9,
    outputWidth * page.width / (2 * rasterWidth), 160);
  if (width > (page.maxCameraWidth ?? MAX_CAMERA_WIDTH)) return null;
  const height = width * 9 / 16;
  return { width, x: width >= page.width ? (page.width - width) / 2 :
    Math.max(0, Math.min(page.width - width, (left + right - width) / 2)),
    y: Math.max(0, Math.min(page.height - height, (top + bottom - height) / 2)) };
}
