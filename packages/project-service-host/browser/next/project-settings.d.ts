import type { ProjectClosure } from "./project-closure.js";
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
export const catalogNameLimit: number;
export const catalogTitleKind: typeof titleKind;
export function catalogRename(actorId: string | undefined, request?: typeof fetch): (path: string, init: RequestInit) => Promise<Response>;
export function paceInUse(value: NarrationPace | null): { source: "manual" | "measured"; wpm: number } | null;
export function createProjectSettings(options: SettingOptions & {
  script?: () => unknown; onTitle?: (title: string) => void; onPace?: (pace: NarrationPace) => void; onCountdown?: () => void; sharedCatalog?: boolean; actorId?: string; archived?: boolean;
  onClosed?: (left: { kind: "archived" | "deleted"; name: string }) => void;
}): {
  title: SettingController<string>; pace: SettingController<NarrationPace>; still: SettingController<number>;
  motion: SettingController<ImageMotion>; bars: SettingController<boolean>; jumpCuts: SettingController<boolean>;
  readonly writable: boolean; readonly archived: boolean; sharedCatalog: boolean; closure: ProjectClosure | null;
  setAccess(access: Pick<SettingOptions, "role" | "headers"> & { archived?: boolean }): void;
  view(): { open: boolean; section: string; sub: string | null };
  show(section?: string, sub?: string | null): void;
  close(): void;
  dispose(): void;
};
