import type { PreviewPictureV2, PreviewPlanV2, PreviewSoundV2 } from "@vera/contracts/preview-plan-v2";

/** A file the player may open. */
export interface PreviewMediaFile {
  url: string;
  /**
   * Seconds into this file where the picture or sound begins. Leave it out only for the whole source on its own
   * clock; the player then uses the plan's in point, and keeps the file when an edit makes the clip longer. Give 0 for a copy already trimmed to the in point.
   */
  startSeconds?: number;
  /** The actual source clock verified by the media service, not the rounded Research log duration. */
  sourceFrameRate?: { numerator: number; denominator: number };
  /** Called once the player no longer needs the file, for example to revoke a blob address. */
  release?: () => void;
}

/**
 * Finds media for the plan. Null or an error shows the picture's card, or leaves the sound out, and is asked for again
 * a few times, the first time at once; `attempt` counts the tries that failed. An answer may take as long as it needs; the picture comes in when it is ready.
 */
export interface PreviewMediaSource {
  /** Clips need a browser-playable video, everything else an image. The file must run `offsetSeconds + durationSeconds` past the start. */
  picture(request: { picture: PreviewPictureV2; offsetSeconds: number; durationSeconds: number; attempt: number; signal: AbortSignal }): PreviewMediaFile | null | Promise<PreviewMediaFile | null>;
  /**
   * Narration, or the sound of `picture`. A 48 kHz PCM WAV served with byte ranges is read a few seconds at a time; any
   * other file is read and decoded whole, so keep those short.
   */
  sound(request: { sound: PreviewSoundV2; picture: PreviewPictureV2 | null; durationSeconds: number; attempt: number; signal: AbortSignal }): PreviewMediaFile | null | Promise<PreviewMediaFile | null>;
  /** True for a clip known to have no sound of its own, so its missing sound is not reported as a problem. */
  silent?(pictureId: string | undefined): boolean;
}

/** Blocked: the browser or the system refused or stopped the sound. Call `play` again from another press. */
export type PreviewPlayerStatus = "paused" | "loading" | "playing" | "blocked";

export interface PreviewPlayerState {
  status: PreviewPlayerStatus;
  /** The sound being heard now, not the sound being sent to the speakers. */
  seconds: number;
  frame: number;
  durationFrames: number;
  /** After a row plays to its end this stays that row, although `frame` is the next row's first. */
  rowId: string | null;
  /** Text of the card on screen, if one is. */
  card: string | null;
  soundProblem: string | null;
}

/** A project frame, or the start of a row. */
export type PreviewPlace = number | { rowId: string };
/** `replaced`: another play, pause or seek arrived first. */
export type PreviewPlayResult = "playing" | "blocked" | "replaced" | "nothing_to_play" | "media_unavailable";

export interface PreviewPlayer {
  /** Replaces the plan at any time. The position is kept by row and playback carries on. */
  load(plan: PreviewPlanV2): void;
  /** Call directly from the press that asked for it. Without `from`, plays from the current position. */
  play(options?: { from?: PreviewPlace; rowOnly?: boolean }): Promise<PreviewPlayResult>;
  /** Plays one row from its start and stops at its end. */
  playRow(rowId: string): Promise<PreviewPlayResult>;
  pause(): void;
  /**
   * Keeps playing if it was playing. While one row plays, a seek inside that row still stops at its end. A seek outside
   * it leaves the row and plays on; the row's end frame is the next row's first, so it counts as outside.
   */
  seek(to: PreviewPlace): Promise<PreviewPlayResult | PreviewPlayerStatus>;
  state(): PreviewPlayerState;
  /** Stops all sound, releases media and removes the picture. The player cannot be used again. */
  destroy(): void;
}

export interface PreviewPlayerOptions {
  /** Filled by the picture; give it a size. */
  host: HTMLElement;
  media: PreviewMediaSource;
  /** Called when the status, row, card, sound problem or length changes. Read `state()` for the running time. */
  onChange?: (state: PreviewPlayerState) => void;
  /** Called on every pass with the project frame whose picture is on screen, for what is drawn over it. */
  onFrame?: (frame: number) => void;
  /** Level of clip sound the script marks quiet. The plan does not carry the project's level. */
  quietGainDb?: number;
  fetchSound?: (url: string, init: RequestInit) => Promise<Response>;
  createContext?: () => AudioContext;
  /** Set false if the caller will reuse and close the context. Defaults to true. */
  closeContext?: boolean;
  output?: (context: AudioContext) => AudioNode;
}

export function createPreviewPlayer(options: PreviewPlayerOptions): PreviewPlayer;

/** A still's slow zoom at a project frame, or null when it holds still. */
export function paintPreviewArticleAt(ctx: CanvasRenderingContext2D | null, image: HTMLImageElement, picture: PreviewPictureV2 | null | undefined, frame: number): boolean;
export function pictureZoomAt(picture: PreviewPictureV2 | null | undefined, frame: number): { focusX: number; focusY: number; scale: number } | null;

export interface PreviewSegment {
  start: number;
  end: number;
  kind: "video" | "image" | "on_camera" | "card";
  text: string;
  key: string;
  picture: PreviewPictureV2 | null;
  offset?: number;
  inPoint?: number;
}
export function previewSegments(plan: PreviewPlanV2): PreviewSegment[];
export function previewSoundEnd(sound: PreviewSoundV2, picture: PreviewPictureV2 | null, projectRate: number,
  sourceRate?: { numerator: number; denominator: number } | null): number;
export function previewSounds(plan: PreviewPlanV2, quietGainDb?: number): {
  start: number; end: number; inPoint: number; gain: number; fadeIn?: number; fadeOut?: number; key: string; sound: PreviewSoundV2; picture: PreviewPictureV2 | null;
}[];
export function isRowAudio(sound: PreviewSoundV2): sound is Extract<PreviewSoundV2, { endRowId: string }>;
export function soundLevels(item: { start: number; end: number; gain: number; fadeIn?: number; fadeOut?: number }, from: number, to: number): { at: number; level: number }[];
export function samePlace(before: PreviewPlanV2, after: PreviewPlanV2, seconds: number, rowId: string | null): { seconds: number; rowId: string | null };
export interface WavLayout { code: number; channels: number; sampleRate: number; frameBytes: number; bits: number; dataAt: number; dataBytes: number }
export function readWavHead(bytes: ArrayBuffer): WavLayout | null;
export function readWavSamples(bytes: ArrayBuffer, layout: WavLayout): Float32Array[];
