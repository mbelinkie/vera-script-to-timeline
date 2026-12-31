import type { Page } from "playwright";

// The saved-project browser regression exercises the real app capture path.
export function captureSide(page: Page, region: {
  app: { selector: string; state: string };
}, side: "app", viewport: string, advance: (ms: number) => Promise<void>): Promise<{
  base: { stable: boolean; png: { width: number; height: number } };
}>;
