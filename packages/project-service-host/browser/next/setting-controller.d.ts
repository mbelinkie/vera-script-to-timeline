export type SettingPhase = "idle" | "loading" | "ready" | "saving" | "unavailable" | "uncertain" | "failed" | "conflict";
export type SettingCurrent<T> = { revision: number; digest: string | null; value: T; stored: T | null };
export type SettingState<T> = {
  phase: SettingPhase; current: SettingCurrent<T> | null; draft: T | null; intended: T | null;
  open: boolean; message: string; writable: boolean; conflictName?: string;
};
export type SettingPatch<T> = { baseSettingsRevision: number; setting: string; value: T | null; clientMutationId: string };
export type SettingKind<T, P = SettingPatch<T>> = {
  defaultValue: T; note: string; readFailure?: string;
  valid(value: unknown): boolean;
  label(value: T | null): string;
  same(a: T | null, b: T | null): boolean;
  conflictRefusal?(body: unknown): string | undefined;
  path(projectId: string): string;
  read(view: unknown, projectId: string): SettingCurrent<T>;
  patch(baseRevision: number, value: unknown, clientMutationId: string): P;
  valueOf(patch: P): T | null;
  accept(receipt: unknown, projectId: string, patch: P): { revision: number; digest: string | null };
};
export type SettingOptions = {
  projectId: string; headers: Record<string, string>; role: string;
  request?: typeof fetch; mutationId?: () => string; now?: () => Date;
};
export type SettingController<T> = {
  state(): SettingState<T>;
  subscribe(listener: (state: SettingState<T>) => void): () => void;
  open(): Promise<void> | undefined;
  close(): void;
  edit(value: T): void;
  save(reset?: boolean): Promise<void>;
  retry(): Promise<void>;
  reload(): Promise<void>;
  resolveConflict(applyAgain: boolean): Promise<void>;
  dispose(): void;
};
export function sameJson(a: unknown, b: unknown): boolean;
export function uuid(value: unknown): value is string;
export function createSettingController<T, P>(kind: SettingKind<T, P>, access: SettingOptions, how?: { request?: (path: string, init: RequestInit) => Promise<Response> }): SettingController<T>;
export function displayedValue<T>(state: SettingState<T>): T | null;
