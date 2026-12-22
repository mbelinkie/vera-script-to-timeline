import { spokenNarrationViewV2 } from "./authoring-v2-stage-directions.js";
import type { NarrationBlockV2 } from "./generated/contracts-v2.js";
import { isSentenceEnd, type SentenceText } from "./prompter-export.js";

/**
 * One shared answer to "which sentence is this?" and "are these the same
 * spoken words?" for presenter takes (#90) and recording status (#1928).
 *
 * Everything here is pure. A sentence is linked to a recorded reading only by
 * word IDs that survive in the script; text is compared to decide whether a
 * linked sentence still says the same thing, never to look for a link. The one
 * exception is `reattachRemovedSentences`, which needs a unique identical pair.
 */

// ---- wording ---------------------------------------------------------------

/** A word as written, with any punctuation attached to it. */
export interface WrittenWord {
  text: string;
  /** No space before the next word, such as "3." then "5" from a finer tokenizer. */
  joinsNext?: boolean;
}

const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
const LETTER = /[\p{L}\p{M}]/u;
const DIGIT = /\p{Nd}/u;
const MARK = /\p{M}/u;
const SYMBOL = /[\p{S}%‰&@#/]/u;
const CAMERA_MARKER = /\((?:on|off|oc|vo)\)/gu;

const plain = (text: string): string =>
  text.normalize("NFC").toLowerCase().replace(/\u2019/gu, "'").replace(/[\u2010\u2011]/gu, "-");

/**
 * What each written word says, ignoring capitals, spacing and ordinary
 * punctuation. A word can say nothing (a dash) or several things
 * ("well-known"). Words are read in context, because a dash between two
 * numbers matters and one between two phrases does not.
 *
 * This is `passage_signature` in `presenter_approvals.py` with one change: a
 * hyphen between letters equals a space.
 */
function spokenPartsByWord(words: readonly WrittenWord[]): string[][] {
  const parts: string[][] = words.map(() => []);
  let joined = "";
  const owners: number[] = [];
  words.forEach((word, index) => {
    joined += plain(word.text) + (word.joinsNext ? "" : " ");
    while (owners.length < joined.length) owners.push(index);
  });
  joined = joined.replace(CAMERA_MARKER, (marker) => " ".repeat(marker.length));

  let buffer = "";
  let owner = 0;
  const flush = () => {
    if (buffer) parts[owner]!.push(buffer);
    buffer = "";
  };
  let previous = "";
  let offset = 0;
  for (const character of joined) {
    const at = offset;
    offset += character.length;
    const next = String.fromCodePoint(joined.codePointAt(offset) ?? 32);
    const betweenLetters = LETTER.test(previous) && LETTER.test(next);
    const insideWord = LETTER_OR_NUMBER.test(previous) && LETTER_OR_NUMBER.test(next);
    if (
      LETTER_OR_NUMBER.test(character) || MARK.test(character) ||
      (/[.,:/]/u.test(character) && DIGIT.test(previous) && DIGIT.test(next)) ||
      (character === "'" && insideWord) ||
      (character === "-" && insideWord && !betweenLetters) ||
      (/[.+\-\u2212\u2013\u2014]/u.test(character) && DIGIT.test(next)) ||
      (/[%‰]/u.test(character) && DIGIT.test(previous))
    ) {
      if (!buffer) owner = owners[at]!;
      buffer += character;
    } else {
      flush();
      if (/[-\u2212\u2013\u2014]/u.test(character)) {
        // A separated sign or range changes the quantity; a sentence dash does not.
        if (character === "\u2212" || (DIGIT.test(previous) && character !== "\u2014") ||
            /^\s*\.?\p{Nd}/u.test(joined.slice(offset))) parts[owners[at]!]!.push(character);
      } else if (SYMBOL.test(character)) parts[owners[at]!]!.push(character);
    }
    previous = character;
  }
  flush();
  return parts;
}

/** Symbols alone, such as an emoji after a full stop, are not something to say. */
const spokenOrNothing = (parts: string[]): string[] =>
  parts.some((part) => LETTER_OR_NUMBER.test(part)) ? parts : [];

/** The words a piece of narration says. Remove stage directions first. */
export function spokenWords(text: string): string[] {
  return spokenOrNothing(spokenPartsByWord([{ text }]).flat());
}

const sameParts = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((part, index) => part === right[index]);

export function sameSpokenWords(left: string, right: string): boolean {
  return sameParts(spokenWords(left), spokenWords(right));
}

// ---- sentences -------------------------------------------------------------

export interface PresenterWord extends WrittenWord {
  wordId: string;
}

export interface PresenterSentence {
  rowId: string;
  /** Position among the row's spoken words; stage directions are not counted. */
  startWord: number;
  endWordExclusive: number;
  words: PresenterWord[];
  /** What the sentence says. Empty when it is only punctuation. */
  spoken: string[];
}

export interface PresenterScript {
  sentences: PresenterSentence[];
  /** Where each spoken word is now. */
  wordPlaces: ReadonlyMap<string, { sentence: PresenterSentence; position: number }>;
}

/** Spoken words of a row, each keeping the punctuation written against it. */
export function presenterWords(row: NarrationBlockV2): PresenterWord[] {
  return writtenWords(spokenNarrationViewV2(row));
}

function writtenWords(view: ReturnType<typeof spokenNarrationViewV2>): PresenterWord[] {
  const words: PresenterWord[] = [];
  let leading = view.text.slice(0, view.tokens[0]?.startOffset ?? 0).trimStart();
  view.tokens.forEach((token, index) => {
    const next = view.tokens[index + 1];
    const gap = view.text.slice(token.endOffset, next?.startOffset);
    const split = next === undefined ? null : /^(.*)\s(\S*)$/su.exec(gap);
    words.push({
      wordId: token.id,
      text: leading + token.value + (split?.[1] ?? gap).trimEnd(),
      ...(next !== undefined && split === null ? { joinsNext: true } : {}),
    });
    leading = split?.[2] ?? "";
  });
  return words;
}

/**
 * Every sentence of the given rows, in order, using the prompter's own rule.
 * Pass every active row of the script: a word missing from these rows counts
 * as deleted. A proposed edit is checked by passing the row as it would become.
 */
export function presenterScript(rows: readonly NarrationBlockV2[]): PresenterScript {
  const sentences: PresenterSentence[] = [];
  const wordPlaces = new Map<string, { sentence: PresenterSentence; position: number }>();
  for (const row of rows) {
    const view = spokenNarrationViewV2(row);
    const words = writtenWords(view);
    const parts = spokenPartsByWord(words);
    let start = 0;
    for (let index = 0; index < words.length; index += 1) {
      if (index + 1 < words.length && !isSentenceEnd(view, index)) continue;
      const sentence: PresenterSentence = {
        rowId: row.id, startWord: start, endWordExclusive: index + 1,
        words: words.slice(start, index + 1), spoken: spokenOrNothing(parts.slice(start, index + 1).flat()),
      };
      sentences.push(sentence);
      sentence.words.forEach((word, position) => wordPlaces.set(word.wordId, { sentence, position }));
      start = index + 1;
    }
  }
  return { sentences, wordPlaces };
}

// ---- matching a sentence to recorded readings ------------------------------

/** One script word as it stood when the reading was matched to it. */
export interface PresenterReadingWord extends PresenterWord {
  /**
   * What the presenter said for this word, including anything extra said
   * before the next one. Empty means the word was skipped; absent means unknown.
   */
  said?: string;
}

/** The words `from` to `to` (both included) of one reading. */
export interface PresenterReadingUse {
  readingId: string;
  words: readonly PresenterReadingWord[];
  from: number;
  to: number;
}

export interface PresenterReadingPiece {
  readingId: string;
  from: number;
  to: number;
}

export type PresenterSentenceMatch =
  /** Every word is covered. The pieces are in the order they are spoken. */
  | { kind: "matches"; pieces: PresenterReadingPiece[] }
  /** Linked by at least one surviving word, but the words now differ or are not all covered. */
  | { kind: "changed" }
  /** No word of these readings survives in the sentence. */
  | { kind: "not_linked" }
  /** The sentence is only punctuation, so there is nothing to record. */
  | { kind: "wordless" };

interface PreparedUse {
  use: PresenterReadingUse;
  /** Position in the sentence of the first surviving word, to order the uses. */
  position: number;
  heard: Heard;
  ranges: { from: number; to: number }[];
}

/** Every place in `spoken` reached from `start` by saying the reading's words `from` to `to`. */
type Heard = (spoken: readonly string[], start: number, from: number, to: number) => Set<number>;

function heardWords(words: readonly PresenterReadingWord[], script: string[][]): Heard {
  const said = spokenPartsByWord(words.map((word) => word.said === undefined ? word : { text: word.said }));
  return (spoken, start, from, to) => {
    let positions = new Set([start]);
    for (let index = from; index <= to && positions.size > 0; index += 1) {
      const options = [script[index]!, said[index]!];
      // A closing dash counts only before a number, and a row break or a change
      // of take can put that number on the other side. Accept it either way.
      if (index === to) {
        const word = { text: words[index]!.text };
        options.push(spokenPartsByWord([word])[0]!, spokenPartsByWord([word, { text: "1" }])[0]!);
      }
      const following = new Set<number>();
      for (const position of positions) {
        for (const option of options) {
          if (option.every((part, offset) => part === spoken[position + offset])) following.add(position + option.length);
        }
      }
      positions = following;
    }
    return positions;
  };
}

/** Which of the reading's words ended a sentence when it was recorded. */
function readingSentenceEnds(words: readonly PresenterReadingWord[]): boolean[] {
  let text = "";
  const tokens: SentenceText["tokens"][number][] = [];
  for (const word of words) {
    tokens.push({ value: word.text, startOffset: text.length, endOffset: text.length + word.text.length });
    text += word.text + (word.joinsNext ? "" : " ");
  }
  return words.map((_word, index) => index + 1 === words.length || isSentenceEnd({ text, tokens }, index));
}

function prepareUse(
  script: PresenterScript, sentence: PresenterSentence, use: PresenterReadingUse,
): PreparedUse | null {
  if (!Number.isInteger(use.from) || !Number.isInteger(use.to) ||
      use.from < 0 || use.to < use.from || use.to >= use.words.length) {
    throw new RangeError(`Reading ${use.readingId} has no words ${use.from} to ${use.to}.`);
  }
  let first = -1;
  let last = -1;
  let position = sentence.words.length;
  for (let index = use.from; index <= use.to; index += 1) {
    const place = script.wordPlaces.get(use.words[index]!.wordId);
    if (place?.sentence !== sentence) continue;
    if (first < 0) first = index;
    last = index;
    position = Math.min(position, place.position);
  }
  if (first < 0) return null;

  const scriptParts = spokenPartsByWord(use.words);
  const heard = heardWords(use.words, scriptParts);
  const ends = readingSentenceEnds(use.words);
  const readingIds = new Set(use.words.map((word) => word.wordId));

  /**
   * Reading words next to the surviving ones may have lost their IDs. Each
   * possible edge claims some of them for this sentence. The words it leaves
   * behind must be explained: they say nothing, they were a different sentence
   * in the recording, or new words replaced them in the sentence next door.
   * Otherwise a word was deleted here and the sentence has changed. This stays
   * cautious when nothing beyond the lost words survives: whatever sentence now
   * follows may be unrelated, so it cannot explain them.
   *
   * One recorded word is never claimed twice. If the sentence next door can only
   * be read by claiming the same words, neither gets them.
   */
  const edges = (edge: number, step: 1 | -1): number[] => {
    const limit = step === 1 ? use.to : use.from;
    let outer = edge;
    while (outer !== limit && !script.wordPlaces.has(use.words[outer + step]!.wordId)) outer += step;
    /** Did a recorded sentence end between this word and the next one outwards? */
    const endsAfter = (index: number) => ends[step === 1 ? index : index - 1] ?? true;
    let recordedEnd = false;
    for (let index = edge; index !== outer + step; index += step) recordedEnd ||= endsAfter(index);
    const neighbour = outer === limit ? undefined : script.wordPlaces.get(use.words[outer + step]!.wordId);
    const beside = neighbour?.sentence.words.slice(0, neighbour.position) ?? [];
    const after = neighbour?.sentence.words.slice(neighbour.position + 1) ?? [];
    const replacements = step === 1 ? beside : after;
    const replaced = replacements.every((word) => !readingIds.has(word.wordId))
      ? spokenPartsByWord(replacements).flat() : [];
    const replacedNextDoor = !recordedEnd && replaced.length > 0;
    /** The nearest lost word the sentence next door would need, if its new words are lost ones typed back. */
    const claims: number[] = [];
    if (replaced.length > 0) {
      for (let index = outer; index !== edge; index -= step) {
        if (heard(replaced, 0, Math.min(index, outer), Math.max(index, outer)).has(replaced.length)) claims.push(index);
      }
    }
    const free = (index: number) => claims.length === 0 || claims.some((claim) => (claim - index) * step > 0);

    const accepted: number[] = [];
    for (let index = edge; ; index += step) {
      let silent = true;
      for (let left = index; left !== outer; left += step) silent &&= scriptParts[left + step]!.length === 0;
      if (endsAfter(index) || ((silent || replacedNextDoor) && free(index))) accepted.push(index);
      if (index === outer) return accepted;
    }
  };
  const starts = edges(first, -1);
  const finishes = edges(last, 1);
  return {
    use, position, heard,
    ranges: starts.flatMap((from) => finishes.map((to) => ({ from, to }))),
  };
}

/**
 * Do these readings still say what the sentence says?
 *
 * Give one use to test a single reading, or every chosen use to test a sentence
 * fed by several takes. Each word may equal the script it was matched to or
 * what was actually said, so joining an adapted sentence to an untouched one
 * keeps both. Availability of the recording is the caller's concern.
 */
export function matchPresenterSentence(
  script: PresenterScript, sentence: PresenterSentence, uses: readonly PresenterReadingUse[],
): PresenterSentenceMatch {
  if (sentence.spoken.length === 0) return { kind: "wordless" };
  const linked = uses.map((use) => prepareUse(script, sentence, use))
    .filter((use) => use !== null).sort((left, right) => left.position - right.position);
  if (linked.length === 0) return { kind: "not_linked" };

  // How far into the sentence the pieces so far can reach, and how they got there.
  let reached = new Map<number, PresenterReadingPiece[]>([[0, []]]);
  for (const { use, heard, ranges } of linked) {
    const next = new Map<number, PresenterReadingPiece[]>();
    for (const [start, pieces] of reached) {
      for (const { from, to } of ranges) {
        for (const position of heard(sentence.spoken, start, from, to)) {
          if (!next.has(position)) next.set(position, [...pieces, { readingId: use.readingId, from, to }]);
        }
      }
    }
    reached = next;
  }
  const pieces = reached.get(sentence.spoken.length);
  return pieces === undefined ? { kind: "changed" } : { kind: "matches", pieces };
}

// ---- sentences that lost every word ID -------------------------------------

/**
 * Pair a removed sentence with one retyped after all its word IDs were lost.
 * Only a unique pair counts: exactly one removed sentence and exactly one
 * unmatched sentence with the same spoken words. Pass every removed sentence
 * and every sentence of the script that no reading is linked to.
 */
export function reattachRemovedSentences<Removed extends { text: string }>(
  removed: readonly Removed[], unmatched: readonly PresenterSentence[],
): { removed: Removed; sentence: PresenterSentence }[] {
  const groups = new Map<string, { removed: Removed[]; sentences: PresenterSentence[] }>();
  const group = (spoken: readonly string[]) => {
    const key = JSON.stringify(spoken);
    const found = groups.get(key) ?? { removed: [], sentences: [] };
    groups.set(key, found);
    return found;
  };
  for (const item of removed) {
    const spoken = spokenWords(item.text);
    if (spoken.length > 0) group(spoken).removed.push(item);
  }
  for (const sentence of unmatched) {
    if (sentence.spoken.length > 0) group(sentence.spoken).sentences.push(sentence);
  }
  return [...groups.values()].flatMap((found) =>
    found.removed.length === 1 && found.sentences.length === 1
      ? [{ removed: found.removed[0]!, sentence: found.sentences[0]! }] : []);
}
