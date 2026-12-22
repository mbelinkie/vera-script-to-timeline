export type ImageBackground = { mode: "black" } | { mode: "blurred_copy" } | { mode: "solid"; color: string };
type Current = { revision: number; digest: string | null; value: ImageBackground; stored: ImageBackground | null };
type State = {
  phase: "idle" | "loading" | "ready" | "saving" | "unavailable" | "uncertain" | "failed" | "conflict";
  current: Current | null;
  draft: ImageBackground | null;
  intended: ImageBackground | null;
  open: boolean;
  message: string;
  writable: boolean;
};
export const defaultImageBackground: Readonly<{ mode: "black" }>;
export function validBackground(value: unknown): value is ImageBackground;
export function sameBackground(a: unknown, b: unknown): boolean;
export function backgroundPatch(baseSettingsRevision: number, value: unknown, clientMutationId: string): {
  baseSettingsRevision: number; setting: "imageBackground"; value: ImageBackground | null; clientMutationId: string;
};
export function readBackgroundView(view: unknown, projectId: string): Current;
export function createImageBackgroundSettings(options: {
  projectId: string; headers: Record<string, string>; role: string; request?: typeof fetch; mutationId?: () => string; now?: () => Date;
}): {
  state(): State;
  subscribe(listener: (state: State) => void): () => void;
  open(): Promise<void> | undefined;
  close(): void;
  edit(value: ImageBackground): void;
  save(reset?: boolean): Promise<void>;
  retry(): Promise<void>;
  reload(): Promise<void>;
  resolveConflict(applyAgain: boolean): Promise<void>;
  dispose(): void;
};
export function backgroundLabel(value: ImageBackground | null): string;
export function displayedBackground(state: State): ImageBackground | null;
export function mountImageBackgroundCard(parent: HTMLElement, controller: ReturnType<typeof createImageBackgroundSettings>): () => void;
