import type { ScriptDocumentV2 } from "@vera/contracts/v2";
type Item = NonNullable<ScriptDocumentV2["introOutro"]>[number];
interface Word { rowId: string; tokenId: string; start: number; sentence: boolean; text: string }
interface Version { intro: { seconds: number; musicLeadSeconds: number; musicSeconds: number }; outro: { hitSeconds: number; startSeconds: number } }
export function introOutroRow(row: ScriptDocumentV2["activeDraft"]["blocks"][number]): boolean;
export function introMusic(document: ScriptDocumentV2, intro: Item, version: Version, pace?: number): { start: Word | null; end: Word | null };
export function defaultOutroStart(document: ScriptDocumentV2, version: Version, rowId: string, pace?: number): string | null;
export function outroMusic(document: ScriptDocumentV2, outro: Item, version: Version, pace?: number, at?: string | null):
  { word: Word; lead: number; short: boolean; silent: Word[]; covered: Word[]; moved: string | null; fix: { tokenId: string; text: string } } | null;
export function lengthText(seconds: number): string;
