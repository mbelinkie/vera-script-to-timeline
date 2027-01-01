export interface QuoteWordsInput {
  quote: string;
  speaker: string;
  speakerTitle: string;
  citation: string;
  italicSpan: { start: number; end: number } | null;
}
export interface QuoteRange { startFrame: number; endFrame: number }
export const QUOTE_SIZES: readonly number[];
export function isBuiltInQuote(item: { kind: string; card?: string | null; templateProjectRevisionId?: string }): boolean;
export function quoteWords(item: QuoteWordsInput): { quote: string; speaker: string; citation: { before: string; italic: string; after: string } };
export function quoteProgress(frame: number, item: QuoteRange): Record<"border" | "panel" | "quote" | "rule" | "name" | "citation", number>;
