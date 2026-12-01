export interface FootageUsage {
  researchProjectId: string;
  clipId: string;
  scriptCount: number;
  stashCount: number;
  scriptUses: Array<{ rowId: string; placementId: string }>;
  stashUses: Array<{ rowId: string; placementId: string }>;
}

export function footageUsage(model: unknown): FootageUsage[];

export interface ResearchQuoteUsage {
  kind: "quote";
  researchProjectId: string;
  itemId: string;
  scriptCount: number;
  scriptUses: Array<{ rowId: string; useId: string }>;
}

export function researchQuoteUsage(model: unknown, fallbackProjectId?: string): ResearchQuoteUsage[];

export interface ResearchStillUsage {
  kind: "still";
  researchProjectId: string;
  itemId: string;
  scriptCount: number;
  scriptUses: Array<{ rowId: string; placementId: string }>;
}

export function researchStillUsage(model: unknown): ResearchStillUsage[];

export interface ResearchAudioUsage {
  kind: "audio";
  researchProjectId: string;
  itemId: string;
  scriptCount: number;
  scriptUses: Array<{ rowId: string; useId: string }>;
}

export function researchAudioUsage(model: unknown, audio: readonly {
  researchProjectId: string;
  itemId: string;
  status: string;
  role?: string;
  sourceId?: string;
  itemVersion?: number;
  sourceVersion?: number;
  startMs?: number;
  endMs?: number;
  playbackHash?: string;
}[]): ResearchAudioUsage[];
