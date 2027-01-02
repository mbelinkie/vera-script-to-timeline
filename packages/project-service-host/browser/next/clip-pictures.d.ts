import type { CardPictures } from "./card-pictures.js";
export function youtubeThumbnailUrl(id: unknown): string | null;
export function isYouTubeThumbnail(url: unknown): boolean;
export function isPaintablePicture(url: unknown): boolean;
export function stillPicturePath(timelineId: string,
  pin: { researchProjectId: string; itemId: string; itemVersion: number }): string | null;
export function researchClipPicture(pictures: Partial<CardPictures> | undefined, timelineId: string | undefined,
  clip: { researchProjectId: string; clipId: string; clipVersion: number; youtubeVideoId?: string; plain?: boolean }, retry?: boolean): Promise<string | null>;
