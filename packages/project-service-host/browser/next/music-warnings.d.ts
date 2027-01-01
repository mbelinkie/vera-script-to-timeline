import type { MusicWarningsSavedHead, MusicWarningsView } from "./music-warnings-model.js";

interface ReadOptions {
  projectId: string;
  headers: () => Record<string, string>;
  access: () => string | null;
  saved: () => MusicWarningsSavedHead | null | undefined;
  request?: (path: string, options: RequestInit) => Promise<Response>;
}
interface MusicWarningsController {
  refresh(): Promise<void>;
  syncSaved(): void;
  suspend(): void;
  stop(): void;
}
export function createMusicWarnings(options: ReadOptions & {
  draw: (model: MusicWarningsView, failed?: boolean) => void;
  loading?: () => void;
  clear: () => void;
}): MusicWarningsController;
export function mountMusicWarnings(document: Document, options: ReadOptions): MusicWarningsController;
