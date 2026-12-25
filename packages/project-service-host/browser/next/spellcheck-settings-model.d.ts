import type { SettingOptions } from "./setting-controller.js";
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
  setAccess(access: Pick<SettingOptions, "role" | "headers">): Promise<void> | undefined;
  dispose(): void;
};
export function dictionaryWords(receipt: unknown, projectId: string): string[];
export function dictionaryPath(projectId: string, word?: string): string;
export function confirmedRemoval(receipt: unknown, projectId: string, requested: string): boolean;
export function withoutWord(words: string[], word: string): string[];
export function createSpellcheckSettings(options: SettingOptions, onChanged?: (projectId: string) => void): DictionarySettings;
