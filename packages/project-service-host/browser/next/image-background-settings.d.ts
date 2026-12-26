import type { SettingController, SettingCurrent, SettingOptions, SettingState } from "./setting-controller.js";
export type ImageBackground = { mode: "black" } | { mode: "blurred_copy" } | { mode: "solid"; color: string };
export const defaultImageBackground: Readonly<{ mode: "black" }>;
export function validBackground(value: unknown): value is ImageBackground;
export function sameBackground(a: unknown, b: unknown): boolean;
export function backgroundPatch(baseSettingsRevision: number, value: unknown, clientMutationId: string): {
  baseSettingsRevision: number; setting: "imageBackground"; value: ImageBackground | null; clientMutationId: string;
};
export function readBackgroundView(view: unknown, projectId: string): SettingCurrent<ImageBackground>;
export function createImageBackgroundSettings(options: SettingOptions): SettingController<ImageBackground>;
export function backgroundLabel(value: ImageBackground | null): string;
export function displayedBackground(state: SettingState<ImageBackground>): ImageBackground | null;
export function mountImageBackgroundCard(parent: HTMLElement, controller: SettingController<ImageBackground>): () => void;
