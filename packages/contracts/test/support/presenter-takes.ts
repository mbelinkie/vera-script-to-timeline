import type {
  CatalogueRecording, NarrationBlockV2, PresenterAnalysisV1, PublishedReading, PublishedTake, ReadingDifference,
  ScriptDocumentV2, ScriptSentence, TimedWord, UntimedWord,
} from "../../src/generated/contracts-v2.js";
import type { PresenterTakes } from "../../src/presenter-edit.js";
import { presenterScript, spokenWords } from "../../src/presenter-sentences.js";
import { id, narration } from "./row-direction-examples-v2.js";

/** Invented recordings and takes at 25 frames a second: each word lasts 200 ms, with 100 ms between words. */
const FRAME_MS = 40;
const WORD_MS = 200;
const STEP_MS = 300;

export interface MadeRecording {
  shotOn?: string | null;
  shotAt?: string | null;
  soundOnly?: boolean;
  unsureSync?: boolean;
}

export interface MadeReading {
  /** Words said differently, by position; "" is a word left out. */
  said?: Record<number, string>;
  noCut?: PublishedReading["noCutReason"];
  /** Positions after which there is a quiet gap. */
  quietAfter?: number[];
  /** Positions timed only roughly, or not at all. */
  estimated?: number[];
  untimed?: number[];
  /** Script words, by position and both included, said as a different number of words, so none is tied to one heard. */
  reworded?: { from: number; to: number; said: string[] };
}

export interface MadeTake {
  row?: number;
  recording?: number;
  /** One letter per sentence of the row: R reads it, E doesn't. As the r5G design writes its sample takes. */
  reads: string;
  number?: number;
  /** By sentence, from 1. */
  readings?: Record<number, MadeReading>;
  /** Unscripted words said before this sentence, from 1. */
  strayBefore?: Record<number, number>;
  /** Carries straight on from the take before it, with nothing said between. */
  carriesOn?: boolean;
  /** Milliseconds of silence before it, when it carries on. */
  pauseMs?: number;
}

/** What the catalogue would hold after these takes were found in this script. Takes are in the order they were made. */
export function madeTakes(document: ScriptDocumentV2, takes: MadeTake[], recordings: MadeRecording[] = [{}]): PresenterTakes {
  const rows = narration(document).filter((row) => row.state === "active");
  const script = presenterScript(rows).sentences;
  const tokens = new Map(rows.flatMap((row) => row.tokens).map((token) => [token.id, token.value]));
  const sentences = script.map((sentence): ScriptSentence => ({
    rowId: sentence.rowId,
    words: sentence.words.map((word) => ({ id: word.wordId, text: tokens.get(word.wordId)! })) as ScriptSentence["words"],
  }));
  const numbers = new Map<number, number>();
  const clocks = recordings.map(() => ({ heard: 0, ms: 1000, order: 0 }));
  let readingNumber = 0;

  const published = takes.map((made, takeIndex): PublishedTake => {
    const row = made.row ?? 0;
    const number = made.number ?? (numbers.get(row) ?? 0) + 1;
    numbers.set(row, number);
    const clock = clocks[made.recording ?? 0]!;
    if (!made.carriesOn) { clock.heard += 5; clock.ms += 5000; }
    clock.ms += made.pauseMs ?? 0;
    clock.order += 1;
    const from = clock.ms;
    const readings: PublishedReading[] = [];
    let within = 0;
    sentences.forEach((sentence, sentenceIndex) => {
      if (sentence.rowId !== rows[row]!.id) return;
      within += 1;
      if (made.reads[within - 1] !== "R") return;
      const stray = made.strayBefore?.[within] ?? 0;
      clock.heard += stray;
      clock.ms += stray * STEP_MS;
      readingNumber += 1;
      readings.push(madeReading(sentence, sentenceIndex, clock, readingNumber, made.readings?.[within] ?? {}));
    });
    return {
      takeId: id(500_000 + takeIndex), rowId: rows[row]!.id, number, recordingId: recordingId(made.recording ?? 0),
      order: clock.order, span: { startFrame: from / FRAME_MS - 2, endFrame: clock.ms / FRAME_MS + 2 }, readings,
    };
  });

  const facts = recordings.map((made, index): CatalogueRecording => ({
    recordingId: recordingId(index), importOrder: index + 1, latestAnalysisId: id(400_000),
    file: { name: `A00${index + 1}.mov`, sha256: `sha256:${String(index + 1).padStart(64, "0")}`, byteSize: 1 },
    separateSound: made.unsureSync ? { name: "Z1.wav", sha256: `sha256:${"f".repeat(64)}`, byteSize: 1 } : null,
    hasPicture: !made.soundOnly, pictureSize: made.soundOnly ? null : { width: 3840, height: 2160 },
    frameRate: "25/1", durationMs: 10_000_000, shotOn: made.shotOn === undefined ? "2026-11-14" : made.shotOn, shotAt: made.shotAt ?? null,
    sync: made.unsureSync ? { state: "unsure", offsetMs: null } : { state: "not_needed", offsetMs: null },
  }));
  const analysis: PresenterAnalysisV1 = {
    schemaVersion: "presenter-analysis/v1", projectId: document.projectId, analysisId: id(400_000), sequence: 1,
    publishedAt: "2026-12-16T09:00:00.000Z", publishedBy: id(9),
    script: { documentId: document.id, revision: 0, digest: `sha256:${"a".repeat(64)}` },
    recordings: facts.map((recording) => {
      const copy: Partial<CatalogueRecording> = { ...recording };
      delete copy.importOrder;
      delete copy.latestAnalysisId;
      return copy;
    }) as PresenterAnalysisV1["recordings"],
    sentences, takes: published,
  };
  return { recordings: facts, analyses: [analysis] };
}

const recordingId = (index: number) => id(450_000 + index);

function madeReading(
  sentence: ScriptSentence, sentenceIndex: number, clock: { heard: number; ms: number }, number: number, made: MadeReading,
): PublishedReading {
  const firstHeard = clock.heard;
  const start = clock.ms;
  const said: string[] = [];
  const differences: ReadingDifference[] = [];
  const quietGaps: PublishedReading["quietGaps"] = [];
  const { reworded } = made;
  const words = sentence.words.map((word, index): TimedWord | UntimedWord => {
    if (reworded && index >= reworded.from && index <= reworded.to) {
      if (index === reworded.from) {
        differences.push({ kind: "changed", scriptFrom: index, scriptTo: reworded.to + 1, saidFrom: said.length, saidTo: said.length + reworded.said.length });
        said.push(...reworded.said);
        clock.heard += reworded.said.length;
        clock.ms += reworded.said.length * STEP_MS;
      }
      return { scriptWordId: word.id, camera: "on", heard: null, timing: "missing", startMs: null, endMs: null };
    }
    const spoken = made.said?.[index] ?? (spokenWords(word.text).join("") || "");
    if (spoken === "") {
      differences.push({ kind: "omitted", scriptFrom: index, scriptTo: index + 1, saidFrom: said.length, saidTo: said.length });
      return { scriptWordId: word.id, camera: "on", heard: null, timing: "missing", startMs: null, endMs: null };
    }
    if (made.said?.[index] !== undefined) {
      differences.push({ kind: "changed", scriptFrom: index, scriptTo: index + 1, saidFrom: said.length, saidTo: said.length + 1 });
    }
    said.push(spoken);
    const heard = { first: clock.heard, last: clock.heard };
    const startMs = clock.ms;
    const endMs = startMs + WORD_MS;
    clock.heard += 1;
    clock.ms += STEP_MS;
    if (made.quietAfter?.includes(index)) {
      quietGaps.push({ startMs: endMs, endMs: endMs + 500 });
      clock.ms += 400;
    }
    const base = { scriptWordId: word.id, camera: "on" as const, heard };
    if (made.untimed?.includes(index)) return { ...base, timing: "missing", startMs: null, endMs: null };
    return { ...base, timing: made.estimated?.includes(index) ? "estimated" : "measured", startMs, endMs };
  });
  const changed = (index: number) => made.said?.[index] !== undefined || words[index]!.heard === null;
  const noCutReason = made.noCut ?? null;
  return {
    readingId: id(600_000 + number), sentenceIndex,
    cut: noCutReason ? null : { startFrame: Math.floor(start / FRAME_MS) - 1, endFrame: Math.ceil((clock.ms - STEP_MS + WORD_MS) / FRAME_MS) + 1 },
    noCutReason, said: { firstHeard, words: said as [string, ...string[]] }, words: words as PublishedReading["words"], differences,
    reachesStart: !changed(0), reachesEnd: !changed(words.length - 1), quietGaps,
  };
}

/** The reading of a sentence, from 1, by a take of a row. */
export function readingOf(takes: PresenterTakes, row: NarrationBlockV2, takeNumber: number, sentence: number): PublishedReading {
  const analysis = takes.analyses[0]!;
  const take = analysis.takes.find((item) => item.rowId === row.id && item.number === takeNumber)!;
  const first = analysis.sentences.findIndex((item) => item.rowId === row.id);
  const reading = take.readings.find((item) => item.sentenceIndex === first + sentence - 1);
  if (!reading) throw new Error(`Take ${takeNumber} does not read sentence ${sentence}.`);
  return reading;
}
