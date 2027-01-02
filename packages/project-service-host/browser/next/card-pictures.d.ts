export interface CardPictures {
  load(path: string, body: object): Promise<string | null>;
  loadQuotePicture(path: string): Promise<string | null>;
  loadClipPicture(path: string, retry?: boolean): Promise<string | null>;
  loadStillPicture(path: string): Promise<string | null>;
  loadThumbnail(videoId: string | undefined): Promise<string | null>;
  dispose(): void;
}
export function createCardPictures(options: {
  headers: Record<string, string>;
  request?: (path: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  decode?: (blob: Blob) => Promise<boolean>;
  probe?: (url: string, signal: AbortSignal) => Promise<boolean>;
}): CardPictures;
