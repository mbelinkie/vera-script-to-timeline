// The capture planner accepts partial catalog identities and rejects invalid pins.
interface CaptureSource {
  kind: string;
  researchProjectId?: string | undefined;
  itemId?: string | undefined;
  itemVersion?: number | undefined;
  sourceId?: string | undefined;
  sourceVersion?: number | undefined;
  role?: string | undefined;
  credit?: string | undefined;
  clipId?: string | undefined;
  clipVersion?: number | undefined;
}
interface CaptureDocument {
  stashResearchItems?: readonly { id: string; sectionId: string | null; noteRowId: string | null }[];
}
interface CaptureLocation { sectionId: null; noteRowId: null; afterItemId: string | null }
interface ItemPin { researchProjectId: string; itemId: string; itemVersion: number; location: CaptureLocation }
type CaptureIntent = (ItemPin & { action: "capture_quote" | "capture_still" })
  | (ItemPin & { action: "capture_audio"; sourceVersion: number; role: string })
  | { action: "capture_clip_audio"; researchProjectId: string; clipId: string; clipVersion: number;
      authorizationConfirmed: true; location: CaptureLocation };

export function researchCaptureIntent(document: CaptureDocument | null, source: CaptureSource | undefined,
  confirmed?: boolean): CaptureIntent | null;
export function matchesResearchCapture(prior: unknown, next: unknown, intent: CaptureIntent,
  source: CaptureSource): boolean;
export function matchesResearchStashPlacement(prior: unknown, next: unknown, item: unknown, placement: unknown): boolean;
