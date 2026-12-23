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
const DIGIT = /\p{Nd}/u;
const MARK = /\p{M}/u;
const SYMBOL = /[\p{S}%‰&@#/]/u;
const CAMERA_MARKER = /\((?:on|off|oc|vo)\)/gu;

const plain = (text: string): string =>
  text.normalize("NFC").toLowerCase().replace(/\u2019/gu, "'").replace(/[\u2010\u2011]/gu, "-");

/** Does a dash say something: a sign, or a range between numbers? `before` is the last character that is not a space. */
function dashIsSaid(dash: string, before: string, rest: string): boolean {
  if (dash === "\u2212" || /^\s*\.?\p{Nd}/u.test(rest)) return true;
  if (dash === "\u2014") return false;
  return (dash === "-" && /^\s*\p{Sc}\s*\.?\p{Nd}/u.test(rest)) ||
    (DIGIT.test(before) && !/^[^\p{L}\p{N}]*\p{L}/u.test(rest));
}

/**
 * What each written word says, ignoring capitals, spacing and ordinary
 * punctuation. A word can say nothing (a dash) or several things
 * ("well-known"). Words are read in context, because a dash between two
 * numbers matters and one between two phrases does not.
 *
 * This starts from `passage_signature` in `presenter_approvals.py`, with a
 * hyphen before a letter equal to a space. Symbols, dashes, numbers and units
 * are separate parts, so "5 %" is "5%" and "10 am" is "10am". Only inside a
 * number ("3.5", "1,000", "3:5") does a space still make a difference.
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
  let before = "";
  let offset = 0;
  for (const character of joined) {
    const at = offset;
    offset += character.length;
    const next = String.fromCodePoint(joined.codePointAt(offset) ?? 32);
    const digit = DIGIT.test(character);
    const known = LETTER_OR_NUMBER.test(character);
    const decimal = character === "." && DIGIT.test(next);
    if (
      known || MARK.test(character) || decimal ||
      (/[,:]/u.test(character) && DIGIT.test(previous) && DIGIT.test(next)) ||
      (character === "'" && LETTER_OR_NUMBER.test(previous) && LETTER_OR_NUMBER.test(next))
    ) {
      // A number and the letters written against it are two parts.
      if ((known && LETTER_OR_NUMBER.test(previous) && digit !== DIGIT.test(previous)) ||
          (decimal && !DIGIT.test(previous))) flush();
      if (!buffer) owner = owners[at]!;
      buffer += character;
      if (MARK.test(character)) continue;
    } else {
      flush();
      if (/[-\u2212\u2013\u2014]/u.test(character)) {
        // Hyphens and en dashes are typed for one another, so they are one sign.
        if (dashIsSaid(character, before, joined.slice(offset))) parts[owners[at]!]!.push(character.replace("\u2013", "-"));
      } else if (SYMBOL.test(character)) parts[owners[at]!]!.push(character);
    }
    previous = character;
    if (character.trim()) before = character;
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
   * before the next one. Empty means the word was skipped; absent means unknown,
   * and then only the script's wording can match. A word said as written gets
   * the script's text, even if a transcript spells it "three point five".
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

type Wording = "script" | "said";

/** A place in the sentence, and the wording used so far of each recorded sentence read only in part. */
interface Reached {
  position: number;
  wordings: ReadonlyMap<string, Wording>;
}

/** Every place in `spoken` reached from `start` by saying the reading's words `from` to `to`. */
type Heard = (spoken: readonly string[], start: Reached, from: number, to: number) => Reached[];

/**
 * Each recorded sentence is taken as the script had it or as it was said, never
 * a mix, even when several uses of one reading share it. Two recorded sentences
 * joined later may differ, because each still says what it said before.
 */
function heardWords(use: PresenterReadingUse, script: string[][], ends: readonly boolean[]): Heard {
  const { words, readingId } = use;
  const said = spokenPartsByWord(words.map((word) => word.said === undefined ? word : { text: word.said }));

  const read = (wording: Wording, spoken: readonly string[], start: number, from: number, to: number, last: boolean): Set<number> => {
    let positions = new Set([start]);
    for (let index = from; index <= to && positions.size > 0; index += 1) {
      const text = wording === "script" ? words[index]!.text : words[index]!.said;
      if (text === undefined) return new Set();
      const options = [(wording === "script" ? script : said)[index]!];
      // A closing dash counts only by what follows it, and a row break or a
      // change of take can put that on the other side. Accept it either way.
      if (last && index === to) {
        for (const after of ["", "1", "a"]) options.push(spokenPartsByWord([{ text }, { text: after }])[0]!);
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

  return (spoken, start, from, to) => {
    let reached = [start];
    for (let begin = from; begin <= to && reached.length > 0;) {
      let first = begin;
      while (first > 0 && !ends[first - 1]) first -= 1;
      let last = begin;
      while (!ends[last]) last += 1;
      const stop = Math.min(last, to);
      const partly = first < begin || stop < last;
      const key = JSON.stringify([readingId, words[first]!.wordId]);
      const next = new Map<string, Reached>();
      for (const { position, wordings } of reached) {
        const used = wordings.get(key);
        for (const wording of used ? [used] : ["script", "said"] as const) {
          for (const place of read(wording, spoken, position, begin, stop, stop === to)) {
            const now = partly ? new Map(wordings).set(key, wording) : wordings;
            next.set(reachedKey({ position: place, wordings: now }), { position: place, wordings: now });
          }
        }
      }
      reached = [...next.values()];
      begin = stop + 1;
    }
    return reached;
  };
}

const reachedKey = ({ position, wordings }: Reached): string => JSON.stringify([position, ...wordings]);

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
  const ends = readingSentenceEnds(use.words);
  const heard = heardWords(use, scriptParts, ends);
  const readingIds = new Set(use.words.map((word) => word.wordId));

  /**
   * Reading words next to the surviving ones may have lost their IDs. Each
   * possible edge claims some of them for this sentence. The words it leaves
   * behind must be explained: they say nothing, they were a different sentence
   * in the recording, or the sentence next door lost or replaced them.
   * Otherwise a word was deleted here and the sentence has changed. This stays
   * cautious when nothing beyond the lost words survives: whatever sentence now
   * follows may be unrelated, so it cannot explain them.
   *
   * When one recorded sentence was split and words at the split are gone, the
   * script does not show which side lost them. They count against the second
   * side: what is left of the first was still read word for word, and one of
   * the two always shows the change.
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
    const goneNextDoor = !recordedEnd && neighbour !== undefined && (step === 1 || replaced.length > 0);
    /** The nearest lost word the sentence next door would need, if its new words are lost ones typed back. */
    const claims: number[] = [];
    if (replaced.length > 0) {
      for (let index = outer; index !== edge; index -= step) {
        const reached = heard(replaced, { position: 0, wordings: new Map() }, Math.min(index, outer), Math.max(index, outer));
        if (reached.some(({ position: end }) => end === replaced.length)) claims.push(index);
      }
    }
    const free = (index: number) => claims.length === 0 || claims.some((claim) => (claim - index) * step > 0);

    const accepted: number[] = [];
    for (let index = edge; ; index += step) {
      let silent = true;
      for (let left = index; left !== outer; left += step) silent &&= scriptParts[left + step]!.length === 0;
      if (endsAfter(index) || ((silent || goneNextDoor) && free(index))) accepted.push(index);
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
 * fed by several takes. Each recorded sentence may equal the script it was
 * matched to or what was actually said, so joining an adapted sentence to an
 * untouched one keeps both. Availability of the recording is the caller's concern.
 */
export function matchPresenterSentence(
  script: PresenterScript, sentence: PresenterSentence, uses: readonly PresenterReadingUse[],
): PresenterSentenceMatch {
  if (sentence.spoken.length === 0) return { kind: "wordless" };
  const linked = uses.map((use) => prepareUse(script, sentence, use))
    .filter((use) => use !== null).sort((left, right) => left.position - right.position);
  if (linked.length === 0) return { kind: "not_linked" };

  // How far into the sentence the pieces so far can reach, and how they got there.
  let reached: (Reached & { pieces: PresenterReadingPiece[] })[] = [{ position: 0, wordings: new Map(), pieces: [] }];
  for (const { use, heard, ranges } of linked) {
    const next = new Map<string, (typeof reached)[number]>();
    for (const start of reached) {
      for (const { from, to } of ranges) {
        for (const place of heard(sentence.spoken, start, from, to)) {
          const key = reachedKey(place);
          if (!next.has(key)) next.set(key, { ...place, pieces: [...start.pieces, { readingId: use.readingId, from, to }] });
        }
      }
    }
    reached = [...next.values()];
  }
  const whole = reached.find(({ position }) => position === sentence.spoken.length);
  return whole === undefined ? { kind: "changed" } : { kind: "matches", pieces: whole.pieces };
}

// ---- sentences that lost every word ID -------------------------------------

/**
 * Pair a removed sentence with one retyped after all its word IDs were lost.
 * Only a unique pair counts: exactly one removed sentence and exactly one
 * unmatched sentence with the same spoken words. Pass every removed sentence
 * and every sentence of the script that no reading is linked to.
 *
 * A copy of the line is not a retyped one, even once the original is deleted,
 * and only the script's past can tell them apart. `wordIdsBefore` holds every
 * word ID in the script before the edit being checked: a sentence made only of
 * those was already there and is never paired, though it still counts as a
 * second identical line. A caller that leaves it out must check this itself.
 */
export function reattachRemovedSentences<Removed extends { text: string }>(
  removed: readonly Removed[], unmatched: readonly PresenterSentence[], wordIdsBefore?: ReadonlySet<string>,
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
    found.removed.length === 1 && found.sentences.length === 1 &&
    !(wordIdsBefore && found.sentences[0]!.words.every((word) => wordIdsBefore.has(word.wordId)))
      ? [{ removed: found.removed[0]!, sentence: found.sentences[0]! }] : []);
}
