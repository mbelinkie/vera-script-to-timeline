import type { HighlightAppearance } from "@vera/contracts/highlight-appearance";
type Current = { revision: number; digest: string | null; value: HighlightAppearance; stored: HighlightAppearance | null };
type State = { phase: string; current: Current | null; draft: HighlightAppearance | null; open: boolean; message: string; writable: boolean };
export const appearanceLimits: Readonly<Record<keyof HighlightAppearance, number>>;
export function appearancePatch(baseSettingsRevision: number, value: HighlightAppearance | null, clientMutationId: string): {
  baseSettingsRevision: number; setting: "highlightAppearance"; value: HighlightAppearance | null; clientMutationId: string;
};
export function createAppearanceSettings(options: { projectId: string; headers: Record<string, string>;
  role: string; request?: typeof fetch; mutationId?: () => string }): {
  state(): State;
  subscribe(listener: (state: State) => void): () => void;
  open(): Promise<void> | undefined;
  close(): void;
  edit(key: keyof HighlightAppearance, value: number): void;
  save(reset?: boolean): Promise<void>;
  retry(): Promise<void>;
  reload(options?: { preserveDraft?: boolean }): Promise<void>;
  resolveConflict(keepDraft: boolean): void;
  dispose(): void;
};
export function attachAppearanceGear(wrap: HTMLElement, controller: ReturnType<typeof createAppearanceSettings>, countdown?: ReturnType<typeof import("./countdown-settings.js").createCountdownSettings>, background?: ReturnType<typeof import("./image-background-settings.js").createImageBackgroundSettings>): () => void;
