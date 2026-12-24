import type { PdfPagePinV1, PdfPageRepresentationManifestV1, PdfPageRepresentationV1 } from "@vera/contracts/pdf-page-representation";

export interface CapturePageSize { readonly width: number; readonly height: number }
export interface RegisteredCapturePage extends CapturePageSize {
  readonly rasterArtifactId: string;
  readonly rasterDigest: string;
  readonly rasterWidth: number;
  readonly rasterHeight: number;
}
export type CaptureTextBox = CapturePageSize & { readonly x: number; readonly y: number };
export interface CaptureTextSelection { readonly text: string; readonly rectangles: readonly CaptureTextBox[] }
export type ClientBounds = Pick<DOMRectReadOnly, "left" | "right" | "top" | "bottom">;
export function capturePdfSelection(text: string, pageBounds: ClientBounds, fragments: readonly ClientBounds[], page: CapturePageSize): CaptureTextSelection | null;
export function readCapturePdfSelection(pageElement: HTMLElement, layer: HTMLElement, page: CapturePageSize): CaptureTextSelection | null;
export function registeredCapturePdf(manifest: PdfPageRepresentationManifestV1 | null | undefined, pin: PdfPagePinV1, page: RegisteredCapturePage, bytes: Uint8Array | undefined): PdfPageRepresentationV1 | null;

export type CapturePdfAssets = ReadonlyMap<string, () => Promise<Uint8Array>>;
export interface CapturePdfWorker { destroy(): void }
export interface CapturePdfDocumentOptions<W extends CapturePdfWorker> {
  data: Uint8Array;
  worker: W;
  BinaryDataFactory: new () => { fetch(input: { filename: string }): Promise<Uint8Array> };
  useWorkerFetch: false;
  disableWorkerRendering: true;
  useSystemFonts: false;
  isEvalSupported: false;
  maxImageSize: number;
  canvasMaxAreaInBytes: number;
  stopAtErrors: true;
}
export function capturePdfDocumentOptions<W extends CapturePdfWorker>(data: Uint8Array, worker: W, assets?: CapturePdfAssets): CapturePdfDocumentOptions<W>;

export interface CapturePdfViewport extends CapturePageSize { readonly scale: number; readonly userUnit: number }
export interface CapturePdfRuntime<W extends CapturePdfWorker, V extends CapturePdfViewport, T> {
  getDocument(options: CapturePdfDocumentOptions<W>): {
    promise: Promise<{ numPages: number; getPage(index: number): Promise<{
      rotate: number; userUnit: number;
      getViewport(options: { scale: number }): V;
      streamTextContent(options: { disableNormalization: true }): T;
    }> }>;
    destroy(): Promise<void>;
  };
  TextLayer: new (options: { container: HTMLElement; viewport: V; textContentSource: T }) => { render(): Promise<void>; cancel(): void };
}
export type CapturePdfStatus = "loading" | "ready" | "image-or-unmapped" | "unavailable";
export function mountCapturePdfTextLayer<W extends CapturePdfWorker, V extends CapturePdfViewport, T>(pageElement: HTMLElement, options: {
  pin?: PdfPagePinV1;
  page: RegisteredCapturePage;
  readPinned(pin: PdfPagePinV1, signal: AbortSignal): Promise<{ manifest: PdfPageRepresentationManifestV1; bytes: Uint8Array }>;
  pdfjs: CapturePdfRuntime<NoInfer<W>, V, T>;
  /** Own both the PDFWorker and its dedicated local Worker port. */
  createWorker(): { worker: W; dispose(): void };
  assets?: CapturePdfAssets;
  onStatus?(status: CapturePdfStatus): void;
  /** Opt in to a word hit at press, single-word click, and one valid release. */
  strictStart?: boolean;
  /** Strict mode only; no callback on cancel, invalid gesture or live changes. */
  onTerminal?(selection: CaptureTextSelection): void;
}, onSelection?: (selection: CaptureTextSelection | null) => void): {
  ready: Promise<void>;
  getStatus(): CapturePdfStatus;
  setEnabled(value: boolean): void;
  dispose(): void;
};
