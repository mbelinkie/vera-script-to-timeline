export interface LoggedResearchSearchClip {
  id: string;
  projectId: string;
  createdAt?: string;
  video: { title: string; youtubeVideoId?: string };
  englishText: string;
  originalText?: string;
  selection: { text: string };
  createdBy?: string;
  logger?: string;
  topics?: string[];
}

export interface LoggedResearchSearchQuote {
  itemId: string;
  researchProjectId: string;
  text?: string;
  displayText?: string;
  speakerName?: string;
  speakerTitle?: string;
  sourceTitle?: string;
  citationText?: string;
  credit?: string;
  logger?: string;
  topics?: string[];
  createdAt?: string;
}

export interface LoggedResearchSearchStill {
  itemId: string;
  researchProjectId: string;
  title: string;
  sourceTitle?: string;
  credit?: string;
  logger?: string;
  topics?: string[];
  createdAt?: string;
}

export interface LoggedResearchSearchAudio {
  itemId: string;
  researchProjectId: string;
  title: string;
  role?: string;
  speechExcerpt?: string;
  createdAt?: string;
}

export interface LoggedResearchSearchUsage {
  kind?: "footage" | "quote" | "still" | "audio";
  researchProjectId: string;
  clipId?: string;
  itemId?: string;
  quoteId?: string;
  scriptCount: number | null;
  stashCount?: number;
}

export interface LoggedResearchSearchFilters {
  projectId: string;
  query?: string;
  seed?: string;
  kind?: "all" | "footage" | "quotes" | "stills" | "audio";
  logger?: string;
  topic?: string;
  showUsed?: boolean;
  sort?: "newest" | "oldest" | "title";
}

export type LoggedResearchLibraryResult<TClip, TQuote, TStill = never, TAudio = never> =
  | { usage: number | null; kind: "footage"; item: TClip & { itemId?: string } }
  | { usage: number | null; kind: "quote"; item: TQuote & { id?: string } }
  | { usage: number | null; kind: "still"; item: TStill & { id?: string } }
  | { usage: number | null; kind: "audio"; item: TAudio & { id?: string } };

export function filterLoggedResearchClips<T extends LoggedResearchSearchClip>(
  clips: readonly T[], usage: readonly LoggedResearchSearchUsage[], filters: LoggedResearchSearchFilters,
): T[];

export function filterResearchLibraryItems<TClip extends LoggedResearchSearchClip,
  TQuote extends LoggedResearchSearchQuote, TStill extends LoggedResearchSearchStill = never,
  TAudio extends LoggedResearchSearchAudio = never>(
  clips: readonly TClip[], quotes: readonly TQuote[], usage: readonly LoggedResearchSearchUsage[],
  filters?: LoggedResearchSearchFilters, stills?: readonly TStill[], audio?: readonly TAudio[],
): Array<LoggedResearchLibraryResult<TClip, TQuote, TStill, TAudio>>;

export function libraryFilterOptions(
  clips: readonly LoggedResearchSearchClip[], quotes: readonly LoggedResearchSearchQuote[], stills?: readonly LoggedResearchSearchStill[],
): { loggers: Array<[string, string]>; topics: string[] };

export function audioRoleLabel(role?: string): string;
