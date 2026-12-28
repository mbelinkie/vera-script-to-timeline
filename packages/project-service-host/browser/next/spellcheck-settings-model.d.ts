import type { SettingOptions } from "./setting-controller.js";
type DictionaryAccess = Pick<SettingOptions, "headers"> & { role: string | null; archived?: boolean };
export type DictionarySettingsState = {
  open: boolean; phase: "idle" | "loading" | "ready" | "saving" | "unavailable";
  words: string[]; removing: string | null; message: string; writable: boolean;
};
export type DictionarySettings = {
  state(): DictionarySettingsState;
  subscribe(listener: (state: DictionarySettingsState) => void): () => void;
  open(): Promise<void> | undefined;
  close(): void;
  reload(): Promise<void>;
  remove(word: string): Promise<boolean>;
  setAccess(access: DictionaryAccess): Promise<void> | undefined;
  dispose(): void;
};
export function dictionaryWords(receipt: unknown, projectId: string): string[];
export function dictionaryPath(projectId: string, word?: string): string;
export function confirmedRemoval(receipt: unknown, projectId: string, requested: string): boolean;
export function createSpellcheckSettings(options: Pick<SettingOptions, "projectId" | "request"> & DictionaryAccess,
  onChanged?: (projectId: string) => void): DictionarySettings;
