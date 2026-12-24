import type { TimelineTrimStatus } from "./youtube-timeline-model.js";
import type { CapturePdfWorker, CapturePdfViewport, CapturePdfRuntime, CaptureTextSelection, RegisteredCapturePage, CapturePdfStatus } from "./capture-pdf-selection.js";
import type { PdfPagePinV1, PdfPageRepresentationManifestV1 } from "@vera/contracts/pdf-page-representation";
import type { Point, Rect, Transform, Page } from "./youtube-viewport-model.js";

export interface YouTubeViewportOverlay {
  readonly id: string;
  /** A camera frame may reach past the page; a highlight box may not. */
  readonly rect: Rect;
  readonly label?: string;
  readonly hideLabel?: boolean;
  /** Defaults to inactive when not selected. */
  readonly inactive?: boolean;
  /** Resolver status is independent of selection; omitted for unresolved timing. */
  readonly trimStatus?: TimelineTrimStatus;
}
export interface YouTubeViewportProps {
  readonly pageWidth: number;
  readonly pageHeight: number;
  readonly imageSrc: string | null;
  /** Stable capture identity; defaults to imageSrc. */
  readonly sourceId?: string;
  readonly frames?: readonly YouTubeViewportOverlay[];
  readonly highlights?: readonly YouTubeViewportOverlay[];
  readonly selectedFrameId?: string | null;
  readonly selectedHighlightId?: string | null;
  readonly liveRect?: Rect | null;
  readonly draftRect?: Rect | null;
  /** Ephemeral horizontal camera catch, expressed in logical page units. */
  readonly cameraGuideX?: number | null;
  /** The same up and down, at the middle of the video. */
  readonly cameraGuideY?: number | null;
  readonly editable?: boolean;
  /** Draw uses page interiors; explicit badge and corner hits still work. */
  readonly mode?: "select" | "draw" | "text";
  readonly textEpoch?: number;
  readonly textShape?: "lines" | "one";
}
export interface YouTubeViewportSelection {
  readonly id: string;
  readonly kind: "frame" | "highlight";
}
export interface YouTubeViewportHit extends YouTubeViewportSelection {
  readonly role: "body" | "badge" | "nw" | "ne" | "sw" | "se";
}
export interface YouTubeViewportEditIntent {
  readonly phase: "start" | "move" | "end" | "cancel";
  readonly pointerId: number;
  /** null for drawing on the page; otherwise selected overlay and hit role. */
  readonly hit: YouTubeViewportHit | null;
  /** Original logical page anchor, retained during pan and zoom. */
  readonly start: Point;
  /** Raw logical page coordinate, may lie outside page on captured drag. */
  readonly point: Point;
  /** CSS pixels relative to the viewport; for downstream screen-space thresholds. */
  readonly startScreen: Point;
  readonly screenPoint: Point;
  readonly scale: number;
  readonly altKey?: boolean;
  readonly metaKey?: boolean;
}
export interface YouTubeViewportCallbacks {
  readonly onTextTerminal?: (epoch: number | undefined, selection: CaptureTextSelection) => void;
  readonly onSelect?: (selection: YouTubeViewportSelection) => void;
  readonly onEditIntent?: (intent: YouTubeViewportEditIntent) => void;
}
export interface YouTubeViewport {
  /** Replace the entire readonly snapshot, retaining local navigation. */
  update(props: YouTubeViewportProps): void;
  mountText<W extends CapturePdfWorker, V extends CapturePdfViewport, T>(options: {
    pin: PdfPagePinV1; page: RegisteredCapturePage;
    readPinned(pin: PdfPagePinV1, signal: AbortSignal): Promise<{ manifest: PdfPageRepresentationManifestV1; bytes: Uint8Array }>;
    pdfjs: CapturePdfRuntime<NoInfer<W>, V, T>;
    createWorker(): { worker: W; dispose(): void };
    onStatus?(status: CapturePdfStatus): void;
  }, preview: (selection: CaptureTextSelection, logical: Page, page: Page, shape: "lines" | "one") => readonly Rect[] | null): void;
  fitAll(): void;
  revealSelection(): void;
  /** Copy of current local CSS transform; null when source or layout invalid. */
  getView(): Transform | null;
  dispose(): void;
}
/** The owner sizes root and loads /next/youtube-viewport.css. */
export function mountYouTubeViewport(root: HTMLElement, props: YouTubeViewportProps,
  callbacks?: YouTubeViewportCallbacks): YouTubeViewport;
