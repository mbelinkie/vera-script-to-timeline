import type { SavedPageText, SavedPageWord } from "@vera/contracts/saved-page";
import type { CaptureTextBox } from "./capture-pdf-selection.js";

type Edges = { left: number; top: number; right: number; bottom: number };
export interface SavedPageIndex {
  readonly words: readonly SavedPageWord[];
  readonly paragraphs: SavedPageText["paragraphs"];
  readonly lines: readonly (Edges & { start: number; end: number })[];
  readonly blocks: readonly (Edges & { first: number; last: number })[];
  readonly lineOf: Uint32Array;
  readonly place: Uint32Array;
}
/** The word where a selection began, and the word it now reaches. */
export interface WordSelection { readonly anchor: number; readonly focus: number }
/** Both ends are included. */
export interface WordRange { readonly start: number; readonly end: number }
export type MoveKey = "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";
export function indexSavedPage(text: Pick<SavedPageText, "words" | "paragraphs">): SavedPageIndex;
export function wordAt(page: SavedPageIndex, x: number, y: number): number | undefined;
export function isMoveKey(key: string): key is MoveKey;
export function wordMiddle(word: { x: number; width: number }): number;
export function moveWord(page: SavedPageIndex, from: number, key: MoveKey, goal: number, reading?: number): number;
export function wordRange(selection: WordSelection): WordRange;
export function selectedText(page: Pick<SavedPageIndex, "words">, range: WordRange): string;
export function selectedBoxes(page: SavedPageIndex, range: WordRange): CaptureTextBox[];
