import { spokenTokensV2 } from "./authoring-v2-stage-directions.js";
import type { ScriptDocumentV2 } from "./generated/contracts-v2.js";
import { buildPickupScriptV2 } from "./pickup-script.js";
import type { PresenterRecordingEntryV2, PresenterRecordingStatusV2 } from "./presenter-recording-status.js";
import { presenterWords, sameSpokenWords, type PresenterWord } from "./presenter-sentences.js";

type Range = { rowId: string; startTokenId: string; endTokenId: string };

export interface SavedPrompterSourceV2 {
  document: ScriptDocumentV2;
  /** The authoritative Recording result for this same saved document. */
  recording: PresenterRecordingStatusV2;
}

export interface LastPrompterExportV2 extends SavedPrompterSourceV2 {
  /** Exact inclusive spoken ranges from the successful Create, including any “Read this too”
   * additions. Exclude directions, grey BEFORE/AFTER and omitted passages. */
  lines: readonly Range[];
}

export interface PrompterStalenessV2 {
  count: number;
  /** Current Pickups only passage IDs whose spoken words weren't all in the export. */
  passageIdsNotInLastExport: string[];
}

function indexWords({ document, recording }: SavedPrompterSourceV2) {
  const unreadable = new Set(recording.unreadableRowIds);
  const rows = new Map<string, PresenterWord[]>();
  const positions = new Map<string, number>();
  for (const row of document.activeDraft.blocks) {
    if (row.type !== "narration" || row.state !== "active") continue;
    const words = unreadable.has(row.id)
      ? spokenTokensV2(row).map(({ id, value }) => ({ wordId: id, text: value }))
      : presenterWords(row);
    rows.set(row.id, words);
    words.forEach(({ wordId }, index) => positions.set(wordId, index));
  }
  return {
    rows, positions,
    range({ rowId, startTokenId, endTokenId }: Range) {
      const words = rows.get(rowId);
      const first = positions.get(startTokenId);
      const last = positions.get(endTokenId);
      return words && first !== undefined && last !== undefined && first <= last
        && words[first]?.wordId === startTokenId && words[last]?.wordId === endTokenId
        ? words.slice(first, last + 1) : [];
    },
  };
}

const wording = (words: readonly PresenterWord[]) =>
  words.map(({ text, joinsNext }) => text + (joinsNext ? "" : " ")).join("");

/**
 * Compare snapshots only. The export is evidence of the words handed to the
 * presenter. Current Recording decides which extant words still need a take.
 */
export function compareLastPrompterExportV2(
  last: LastPrompterExportV2 | null,
  current: SavedPrompterSourceV2,
): PrompterStalenessV2 {
  if (!last) return { count: 0, passageIdsNotInLastExport: [] };

  const before = indexWords(last);
  const now = indexWords(current);
  const exported = new Map<string, PresenterWord[]>();
  const owners = new Map<string, string>();
  const wholeRows = new Map<string, string>();
  for (const range of last.lines) {
    const words = before.range(range);
    if (words.length === 0) continue;
    exported.set(range.startTokenId, words);
    if (words.length === before.rows.get(range.rowId)?.length) wholeRows.set(range.rowId, range.startTokenId);
    words.forEach(({ wordId }) => owners.set(wordId, range.startTokenId));
  }

  // Follow surviving words through row moves and sentence splits/joins. An
  // unexported old word is also an anchor: it keeps context separate if it
  // now shares a sentence with words that were read.
  const descendants = new Map<string, PresenterWord[]>();
  const assignWords = (words: PresenterWord[]) => {
    let anchor = words.find(({ wordId }) => before.positions.has(wordId))?.wordId;
    for (const word of words) {
      if (before.positions.has(word.wordId)) anchor = word.wordId;
      const owner = anchor === undefined ? undefined : owners.get(anchor);
      if (owner === undefined) continue;
      const line = descendants.get(owner);
      if (line) line.push(word);
      else descendants.set(owner, [word]);
    }
  };
  const sentenceRows = new Set<string>();
  const recorded = new Set<string>();
  for (const sentence of current.recording.sentences) {
    sentenceRows.add(sentence.rowId);
    const words = now.range(sentence);
    if (sentence.state === "recorded") words.forEach(({ wordId }) => recorded.add(wordId));
    assignWords(words);
  }
  // The full prompter can safely export words in a row with damaged directions
  // even when Recording has no sentence boundaries for it.
  for (const [rowId, words] of now.rows) if (!sentenceRows.has(rowId)) assignWords(words);

  // A whole exported row can retain its identity even if every word was
  // replaced. Never use wording to claim an unrelated row or partial range.
  for (const [rowId, owner] of wholeRows) {
    const words = now.rows.get(rowId);
    if (words && !descendants.has(owner) && !words.some(({ wordId }) => before.positions.has(wordId))) {
      descendants.set(owner, words);
    }
  }

  const passages = buildPickupScriptV2(current.document, current.recording).passages;
  const passageByWord = new Map<string, string>();
  for (const passage of passages) {
    for (const line of passage.lines) {
      now.range({ ...line, startTokenId: line.id }).forEach(({ wordId }) => passageByWord.set(wordId, passage.id));
    }
  }

  const covered = new Set<string>();
  const alreadyCounted = new Set<string>();
  const restored = new Map<string, string>();
  let count = 0;
  for (const [id, oldWords] of exported) {
    const words = descendants.get(id) ?? [];
    if (words.length > 0 && sameSpokenWords(wording(oldWords), wording(words))) {
      words.forEach(({ wordId }, index) => {
        covered.add(wordId);
        const oldId = oldWords[index]?.wordId;
        if (oldWords.length === words.length && oldId && !before.positions.has(wordId) && !now.positions.has(oldId)) {
          restored.set(wordId, oldId);
        }
      });
      continue;
    }
    const affected = words.flatMap(({ wordId }) => passageByWord.get(wordId) ?? []);
    // A deleted line still counts. A surviving line clears once Recording
    // says it no longer needs reading, even if its words differ from Create.
    if (words.length === 0 || affected.length > 0 || words.some(({ wordId }) => !recorded.has(wordId))) count += 1;
    affected.forEach((id) => alreadyCounted.add(id));
  }

  const needKeys = ({ kind, pickups }: PresenterRecordingEntryV2, wordId: string) =>
    kind === "pickup" && pickups.length > 0
      ? pickups.map(({ id }) => `${kind}:${wordId}:${id}`)
      : [`${kind}:${wordId}`];
  const oldNeeds = new Set(last.recording.entries.flatMap((entry) =>
    before.range(entry).flatMap(({ wordId }) => needKeys(entry, wordId))));
  for (const entry of current.recording.entries) {
    for (const { wordId } of now.range(entry)) {
      const id = passageByWord.get(wordId);
      if (id === undefined || alreadyCounted.has(id)) continue;
      if (needKeys(entry, restored.get(wordId) ?? wordId).some((key) => !oldNeeds.has(key))) {
        alreadyCounted.add(id);
        count += 1;
      }
    }
  }
  const passageIdsNotInLastExport: string[] = [];
  for (const { id, lines } of passages) {
    if (lines.some((line) => now.range({ ...line, startTokenId: line.id }).some(({ wordId }) => !covered.has(wordId)))) {
      passageIdsNotInLastExport.push(id);
    }
  }
  return { count, passageIdsNotInLastExport };
}
