import type { YouTubeCommentCard } from "./youtube-comments-model.js";
export function createYouTubeCommentsController(options: {
  makeClient: (signal: AbortSignal, current: () => boolean) => {
    claim(): Promise<YouTubeCommentCard | null>; present(id: string): Promise<YouTubeCommentCard | null>; guidance(): Promise<boolean>;
  };
  current: () => boolean; idle: () => boolean; now?: () => number; elapsed?: () => number; reduced?: () => boolean;
  show: (card: YouTubeCommentCard | null, actions: {close(): void; pause(paused: boolean): void}) => {fade(on: boolean): void; remove(normal?: boolean): void};
}): { tick(): Promise<void>; reset(): void; suspend(): void; dispose(): void; setEnabled(value: boolean): void };
export function occupied(document: Document): boolean;
export function mountYouTubeComments(options: { document: Document; actorId: string; current: () => boolean }): { setEnabled(value: boolean): void; dispose(): void };
