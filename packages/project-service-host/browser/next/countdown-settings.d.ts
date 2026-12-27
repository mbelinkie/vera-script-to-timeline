import type { WallOfTextCountdownV2 } from "@vera/contracts/v2";
type Format = { frameRate: "23.976" | "25" | "29.97" | "30"; resolution: "1920x1080" | "3840x2160" };
type Current = { revision: number; digest: string | null; value: WallOfTextCountdownV2 | null; format: Format };
type State = { phase: string; current: Current | null; writable: boolean; message: string; refusal: { folder: string; reason: string } | null };
export const MAX_COUNTDOWN_CLIP_BYTES: number;
export function countdownFacts(value: WallOfTextCountdownV2, format: Format): { facts: string; warning: string };
export function createCountdownSettings(options: { projectId: string; headers: Record<string, string>; role: string; request?: typeof fetch; mutationId?: () => string; maxClipBytes?: number }): {
  state(): State;
  subscribe(listener: (state: State) => void): () => void;
  reload(): Promise<void>;
  choose(files: ArrayLike<File>): Promise<void>;
  thumbnail(ordinal: number | null): Promise<void>;
  remove(): Promise<void>;
  retry(): Promise<void>;
  preview(value: WallOfTextCountdownV2, signal?: AbortSignal): Promise<Blob>;
  onDispose(listener: () => void): () => void;
  dispose(): void;
};
export function mountCountdownRow(parent: HTMLElement, controller: ReturnType<typeof createCountdownSettings>): () => void;
