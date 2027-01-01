import { projectPrimarySequenceV2, type ProjectedTokenV2 } from "./authoring-v2.js";
import type {
  CatalogueRecording, NarrationBlockV2, PresenterReadingChoiceV2, PresenterReadingRecordV1, PresenterRemovedSentenceV2,
  ScriptDocumentV2,
} from "./generated/contracts-v2.js";
import { presenterRunTokenIdsV2, retainRecordedSentenceRemovalsV2 } from "./presenter-choices.js";
import {
  matchPresenterSentence, presenterScript, presenterWords, sameSpokenWords, spokenWords,
  type PresenterReadingUse, type PresenterReadingWord, type PresenterScript, type PresenterSentence, type PresenterWord,
} from "./presenter-sentences.js";

/**
 * What is recorded, changed since, or missing video, sentence by sentence (#1928).
 *
 * Worked out on every read from the script, its saved take choices and the
 * recordings catalogue, and never stored. Whether words are the same is
 * `matchPresenterSentence`'s answer alone. The Recording list (#1929), the
 * confirmation before a change (#1930) and the missing picture at OC RESUMES
 * (#1931) all read this one result.
 */

/** Whether a recording's file can be opened. Only the Mac holding it knows. */
export type PresenterAvailabilityV2 = "available" | "offline" | "unknown";
export type PresenterRecordingStateV2 =
  /** A usable reading says the sentence's current words, whether or not it was chosen. */
  | "recorded"
  /** There was one, but the words now differ. Its choice waits and is not deleted. */
  | "changed"
  | "never_recorded";
export type PresenterSentenceChoiceV2 =
  | "chosen"
  /** Readings are chosen for some of its words. */
  | "partly"
  /** The chosen readings no longer say these words, or wait for their recording. */
  | "suspended"
  | "none";
export type PresenterVideoV2 =
  /** A visual covers these words, so they are voice only. */
  | "not_needed"
  /** No visual has been chosen, so it is not known whether the presenter is seen. */
  | "undecided"
  /** On Camera, and the recording has picture. */
  | "present"
  /** On Camera, and there is no usable picture for these words. */
  | "missing";

/** Words `from` to `to` (both included) of one reading, and where it was recorded. */
export interface PresenterReadingEvidenceV2 {
  readingId: string;
  from: number;
  to: number;
  takeId: string;
  recordingId: string;
  analysisId: string;
  shotOn: string | null;
  shotAt: string | null;
  hasPicture: boolean;
  availability: PresenterAvailabilityV2;
  /** The script's words when it was recorded. */
  scriptText: string;
  /** What the presenter said. */
  saidText: string;
}

export interface PresenterPickupMarkV2 { id: string; note: string; startTokenId: string; endTokenId: string }

/** The visual beside words that lost their picture when it was shortened or moved. */
export interface PresenterGapCutawayV2 { slotId: string; payloadId: string | null; side: "before" | "after" }

export interface PresenterVideoRangeV2 {
  startTokenId: string;
  endTokenId: string;
  video: PresenterVideoV2;
  /** Some take has these words, usable or not. */
  hasTakes: boolean;
  cutaway: PresenterGapCutawayV2 | null;
}

export interface PresenterSentenceStatusV2 {
  rowId: string;
  startTokenId: string;
  endTokenId: string;
  text: string;
  state: PresenterRecordingStateV2;
  choice: PresenterSentenceChoiceV2;
  /** The readings behind the state: those that say it, or for a changed sentence those that said it before. */
  readings: PresenterReadingEvidenceV2[];
  /** The chosen readings that are waiting. */
  suspended: PresenterReadingEvidenceV2[];
  /** Chosen readings the catalogue does not have, so nothing can be said about them. */
  missingReadingIds: string[];
  /** The shoot date of `readings`; null when they differ or it is unknown. */
  shotOn: string | null;
  /** Of `readings`: offline if any is, then unknown if any is. Null without readings. */
  availability: PresenterAvailabilityV2 | null;
  /** The words match again, but the recording is offline, so the sentence stays changed until it is back. */
  waitingForRecording: boolean;
  /** For a changed sentence, its words that are new or differ from the recording. */
  changedTokenIds: string[];
  hasTakes: boolean;
  /** Separate from the state: a recorded sentence can be marked, and so can one never recorded. */
  pickups: PresenterPickupMarkV2[];
  video: PresenterVideoRangeV2[];
}

/** One line of the Recording list. */
export interface PresenterRecordingEntryV2 {
  kind: "never_recorded" | "changed"
    /** The sound is fine; only the picture is missing. */
    | "video_missing"
    /** Recorded, and marked to be recorded again. */
    | "pickup";
  sectionId: string | null;
  rowId: string;
  startTokenId: string;
  endTokenId: string;
  sentences: number;
  /** On camera if any part is. Null where no visual is chosen. */
  picture: "on_camera" | "voice_only" | null;
  hasTakes: boolean;
  pickups: PresenterPickupMarkV2[];
  cutaway: PresenterGapCutawayV2 | null;
}

/** A deleted sentence whose take choices were kept. */
export interface PresenterRemovedStatusV2 {
  rowId: string;
  id: string;
  /** The sentence, or the recording's words for it where it was erased bit by bit. */
  text: string | null;
  place: PresenterRemovedSentenceV2["place"];
  readings: PresenterReadingEvidenceV2[];
  missingReadingIds: string[];
  shotOn: string | null;
  availability: PresenterAvailabilityV2 | null;
}

export interface PresenterRecordingStatusV2 {
  /** The project has no recordings yet. */
  nothingRecorded: boolean;
  /** Every sentence with something to say, in script order. */
  sentences: PresenterSentenceStatusV2[];
  /** What still needs the presenter, in script order. */
  entries: PresenterRecordingEntryV2[];
  /** The sections that have entries. Rows above the first section have none. */
  sections: { sectionId: string | null; title: string | null; entries: number }[];
  removed: PresenterRemovedStatusV2[];
  /** Pickups whose words are all gone. */
  pickupsWithoutWords: { rowId: string; id: string; note: string }[];
  /** Rows whose stage directions are damaged. Their words are in no sentence. */
  unreadableRowIds: string[];
}

export interface PresenterRecordingStatusInputV2 {
  document: ScriptDocumentV2;
  /** Every reading of the project, each as first published. */
  readings: readonly PresenterReadingRecordV1[];
  recordings: readonly CatalogueRecording[];
  /** Files known to be there or not, by recording ID. One left out is "unknown". */
  availability?: ReadonlyMap<string, PresenterAvailabilityV2>;
  /**
   * The saved script each analysis was made from, by analysis ID. The catalogue
   * keeps words without the signs written against them, such as "$" or "%".
   */
  recordedScripts?: ReadonlyMap<string, SavedScriptV2>;
  /**
   * The narration rows of every script saved since the recordings. Needed only
   * when a recording is offline: they show whether a sentence was changed and
   * then typed back. Rows that stayed the same should be the same object, so
   * a long history is read once.
   */
  earlier?: readonly { revision: number; rows: readonly NarrationBlockV2[] }[];
}

export interface SavedScriptV2 { revision: number; document: ScriptDocumentV2 }

type Row = NarrationBlockV2;

// ---- the catalogue ---------------------------------------------------------

interface Known {
  record: PresenterReadingRecordV1;
  words: PresenterReadingWord[];
  /** The word was said as the script had it. */
  asWritten: boolean[];
  recording: CatalogueRecording | undefined;
  availability: PresenterAvailabilityV2;
}

interface Catalogue {
  byId: ReadonlyMap<string, Known>;
  /** Best first: with picture, not offline, then the latest. */
  byWord: ReadonlyMap<string, readonly Known[]>;
  /** Script words a recording with picture was matched to. */
  pictured: ReadonlySet<string>;
  /** Script words some take has. */
  heard: ReadonlySet<string>;
  recordedRevision: (analysisId: string) => number;
}

const joined = (words: readonly (PresenterWord | string)[]): string =>
  words.map((word) => typeof word === "string" ? `${word} ` : word.text + (word.joinsNext ? "" : " ")).join("").replace(/\s+/gu, " ").trim();

/** What was said for a word; its own text where nobody knows better. */
const sayingOf = (word: PresenterReadingWord): PresenterWord | string => word.said ?? word;

/** What was said for each script word, with anything extra put on the word before it, or on the first word. */
function saidByWord({ reading }: PresenterReadingRecordV1, words: readonly PresenterWord[]): string[] {
  const said = words.map((word) => word.text);
  const leading: string[] = [];
  const add = (index: number, text: string) => {
    if (index < 0) leading.push(text);
    else said[index] = `${said[index]} ${text}`.trim();
  };
  for (const { scriptFrom, scriptTo, saidFrom, saidTo } of reading.differences) {
    for (let index = scriptFrom; index < scriptTo; index += 1) said[index] = "";
    let at = scriptFrom === scriptTo ? scriptFrom - 1 : scriptFrom;
    for (let place = saidFrom; place < saidTo; place += 1) {
      const heardAt = reading.said.firstHeard + place;
      for (let index = Math.max(at, 0); index < scriptTo; index += 1) {
        const heard = reading.words[index]!.heard;
        if (heard && heard.first <= heardAt && heardAt <= heard.last) at = index;
      }
      add(at, reading.said.words[place]!);
    }
  }
  if (leading.length > 0) said[0] = [...leading, said[0]].join(" ").trim();
  return said;
}

/** A take must say this share of the words as written... */
const TOLERANCE = 0.75;
/** ...and miss or change fewer than this many at either end. Both are the take finder's own limits. */
const EDGE_WORDS = 2;

/**
 * Did the take say words `from` to `to` well enough to use without anyone
 * choosing it? A word nobody says, such as a lone dash, is not missed.
 * In part of a good take, one wrong word is not too many beside two right ones:
 * punctuation that splits a recorded sentence should not cost it its recording.
 */
function saysWell(known: Known, { from, to }: { from: number; to: number }): boolean {
  const { words, asWritten } = known;
  const said = asWritten.slice(from, to + 1).filter((_written, offset) => spokenWords(words[from + offset]!.text).length > 0);
  const lead = said.indexOf(true);
  if (lead < 0 || lead >= EDGE_WORDS || said.length - 1 - said.lastIndexOf(true) >= EDGE_WORDS) return false;
  const right = said.filter(Boolean).length;
  const isPart = from > 0 || to < words.length - 1;
  return right >= TOLERANCE * said.length || isPart && right >= 2 && right === said.length - 1 && saysWell(known, { from: 0, to: words.length - 1 });
}

function readCatalogue(input: PresenterRecordingStatusInputV2): Catalogue {
  const recordings = new Map(input.recordings.map((recording) => [recording.recordingId, recording]));
  const written = new Map([...input.recordedScripts ?? []].map(([analysisId, { document }]) =>
    [analysisId, new Map(readableRows(document).rows.flatMap(presenterWords).map((word) => [word.wordId, word]))]));
  const known = input.readings.map((record): Known => {
    const words = record.sentence.words.map(({ id, text }): PresenterWord => {
      const word = written.get(record.analysisId)?.get(id);
      return word?.text.includes(text) ? word : { wordId: id, text };
    });
    const said = record.reading.differences.length > 0 ? saidByWord(record, words) : null;
    return {
      record, words: words.map((word, index) => said ? { ...word, said: said[index]! } : word),
      asWritten: words.map((_word, index) => !record.reading.differences.some(({ scriptFrom, scriptTo }) => scriptFrom <= index && index < scriptTo)),
      recording: recordings.get(record.recordingId),
      availability: input.availability?.get(record.recordingId) ?? "unknown",
    };
  });
  const rank = ({ recording, availability }: Known) => (recording?.hasPicture ? 2 : 0) + (availability === "offline" ? 0 : 1);
  const shot = ({ recording }: Known) => `${recording?.shotOn ?? ""} ${recording?.shotAt ?? ""}`;
  known.sort((left, right) => rank(right) - rank(left) || (shot(left) < shot(right) ? 1 : shot(left) > shot(right) ? -1 : 0) ||
    (right.recording?.importOrder ?? 0) - (left.recording?.importOrder ?? 0));
  const byWord = new Map<string, Known[]>();
  const heard = new Set<string>();
  const pictured = new Set(known.flatMap(({ recording, words }) => recording?.hasPicture ? words.map(({ wordId }) => wordId) : []));
  for (const one of known) {
    for (const { wordId } of one.words) byWord.set(wordId, [...byWord.get(wordId) ?? [], one]);
    for (const word of one.record.reading.words) if (word.heard) heard.add(word.scriptWordId);
  }
  return {
    byId: new Map(known.map((one) => [one.record.reading.readingId, one])), byWord, heard, pictured,
    recordedRevision: (analysisId) => input.recordedScripts?.get(analysisId)?.revision ?? -1,
  };
}

function evidence({ known, use }: LinkedUse, range: { from: number; to: number } = use): PresenterReadingEvidenceV2 {
  const { record, recording, availability } = known;
  const words = known.words.slice(range.from, range.to + 1);
  return {
    readingId: record.reading.readingId, from: range.from, to: range.to, takeId: record.takeId, recordingId: record.recordingId,
    analysisId: record.analysisId, shotOn: recording?.shotOn ?? null, shotAt: recording?.shotAt ?? null,
    hasPicture: recording?.hasPicture ?? false, availability,
    scriptText: joined(words), saidText: joined(words.map(sayingOf)),
  };
}

const oneDate = (readings: readonly PresenterReadingEvidenceV2[]): string | null =>
  readings.length > 0 && readings.every(({ shotOn }) => shotOn === readings[0]!.shotOn) ? readings[0]!.shotOn : null;

const together = (readings: readonly PresenterReadingEvidenceV2[]): PresenterAvailabilityV2 | null =>
  readings.length === 0 ? null
    : (["offline", "unknown"] as const).find((state) => readings.some(({ availability }) => availability === state)) ?? "available";

// ---- one script ------------------------------------------------------------

interface LinkedUse { known: Known; use: PresenterReadingUse }

interface Judged {
  state: PresenterRecordingStateV2;
  choice: PresenterSentenceChoiceV2;
  /** The uses behind the state, and what of each one is this sentence's. */
  uses: LinkedUse[];
  readings: PresenterReadingEvidenceV2[];
  suspended: PresenterReadingEvidenceV2[];
  missingReadingIds: string[];
  waitingForRecording: boolean;
}

interface ReadScript {
  rows: Row[];
  unreadableRowIds: string[];
  script: PresenterScript;
  judge: (sentence: PresenterSentence) => Judged;
}

const readableRows = (document: ScriptDocumentV2) =>
  readable(document.activeDraft.blocks.filter((block) => block.type === "narration"));

function readable(narration: readonly Row[]): { rows: Row[]; unreadableRowIds: string[] } {
  const rows: Row[] = [];
  const unreadableRowIds: string[] = [];
  for (const row of narration) {
    if (row.state !== "active") continue;
    try {
      presenterWords(row);
      rows.push(row);
    } catch {
      unreadableRowIds.push(row.id);
    }
  }
  return { rows, unreadableRowIds };
}

/**
 * The saved choices of a row as uses of readings. A take can be chosen for a
 * row it was not filed under, so its words are known by the IDs of the row it
 * was chosen in. Where a live merge left two choices on a word, the later one
 * has it.
 */
function chosenUses(row: Row, script: PresenterScript, catalogue: Catalogue): { uses: LinkedUse[]; missing: Map<string, string[]> } {
  const places = new Map((row.presenterReadings ?? []).map((item) =>
    [item, presenterRunTokenIdsV2(row, item.words)] as const));
  const owner = new Map<string, PresenterReadingChoiceV2>();
  for (const [item, ids] of places) for (const id of ids) if (id !== null) owner.set(id, item);
  const uses: LinkedUse[] = [];
  const missing = new Map<string, string[]>();
  for (const [item, ids] of places) {
    const { from, to } = item.words;
    const known = catalogue.byId.get(item.readingId);
    if (!known || to >= known.words.length || ids.length !== to - from + 1) {
      for (const id of ids) if (id !== null && owner.get(id) === item) missing.set(id, [...missing.get(id) ?? [], item.readingId]);
      continue;
    }
    const own = ids.some((id, offset) => id === known.words[from + offset]!.wordId);
    const words = known.words.map((word, index): PresenterReadingWord => {
      const id = ids[index - from];
      if (id) return { ...word, wordId: id };
      const elsewhere = script.wordPlaces.has(word.wordId);
      return elsewhere && (!own || index >= from && index <= to) ? { ...word, wordId: `gone:${item.id}:${index}` } : word;
    });
    let start: number | null = null;
    for (let index = from; index <= to + 1; index += 1) {
      const id = ids[index - from];
      const mine = index <= to && (id === null || owner.get(id!) === item);
      if (mine) start ??= index;
      else if (start !== null) {
        uses.push({ known, use: { readingId: item.readingId, words, from: start, to: index - 1 } });
        start = null;
      }
    }
  }
  return { uses, missing };
}

/** The part of a use that is this sentence's: its words still here, and lost ones beside them. */
function shareOf({ use }: LinkedUse, script: PresenterScript, sentence: PresenterSentence): { from: number; to: number } | null {
  const place = (index: number) => script.wordPlaces.get(use.words[index]!.wordId)?.sentence;
  let from = -1;
  let to = -1;
  for (let index = use.from; index <= use.to; index += 1) {
    if (place(index) !== sentence) continue;
    if (from < 0) from = index;
    to = index;
  }
  if (from < 0) return null;
  while (from > use.from && !place(from - 1)) from -= 1;
  while (to < use.to && !place(to + 1)) to += 1;
  return { from, to };
}

/** Enough for several takes of each part of a joined sentence. Past it, the sentence is "changed", which only asks for a check. */
const MAX_COMBINATIONS = 200;

interface Option { linked: LinkedUse; places: number[] }

/**
 * Readings nobody chose. Each covers one sentence as it was recorded, so a
 * sentence joined since needs one for each part. The best come first. `chosen`
 * ones are kept, and only the words they do not have are filled.
 *
 * With `inParts`, a reading may also give only some of its words, as it does
 * for a sentence that was split. It is cut only where a recorded sentence began
 * or ended, never where a take merely went wrong.
 */
function* combinations(script: PresenterScript, sentence: PresenterSentence, catalogue: Catalogue,
  allowed: (known: Known) => boolean, chosen: readonly LinkedUse[], inParts: boolean): Generator<LinkedUse[]> {
  const options = new Map<string, Option[]>();
  const seen = new Set<string>();
  const cuts = new Set([0, sentence.words.length]);
  const positionOf = ({ wordId }: PresenterWord): number | undefined => {
    const place = script.wordPlaces.get(wordId);
    return place?.sentence === sentence ? place.position : undefined;
  };
  const cutAround = (words: readonly PresenterWord[]) => {
    const [first, last] = [positionOf(words[0]!), positionOf(words.at(-1)!)];
    if (first !== undefined) cuts.add(first);
    if (last !== undefined) cuts.add(last + 1);
  };
  for (const { use } of chosen) cutAround(use.words);
  for (const { wordId } of sentence.words) {
    for (const known of catalogue.byWord.get(wordId) ?? []) {
      const { words } = known;
      cutAround(words);
      if (!allowed(known)) continue;
      // Takes that say the same words are one option; the first is the best.
      const key = JSON.stringify([words, known.asWritten]);
      if (seen.has(key)) continue;
      seen.add(key);
      const places = words.flatMap((word) => positionOf(word) ?? []);
      const linked = { known, use: { readingId: known.record.reading.readingId, words, from: 0, to: words.length - 1 } };
      for (const place of places) {
        const id = sentence.words[place]!.wordId;
        options.set(id, [...options.get(id) ?? [], { linked, places }]);
      }
    }
  }
  if (inParts && cuts.size === 2) return;
  const chosenIds = new Set(chosen.flatMap(({ use }) => use.words.slice(use.from, use.to + 1).map(({ wordId }) => wordId)));
  const covered = new Set(sentence.words.flatMap(({ wordId }, position) => chosenIds.has(wordId) ? [position] : []));
  const isChosen = new Set(covered);
  /**
   * What this reading says well from here to a later cut, the longest first,
   * where something can follow it. Lost words beside it still count.
   */
  const partsAt = ({ linked: { known, use } }: Option, at: number): Option[] => {
    const { words } = use;
    const lost = (index: number) => index >= 0 && index < words.length && !script.wordPlaces.has(words[index]!.wordId);
    let from = words.findIndex((word) => positionOf(word) === at);
    while (lost(from - 1)) from -= 1;
    return [...cuts].filter((cut) => cut > at && canFollow(cut)).sort((left, right) => right - left).flatMap((cut): Option[] => {
      const places: number[] = [];
      let to = from - 1;
      for (let index = from; index < words.length; index += 1) {
        const place = positionOf(words[index]!);
        if (place !== undefined && place >= at && place < cut) places.push(place);
        else if (!lost(index)) break;
        to = index;
      }
      const text = joined(sentence.words.slice(at, cut));
      const part = words.slice(from, to + 1);
      return saysWell(known, { from, to }) && sameSpokenWords(joined(part), text) || sameSpokenWords(joined(part.map(sayingOf)), text)
        ? [{ linked: { known, use: { ...use, from, to } }, places }] : [];
    });
  };
  const parts = new Map<number, Option[]>();
  const optionsAt = (at: number): Option[] => {
    const whole = options.get(sentence.words[at]!.wordId) ?? [];
    if (!inParts) return whole;
    const found = parts.get(at) ?? (cuts.has(at) ? whole.flatMap((option) => partsAt(option, at)) : []);
    parts.set(at, found);
    return found;
  };
  const canFollow = (at: number): boolean => at === sentence.words.length || isChosen.has(at) || optionsAt(at).length > 0;
  // Without a start there is no way through the sentence.
  if (inParts && chosen.length === 0 && optionsAt(0).length === 0) return;
  function* from(position: number, picked: LinkedUse[]): Generator<LinkedUse[]> {
    let at = position;
    let here: Option[] = [];
    for (; at < sentence.words.length; at += 1) {
      if (covered.has(at)) continue;
      here = optionsAt(at).filter(({ places }) => places.every((place) => !covered.has(place)));
      if (here.length > 0) break;
    }
    if (here.length === 0) {
      if (picked.length > 0) yield picked;
      return;
    }
    for (const { linked, places } of here) {
      for (const place of places) covered.add(place);
      yield* from(at + 1, [...picked, linked]);
      for (const place of places) covered.delete(place);
    }
  }
  yield* from(0, [...chosen]);
}

/**
 * Does this other version of the script word the sentence in one of these ways?
 * Only its own words count, so a join, a split or a neighbour's change does not.
 * New words written against it do. Null when none of its words are there.
 */
export function stillSays(there: PresenterScript, sentence: Pick<PresenterSentence, "words">, here: PresenterScript, texts: readonly string[]): boolean | null {
  const spans: { rowId: string; from: number; to: number }[] = [];
  for (const { wordId } of sentence.words) {
    const place = there.wordPlaces.get(wordId);
    if (!place) continue;
    const at = place.sentence.startWord + place.position;
    const open = spans.at(-1);
    if (open?.rowId === place.sentence.rowId) {
      open.from = Math.min(open.from, at);
      open.to = Math.max(open.to, at);
    } else spans.push({ rowId: place.sentence.rowId, from: at, to: at });
  }
  if (spans.length === 0) return null;
  const words = spans.flatMap(({ rowId, from, to }) => {
    const inRow = there.sentences.filter((one) => one.rowId === rowId);
    const around = (at: number) => inRow.find((one) => one.startWord <= at && at < one.endWordExclusive)!;
    const all = inRow.flatMap((one) => one.words);
    const added = (at: number) => !here.wordPlaces.has(all[at]!.wordId);
    const [first, last] = [around(from).startWord, around(to).endWordExclusive - 1];
    while (from > first && added(from - 1)) from -= 1;
    while (to < last && added(to + 1)) to += 1;
    return all.slice(from, to + 1);
  });
  return texts.some((text) => sameSpokenWords(joined(words), text));
}

/** Every version of the script saved since the recordings, reading each version of a row once. */
interface History {
  /** The different versions of the rows holding any of the sentence's words. */
  versionsOf: (sentence: Pick<PresenterSentence, "words">, after: number) => PresenterScript[];
}

function readHistory(saved: NonNullable<PresenterRecordingStatusInputV2["earlier"]>): History {
  const rowsOf = new Map<string, Set<Row>>();
  const order = new Map<Row, number>();
  const versions = saved.map(({ revision, rows }) => ({ revision, rows: new Set(rows) }));
  for (const { rows } of versions) {
    for (const row of rows) {
      if (order.has(row)) continue;
      order.set(row, order.size);
      for (const token of row.tokens) {
        const holding = rowsOf.get(token.id) ?? new Set();
        rowsOf.set(token.id, holding.add(row));
      }
    }
  }
  const scripts = new Map<string, PresenterScript>();
  return { versionsOf: (sentence, after) => {
    const holding = [...new Set(sentence.words.flatMap(({ wordId }) => [...rowsOf.get(wordId) ?? []]))];
    const found = new Set<PresenterScript>();
    for (const { revision, rows } of versions) {
      if (revision <= after) continue;
      const here = holding.filter((row) => rows.has(row));
      const key = here.map((row) => order.get(row)).join(" ");
      const script = scripts.get(key) ?? presenterScript(readable(here).rows);
      scripts.set(key, script);
      found.add(script);
    }
    return [...found];
  } };
}

function readScript(
  document: ScriptDocumentV2, catalogue: Catalogue, history: () => History, before?: PresenterScript,
): ReadScript {
  const { rows, unreadableRowIds } = readableRows(document);
  const script = presenterScript(rows, before);
  const chosen = new Map(rows.map((row) => [row.id, chosenUses(row, script, catalogue)]));

  const matched = (sentence: PresenterSentence, uses: readonly LinkedUse[]): LinkedUse[] | "changed" | "not_linked" => {
    const match = matchPresenterSentence(script, sentence, uses.map(({ use }) => use));
    if (match.kind !== "matches") return match.kind === "changed" ? "changed" : "not_linked";
    return match.pieces.map(({ readingId, from, to }) => {
      const { known, use } = uses.find((one) => one.use.readingId === readingId && one.use.from <= from && to <= one.use.to)!;
      return { known, use: { ...use, from, to } };
    });
  };

  const evidenceOf = (uses: readonly LinkedUse[]) => uses.map((one) => evidence(one));
  /** The first and last place in the sentence of a word this use holds. */
  const span = (sentence: PresenterSentence, { use }: LinkedUse): [number, number] => {
    const held = use.words.slice(use.from, use.to + 1).flatMap(({ wordId }) => {
      const place = script.wordPlaces.get(wordId);
      return place?.sentence === sentence ? [place.position] : [];
    });
    return [Math.min(...held), Math.max(...held)];
  };
  /**
   * Does one of these wait? An offline reading does when its part of the sentence was
   * worded otherwise in a script saved since that recording. New words between two
   * readings count as part of both.
   */
  const waits = (sentence: PresenterSentence, uses: readonly LinkedUse[]): boolean => uses.some((one) => {
    if (one.known.availability !== "offline") return false;
    const [first, last] = span(sentence, one);
    const others = uses.filter((other) => other !== one).map((other) => span(sentence, other));
    const from = Math.max(0, ...others.flatMap(([, end]) => end < first ? [end + 1] : []));
    const to = Math.min(sentence.words.length, ...others.flatMap(([start]) => start > last ? [start] : []));
    const part = { words: sentence.words.slice(from, to) };
    const { scriptText, saidText } = evidence(one);
    return history().versionsOf(part, catalogue.recordedRevision(one.known.record.analysisId))
      .some((then) => stillSays(then, part, script, [joined(part.words), scriptText, saidText]) === false);
  });
  /** Do the sentence's words where this use is still say what it says? As many words may be typed back at either end as it lost there. */
  const saysItsPart = (sentence: PresenterSentence, one: LinkedUse): boolean => {
    const { words, from, to } = one.use;
    const [first, last] = span(sentence, one);
    const at = (position: number) => words.findIndex(({ wordId }) => wordId === sentence.words[position]!.wordId);
    const text = joined(sentence.words.slice(Math.max(0, first - (at(first) - from)), last + to - at(last) + 1));
    const { scriptText, saidText } = evidence(one);
    return sameSpokenWords(scriptText, text) || sameSpokenWords(saidText, text);
  };

  const judge = (sentence: PresenterSentence): Judged => {
    const { uses, missing } = chosen.get(sentence.rowId)!;
    const mine = uses.flatMap((linked) => {
      const share = shareOf(linked, script, sentence);
      return share ? [{ linked, share }] : [];
    });
    const chosenHere = mine.map(({ linked }) => linked);
    const missingReadingIds = [...new Set(sentence.words.flatMap(({ wordId }) => missing.get(wordId) ?? []))];
    const shares = () => mine.map(({ linked, share }) => evidence(linked, share));
    let waiting: Judged | null = null;

    if (chosenHere.length > 0) {
      const readings = matched(sentence, chosenHere);
      if (typeof readings !== "string") {
        const answer: Judged = { state: "recorded", choice: "chosen", uses: readings, readings: evidenceOf(readings), suspended: [], missingReadingIds, waitingForRecording: false };
        if (!waits(sentence, readings)) return answer;
        waiting = { ...answer, state: "changed", choice: "suspended", suspended: answer.readings, waitingForRecording: true };
      }
    }
    const saying = sentence.words.filter((word) => spokenWords(word.text).length > 0);
    const held = new Set(chosenHere.flatMap(({ use }) => use.words.slice(use.from, use.to + 1).map(({ wordId }) => wordId)));
    const anyChosen = chosenHere.length > 0 || missingReadingIds.length > 0;
    const partly = anyChosen && missingReadingIds.length === 0 && waiting === null && saying.some(({ wordId }) => !held.has(wordId));
    const choice = (state: PresenterRecordingStateV2): PresenterSentenceChoiceV2 =>
      !anyChosen ? "none" : partly && state === "recorded" ? "partly" : "suspended";

    let nearest: LinkedUse[] | null = null;
    const pictured = (list: readonly LinkedUse[]) => list.every(({ known }) => known.recording?.hasPicture);
    const any = () => true;
    const there = ({ availability }: Known) => availability !== "offline";
    const passes: [(known: Known) => boolean, LinkedUse[]][] = [...partly ? [[any, chosenHere]] as [typeof any, LinkedUse[]][] : [], [any, []], [there, []]];
    // Whole readings come before parts of them.
    for (const [inParts, allowed, start] of [false, true].flatMap((parts) => passes.map(([one, kept]) => [parts, one, kept] as const))) {
      if (allowed === there && waiting === null) continue;
      let tried = 0;
      let best: LinkedUse[] | null = null;
      for (const uses of combinations(script, sentence, catalogue, allowed, start, inParts)) {
        if ((tried += 1) > MAX_COMBINATIONS) break;
        const found = matched(sentence, uses);
        const unchosen = uses.filter((one) => !start.includes(one));
        if (found === "changed" && nearest === null && !inParts) {
          const near = unchosen.filter((one) => saysWell(one.known, shareOf(one, script, sentence) ?? one.use));
          if (near.length > 0) nearest = near;
        }
        if (typeof found === "string") continue;
        // A take that skipped too much counts only when the script now has just what was said.
        const usable = found.every(({ known, use }) => start.some((one) => one.use.words === use.words) || saysWell(known, use)) ||
          sameSpokenWords(evidenceOf(found).map(({ saidText }) => saidText).join(" "), joined(sentence.words));
        if (!usable) continue;
        // Any usable reading with picture counts, so look on for one without a gap.
        if (best === null || pictured(found) && !pictured(best)) best = found;
        if (pictured(best) || !uses.some(({ use }) => use.words.some(({ wordId }) => catalogue.pictured.has(wordId)))) break;
      }
      if (best) {
        // A choice this answer does without is suspended if its own words changed, or if it waits.
        const keeps = () => start.length > 0 || mine.every(({ linked: { known, use }, share }) => {
          const one = { known, use: { ...use, ...share } };
          return saysItsPart(sentence, one) && !waits(sentence, [one]);
        });
        const state = partly && !keeps() ? "suspended" : choice("recorded");
        const answer: Judged = { state: "recorded", choice: state, uses: best, readings: evidenceOf(best),
          suspended: state === "suspended" ? shares() : [], missingReadingIds, waitingForRecording: false };
        if (!waits(sentence, best)) return answer;
        waiting ??= { ...answer, state: "changed", choice: choice("changed"), suspended: shares(), waitingForRecording: true };
      }
    }
    if (waiting) return waiting;
    const suspended = shares();
    if (anyChosen || nearest) {
      return { state: "changed", choice: choice("changed"), uses: chosenHere.length > 0 ? chosenHere : nearest ?? [],
        readings: suspended.length > 0 || !nearest ? suspended : nearest.map((linked) => evidence(linked, shareOf(linked, script, sentence) ?? linked.use)),
        suspended, missingReadingIds, waitingForRecording: false };
    }
    return { state: "never_recorded", choice: "none", uses: [], readings: [], suspended: [], missingReadingIds, waitingForRecording: false };
  };
  const answers = new Map<PresenterSentence, Judged>();
  return { rows, unreadableRowIds, script, judge: (sentence) => {
    const answer = answers.get(sentence) ?? judge(sentence);
    answers.set(sentence, answer);
    return answer;
  } };
}

// ---- the read --------------------------------------------------------------

/**
 * For each word of a recorded sentence, the reading that has it. A word typed
 * back has a new ID: where two readings meet, the first one has as many of
 * them as it is missing at its end.
 */
function readingOfWords(sentence: PresenterSentence, uses: readonly LinkedUse[]): { hasPicture: boolean; camera: string }[] {
  const places = new Map(uses.flatMap((one) => one.use.words.slice(one.use.from, one.use.to + 1).map((word, offset) =>
    [word.wordId, { one, at: one.use.from + offset }] as const)));
  const found = sentence.words.map(({ wordId }) => places.get(wordId));
  const answer = found.map((place, index) => {
    if (place) return place;
    let before = index - 1;
    while (before >= 0 && !found[before]) before -= 1;
    const last = found[before];
    const next = found.slice(index).find((one) => one !== undefined);
    if (!last || !next || last.one === next.one) return last ?? next;
    return last.at + index - before <= last.one.use.to ? last : next;
  });
  return answer.map((place) => ({ hasPicture: place?.one.known.recording?.hasPicture ?? false,
    camera: place?.one.known.record.reading.words[place.at]!.camera ?? "unknown" }));
}

/**
 * The words of a changed sentence that differ from its recording. A word
 * deleted and typed back has a new ID, so new words are compared, in order,
 * with the ones their reading lost at that place. `typed` holds the lost words
 * already found again, so that two sentences never share one.
 */
function changedWords(sentence: PresenterSentence, uses: readonly LinkedUse[], script: PresenterScript, typed: Set<string>): string[] {
  const places = new Map(uses.flatMap(({ use }) => use.words.slice(use.from, use.to + 1)
    .map((word, offset) => [word.wordId, { use, at: use.from + offset, word }] as const)));
  const found = sentence.words.map(({ wordId }) => places.get(wordId));
  const same = found.map((place, index) => spokenWords(sentence.words[index]!.text).length === 0 ||
    place !== undefined && sameSpokenWords(place.word.text, sentence.words[index]!.text));
  for (let start = 0; start < found.length; start += 1) {
    if (found[start]) continue;
    let end = start;
    while (end + 1 < found.length && !found[end + 1]) end += 1;
    const [before, after] = [found[start - 1], found[end + 1]];
    // Only up to the next word that is still in the script, in this sentence or another.
    const lost: PresenterReadingWord[] = [];
    const free = (word: PresenterReadingWord | undefined) => word !== undefined && !script.wordPlaces.has(word.wordId);
    if (before) for (let at = before.at + 1; at <= before.use.to && free(before.use.words[at]); at += 1) lost.push(before.use.words[at]!);
    if (after) {
      const lead: PresenterReadingWord[] = [];
      for (let at = after.at - 1; at >= after.use.from && free(after.use.words[at]); at -= 1) lead.unshift(after.use.words[at]!);
      lost.push(...lead.filter((word) => !lost.includes(word)));
    }
    const left = lost.filter((word) => !typed.has(word.wordId));
    for (const [index, word] of typedBack(sentence.words.slice(start, end + 1), left)) {
      same[start + index] = true;
      typed.add(word.wordId);
    }
    start = end;
  }
  return sentence.words.flatMap(({ wordId }, index) => same[index] ? [] : [wordId]);
}

/** Which of `now` are `lost` words again, and which ones: the most that can be, in the same order. */
function typedBack(now: readonly PresenterWord[], lost: readonly PresenterReadingWord[]): [number, PresenterReadingWord][] {
  const again = (word: PresenterWord, was: PresenterReadingWord) => sameSpokenWords(word.text, was.text);
  // most[i][j]: how many of `now` from i on can be found in `lost` from j on.
  const most = Array.from({ length: now.length + 1 }, () => new Array<number>(lost.length + 1).fill(0));
  for (let i = now.length - 1; i >= 0; i -= 1) {
    for (let j = lost.length - 1; j >= 0; j -= 1) {
      most[i]![j] = again(now[i]!, lost[j]!) ? 1 + most[i + 1]![j + 1]! : Math.max(most[i + 1]![j]!, most[i]![j + 1]!);
    }
  }
  const back: [number, PresenterReadingWord][] = [];
  for (let i = 0, j = 0; i < now.length && j < lost.length;) {
    if (again(now[i]!, lost[j]!)) { back.push([i, lost[j]!]); i += 1; j += 1; }
    else if (most[i + 1]![j]! >= most[i]![j + 1]!) i += 1;
    else j += 1;
  }
  return back;
}

const pictureOf = (states: readonly (ProjectedTokenV2["hostState"] | undefined)[]): PresenterRecordingEntryV2["picture"] =>
  states.includes("on_camera") ? "on_camera" : states.includes("voiceover") ? "voice_only" : null;

/** Every word of the script, by ID, with what is on screen. A script that cannot be projected has no answer. */
function screenOf(document: ScriptDocumentV2): Map<string, ProjectedTokenV2> {
  try {
    return new Map(projectPrimarySequenceV2(document).rows.flatMap((row) => row.tokens.map((token) => [token.tokenId, token])));
  } catch {
    return new Map();
  }
}

export function presenterRecordingStatusV2(input: PresenterRecordingStatusInputV2): PresenterRecordingStatusV2 {
  return readStatus(input).status;
}

function readStatus(input: PresenterRecordingStatusInputV2) {
  const { document } = input;
  const catalogue = readCatalogue(input);
  let past: History | undefined;
  const history = () => past ??= readHistory(input.earlier ?? []);
  const read = readScript(document, catalogue, history);
  const screen = screenOf(document);
  const statusOf = new Map<PresenterSentence, PresenterSentenceStatusV2>();
  const entries: PresenterRecordingEntryV2[] = [];
  const removed: PresenterRemovedStatusV2[] = [];
  const pickupsWithoutWords: PresenterRecordingStatusV2["pickupsWithoutWords"] = [];
  const sections: PresenterRecordingStatusV2["sections"] = [];
  const typed = new Set<string>();
  const rowSentences = new Map<string, PresenterSentence[]>(read.rows.map((row) => [row.id, []]));
  for (const sentence of read.script.sentences) if (sentence.spoken.length > 0) rowSentences.get(sentence.rowId)!.push(sentence);
  const readable = new Set(read.rows);
  let section: { id: string; title: string } | null = null;

  for (const row of document.activeDraft.blocks) {
    if (row.type === "section") section = row;
    if (row.type !== "narration" || !readable.has(row)) continue;
    const marks: PresenterPickupMarkV2[] = [];
    const markWords = new Map<string, ReadonlySet<string>>();
    for (const { id, note, words } of row.presenterPickups ?? []) {
      const here = presenterRunTokenIdsV2(row, words).filter((word) => word !== null);
      if (here.length === 0) pickupsWithoutWords.push({ rowId: row.id, id, note });
      else {
        marks.push({ id, note, startTokenId: here[0]!, endTokenId: here.at(-1)! });
        markWords.set(id, new Set(here));
      }
    }
    const sentences = rowSentences.get(row.id) ?? [];
    const missingWords = new Map<string, string>();
    for (const sentence of sentences) {
      const judged = read.judge(sentence);
      const status = sentenceStatus(sentence, judged, screen, catalogue, read.script,
        marks.filter(({ id }) => sentence.words.some(({ wordId }) => markWords.get(id)!.has(wordId))), typed);
      statusOf.set(sentence, status);
      if (judged.state !== "recorded") continue;
      const readings = readingOfWords(sentence, judged.uses);
      sentence.words.forEach(({ wordId }, index) => {
        if (screen.get(wordId)?.hostState === "on_camera" && !readings[index]!.hasPicture) missingWords.set(wordId, readings[index]!.camera);
      });
    }
    const statuses = sentences.map((sentence) => statusOf.get(sentence)!);
    const gaps = findGaps(row, missingWords, screen);
    for (const status of statuses) {
      if (status.state !== "recorded") continue;
      for (const range of status.video) {
        if (range.video === "missing") range.cutaway = gaps.find(({ words }) => words.includes(range.startTokenId))?.cutaway ?? null;
      }
    }
    const found = rowEntries(row, section?.id ?? null, statuses, gaps, marks, markWords, screen);
    entries.push(...found);
    if (found.length > 0) {
      const last = sections.at(-1);
      if (last && last.sectionId === (section?.id ?? null)) last.entries += found.length;
      else sections.push({ sectionId: section?.id ?? null, title: section?.title ?? null, entries: found.length });
    }
    for (const entry of row.presenterRemoved ?? []) removed.push(removedStatus(row, entry, catalogue));
  }
  const status: PresenterRecordingStatusV2 = {
    nothingRecorded: input.recordings.length === 0, sentences: [...statusOf.values()], entries, sections, removed,
    pickupsWithoutWords, unreadableRowIds: read.unreadableRowIds,
  };
  return { status, statusOf, read, catalogue, history };
}

function sentenceStatus(
  sentence: PresenterSentence, judged: Judged, screen: ReadonlyMap<string, ProjectedTokenV2>, catalogue: Catalogue, script: PresenterScript,
  pickups: PresenterPickupMarkV2[], typed: Set<string>,
): PresenterSentenceStatusV2 {
  const { state, choice, uses, readings, suspended, missingReadingIds, waitingForRecording } = judged;
  const recorded = state === "recorded";
  const of = readingOfWords(sentence, uses);
  const video: PresenterVideoRangeV2[] = [];
  sentence.words.forEach(({ wordId }, index) => {
    const host = screen.get(wordId)?.hostState;
    const answer: PresenterVideoV2 = host === "voiceover" ? "not_needed" : host !== "on_camera" ? "undecided"
      : recorded && of[index]!.hasPicture ? "present" : "missing";
    const hasTakes = recorded || catalogue.heard.has(wordId);
    const open = video.at(-1);
    if (open?.video === answer) {
      open.endTokenId = wordId;
      open.hasTakes ||= hasTakes;
    } else video.push({ startTokenId: wordId, endTokenId: wordId, video: answer, hasTakes, cutaway: null });
  });
  return {
    rowId: sentence.rowId, startTokenId: sentence.words[0]!.wordId, endTokenId: sentence.words.at(-1)!.wordId,
    text: joined(sentence.words), state, choice, readings, suspended, missingReadingIds,
    shotOn: oneDate(readings), availability: together(readings), waitingForRecording,
    changedTokenIds: state !== "changed" || uses.length === 0 || waitingForRecording ? [] : changedWords(sentence, uses, script, typed),
    hasTakes: readings.length > 0 || video.some(({ hasTakes }) => hasTakes), pickups, video,
  };
}

interface Gap { words: string[]; cutaway: PresenterGapCutawayV2 | null }

/** Runs of on-camera words, across sentences, whose recording has sound but no picture. */
function findGaps(row: Row, missing: ReadonlyMap<string, string>, screen: ReadonlyMap<string, ProjectedTokenV2>): Gap[] {
  const spoken = row.tokens.filter((token) => token.spoken !== false);
  const gaps: Gap[] = [];
  for (let index = 0; index < spoken.length; index += 1) {
    if (!missing.has(spoken[index]!.id)) continue;
    const start = index;
    while (index + 1 < spoken.length && missing.has(spoken[index + 1]!.id)) index += 1;
    const words = spoken.slice(start, index + 1).map(({ id }) => id);
    const visual = (at: number, side: PresenterGapCutawayV2["side"]): PresenterGapCutawayV2 | null => {
      const token = at < 0 || at >= spoken.length ? undefined : screen.get(spoken[at]!.id);
      return token?.hostState === "voiceover" && token.primarySlotId !== null
        ? { slotId: token.primarySlotId, payloadId: token.payloadId, side } : null;
    };
    // Recorded as voice only, so the visual beside them used to cover these words.
    const uncovered = words.some((id) => missing.get(id) === "off");
    gaps.push({ words, cutaway: uncovered ? visual(start - 1, "before") ?? visual(index + 1, "after") : null });
  }
  return gaps;
}

function rowEntries(
  row: Row, sectionId: string | null, statuses: readonly PresenterSentenceStatusV2[], gaps: readonly Gap[],
  marks: readonly PresenterPickupMarkV2[], markWords: ReadonlyMap<string, ReadonlySet<string>>, screen: ReadonlyMap<string, ProjectedTokenV2>,
): PresenterRecordingEntryV2[] {
  const places = new Map(row.tokens.map((token, index) => [token.id, index]));
  const entry = (kind: PresenterRecordingEntryV2["kind"], startTokenId: string, endTokenId: string, over: readonly PresenterSentenceStatusV2[],
    pickups: PresenterPickupMarkV2[], cutaway: PresenterGapCutawayV2 | null = null): PresenterRecordingEntryV2 => ({
    kind, sectionId, rowId: row.id, startTokenId, endTokenId, sentences: over.length,
    picture: pictureOf(row.tokens.slice(places.get(startTokenId), places.get(endTokenId)! + 1).map(({ id }) => screen.get(id)?.hostState)),
    hasTakes: over.some(({ hasTakes }) => hasTakes), pickups, cutaway,
  });
  const entries: PresenterRecordingEntryV2[] = [];
  let open: PresenterSentenceStatusV2[] = [];
  const close = () => {
    if (open.length > 0) {
      entries.push(entry("never_recorded", open[0]!.startTokenId, open.at(-1)!.endTokenId, open,
        [...new Set(open.flatMap(({ pickups }) => pickups))]));
    }
    open = [];
  };
  for (const status of statuses) {
    if (status.state === "never_recorded") {
      open.push(status);
      continue;
    }
    close();
    if (status.state === "changed") entries.push(entry("changed", status.startTokenId, status.endTokenId, [status], status.pickups));
  }
  close();
  const recorded = statuses.filter(({ state }) => state === "recorded");
  for (const { words, cutaway } of gaps) {
    const over = recorded.filter((status) => words.some((id) => places.get(status.startTokenId)! <= places.get(id)! && places.get(id)! <= places.get(status.endTokenId)!));
    entries.push(entry("video_missing", words[0]!, words.at(-1)!, over, marks.filter(({ id }) => words.some((word) => markWords.get(id)!.has(word))), cutaway));
  }
  for (const mark of marks) {
    const over = recorded.filter(({ pickups }) => pickups.includes(mark));
    if (over.length > 0) entries.push(entry("pickup", mark.startTokenId, mark.endTokenId, over, [mark]));
  }
  return entries.sort((left, right) => places.get(left.startTokenId)! - places.get(right.startTokenId)!);
}

function removedStatus(row: Row, entry: PresenterRemovedSentenceV2, catalogue: Catalogue): PresenterRemovedStatusV2 {
  const refs = [...entry.readings.map(({ readingId, words: { from, to } }) => ({ readingId, from, to })),
    ...entry.recordedEvidence?.readings ?? []];
  const unique = [...new Map(refs.map((ref) => [`${ref.readingId}:${ref.from}:${ref.to}`, ref])).values()];
  const readings = unique.flatMap(({ readingId, from, to }) => {
    const known = catalogue.byId.get(readingId);
    return known && from >= 0 && from <= to && to < known.words.length ? [evidence({ known, use: { readingId, words: known.words, from, to } })] : [];
  });
  return {
    rowId: row.id, id: entry.id, text: entry.text ?? (readings.map(({ scriptText }) => scriptText).join(" ") || null), place: entry.place, readings,
    missingReadingIds: [...new Set(unique.flatMap(({ readingId, from, to }) => readings.some((one) => one.readingId === readingId && one.from === from && one.to === to) ? [] : [readingId]))],
    shotOn: oneDate(readings), availability: together(readings),
  };
}

// ---- before an edit is applied ---------------------------------------------

export interface TouchedRecordedSentenceV2 {
  /** The sentence as it is now, with its recording and shoot date. */
  sentence: PresenterSentenceStatusV2;
  effect: "changed" | "removed";
}

/**
 * The recorded sentences a proposed edit would switch to temporary voiceover or
 * remove, in script order. `proposed` is the whole script as it would become.
 * A sentence switches as a whole, so two recorded ones joined while one of
 * them changes are both named. A join or split that changes no spoken word
 * touches none, even one that joins a recorded sentence to an unrecorded one.
 */
export function recordedSentencesTouchedV2(input: PresenterRecordingStatusInputV2, proposed: ScriptDocumentV2): TouchedRecordedSentenceV2[] {
  const { statusOf, read, catalogue, history } = readStatus(input);
  const after = readScript(proposed, catalogue, history, read.script);
  const reworded = (then: PresenterSentence) =>
    [...new Set(then.words.flatMap(({ wordId }) => read.script.wordPlaces.get(wordId)?.sentence ?? []))]
      .some((now) => stillSays(after.script, now, read.script, [joined(now.words)]) === false);
  return [...statusOf].flatMap(([sentence, status]): TouchedRecordedSentenceV2[] => {
    if (status.state !== "recorded") return [];
    const then = new Set(sentence.words.filter((word) => spokenWords(word.text).length > 0)
      .flatMap(({ wordId }) => after.script.wordPlaces.get(wordId)?.sentence ?? []));
    if (then.size === 0) return [{ sentence: status, effect: "removed" }];
    return [...then].some((one) => after.judge(one).state !== "recorded" && reworded(one)) ? [{ sentence: status, effect: "changed" }] : [];
  });
}

/** The complete prospective edit, including recovery evidence for recordings
 * that have no chosen take. The proposed document must come from row edits. */
export function prospectiveRecordedEditV2(input: PresenterRecordingStatusInputV2, proposed: ScriptDocumentV2) {
  const touched = recordedSentencesTouchedV2(input, proposed);
  const removals = touched.flatMap(({ sentence, effect }) => effect === "removed" ? [{
    rowId: sentence.rowId, startTokenId: sentence.startTokenId, endTokenId: sentence.endTokenId,
    readings: sentence.readings.map(({ readingId, from, to }) => ({ readingId, from, to })),
  }] : []);
  return { touched, retention: retainRecordedSentenceRemovalsV2(input.document, proposed, removals) };
}
