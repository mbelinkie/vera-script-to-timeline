import type { YouTubeCommentCard } from "./youtube-comments-model.js";
export function createYouTubeCommentsClient(options: {
  actorId: string | null; supported: boolean; current: () => boolean;
  request?: typeof fetch; lifetime: AbortSignal;
}): {
  read(): Promise<boolean>;
  set(enabled: boolean): Promise<boolean>;
  claim(): Promise<YouTubeCommentCard | null>;
  present(reservationId: string): Promise<YouTubeCommentCard | null>;
  guidance(): Promise<boolean>;
};
