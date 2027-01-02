import type { ResearchMusicSelectionV2 } from "./generated/contracts-v2.js";
import { readResearchLibraryItem, type ResearchImportProvenance } from "./research-library-records.js";

export const MAX_RESEARCH_AUDIO_BYTES = 50 * 1024 * 1024;
const MAX_DURATION_MS = 30 * 60_000;
const audioMimeTypes = new Set(["audio/mpeg", "audio/wav", "audio/mp4", "audio/ogg", "audio/flac", "audio/webm"]);

export type MusicSelection = Omit<ResearchMusicSelectionV2, "sourceVersion" | "playbackHash">;
export type ResearchAudioRole = "sound_effect" | "ambience" | "music" | "speech";
export type AudioSelection = MusicSelection & { role?: ResearchAudioRole; speechExcerpt?: string; createdAt?: string };
export type VerifiedAudioSelection = AudioSelection & { sourceVersion: number; playbackHash: string };
export type ResearchAudioChoice = (
  | { status: "candidate"; selection: VerifiedAudioSelection & { role: ResearchAudioRole } }
  | { status: "unassigned"; selection: AudioSelection & { sourceVersion: number; playbackHash?: string } }
  | { status: "relink_required" | "unavailable"; selection: AudioSelection }
) & { importProvenance?: ResearchImportProvenance };

export type ResearchMusicChoice =
  | { status: "candidate"; selection: ResearchMusicSelectionV2 }
  | { status: "relink_required" | "unavailable"; selection: MusicSelection };

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function milliseconds(value: unknown, minimum: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= minimum && value <= MAX_DURATION_MS;
}

export function readAudioSelection(value: unknown, projectId: string, itemId: string): AudioSelection | null {
  const item = readResearchLibraryItem(value, projectId, itemId, "audio");
  const { role, title, startMs, endMs, text } = item.content;
  const createdAt = record(value) && typeof value.createdAt === "string" && value.createdAt.length <= 40 &&
    Number.isFinite(Date.parse(value.createdAt)) ? value.createdAt : undefined;
  const speechExcerpt = role === "speech" && typeof text === "string" && text.trim() &&
    text.length <= 100_000 && !/[\0\p{Surrogate}]/u.test(text) ? text : undefined;
  if ((role !== undefined && role !== "music" && role !== "sound_effect" && role !== "ambience" && role !== "speech") ||
      typeof title !== "string" || !title.trim() || title.length > 500 ||
      /[\0\p{Surrogate}]/u.test(title) || !milliseconds(startMs, 0) || !milliseconds(endMs, 1) || endMs <= startMs) return null;
  return {
    researchProjectId: projectId.toLowerCase(), sourceId: item.sourceId, itemId: itemId.toLowerCase(),
    itemVersion: item.version, title, startMs, endMs, ...(role === undefined ? {} : { role }),
    ...(speechExcerpt === undefined ? {} : { speechExcerpt }), ...(createdAt === undefined ? {} : { createdAt }),
  };
}

export function readMusicSelection(value: unknown, projectId: string, itemId: string): MusicSelection | null {
  const audio = readAudioSelection(value, projectId, itemId);
  if (!audio || audio.role !== "music") return null;
  const { researchProjectId, sourceId, itemId: selectionId, itemVersion, title, startMs, endMs } = audio;
  return { researchProjectId, sourceId, itemId: selectionId, itemVersion, title, startMs, endMs };
}

/** The generic reader checks the complete #83 manifest; Music retains its shipped projection. */
export function readAudioAsset(value: unknown, selection: MusicSelection, fullManifest = true) {
  if (!record(value) || !record(value.origin) ||
      !milliseconds(value.durationMs, 1) || selection.endMs > value.durationMs ||
      !milliseconds(value.playbackDurationMs, 1) || typeof value.mimeType !== "string" ||
      !audioMimeTypes.has(value.mimeType) || typeof value.playbackSha256 !== "string" ||
      !/^[0-9a-f]{64}$/u.test(value.playbackSha256)) return { status: "unavailable" } as const;
  if (fullManifest && (!Array.isArray(value.peaks) || value.peaks.length !== 256 ||
      !value.peaks.every((peak: unknown) => typeof peak === "number" && peak >= 0 && peak <= 1) ||
      value.origin.kind === "file" && (typeof value.origin.originalSha256 !== "string" ||
        !/^[0-9a-f]{64}$/u.test(value.origin.originalSha256)))) return { status: "unavailable" } as const;
  // An uploaded file is usable only when the kept bytes are the original itself,
  // not the short preview Research keeps for older and by-reference files.
  if (value.origin.kind === "file" && (value.origin.originalSha256 !== value.playbackSha256 ||
      value.playbackDurationMs !== value.durationMs)) return { status: "relink_required" } as const;
  if ((value.origin.kind !== "url" && value.origin.kind !== "file") || value.playbackDurationMs !== value.durationMs) {
    return { status: "unavailable" } as const;
  }
  return { status: "candidate", mimeType: value.mimeType, playbackHash: "sha256:" + value.playbackSha256 } as const;
}

export function readMusicAsset(value: unknown, selection: MusicSelection) {
  return readAudioAsset(value, selection, false);
}
