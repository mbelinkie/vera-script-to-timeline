export type ResolveAttempt = {
  computerId: string | null; computer: string; checkedAt: string;
  outcome: "checked" | "not_running" | "not_found" | "no_connection" | "busy";
  lastCheck: { at: string; edition: "studio" | "free"; version: string } | null;
};
export function latestResolveAttempt(raw: unknown): ResolveAttempt | null;
export function freshResolveAttempt(raw: unknown, projectId: string): ResolveAttempt;
export function resolveTime(at: string): string;
export function resolveStatusText(attempt: ResolveAttempt | null, formatTime?: (at: string) => string):
  { title: string; detail: string; warning: boolean };
export type ResolveCheckState = { attempt: ResolveAttempt | null; loading: boolean; pending: boolean; error: string };
export interface ResolveCheckController {
  state(): ResolveCheckState;
  subscribe(listener: (state: ResolveCheckState) => void): () => void;
  open(): Promise<void>;
  check(): Promise<void>;
  accessChanged(): void;
  dispose(): void;
}
export function createResolveCheck(options: {
  projectId: string; request(path: string, method: string, signal: AbortSignal): Promise<unknown>;
  canCheck(): boolean; canRead(): boolean;
}): ResolveCheckController;
