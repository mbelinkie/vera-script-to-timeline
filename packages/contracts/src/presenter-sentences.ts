import { spokenNarrationViewV2 } from "./authoring-v2-stage-directions.js";
import type { NarrationBlockV2 } from "./generated/contracts-v2.js";
import { isSentenceEnd, type SentenceText } from "./sentence-end.js";

/**
 * One shared answer to "which sentence is this?" and "are these the same
 * spoken words?" for presenter takes (#90) and recording status (#1928).
 *
 * Everything here is pure. A sentence is linked to a recorded reading only by
 * word IDs that survive in the script; text is compared to decide whether a
 * linked sentence still says the same thing, never to look for a link. So a
 * copy of a recorded line, or a line typed again from nothing, has no recording
 * until someone chooses one. Every case is in
 * `tests/data/presenter_sentences/cases.v1.json`.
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
  /** The script one edit earlier, which shows which sentence lost a word. */
  before?: PresenterScript;
  /** IDs replaced by this edit without changing the words of their row. */
  equivalentWordIds?: ReadonlyMap<string, string>;
}

/** Spoken words of a row, each keeping the punctuation written against it. */
export function presenterWords(row: NarrationBlockV2): PresenterWord[] {
  return writtenWords(spokenNarrationViewV2(row));
}

/**
 * Conservative no-warning fast path for an ordinary text splice on one row.
 * Compare actual spoken narration, not raw editable text. Require the spoken
 * token identities to remain in place as well as the words; anything less
 * certain must use the full prospective recording classifier.
 */
export function sameNarrationSpokenWordsV2(before: NarrationBlockV2, after: NarrationBlockV2): boolean {
  if (before.id !== after.id || before.state !== "active" || after.state !== "active") return false;
  try {
    const saying = (row: NarrationBlockV2) => {
      const words = presenterWords(row);
      return spokenPartsByWord(words).flatMap((parts, index) => parts.length ? [{ id: words[index]!.wordId, parts }] : []);
    };
    const left = saying(before), right = saying(after);
    return left.length === right.length && left.every((word, index) =>
      word.id === right[index]!.id && sameParts(word.parts, right[index]!.parts));
  } catch {
    return false;
  }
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
 *
 * `before` is the script one edit earlier, itself made with the one before it,
 * back to the recording. For steps left out, the sentences as recorded are the
 * last ones known: a word lost where one was split then counts against both
 * halves, because the final script cannot show which of them lost it.
 */
export function presenterScript(rows: readonly NarrationBlockV2[], before?: PresenterScript): PresenterScript {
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
  const script = { sentences, wordPlaces };
  return before ? { ...script, before, equivalentWordIds: reidentifiedWords(before, script) } : script;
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
  /** The current script ID at each position in this piece, including words typed back in place. */
  wordIds: (string | null)[];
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

type Wording = "script" | "said";

/** A place in the sentence, and the wording used so far of each recorded sentence read only in part. */
interface Reached {
  position: number;
  wordings: ReadonlyMap<string, Wording>;
}

/** Every place in `spoken` reached from `start` by saying the reading's words `from` to `to`. */
type Heard = (spoken: readonly string[], start: Reached, from: number, to: number) => Reached[];

const closingDash = (text: string): boolean => /[-\u2010\u2011\u2212\u2013\u2014][^\p{L}\p{N}]*$/u.test(text);

/**
 * Each recorded sentence is taken as the script had it or as it was said, never
 * a mix, even when several uses of one reading share it. Two recorded sentences
 * joined later may differ, because each still says what it said before.
 */
function heardWords(use: PresenterReadingUse, script: string[][], ends: readonly boolean[]): Heard {
  const { words, readingId } = use;
  const saidWords = words.map((word) => word.said === undefined ? word : { text: word.said });
  const said = spokenPartsByWord(saidWords);

  const read = (wording: Wording, spoken: readonly string[], start: number, from: number, to: number, last: boolean): Set<number> => {
    let positions = new Set([start]);
    for (let index = from; index <= to && positions.size > 0; index += 1) {
      const text = wording === "script" ? words[index]!.text : words[index]!.said;
      if (text === undefined) return new Set();
      const options = [(wording === "script" ? script : said)[index]!];
      // A row break can change whether a closing dash is spoken. At a take
      // boundary within the sentence, however, the following words still
      // decide whether it is a numeric sign or ordinary punctuation.
      if (last && index === to) {
        for (const after of ["", "1", "a"]) options.push(spokenPartsByWord([{ text }, { text: after }])[0]!);
      }
      const following = new Set<number>();
      for (const position of positions) {
        for (const option of options) {
          if (!option.every((part, offset) => part === spoken[position + offset])) continue;
          const end = position + option.length;
          if (last && index === to && closingDash(text) && end < spoken.length) {
            const preceding = (wording === "script" ? words : saidWords).slice(0, index);
            const context = spokenPartsByWord([...preceding, { text }, { text: spoken.slice(end).join(" ") }])[index]!;
            if (!sameParts(option, context)) continue;
          }
          following.add(end);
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

/** The words of a sentence, by ID, whichever script it was in. */
type Holder = readonly { wordId: string }[];

/** Is this sentence, or part of it, what became of `holder`? */
const comesFrom = (script: PresenterScript, sentence: PresenterSentence, holder: Holder): boolean =>
  holder.some(({ wordId }) => script.wordPlaces.get(wordId)?.sentence === sentence);

/** Where a lost word was typed back, and its new ID when the new words line up with the lost ones. */
interface TypedBack {
  sentence: PresenterSentence | "both";
  wordId?: string;
}

/**
 * Lost words that were typed back next to a surviving one. The new words between
 * the surviving word and the end of its sentence must be exactly the lost ones.
 * The surviving word may be of another recorded sentence, joined to this one
 * since. A lost word typed into two sentences goes to the only one still holding
 * some of its recorded sentence, or else to "both". `ids` are the reading's
 * words as last known: the original ID, or the one it got when typed back.
 */
function typedBack(
  script: PresenterScript, use: PresenterReadingUse, ids: readonly string[], recorded: readonly Holder[], heard: Heard,
): Map<number, TypedBack> {
  const found = new Map<number, TypedBack>();
  const readingIds = new Set([...ids, ...use.words.map((word) => word.wordId)]);
  const place = (index: number) => index < use.from || index > use.to ? undefined : script.wordPlaces.get(ids[index]!);
  const claim = (edge: number, step: 1 | -1) => {
    const { sentence, position } = place(edge)!;
    let outer = edge + step;
    while (outer >= use.from && outer <= use.to && !place(outer)) outer += step;
    const next = place(outer);
    const same = next?.sentence === sentence;
    const added = step === 1 ? sentence.words.slice(position + 1, same ? next.position : undefined)
      : sentence.words.slice(same ? next.position + 1 : 0, position);
    if (added.length === 0 || added.some((word) => readingIds.has(word.wordId))) return;
    const parts = spokenPartsByWord(added);
    const spoken = parts.flat();
    if (spoken.length === 0) return;
    for (let index = edge + step; index !== outer; index += step) {
      const from = Math.min(edge + step, index);
      const to = Math.max(edge + step, index);
      if (!heard(spoken, { position: 0, wordings: new Map() }, from, to).some(({ position: end }) => end === spoken.length)) continue;
      const lost = spokenPartsByWord(use.words.slice(from, to + 1));
      const aligned = lost.length === parts.length && lost.every((part, at) => sameParts(part, parts[at]!));
      for (let typed = from; typed <= to; typed += 1) {
        const holds = (one: PresenterSentence | "both") => one !== "both" && comesFrom(script, one, recorded[typed]!);
        const other = found.get(typed);
        if (!other || (holds(sentence) && !holds(other.sentence))) {
          found.set(typed, { sentence, ...(aligned && { wordId: added[typed - from]!.wordId }) });
        } else if (other.sentence !== sentence && holds(other.sentence) === holds(sentence)) found.set(typed, { sentence: "both" });
      }
      return;
    }
  };
  for (let index = use.from; index <= use.to; index += 1) {
    if (!place(index)) continue;
    if (index < use.to && !place(index + 1)) claim(index, 1);
    if (index > use.from && !place(index - 1)) claim(index, -1);
  }
  return found;
}

/**
 * A known edit may replace word IDs while leaving the words of a row exactly
 * as they were. Follow those words in order, across any sentence boundaries.
 * A surviving ID must anchor the row, and no surviving ID may move to another
 * position. This is ownership evidence, not a new link to a recording.
 */
function reidentifiedWords(before: PresenterScript, after: PresenterScript): Map<string, string> {
  const rows = (script: PresenterScript) => {
    const byRow = new Map<string, PresenterWord[]>();
    for (const { rowId, words } of script.sentences) {
      const row = byRow.get(rowId) ?? [];
      row.push(...words);
      byRow.set(rowId, row);
    }
    return byRow;
  };
  const previous = rows(before);
  const ids = new Map<string, string>();
  for (const [rowId, words] of rows(after)) {
    const old = previous.get(rowId);
    if (!old || old.length !== words.length || !old.some((word, index) => word.wordId === words[index]!.wordId)) continue;
    const replaced = old.flatMap((word, index) => word.wordId === words[index]!.wordId ? [] : [index]);
    if (replaced.length === 0 || replaced.some((index) => after.wordPlaces.has(old[index]!.wordId) || before.wordPlaces.has(words[index]!.wordId))) continue;
    const oldParts = spokenPartsByWord(old);
    const newParts = spokenPartsByWord(words);
    if (!oldParts.every((parts, index) => sameParts(parts, newParts[index]!))) continue;
    for (const index of replaced) ids.set(old[index]!.wordId, words[index]!.wordId);
  }
  return ids;
}

/**
 * Follow each word through the known scripts, preserving the last sentence
 * that held it if it disappears. Sentence boundaries are taken from each
 * snapshot, never carried forward through a resegmentation. Retyped words
 * may establish ownership but only an original ID establishes a link.
 */
function lastHolders(
  script: PresenterScript, use: PresenterReadingUse, recorded: readonly Holder[], heard: Heard,
) {
  const homes = [...recorded];
  let now: (PresenterSentence | "both" | undefined)[] = [];
  const used = use.words.slice(use.from, use.to + 1);
  // A script that still has every word settles them all, so nothing older matters.
  const scripts = [script];
  for (let earlier = script.before; earlier; earlier = earlier.before) {
    scripts.push(earlier);
    if (used.every((word) => earlier.wordPlaces.has(word.wordId))) break;
  }
  const ids = use.words.map((word) => word.wordId);
  for (const known of scripts.reverse()) {
    use.words.forEach(({ wordId }, index) => {
      ids[index] = known.wordPlaces.has(wordId) ? wordId : known.equivalentWordIds?.get(ids[index]!) ?? ids[index]!;
    });
    const typed = typedBack(known, use, ids, recorded, heard);
    now = ids.map((wordId, index) => known.wordPlaces.get(wordId)?.sentence ?? typed.get(index)?.sentence);
    now.forEach((holder, index) => {
      if (holder && holder !== "both") {
        // Typed into a sentence recorded separately, a word belongs only with others of its own recorded sentence.
        const own = comesFrom(known, holder, recorded[index]!);
        const beside = use.words.filter((word, other) => now[other] === holder && (own || recorded[index]!.includes(word)));
        homes[index] = own ? [...holder.words, ...beside] : beside;
      }
      ids[index] = typed.get(index)?.wordId ?? ids[index]!;
    });
  }
  return { homes, now, ids };
}

function checkRange(use: PresenterReadingUse): void {
  if (!Number.isInteger(use.from) || !Number.isInteger(use.to) ||
      use.from < 0 || use.to < use.from || use.to >= use.words.length) {
    throw new RangeError(`Reading ${use.readingId} has no words ${use.from} to ${use.to}.`);
  }
}

/**
 * The words of one reading that this sentence must say: those it still holds,
 * and the lost ones beside them that it was the last to hold, unless they were
 * typed back into the sentence next door. Null when it holds none of them.
 */
function wordsToSay(script: PresenterScript, sentence: PresenterSentence, use: PresenterReadingUse) {
  const place = (index: number) => script.wordPlaces.get(use.words[index]!.wordId);
  let from = -1;
  let to = -1;
  let position = sentence.words.length;
  for (let index = use.from; index <= use.to; index += 1) {
    const here = place(index);
    if (here?.sentence !== sentence) continue;
    if (from < 0) from = index;
    to = index;
    position = Math.min(position, here.position);
  }
  if (from < 0) return null;

  const parts = spokenPartsByWord(use.words);
  const ends = readingSentenceEnds(use.words);
  const heard = heardWords(use, parts, ends);
  const recorded = use.words.map((_word, index): Holder =>
    use.words.slice(ends.slice(0, index).lastIndexOf(true) + 1, ends.indexOf(true, index) + 1));
  const { homes, now, ids } = lastHolders(script, use, recorded, heard);
  // One recorded word cannot be in two sentences.
  let clear = true;
  for (let index = from; index <= to; index += 1) clear &&= (now[index] ?? sentence) === sentence;
  // Holding a word that was typed back counts as holding it.
  const cameFrom = (home: Holder) => comesFrom(script, sentence, home) ||
    use.words.some(({ wordId }, index) => now[index] === sentence && home.some((word) => word.wordId === wordId));
  const reach = (edge: number, step: 1 | -1): number => {
    let end = edge;
    for (let index = edge + step; index >= use.from && index <= use.to && !place(index); index += step) {
      const holder = now[index];
      if (holder ? holder !== "both" && holder !== sentence : !cameFrom(homes[index]!)) break;
      // A separately recorded take may end with a dash whose number is in
      // the next take. Keep it for the contextual comparison even if it said
      // nothing in the isolated reading.
      if (parts[index]!.length === 0 && !(index === use.to && closingDash(use.words[index]!.text))) continue;
      clear &&= holder !== "both";
      end = index;
    }
    return end;
  };
  const wordIds = ids.map((id, index) => now[index] === sentence && script.wordPlaces.get(id)?.sentence === sentence ? id : null);
  return { use, position, heard, from: reach(from, -1), to: reach(to, 1), clear, wordIds };
}

/** A reading may be saved in adjacent ranges. Determine ownership for the
 * entire selected run, but keep the individual pieces for playback. Do not
 * bridge gaps, overlap ranges, join different placements of the same take,
 * or join across a selected pickup in the sentence.
 */
function readingRuns(script: PresenterScript, sentence: PresenterSentence, uses: readonly PresenterReadingUse[]) {
  const sameReading = (a: PresenterReadingUse, b: PresenterReadingUse) => a.readingId === b.readingId &&
    a.words.length === b.words.length && a.words.every((word, index) => {
      const other = b.words[index]!;
      return word.wordId === other.wordId && word.text === other.text && word.said === other.said && word.joinsNext === other.joinsNext;
    });
  const positions = new Map(uses.map((use) => [use, use.words.slice(use.from, use.to + 1).flatMap(({ wordId }) => {
    const place = script.wordPlaces.get(wordId);
    return place?.sentence === sentence ? [place.position] : [];
  })]));
  const runs: { use: PresenterReadingUse; ranges: PresenterReadingUse[] }[] = [];
  for (const use of [...uses].sort((a, b) => a.from - b.from)) {
    const previous = runs.find((run) => {
      if (run.use.to + 1 !== use.from || !sameReading(run.use, use)) return false;
      const left = Math.max(...run.ranges.flatMap((range) => positions.get(range)!));
      const right = Math.min(...positions.get(use)!);
      // Missing IDs alone do not break a run: a retyped word may still belong
      // to it. A selected word between surviving anchors does break the run.
      return !uses.some((other) => other !== use && !run.ranges.includes(other) && (
        (sameReading(other, use) && other.from <= use.to && other.to >= run.use.from) ||
        (Number.isFinite(left) && Number.isFinite(right) && positions.get(other)!.some((position) => left < position && position < right))));
    });
    if (previous) {
      previous.use = { ...previous.use, to: use.to };
      previous.ranges.push(use);
    } else runs.push({ use, ranges: [use] });
  }
  return runs;
}

/**
 * Do these readings still say what the sentence says?
 *
 * A sentence matches when it says exactly the recorded words it holds, plus any
 * it was the last to hold and has lost. A lost or added word therefore counts
 * against the sentence that lost or gained it, and any doubt is "changed".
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
  // Validate every supplied range before joining them, including unlinked ones.
  for (const use of uses) checkRange(use);
  const linked = readingRuns(script, sentence, uses).flatMap(({ use, ranges }) => {
    // A reordered reading can still be played as separate pieces in script order.
    const positions = ranges.flatMap((range) => range.words.slice(range.from, range.to + 1).flatMap(({ wordId }) => {
      const place = script.wordPlaces.get(wordId);
      return place?.sentence === sentence ? [place.position] : [];
    }));
    const selections = positions.every((position, index) => index === 0 || positions[index - 1]! < position)
      ? [{ use, ranges }] : ranges.map((range) => ({ use: range, ranges: [range] }));
    return selections.flatMap(({ use: selected, ranges: pieces }) => {
      const linked = wordsToSay(script, sentence, selected);
      return linked ? [{ ...linked, ranges: pieces }] : [];
    });
  }).sort((left, right) => left.position - right.position);
  if (linked.length === 0) return { kind: "not_linked" };
  if (linked.some(({ clear }) => !clear)) return { kind: "changed" };

  // How far into the sentence the pieces so far can reach, and how they got there.
  let reached: (Reached & { pieces: PresenterReadingPiece[] })[] = [{ position: 0, wordings: new Map(), pieces: [] }];
  for (const { use, heard, from, to, ranges, wordIds } of linked) {
    for (const range of ranges) {
      const first = Math.max(from, range.from);
      const last = Math.min(to, range.to);
      if (first > last) continue;
      const next = new Map<string, (typeof reached)[number]>();
      for (const start of reached) {
        for (const place of heard(sentence.spoken, start, first, last)) {
          const key = reachedKey(place);
          if (!next.has(key)) next.set(key, { ...place, pieces: [...start.pieces, {
            readingId: use.readingId, from: first, to: last, wordIds: wordIds.slice(first, last + 1),
          }] });
        }
      }
      reached = [...next.values()];
    }
  }
  const whole = reached.find(({ position }) => position === sentence.spoken.length);
  return whole === undefined ? { kind: "changed" } : { kind: "matches", pieces: whole.pieces };
}
