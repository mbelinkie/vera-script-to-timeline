export const HOUR: number;
export const FIRST_CLAIM_AFTER: number;
export const CLAIM_EVERY: number;
export type YouTubeFace = { author: string; avatar?: string };
export type YouTubeCommentCard = {
  reservationId: string; videoId: string; title: string;
  comment: YouTubeFace & { id: string; text: string; publishedAt: string };
  more: number; faces: YouTubeFace[]; showGuidance: boolean;
};
export function validReservationId(value: unknown): value is string;
export function validCard(value: unknown): value is YouTubeCommentCard;
export function commentIsFresh(card: { comment: { publishedAt: string } }, now: number): boolean;
export function canShowComment(state: { now: number; lastKey: number; composing: boolean; playing: boolean; windowOpen: boolean; visible: boolean }): boolean;
export function moreCommentsLabel(count: number): string;
export function watchHref(videoId: string): string;
export function preference(value: unknown): boolean;
export function matchedYouTubeCommentsSession(session: unknown, actorId: unknown): boolean;
