import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import type { PresenterAnalysisV1, PublishedReading, ScriptSentence } from "../src/generated/contracts-v2.js";
import { presenterEdit, type PresenterTakes } from "../src/presenter-edit.js";
import { presenterScript } from "../src/presenter-sentences.js";
import { docOf, id, narration, rowOf, still } from "./support/row-direction-examples-v2.js";

/**
 * TL#2084: for one recording, VERA's suggestion is the take finder's own. The
 * file holds what `presenter_takes.py` suggests and what `presenter_readings.py`
 * reports for the same invented speech; `tests/test_presenter_edit_finder.py`
 * keeps it true.
 */
interface FinderCase {
  sentences: string[];
  camera: "on" | "off";
  takes: { order: number; span: { startFrame: number; endFrame: number }; readings: Omit<PublishedReading, "readingId">[] }[];
  finder: { wholeRow: number | null; pieces: { sentences: number[]; order: number }[] };
}
const { cases } = JSON.parse(readFileSync(new URL(
  "../../../tests/data/presenter_edit/finder.v1.json", import.meta.url,
), "utf8")) as { cases: Record<string, FinderCase> };

function suggestion(example: FinderCase) {
  const row = rowOf(1, example.sentences.join(" "));
  if (example.camera === "off") row.primaryVisualSequence!.slots = [still(7000, "Harbor")];
  const document = docOf(row);
  const sentences = presenterScript(narration(document)).sentences.map((sentence): ScriptSentence => ({
    rowId: row.id, words: sentence.words.map((word) => ({ id: word.wordId, text: word.text })) as ScriptSentence["words"],
  }));
  expect(sentences).toHaveLength(example.sentences.length);
  const recording = {
    recordingId: id(2), file: { name: "a.mov", sha256: `sha256:${"b".repeat(64)}`, byteSize: 1 }, separateSound: null, hasPicture: true,
    pictureSize: { width: 1920, height: 1080 }, frameRate: "30/1", durationMs: 120_000, shotOn: null, shotAt: null,
    sync: { state: "not_needed" as const, offsetMs: null },
  };
  const analysis: PresenterAnalysisV1 = {
    schemaVersion: "presenter-analysis/v1", projectId: id(3), analysisId: id(4), sequence: 1, publishedAt: "2026-12-16T09:00:00.000Z",
    publishedBy: id(5), script: { documentId: id(1), revision: 0, digest: `sha256:${"a".repeat(64)}` }, recordings: [recording], sentences,
    takes: example.takes.map((take, takeIndex) => ({
      takeId: id(100 + takeIndex), rowId: row.id, number: take.order, recordingId: recording.recordingId, order: take.order, span: take.span,
      readings: take.readings.map((reading, index) => ({
        ...reading, readingId: id(1000 + takeIndex * 100 + index),
        words: reading.words.map((word, at) => ({ ...word, scriptWordId: sentences[reading.sentenceIndex]!.words[at]!.id })) as PublishedReading["words"],
      })),
    })),
  };
  const takes: PresenterTakes = { recordings: [{ ...recording, importOrder: 1, latestAnalysisId: analysis.analysisId }], analyses: [analysis] };
  const [found] = presenterEdit(document, takes).suggestions;
  const pieces: FinderCase["finder"]["pieces"] = [];
  for (const use of found?.uses ?? []) {
    const last = pieces.at(-1);
    if (last?.order === use.takeNumber && last.sentences.at(-1) === use.sentence - 1) last.sentences.push(use.sentence);
    else if (last?.order !== use.takeNumber || last.sentences.at(-1) !== use.sentence) pieces.push({ sentences: [use.sentence], order: use.takeNumber });
  }
  return { wholeRow: found?.wholeRow?.takeNumber ?? null, pieces: found?.wholeRow ? [] : pieces };
}

/** The places where they part, each explained by its own test. */
const SKIPPED = "a whole read that skipped a short sentence";
const BROKEN_OFF = "a later whole read that broke off inside a sentence";
const NO_BREATH = "a later whole read without a breath in it, and no clean cut";

describe("for one recording, the suggestion is the take finder's", () => {
  it.each(Object.entries(cases).filter(([name]) => ![SKIPPED, BROKEN_OFF, NO_BREATH].includes(name)))("%s", (_name, example) => {
    expect(suggestion(example)).toEqual(example.finder);
  });

  it("except that a read that skipped a sentence is not a read of the whole row", () => {
    // The finder counts words over the row, so two missing words of 23 pass. The takes panel works by whole
    // sentences: nobody read sentence 3, so it stays empty and in To fix instead of silently going missing.
    const example = cases[SKIPPED]!;
    expect(example.finder).toEqual({ wholeRow: 1, pieces: [] });
    expect(suggestion(example)).toEqual({ wholeRow: null, pieces: [{ sentences: [1, 2], order: 1 }, { sentences: [4], order: 1 }] });
  });

  it("except that a read that broke off inside a sentence is not a read of the whole row either", () => {
    const example = cases[BROKEN_OFF]!;
    expect(example.finder.wholeRow).toBe(2);
    expect(suggestion(example)).toEqual({ wholeRow: 1, pieces: [] });
  });

  it("except that the catalogue can't say a read is unclean at one end when it runs straight on at the other", () => {
    // Take 2 has noise right before it. Its first sentence also runs into the second, and the catalogue gives
    // only one reason, "runs_on_after". Doubting every such read would put most good whole reads in To fix.
    const example = cases[NO_BREATH]!;
    expect(example.takes[1]!.readings[0]!.noCutReason).toBe("runs_on_after");
    expect(example.finder.wholeRow).toBe(1);
    expect(suggestion(example).wholeRow).toBe(2);
  });
});
