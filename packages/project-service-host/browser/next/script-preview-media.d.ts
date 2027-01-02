import type { PreviewPictureV2, PreviewSoundV2 } from "@vera/contracts/preview-plan-v2";
import type { PreviewMediaFile } from "./script-preview-player.js";

export interface PreviewMedia {
  picture(request: { picture: PreviewPictureV2; attempt?: number; signal: AbortSignal }): Promise<PreviewMediaFile | null>;
  sound(request: { sound: PreviewSoundV2; picture: PreviewPictureV2 | null; attempt?: number; signal: AbortSignal }): Promise<PreviewMediaFile | null>;
  fetchSound(url: string, init: { signal: AbortSignal; headers?: Record<string, string> }): Promise<Response>;
  silent(pictureId: string | undefined): boolean;
  warm(pictures: readonly PreviewPictureV2[]): Promise<void>;
  close(): void;
}
export function createPreviewMedia(options: {
  projectId: string; headers: () => Record<string, string>; head: () => { revision: number; digest: string; rowEditRevision: number };
  distance?: (picture: PreviewPictureV2) => number; onProblem?: (code: string) => void; request?: (url: string, init?: RequestInit) => Promise<Response>;
}): PreviewMedia;
