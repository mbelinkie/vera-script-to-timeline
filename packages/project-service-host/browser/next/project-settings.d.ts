import type { SettingController, SettingKind, SettingOptions } from "./setting-controller.js";
export type NarrationPace = { source: "manual" | "measured"; manualWordsPerMinute: number;
  measured?: { sampleMediaReferenceId: string; spokenWords: number; durationMs: number; wordsPerMinute: number } };
export type ImageMotion = { mode: "none" } | { mode: "automatic" } | { mode: "native_dynamic_zoom"; [field: string]: unknown };
export const paceKind: SettingKind<NarrationPace>;
export const stillKind: SettingKind<number>;
export const motionKind: SettingKind<ImageMotion>;
export const barsKind: SettingKind<boolean>;
export const jumpCutsKind: SettingKind<boolean>;
export const titleKind: SettingKind<string, { expectedProjectVersion: number; clientMutationId: string; title: string }>;
export function paceInUse(value: NarrationPace | null): { source: "manual" | "measured"; wpm: number } | null;
export function createProjectSettings(options: SettingOptions & {
  script?: () => unknown; onTitle?: (title: string) => void; onPace?: (pace: NarrationPace) => void; sharedCatalog?: boolean;
}): {
  title: SettingController<string>; pace: SettingController<NarrationPace>; still: SettingController<number>;
  motion: SettingController<ImageMotion>; bars: SettingController<boolean>; jumpCuts: SettingController<boolean>;
  readonly writable: boolean; sharedCatalog: boolean;
  setAccess(access: Pick<SettingOptions, "role" | "headers">): void;
  view(): { open: boolean; section: string; sub: string | null };
  show(section?: string, sub?: string | null): void;
  close(): void;
  dispose(): void;
};
