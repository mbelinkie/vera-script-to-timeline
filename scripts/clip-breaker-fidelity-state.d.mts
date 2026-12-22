import type { Page } from "playwright";
type Receipt = { projectId: string; revision: number; digest: string };
export function openClipBreakerState(page: Page, app: {
  origin: string;
  clipBreakerFixtures: Record<string, Receipt>;
}, state: string): Promise<{ advance(ms: number): Promise<void>; verify(): Promise<void> }>;
