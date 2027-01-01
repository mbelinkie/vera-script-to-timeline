import type { SavedPage, SavedPageText } from "@vera/contracts/saved-page";
import type { CapturePageSize, CaptureTextSelection } from "./capture-pdf-selection.js";
import type { WordRange } from "./saved-page-selection.js";

/** The PDF layer's result, plus which words they are on this saved page. */
export type SavedPageSelection = CaptureTextSelection & { readonly words: WordRange };
export function savedPageSoftness(page: Pick<SavedPage, "raster" | "captured">, crop: CapturePageSize, output: CapturePageSize): string;
export function mountSavedPage(pageElement: HTMLElement, options: {
  page: SavedPage;
  text: SavedPageText;
  readStrip(index: number, signal: AbortSignal): Promise<{ bytes: Uint8Array<ArrayBuffer>; mimeType: string }>;
}, onSelection?: (selection: SavedPageSelection | null) => void): {
  readonly hasWords: boolean;
  getSelection(): SavedPageSelection | null;
  setSelection(range: WordRange): void;
  setEnabled(value: boolean): void;
  dispose(): void;
};
