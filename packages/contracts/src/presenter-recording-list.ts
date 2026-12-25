import type { NarrationBlockV2, ScriptDocumentV2 } from "./generated/contracts-v2.js";
import {
  stillSays, type PresenterAvailabilityV2, type PresenterRecordingEntryV2, type PresenterRecordingStatusV2,
} from "./presenter-recording-status.js";
import { presenterScript, spokenWords, type PresenterScript } from "./presenter-sentences.js";

/**
 * The Recording list (#1929), ready to show: `presenterRecordingStatusV2`'s
 * entries with their words and when they last changed. Nothing here decides
 * what is recorded.
 */
export interface PresenterRecordingListEntryV2 extends PresenterRecordingEntryV2 {
  /** The entry's spoken words. Stage directions are left out. */
  quote: string;
  /** For a changed sentence, the parts of `quote` that differ from the recording: start, end (not included). */
  changed: [number, number][];
  /** Of the recording behind a changed sentence. Null where there is none. */
  availability: PresenterAvailabilityV2 | null;
  /** For a changed sentence, when it was given these words. Null when History cannot say. */
  changedAt: string | null;
  /** For words that were in no script a recording was matched to: when they were added. */
  addedAt: string | null;
}

export type PresenterEntryWordsV2 = Pick<PresenterRecordingListEntryV2, "quote" | "changed" | "availability">;

/** The punctuation round a changed word did not change with it. Any other sign, such as ¥ or °, may be the change. */
const OUTER_MARKS = /^[\s.,;:!?…"'“”‘’()[\]{}«»—–]+|[\s.,;:!?…"'“”‘’()[\]{}«»—–]+$/gu;

export function presenterEntryWordsV2(document: ScriptDocumentV2, status: PresenterRecordingStatusV2): PresenterEntryWordsV2[] {
  const rows = new Map(document.activeDraft.blocks.flatMap((block) => block.type === "narration" ? [[block.id, block] as const] : []));
  const sentences = new Map(status.sentences.map((sentence) => [sentence.startTokenId, sentence]));
  return status.entries.map((entry) => {
    const row = rows.get(entry.rowId)!;
    const sentence = entry.kind === "changed" ? sentences.get(entry.startTokenId) : undefined;
    const differs = new Set(sentence?.changedTokenIds);
    const from = row.tokens.findIndex(({ id }) => id === entry.startTokenId);
    const to = row.tokens.findIndex(({ id }) => id === entry.endTokenId);
    let quote = "";
    const changed: [number, number][] = [];
    let end = -1;
    let open: [number, number] | null = null;
    for (const token of row.tokens.slice(from, to + 1)) {
      if (token.spoken === false) continue;
      if (quote !== "" && end !== token.startOffset) quote += " ";
      const start = quote.length;
      quote += token.value;
      end = token.endOffset;
      if (!differs.has(token.id)) open = null;
      else if (open) open[1] = quote.length;
      else changed.push(open = [start, quote.length]);
    }
    return {
      quote, availability: sentence?.availability ?? null,
      changed: changed.flatMap(([start, end]): [number, number][] => {
        const text = quote.slice(start, end);
        const inner = text.replace(OUTER_MARKS, "");
        const lead = text.indexOf(inner);
        return inner === "" ? [[start, end]] : [[start + lead, start + lead + inner.length]];
      }),
    };
  });
}

export interface PresenterEntryQuestionV2 {
  entry: PresenterRecordingEntryV2;
  /** The saved version its recording, or the last shoot, was matched to. The answer lies after it. */
  after: number;
  /** Did this saved version already have it as it is now? */
  asNow: (rows: readonly NarrationBlockV2[]) => boolean;
}

/**
 * What History has to be asked to date the entries, if anything. `recorded` is
 * the saved script of each analysis. A changed sentence is dated by the save
 * that gave it its words, and a passage that was in none of those scripts by
 * the save that added it.
 */
export function presenterEntryQuestionsV2(
  document: ScriptDocumentV2, status: PresenterRecordingStatusV2, recorded: ReadonlyMap<string, { revision: number; document: ScriptDocumentV2 }>,
): PresenterEntryQuestionV2[] {
  if (recorded.size === 0 || status.entries.length === 0) return [];
  // The status reads only these rows, so a damaged one elsewhere has not been checked.
  const unreadable = new Set(status.unreadableRowIds);
  const here = presenterScript(narration(document).filter((row) => row.state === "active" && !unreadable.has(row.id)));
  const sentences = new Map(status.sentences.map((sentence) => [sentence.startTokenId, sentence]));
  const known = new Set([...recorded.values()].flatMap(({ document: script }) => narration(script).flatMap((row) => row.tokens.map(({ id }) => id))));
  const latest = Math.max(...[...recorded.values()].map(({ revision }) => revision));
  const scripts = new Map<string, PresenterScript | null>();
  const versions = new Map<NarrationBlockV2, number>();
  /** Only the rows that hold these words are read, and each version of them once. */
  const scriptOf = (rows: readonly NarrationBlockV2[]): PresenterScript | null => {
    const key = rows.map((row) => {
      if (!versions.has(row)) versions.set(row, versions.size);
      return versions.get(row);
    }).join(" ");
    if (!scripts.has(key)) {
      let script: PresenterScript | null = null;
      try { script = presenterScript(rows); } catch { /* A row with a damaged stage direction cannot be compared. */ }
      scripts.set(key, script);
    }
    return scripts.get(key)!;
  };
  return status.entries.flatMap((entry): PresenterEntryQuestionV2[] => {
    const first = here.wordPlaces.get(entry.startTokenId)?.sentence;
    if (!first) return [];
    if (entry.kind === "changed") {
      const { readings, text } = sentences.get(entry.startTokenId)!;
      const revisions = readings.flatMap(({ analysisId }) => recorded.get(analysisId)?.revision ?? []);
      if (revisions.length === 0) return [];
      const ids = new Set(first.words.map(({ wordId }) => wordId));
      return [{ entry, after: Math.max(...revisions), asNow: (rows) => {
        const script = scriptOf(rows.filter((row) => row.tokens.some(({ id }) => ids.has(id))));
        return script !== null && stillSays(script, first, here, [text]) === true;
      } }];
    }
    if (entry.kind !== "never_recorded") return [];
    const row = narration(document).find(({ id }) => id === entry.rowId)!;
    const ids = new Set(row.tokens.slice(row.tokens.findIndex(({ id }) => id === entry.startTokenId),
      row.tokens.findIndex(({ id }) => id === entry.endTokenId) + 1)
      .filter((token) => token.spoken !== false && spokenWords(token.value).length > 0).map(({ id }) => id));
    if ([...ids].some((id) => known.has(id))) return [];
    return [{ entry, after: latest, asNow: (rows) => rows.some((then) => then.tokens.some(({ id }) => ids.has(id))) }];
  });
}

const narration = (document: ScriptDocumentV2): NarrationBlockV2[] =>
  document.activeDraft.blocks.flatMap((block) => block.type === "narration" ? [block] : []);
