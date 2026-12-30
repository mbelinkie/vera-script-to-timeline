import { readFileSync } from "node:fs";

import type { NarrationBlockV2 } from "../../src/generated/contracts-v2.js";
import {
  matchPresenterSentence, presenterScript, presenterWords,
  type PresenterReadingUse, type PresenterReadingWord, type PresenterScript,
} from "../../src/presenter-sentences.js";

export type SentenceStep =
  | ["replace", from: string, to: string, row?: number]
  | ["split_row", row: number, word: number]
  | ["join_row" | "duplicate_row" | "delete_row", row: number];

/** The two editors, which keep different word IDs when a word is retyped. */
export type Editor = "commands" | "live";
type Expected = string[] | Record<Editor, string[]>;

export interface SentenceCase {
  group: string;
  name: string;
  rows: string[];
  uses: string[];
  said?: Record<string, Record<string, string>>;
  steps: SentenceStep[];
  expect: Expected;
  withoutHistory?: Expected;
}

/** Every kind of edit with its expected answer. Its `about` explains the format. */
export const sentenceCases = (JSON.parse(readFileSync(new URL(
  "../../../../tests/data/presenter_sentences/cases.v1.json", import.meta.url,
), "utf8")) as { cases: SentenceCase[] }).cases;

/** The case's answers for one editor: with every step known, and with only the final script. */
export function expected(example: SentenceCase, editor: Editor): { known: string[]; unknown: string[] } {
  const pick = (answer: Expected) => Array.isArray(answer) ? answer : answer[editor];
  return { known: pick(example.expect), unknown: pick(example.withoutHistory ?? example.expect) };
}

/** "T1 0-4", or the kind of answer when the sentence does not match. */
export function answers(script: PresenterScript, uses: readonly PresenterReadingUse[]): string[] {
  return script.sentences.map((sentence) => {
    const match = matchPresenterSentence(script, sentence, uses);
    return match.kind === "matches"
      ? match.pieces.map((piece) => `${piece.readingId} ${piece.from}-${piece.to}`).join(" + ") : match.kind;
  });
}

/** Make the case's edits with one suite's own editor, and give the answers with every step known and with none. */
export function answersFor(
  { uses, said, steps }: SentenceCase, rows: () => readonly NarrationBlockV2[], apply: (step: SentenceStep) => void,
): { known: string[]; unknown: string[] } {
  const words = rows().flatMap(presenterWords);
  const readings = uses.map((use): PresenterReadingUse => {
    const [, readingId, from, to] = /^(\S+) (\d+)-(\d+)$/u.exec(use)!;
    const spoken = words.map((word, index): PresenterReadingWord => ({ ...word, said: said?.[readingId!]?.[index] ?? word.text }));
    return { readingId: readingId!, words: spoken, from: Number(from), to: Number(to) };
  });
  let script = presenterScript(rows());
  for (const step of steps) {
    apply(step);
    script = presenterScript(rows(), script);
  }
  return { known: answers(script, readings), unknown: answers(presenterScript(rows()), readings) };
}
