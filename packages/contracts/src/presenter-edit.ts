import type { OnCameraFramingV2 } from "./authoring-v2-coverage.js";
import { projectPrimarySequenceV2 } from "./authoring-v2-projection.js";
import { inspectStageDirectionsV2 } from "./authoring-v2-stage-directions.js";
import type {
  CatalogueRecording, NarrationBlockV2, PresenterAnalysisV1, PresenterCutV2, PresenterReadingChoiceV2,
  PresenterReadingRecordV1, PublishedReading, ScriptDocumentV2, ScriptSentence,
} from "./generated/contracts-v2.js";
import {
  applyPresenterChoicesV2, presenterCutAppliesV2, presenterRunTokenIdsV2, presenterWordChoicesV2,
  type PresenterChoiceChangeV2, type PresenterChoicesCommandV2,
} from "./presenter-choices.js";
import {
  matchPresenterSentence, presenterScript, sameSpokenWords, spokenWords,
  type PresenterReadingUse, type PresenterReadingWord, type PresenterScript, type PresenterSentence,
} from "./presenter-sentences.js";

/**
 * The current edit and VERA's suggested takes (#2084, PT-7 of the plan on #90).
 *
 * `presenterEdit` reads the saved take choices and the recordings catalogue and
 * works out what plays, where the cuts are, what needs fixing, and which takes
 * VERA suggests for sentences nobody has decided. It is pure and saves nothing,
 * so it can also be asked about an edit that is only proposed.
 *
 * - Whether a reading still says a sentence is decided only by
 *   `matchPresenterSentence`. A sentence that no longer matches plays temp
 *   narration as a whole, and its choices are kept.
 * - Sentences are numbered from 1 within their row, as the takes panel numbers
 *   its columns. A sentence of punctuation alone is not counted.
 * - Recording status, and whether a file is on this computer, are not worked
 *   out here (#1928).
 */

// ---- what goes in ----------------------------------------------------------

/** What the project's catalogue holds. */
export interface PresenterTakes {
  recordings: readonly CatalogueRecording[];
  /** At least every recording's latest analysis. */
  analyses: readonly PresenterAnalysisV1[];
  /**
   * Chosen readings as first published. Needed for those no longer in a latest
   * analysis; giving every chosen one also shows which of them were read in one go.
   */
  records?: readonly PresenterReadingRecordV1[];
  /** Stable catalogue details for saved takes outside the latest analysis. */
  retainedTakes?: readonly { takeId: string; number: number; recordingId: string }[];
}

export interface PresenterEditOptions {
  /** Report only these rows, such as those of one shoot day. The rest of the script still counts. */
  rowIds?: readonly string[];
  /** The row the editor is working in: a sentence left empty there is not a warning yet. */
  rowInHand?: string;
  /** Some recording couldn't be read or matched, so a row with no takes proves nothing. */
  recordingsNeedAttention?: boolean;
  /** The script one edit earlier; see `presenterScript`. */
  before?: PresenterScript;
}

// ---- what comes out --------------------------------------------------------

export type PresenterTimingReason =
  | Exclude<PublishedReading["noCutReason"], null>
  /** The cut would use a word's time, and that time is missing or only a rough guess. */
  | "no_measured_time"
  /** The reading's own first or last word was heard but not placed exactly. */
  | "edge_word_not_placed";

/** Where one side of a piece can be cut, on the recording's own clock. */
export interface PresenterEdge {
  /** clean_cut: the catalogue's cut. quiet_gap: the middle of a quiet gap inside the reading. word_time: the word itself. */
  from: "clean_cut" | "quiet_gap" | "word_time";
  /** The first frame shown, or the first frame after the last one shown. Null when nothing says where. */
  frame: number | null;
  uncertain: PresenterTimingReason | null;
  /** The word has no measured time, so a choice that needs this cut should be refused. */
  cannotCut: boolean;
}

export interface PresenterPiece {
  rowId: string;
  sentence: number;
  startTokenId: string;
  endTokenId: string;
  takeId: string;
  takeNumber: number | null;
  readingId: string;
  /** Positions among the reading's words, both included. */
  from: number;
  to: number;
  /** The saved choice it comes from. */
  choiceId: string;
  chosenBy: PresenterReadingChoiceV2["chosenBy"];
}

/** One unbroken stretch of a recording, or one sentence of temp narration. */
export type PresenterPlay =
  | {
      kind: "take"; takeId: string; takeNumber: number | null; recordingId: string; hasPicture: boolean;
      start: PresenterEdge; end: PresenterEdge; durationMs: number | null; pieces: PresenterPiece[];
    }
  | { kind: "temp_narration"; rowId: string; sentence: number; startTokenId: string; endTokenId: string };

export interface PresenterCutSide {
  takeId: string;
  takeNumber: number | null;
  recordingId: string;
  readingId: string;
  hasPicture: boolean;
  tokenId: string;
  frame: number | null;
  /** Null when the presenter is not on camera there. */
  framing: OnCameraFramingV2 | null;
  /** Null when nobody chose it, so VERA may change it, as it may its own choice. */
  framingBy: "hand" | "vera" | null;
}

/** Any edit where the footage is not continuous. A side is null where temp narration plays. */
export interface PresenterCut {
  rowId: string;
  /** What `set_cut` needs to flag, keep or cover this cut. */
  at: PresenterCutV2["at"];
  /**
   * False where one saved reading runs across the cut and only changed words
   * put temp narration there. `set_cut` refuses that place.
   */
  canFlag: boolean;
  after: { rowId: string; sentence: number };
  into: { rowId: string; sentence: number };
  from: PresenterCutSide | null;
  to: PresenterCutSide | null;
  withinTake: boolean;
  betweenRows: boolean;
  /**
   * The footage plays straight on, so nothing jumps. The edit between two rows
   * is still a cut there: it can be flagged, and the framing can change at it.
   */
  playsOn: boolean;
  /** Two takes feed one sentence, such as after two sentences were joined. */
  insideSentence: boolean;
  /** Hidden when a visual covers either side. Unknown when the row's pictures can't be worked out. */
  picture: "visible" | "hidden" | "unknown";
  /** Null when it is not a jump cut. Only "warns" needs fixing. */
  jumpCut: "warns" | "kept" | "flagged" | null;
  flag: PresenterCutV2["flag"] | null;
  /** The visual added to cover this cut. The warning is back as soon as it is not over the cut. */
  cover: { payloadId: string; overTheCut: boolean; toFill: boolean } | null;
}

export interface PresenterPicture {
  startTokenId: string;
  endTokenId: string;
  shows: "on_camera" | "visual" | "unknown";
  framing: OnCameraFramingV2 | null;
  framingBy: "hand" | "vera" | null;
  /** The visual over these words. */
  payloadId: string | null;
}

/** A take that reads a whole sentence as it stands now. */
export interface PresenterSentenceRead {
  takeId: string;
  takeNumber: number;
  recordingId: string;
  hasPicture: boolean;
  pieces: { readingId: string; from: number; to: number }[];
  /** Why its timing is uncertain, if used on its own. Running straight on from its neighbours is not counted. */
  uncertain: PresenterTimingReason[];
  /** Using just this sentence would need a cut that can't be made. */
  cannotUse: "no_measured_time" | null;
}

export interface PresenterSentenceResult {
  sentence: number;
  startTokenId: string;
  endTokenId: string;
  /** changed: there is a choice, but it no longer says these words, so temp narration plays. */
  state: "plays" | "changed" | "none";
  choices: { id: string; readingId: string; chosenBy: PresenterReadingChoiceV2["chosenBy"] }[];
  /** Earliest first. */
  readBy: PresenterSentenceRead[];
  pictures: PresenterPicture[];
}

type Gap = "missing" | "no_take_chosen" | "undecided";

export type PresenterStripCell =
  /** More than one number where several takes feed one sentence. */
  | { kind: "takes"; from: number; to: number; takes: (number | null)[] }
  | { kind: Gap; from: number; to: number };

export interface PresenterRowResult {
  rowId: string;
  sentences: PresenterSentenceResult[];
  /** The Current edit strip. A cut between two cells is in `cuts`. */
  strip: PresenterStripCell[];
  /** The cuts leading into this row's words, the one from the row above included. */
  cuts: PresenterCut[];
  /** Every take with words of this row, earliest first. `reads` and `inUse` are sentence numbers. */
  takes: { takeId: string; number: number | null; recordingId: string; reads: number[]; inUse: number[]; shortlisted: boolean }[];
  /** The ✓ or ! beside the row. Uncertain timing does not change it. */
  mark: "ok" | "warning" | null;
  allChosen: boolean;
  /** VERA chose something that plays in this row. */
  fromSuggestions: boolean;
  missing: number;
  noTakeChosen: number;
  jumpCuts: number;
  uncertainTiming: number;
  pickups: number;
}

export interface PresenterTimingIssue {
  rowId: string;
  sentence: number;
  /** First word of this use of the reading. */
  startTokenId: string;
  takeNumber: number | null;
  readingId: string;
  choiceIds: string[];
  reasons: PresenterTimingReason[];
  /** The cut to flag for Resolve: where the reading starts, or else the nearest one. */
  cut: PresenterCutV2["at"] | null;
  settled: "accepted" | "flagged" | null;
}

export interface PresenterToFix {
  /** Anchored to the words of the warning across sentence renumbering. */
  id: string;
  kind: "missing" | "no_take_chosen" | "jump_cut" | "uncertain_timing";
  rowId: string;
  /** For a jump cut, the sentence it leads into. */
  sentence: number;
}

export interface PresenterSuggestedUse {
  sentence: number;
  takeId: string;
  takeNumber: number;
  /** The rest is what `use_reading` needs. */
  readingId: string;
  from: number;
  to: number;
  startTokenId: string;
  endTokenId: string;
  wordIds: (string | null)[];
}

export interface PresenterSuggestion {
  rowId: string;
  /** The take that reads the whole row, when there is one and every use is from it. */
  wholeRow: { takeId: string; takeNumber: number } | null;
  /** For undecided sentences only. */
  uses: PresenterSuggestedUse[];
}

export type PresenterChoiceScope = { rowId: string } & (
  { takeId: string; from: number; to: number } | { takeId?: undefined });

export type PresenterChoiceOption =
  | { command: PresenterChoicesCommandV2 }
  | { reason: "no_measured_time" };

export interface PresenterChoiceOptions {
  use?: PresenterChoiceOption | undefined;
  /** The selected range already plays this take, so it can be auditioned as saved. */
  auditionCurrent?: true;
  whole?: PresenterChoiceOption | undefined;
  clear?: PresenterChoiceOption | undefined;
  suggested?: PresenterChoiceOption | undefined;
}

export interface PresenterEditResult {
  /** In script order. With `rowIds`, everything that touches those rows. */
  plays: PresenterPlay[];
  cuts: PresenterCut[];
  /** Flagged cuts. A flag whose cut has gone waits, and is not here. */
  flags: PresenterCut[];
  timing: PresenterTimingIssue[];
  /** Cuts the current choices need and no word time allows. */
  cannotCut: { rowId: string; sentence: number; readingId: string; side: "start" | "end"; reason: "no_measured_time" }[];
  /** Unsettled problems, in script order. */
  toFix: PresenterToFix[];
  pickups: { id: string; rowId: string; sentences: number[]; note: string }[];
  /** Only rows with something to suggest. */
  suggestions: PresenterSuggestion[];
  rows: PresenterRowResult[];
  /** No take has been found in any recording. */
  nothingRecorded: boolean;
  /** Chosen readings missing from what was passed in; they do not play. */
  readingsNotFound: string[];
  /** Rows whose stage directions can't be read, so their sentences can't be either. */
  rowsNotRead: string[];
}

// ---- the catalogue ---------------------------------------------------------

/** A reading must say this share of its words as written... */
const TOLERANCE = 0.75;
/** ...and miss or change fewer than this many at either end. Both are the take finder's own limits. */
const EDGE_WORDS = 2;
/** The pause that separates two reads, also the finder's. */
const MAX_PAUSE_MS = 1400;
const EPSILON_MS = 1e-3;

interface Reading {
  id: string;
  /** Publication of the evidence that won, which can differ from the latest analysis of the recording. */
  analysisId: string;
  /** What was heard, by analysis. Places among the heard words compare only within one. */
  heardIn: Map<string, PublishedReading["said"]>;
  takeId: string;
  takeNumber: number | null;
  recordingId: string;
  hasPicture: boolean;
  frameMs: number;
  evidence: PublishedReading;
  words: PresenterReadingWord[];
  /** The word was said as the script had it. */
  asWritten: boolean[];
  /** Something was heard for the word, even where the catalogue can't say which heard word it is. */
  wasSaid: boolean[];
}

interface Take {
  takeId: string;
  number: number;
  recordingId: string;
  hasPicture: boolean;
  readings: Reading[];
}

function readingTime(reading: Reading): { start: number; end: number } {
  let start = Infinity, end = -Infinity;
  for (const word of reading.evidence.words) {
    if (word.startMs === null || word.endMs === null) continue;
    start = Math.min(start, word.startMs);
    end = Math.max(end, word.endMs);
  }
  return { start, end };
}

function isSameSoundTake(sound: Take, clip: Take, offsetMs: number): boolean {
  const available = new Set(clip.readings);
  return sound.readings.length > 0 && sound.readings.every((reading) => {
    const time = readingTime(reading);
    const ids = new Set(reading.words.map(({ wordId }) => wordId));
    for (const other of available) {
      // A surviving script token links the two versions of the sentence.
      if (!other.words.some(({ wordId }) => ids.has(wordId))) continue;
      const paired = readingTime(other);
      const shorter = Math.min(time.end - time.start, paired.end - paired.start);
      const overlap = Math.min(time.end, paired.end + offsetMs) - Math.max(time.start, paired.start + offsetMs);
      if (shorter > 0 && overlap >= shorter / 2) {
        available.delete(other);
        return true;
      }
    }
    return false;
  });
}

interface Catalogue {
  readings: ReadonlyMap<string, Reading>;
  takes: Take[];
  /** Takes that can be suggested, earliest first. */
  candidates: Take[];
  /** A sound-only take and the clip take that represents it in the row. */
  pairedTakeIds: ReadonlyMap<string, string>;
  retainedTakes: ReadonlyMap<string, NonNullable<PresenterTakes["retainedTakes"]>[number]>;
  anyTakes: boolean;
  anyUnsettled: boolean;
}

const says = (text: string): boolean => spokenWords(text).length > 0;

function readingWords(sentence: ScriptSentence, evidence: PublishedReading): Pick<Reading, "words" | "asWritten" | "wasSaid"> {
  const words = sentence.words.map(({ id, text }): PresenterReadingWord & { said: string } => ({ wordId: id, text, said: text }));
  const asWritten = words.map(() => true);
  const wasSaid = evidence.words.map((word) => word.heard !== null);
  for (const difference of evidence.differences) {
    const said = evidence.said.words.slice(difference.saidFrom, difference.saidTo).join(" ");
    if (difference.kind === "added") {
      const beside = words[Math.max(0, difference.scriptFrom - 1)]!;
      beside.said = difference.scriptFrom === 0 ? `${said} ${beside.said}` : `${beside.said} ${said}`;
      continue;
    }
    for (let index = difference.scriptFrom; index < difference.scriptTo; index += 1) {
      words[index]!.said = index === difference.scriptFrom ? said : "";
      asWritten[index] = false;
      if (difference.kind === "changed" && says(words[index]!.text)) wasSaid[index] = true;
    }
  }
  return { words, asWritten, wasSaid };
}

/**
 * Recordings from earliest to latest: shoot date, then time. One without a
 * date, or without a time among others of its day, keeps its place in import
 * order and the rest are sorted around it. Comparing in pairs instead could go
 * round in a circle.
 */
function inShootOrder(recordings: readonly CatalogueRecording[]): CatalogueRecording[] {
  const around = (items: readonly CatalogueRecording[], key: (item: CatalogueRecording) => string | null): CatalogueRecording[] => {
    const sorted = items.filter((item) => key(item) !== null)
      .sort((left, right) => key(left)! < key(right)! ? -1 : key(left)! > key(right)! ? 1 : 0);
    let used = 0;
    return items.map((item) => key(item) === null ? item : sorted[used++]!);
  };
  const imported = [...recordings].sort((left, right) => left.importOrder - right.importOrder);
  const days = [...new Set(imported.flatMap((item) => item.shotOn ?? []))].sort();
  const dated = days.flatMap((day) => around(imported.filter((item) => item.shotOn === day), (item) => item.shotAt));
  return imported.map((item) => item.shotOn === null ? item : dated.shift()!);
}

function readCatalogue({ recordings, analyses, records = [], retainedTakes = [] }: PresenterTakes, pairedOnly = false): Catalogue {
  const facts = new Map(recordings.map((recording) => [recording.recordingId, recording]));
  const byId = new Map(analyses.map((analysis) => [analysis.analysisId, analysis]));
  const readings = new Map<string, Reading>();
  const numbers = new Map([...retainedTakes, ...analyses.flatMap((analysis) => analysis.takes)].map((take) => [take.takeId, take.number]));
  const add = (analysisId: string, recordingId: string, takeId: string, sentence: ScriptSentence, evidence: PublishedReading): Reading => {
    const recording = facts.get(recordingId);
    if (!recording) throw new RangeError(`Recording ${recordingId} is not in the catalogue that was passed in.`);
    const [numerator, denominator] = recording.frameRate.split("/").map(Number) as [number, number];
    const reading: Reading = {
      id: evidence.readingId, takeId, analysisId,
      heardIn: new Map(readings.get(evidence.readingId)?.heardIn).set(analysisId, evidence.said),
      takeNumber: numbers.get(takeId) ?? null, recordingId,
      hasPicture: recording.hasPicture, frameMs: denominator * 1000 / numerator, evidence, ...readingWords(sentence, evidence),
    };
    readings.set(reading.id, reading);
    return reading;
  };
  // The newest account of a reading is read last, so it is the one kept.
  for (const record of records) add(record.analysisId, record.recordingId, record.takeId, record.sentence, record.reading);
  for (const analysis of [...analyses].sort((left, right) => left.sequence - right.sequence)) {
    for (const take of analysis.takes) {
      for (const reading of take.readings) add(analysis.analysisId, take.recordingId, take.takeId, analysis.sentences[reading.sentenceIndex]!, reading);
    }
  }

  const takes: Take[] = [];
  let anyTakes = false;
  for (const recording of inShootOrder(recordings)) {
    const analysis = byId.get(recording.latestAnalysisId);
    if (!analysis) {
      if (pairedOnly) continue; // The shortlist command loads analyses only for recordings that can be paired.
      throw new RangeError(`The latest analysis of recording ${recording.recordingId} was not passed in.`);
    }
    const found = analysis.takes.filter((take) => take.recordingId === recording.recordingId).sort((left, right) => left.order - right.order);
    anyTakes ||= found.length > 0;
    // Its takes wait until someone has settled how the sound lines up.
    if (recording.sync.state === "unsure") continue;
    takes.push(...found.map((take): Take => ({
      takeId: take.takeId, number: take.number, recordingId: take.recordingId, hasPicture: recording.hasPicture,
      readings: take.readings.map((reading) => readings.get(reading.readingId)!),
    })));
  }
  const paired = new Map<string, { take: Take; offsetMs: number }[]>();
  for (const take of takes) {
    const recording = facts.get(take.recordingId)!;
    if (!recording.hasPicture || !recording.separateSound || recording.sync.state !== "paired" || recording.sync.offsetMs === null) continue;
    const hash = recording.separateSound.sha256;
    const clips = paired.get(hash) ?? [];
    clips.push({ take, offsetMs: recording.sync.offsetMs });
    paired.set(hash, clips);
  }
  const pairedTakeIds = new Map<string, string>();
  for (const take of takes) {
    if (take.hasPicture) continue;
    const clip = paired.get(facts.get(take.recordingId)!.file.sha256)
      ?.find((clip) => isSameSoundTake(take, clip.take, clip.offsetMs));
    if (clip) pairedTakeIds.set(take.takeId, clip.take.takeId);
  }
  const candidates = takes.filter((take) => !pairedTakeIds.has(take.takeId));
  return { readings, takes, candidates, pairedTakeIds, anyTakes,
    retainedTakes: new Map(retainedTakes.map(take => [take.takeId, take])),
    anyUnsettled: recordings.some((recording) => recording.sync.state === "unsure") };
}

const listedTakeId = (catalogue: Catalogue, takeId: string) => catalogue.pairedTakeIds.get(takeId) ?? takeId;

/** The displayed take ID for each sound-only take represented by a paired clip. */
export function presenterPairedTakeIds(takes: PresenterTakes): ReadonlyMap<string, string> {
  return readCatalogue(takes, true).pairedTakeIds;
}

// ---- where a reading can be cut --------------------------------------------

interface Span { reading: Reading; from: number; to: number }

const saidIn = ({ reading, from, to }: Span): number[] =>
  reading.wasSaid.flatMap((said, index) => index >= from && index <= to && said ? [index] : []);

/** Was any of the reading said outside this span, on this side? */
const saidBeyond = ({ reading, from, to }: Span, side: "start" | "end"): boolean =>
  reading.wasSaid.some((said, index) => said && (side === "start" ? index < from : index > to));

function edgeWordIndex(span: Span, side: "start" | "end"): number {
  const start = side === "start";
  return saidIn(span).at(start ? 0 : -1) ?? (start ? span.from : span.to);
}

function edgeOf(span: Span, side: "start" | "end"): PresenterEdge {
  const { reading, from, to } = span;
  const { cut, noCutReason, words, quietGaps } = reading.evidence;
  const start = side === "start";
  const word = words[edgeWordIndex(span, side)]!;
  let uncertain: PresenterTimingReason | null;
  if (saidBeyond(span, side)) {
    const beyond = words.filter((_item, index) => reading.wasSaid[index] && (start ? index < from : index > to)).at(start ? -1 : 0)!;
    const [left, right] = start ? [beyond, word] : [word, beyond];
    // With a word of unknown time on either side, a gap may be the wrong side of it.
    const gaps = left.endMs === null || right.startMs === null ? [] : quietGaps.filter((gap) =>
      gap.startMs >= left.endMs - EPSILON_MS && gap.endMs <= right.startMs + EPSILON_MS);
    const gap = gaps.at(start ? -1 : 0);
    if (gap) {
      const middle = Math.round((gap.startMs + gap.endMs) / 2 / reading.frameMs);
      const inside = middle * reading.frameMs >= gap.startMs - EPSILON_MS && middle * reading.frameMs <= gap.endMs + EPSILON_MS;
      return { from: "quiet_gap", frame: inside ? middle : Math.ceil((gap.startMs - EPSILON_MS) / reading.frameMs), uncertain: null, cannotCut: false };
    }
    uncertain = "no_quiet_gap";
  } else {
    if (cut) return { from: "clean_cut", frame: start ? cut.startFrame : cut.endFrame, uncertain: null, cannotCut: false };
    // A reading that only runs on at its other side is clean at this one.
    uncertain = noCutReason === (start ? "runs_on_after" : "runs_on_before") ? null : noCutReason ?? "not_worked_out";
  }
  const measured = word.timing === "measured";
  const frame = word.timing === "missing" ? null
    : start ? Math.floor((word.startMs + EPSILON_MS) / reading.frameMs) : Math.ceil((word.endMs - EPSILON_MS) / reading.frameMs);
  return { from: "word_time", frame, uncertain: measured ? uncertain : "no_measured_time", cannotCut: !measured };
}

/** The span's first or last word was heard but has no exact time. */
function edgeWordNotPlaced(span: Span, side: "start" | "end"): boolean {
  const word = span.reading.evidence.words[saidIn(span).at(side === "start" ? 0 : -1) ?? -1];
  return word !== undefined && word.heard !== null && word.timing !== "measured";
}

/**
 * Does the footage run on from one span to the next, with nothing else said
 * between? Takes belong to rows, so one unbroken read of two rows is two takes.
 * Two takes with a long pause between them, or one nobody can measure, are two reads.
 */
function runsOn(left: Span, right: Span): boolean {
  if (left.reading.id === right.reading.id) {
    return right.from > left.to && saidIn({ reading: left.reading, from: left.to + 1, to: right.from - 1 }).length === 0;
  }
  if (left.reading.recordingId !== right.reading.recordingId || saidBeyond(left, "end") || saidBeyond(right, "start")) return false;
  if (left.reading.takeId !== right.reading.takeId) {
    const stops = left.reading.evidence.words.findLast((word) => word.heard)?.endMs ?? null;
    const starts = right.reading.evidence.words.find((word) => word.heard)?.startMs ?? null;
    if (stops === null || starts === null || starts - stops > MAX_PAUSE_MS) return false;
  }
  return [...left.reading.heardIn].some(([analysisId, said]) =>
    said.firstHeard + said.words.length === right.reading.heardIn.get(analysisId)?.firstHeard);
}

// ---- the script ------------------------------------------------------------

interface WordPicture extends Omit<PresenterPicture, "startTokenId" | "endTokenId"> { toFill: boolean }

interface Read {
  take: Take;
  spans: Span[];
  /** The first or last word was said as written. */
  exactStart: boolean;
  exactEnd: boolean;
}

interface Piece extends Span {
  rowId: string;
  sentence: number;
  startTokenId: string;
  endTokenId: string;
  choice: PresenterReadingChoiceV2;
  wordIds: (string | null)[];
}

interface Line {
  row: NarrationBlockV2;
  number: number;
  sentence: PresenterSentence;
  choices: PresenterReadingChoiceV2[];
  /** Null unless every word of the sentence is still what the chosen readings say. */
  pieces: Piece[] | null;
  reads: Read[];
  onCamera: boolean;
}

const UNKNOWN: WordPicture = { shows: "unknown", framing: null, framingBy: null, payloadId: null, toFill: false };

function unfilledPayloads(document: ScriptDocumentV2): Set<string> {
  return new Set(document.activeDraft.blocks.flatMap((row) => row.type !== "narration" ? []
    : (row.primaryVisualSequence?.slots ?? []).flatMap((slot) => {
      if (slot.kind !== "content" || slot.payload.kind === "on_camera") return [];
      const { payload } = slot;
      return payload.kind === "undefined" || payload.source.kind === "unresolved_visual" ? [payload.payloadId] : [];
    })));
}

/** What the viewer sees at each spoken word, from the same projection the script page and builds use. */
function wordPictures(document: ScriptDocumentV2): Map<string, WordPicture> {
  const unfilled = unfilledPayloads(document);
  const rows = new Map(document.activeDraft.blocks.flatMap((block) => block.type === "narration" ? [[block.id, block]] : []));
  const pictures = new Map<string, WordPicture>();
  for (const projected of projectPrimarySequenceV2(document).rows) {
    const chosenBy = new Map((rows.get(projected.blockId)?.primaryVisualSequence?.slots ?? []).flatMap((slot) =>
      slot.kind === "content" && slot.payload.kind === "on_camera" && slot.payload.framing ? [[slot.id, slot.payload.framingBy ?? "hand" as const]] : []));
    for (const appearance of projected.appearances) {
      const words = projected.tokens.slice(appearance.startTokenIndex, appearance.endTokenIndexExclusive);
      const base = {
        shows: appearance.hostState === "on_camera" ? "on_camera" : "visual", framing: appearance.framing,
        payloadId: appearance.payloadId,
        toFill: unfilled.has(appearance.payloadId ?? ""),
      } as const;
      let picture: WordPicture | undefined;
      for (const word of words) {
        const framingBy = chosenBy.get(word.primarySlotId ?? "") ?? null;
        if (!picture || picture.framingBy !== framingBy) picture = { ...base, framingBy };
        pictures.set(word.tokenId, picture);
      }
    }
  }
  return pictures;
}

/** The row's saved choices as uses of their readings. Where a live merge left two on one word, the one chosen last has it. */
function chosenUses(row: NarrationBlockV2, script: PresenterScript, catalogue: Catalogue, notFound: Set<string>) {
  const winners = presenterWordChoicesV2(row);
  return (row.presenterReadings ?? []).flatMap((choice): { choice: PresenterReadingChoiceV2; use: PresenterReadingUse; tokenAt: (string | null)[] }[] => {
    const reading = catalogue.readings.get(choice.readingId);
    if (!reading || choice.words.to >= reading.words.length) {
      notFound.add(choice.readingId);
      return [];
    }
    const placed = presenterRunTokenIdsV2(row, choice.words);
    const tokenAt = reading.words.map((_word, position) => placed[position - choice.words.from] ?? null);
    const inRun = (position: number) => position >= choice.words.from && position <= choice.words.to;
    // A saved choice says which script word each reading word stands for, which can differ from the one it was heard as.
    const words = reading.words.map((word, position) => !inRun(position) ? word
      : { ...word, wordId: tokenAt[position] ?? (script.wordPlaces.has(word.wordId) ? `gone:${word.wordId}` : word.wordId) });
    const mine = (position: number) => tokenAt[position] === null || winners.get(tokenAt[position]!)?.choice === choice;
    const uses: { choice: PresenterReadingChoiceV2; use: PresenterReadingUse; tokenAt: (string | null)[] }[] = [];
    for (let from = choice.words.from; from <= choice.words.to; from += 1) {
      if (!mine(from)) continue;
      let to = from;
      while (to < choice.words.to && mine(to + 1)) to += 1;
      if (tokenAt.slice(from, to + 1).some((token) => token !== null)) uses.push({ choice, use: { readingId: reading.id, words, from, to }, tokenAt });
      from = to;
    }
    return uses;
  });
}

/**
 * Where in the sentence each span's words start. A word typed back has a new
 * ID and no link of its own, so it goes with the span that lost a word there.
 */
function spanStarts(sentence: PresenterSentence, spans: readonly { from: number; to: number; tokenAt: readonly (string | null)[] }[]): number[] {
  const { words } = sentence;
  const linked = new Set(spans.flatMap(({ from, to, tokenAt }) => tokenAt.slice(from, to + 1)));
  return spans.map(({ from, to, tokenAt }, index) => {
    if (index === 0) return 0;
    const mine = tokenAt.slice(from, to + 1);
    let start = words.findIndex((word) => mine.includes(word.wordId));
    for (let lost = mine.indexOf(words[start]!.wordId); lost > 0 && start > 0 && !linked.has(words[start - 1]!.wordId); lost -= 1) start -= 1;
    return start;
  });
}

function piecesOf(
  script: PresenterScript, sentence: PresenterSentence, number: number, uses: ReturnType<typeof chosenUses>, catalogue: Catalogue,
): Piece[] | null {
  // One reading can be chosen for two copies of a line, so uses are told apart by the words they stand on.
  const placed = uses.flatMap((source) => {
    const { from, to } = source.use;
    const at = sentence.words.findIndex((word) => source.tokenAt.slice(from, to + 1).includes(word.wordId));
    return at < 0 ? [] : [{ source, at }];
  }).sort((left, right) => left.at - right.at);
  const match = matchPresenterSentence(script, sentence, placed.map(({ source }) => source.use));
  if (match.kind !== "matches") return null;
  // The match has one piece for each use, in the same order.
  const found = match.pieces.map((piece, index) => ({ ...piece, ...placed[index]!.source, reading: catalogue.readings.get(piece.readingId)! }));
  // Words the presenter left out can't be played by themselves.
  if (found.some((piece) => saidIn(piece).length === 0)) return null;
  const starts = spanStarts(sentence, found);
  return found.map(({ reading, from, to, choice, wordIds }, index): Piece => ({
    reading, from, to, choice, wordIds, rowId: sentence.rowId, sentence: number,
    startTokenId: sentence.words[starts[index]!]!.wordId,
    endTokenId: sentence.words[(starts[index + 1] ?? sentence.words.length) - 1]!.wordId,
  }));
}

/** Does this take read the whole sentence well enough to use? The limits are the take finder's. */
function readOf(script: PresenterScript, sentence: PresenterSentence, take: Take): Read | null {
  const linked = take.readings.filter((reading) => reading.words.some((word) => script.wordPlaces.get(word.wordId)?.sentence === sentence));
  if (linked.length === 0) return null;
  const match = matchPresenterSentence(script, sentence, linked.map((reading) =>
    ({ readingId: reading.id, words: reading.words, from: 0, to: reading.words.length - 1 })));
  if (match.kind !== "matches") return null;
  const spans = match.pieces.map(({ readingId, from, to }): Span => ({ reading: linked.find((reading) => reading.id === readingId)!, from, to }));
  if (spans.some((span) => saidIn(span).length === 0)) return null;
  const words = spans.flatMap(({ reading, from, to }) => reading.words.slice(from, to + 1)
    .map((word, offset) => ({ ...word, asWritten: reading.asWritten[from + offset]! })));
  const text = (parts: (string | undefined)[]) => parts.join(" ");
  // The script may since have been rewritten to what was said; then nothing differs.
  if (sameSpokenWords(text(words.map((word) => word.said)), text(sentence.words.map((word) => word.text)))) {
    return { take, spans, exactStart: true, exactEnd: true };
  }
  const written = words.filter((word) => says(word.text)).map((word) => word.asWritten);
  const lead = written.indexOf(true);
  const trail = written.length - 1 - written.lastIndexOf(true);
  if (lead < 0 || lead >= EDGE_WORDS || trail >= EDGE_WORDS || written.filter(Boolean).length < TOLERANCE * written.length) return null;
  return { take, spans, exactStart: lead === 0, exactEnd: trail === 0 };
}

interface ReadScript { lines: Line[]; pictures: Map<string, WordPicture>; rowsNotRead: string[]; notFound: Set<string> }

const activeRows = (document: ScriptDocumentV2): NarrationBlockV2[] => document.activeDraft.blocks.filter((block): block is NarrationBlockV2 =>
  block.type === "narration" && block.state === "active" && block.plainDirection !== true);

function readScript(document: ScriptDocumentV2, catalogue: Catalogue, before?: PresenterScript): ReadScript {
  const active = activeRows(document);
  const rows = active.filter((row) => inspectStageDirectionsV2(row).issues.length === 0);
  const script = presenterScript(rows, before);
  const pictures = wordPictures(document);
  const notFound = new Set<string>();
  const takesOf = new Map<PresenterSentence, Set<Take>>();
  for (const take of catalogue.candidates) {
    for (const word of take.readings.flatMap((reading) => reading.words)) {
      const sentence = script.wordPlaces.get(word.wordId)?.sentence;
      if (sentence) takesOf.set(sentence, (takesOf.get(sentence) ?? new Set()).add(take));
    }
  }
  const lines = rows.flatMap((row): Line[] => {
    const uses = chosenUses(row, script, catalogue, notFound);
    const winners = presenterWordChoicesV2(row);
    return script.sentences.filter((sentence) => sentence.rowId === row.id && sentence.spoken.length > 0).map((sentence, index): Line => ({
      row, number: index + 1, sentence,
      choices: [...new Set(sentence.words.flatMap((word) => winners.get(word.wordId)?.choice ?? []))],
      pieces: piecesOf(script, sentence, index + 1, uses, catalogue),
      reads: [...takesOf.get(sentence) ?? []].flatMap((take) => readOf(script, sentence, take) ?? []),
      onCamera: sentence.words.some((word) => (pictures.get(word.wordId) ?? UNKNOWN).shows === "on_camera"),
    }));
  });
  return { lines, pictures, rowsNotRead: active.filter((row) => !rows.includes(row)).map((row) => row.id), notFound };
}

const firstToken = (line: Line): string => line.sentence.words[0]!.wordId;
const lastToken = (line: Line): string => line.sentence.words.at(-1)!.wordId;

// ---- suggestions -----------------------------------------------------------

interface Suggested { read: Read; whole: boolean }

/** On camera, sound without a picture is a last resort. */
const withPicture = (reads: readonly Read[], onCamera: boolean): readonly Read[] => {
  const pictured = onCamera ? reads.filter((read) => read.take.hasPicture) : reads;
  return pictured.length > 0 ? pictured : reads;
};

const isClean = (edges: readonly PresenterEdge[]): boolean => edges.every((edge) => edge.uncertain === null);
const canCut = (edges: readonly PresenterEdge[]): boolean => edges.every((edge) => !edge.cannotCut);

/** The sides of these spans that would really be cut, given what plays before and after them. */
function cutEdges(spans: readonly Span[], before: Span | undefined, after: Span | undefined): PresenterEdge[] {
  return spans.flatMap((span, index) => {
    const previous = spans[index - 1] ?? before;
    const following = spans[index + 1] ?? after;
    return [
      ...previous && runsOn(previous, span) ? [] : [edgeOf(span, "start")],
      ...following && runsOn(span, following) ? [] : [edgeOf(span, "end")],
    ];
  });
}

/**
 * VERA's suggestion for a row's undecided sentences, by the take finder's own
 * rule (`_best` and `build_takes` in `presenter_takes.py`) across every
 * recording: the latest clean read of the whole row; otherwise, sentence by
 * sentence, the latest usable read, staying with the take in hand where a
 * change would show on camera. Beside sentences the editor chose, a whole read
 * fills each gap, but the chosen take goes on where leaving it would show.
 */
function suggestRow(lines: readonly Line[], pictures: ReadonlyMap<string, WordPicture>): (Suggested | null)[] {
  const undecided = (index: number) => lines[index]?.choices.length === 0;
  if (!lines.some((_line, index) => undecided(index))) return lines.map(() => null);
  const readsBy = (take: Take, from: number, to: number): Read[] | null => {
    const reads = lines.slice(from, to + 1).map((line) => line.reads.find((read) => read.take === take));
    return reads.every((read) => read !== undefined) ? reads : null;
  };
  /** What would play for a sentence: the editor's choice, or else the suggestion. */
  const spansAt = (result: readonly (Suggested | null)[], index: number): readonly Span[] =>
    (undecided(index) ? result[index]?.read.spans : lines[index]?.pieces) ?? [];
  const impossible = (result: readonly (Suggested | null)[]): number[] => result.flatMap((item, index) =>
    item && !canCut(cutEdges(item.read.spans, spansAt(result, index - 1).at(-1), spansAt(result, index + 1)[0])) ? [index] : []);

  const onCamera = lines.some((line) => line.onCamera);
  /** The best read for a gap between chosen sentences; null when no whole read of the row can fill it. */
  const fill = (from: number, to: number) => {
    const beside = [{ join: from, piece: lines[from - 1]?.pieces?.at(-1) }, { join: to + 1, piece: lines[to + 1]?.pieces?.[0] }]
      .flatMap(({ join, piece }) => piece?.reading.hasPicture && joinShows(lines, pictures, join) ? [piece.reading.takeId] : []);
    const found = lines[from]!.reads.flatMap(({ take }) => {
      const whole = readsBy(take, 0, lines.length - 1);
      const reads = whole ?? (beside.includes(take.takeId) ? readsBy(take, from, to) : null);
      if (!reads || (onCamera && !take.hasPicture)) return [];
      const result = lines.map((line, index): Suggested | null =>
        index >= from && index <= to ? { read: line.reads.find((read) => read.take === take)!, whole: whole !== null } : null);
      return impossible(result).length > 0 ? [] : [{
        take, result, whole: whole !== null, changes: beside.filter((takeId) => takeId !== take.takeId).length,
        exact: reads[0]!.exactStart && reads.at(-1)!.exactEnd,
        clean: isClean([edgeOf(reads[0]!.spans[0]!, "start"), edgeOf(reads.at(-1)!.spans.at(-1)!, "end")]),
      }];
    });
    if (!found.some((read) => read.whole)) return null;
    const fewest = Math.min(...found.map((read) => read.changes));
    let pool = found.filter((read) => read.changes === fewest);
    if (pool.some((read) => read.whole)) pool = pool.filter((read) => read.whole);
    if (pool.some((read) => read.exact)) pool = pool.filter((read) => read.exact);
    return pool.findLast((read) => read.clean) ?? pool.at(-1)!;
  };
  const fills = lines.flatMap((_line, from) => {
    if (!undecided(from) || undecided(from - 1)) return [];
    let to = from;
    while (undecided(to + 1)) to += 1;
    return [fill(from, to)];
  });
  if (fills.every((read) => read !== null)) {
    const whole = fills.every((read) => read.whole && read.take === fills[0]!.take);
    return lines.map((_line, index) => {
      const item = fills.find((read) => read.result[index])?.result[index];
      return item ? { ...item, whole } : null;
    });
  }

  // A read that would need a cut nobody can make is set aside, and the row worked out again without it.
  const setAside = new Set<Read>();
  for (;;) {
    const result = suggestSentences(lines, pictures, setAside, undecided, readsBy, spansAt);
    const failed = impossible(result);
    if (failed.length === 0) return result;
    for (const index of failed) setAside.add(result[index]!.read);
  }
}

/** Would a change of take going into this sentence show? */
const joinShows = (lines: readonly Line[], pictures: ReadonlyMap<string, WordPicture>, index: number): boolean =>
  ![lastToken(lines[index - 1]!), firstToken(lines[index]!)].some((token) => (pictures.get(token) ?? UNKNOWN).shows === "visual");

function suggestSentences(
  lines: readonly Line[], pictures: ReadonlyMap<string, WordPicture>, setAside: ReadonlySet<Read>, undecided: (index: number) => boolean,
  readsBy: (take: Take, from: number, to: number) => Read[] | null,
  spansAt: (result: readonly (Suggested | null)[], index: number) => readonly Span[],
): (Suggested | null)[] {
  const result = lines.map((): Suggested | null => null);
  let inHand: string | null = null;
  lines.forEach((line, index) => {
    if (!undecided(index)) {
      inHand = line.pieces?.at(-1)!.reading.takeId ?? null;
      return;
    }
    const pool = withPicture(line.reads.filter((read) => !setAside.has(read)), line.onCamera);
    let pick = pool.findLast((read) => read.exactStart && read.exactEnd) ?? pool.at(-1);
    if (inHand !== null && joinShows(lines, pictures, index)) pick = pool.find((read) => read.take.takeId === inHand) ?? pick;
    result[index] = pick ? { read: pick, whole: false } : null;
    inHand = pick?.take.takeId ?? null;
  });

  // A stretch that can't be cut cleanly gives way to the latest other read of all of it that can.
  for (let from = 0; from < lines.length; from += 1) {
    const take = result[from]?.read.take;
    if (!take) continue;
    let to = from;
    while (result[to + 1]?.read.take === take) to += 1;
    const first = result[from]!.read.spans[0]!;
    const last = result[to]!.read.spans.at(-1)!;
    const before = spansAt(result, from - 1).at(-1);
    const after = spansAt(result, to + 1)[0];
    const joined = (before !== undefined && runsOn(before, first)) || (after !== undefined && runsOn(last, after));
    if (!joined && !isClean([edgeOf(first, "start"), edgeOf(last, "end")])) {
      const other = withPicture(lines[from]!.reads, lines.slice(from, to + 1).some((line) => line.onCamera)).flatMap((read) => {
        const reads = read.take === take ? null : readsBy(read.take, from, to);
        return reads && !reads.some((item) => setAside.has(item)) ? [reads] : [];
      }).findLast((reads) => isClean([edgeOf(reads[0]!.spans[0]!, "start"), edgeOf(reads.at(-1)!.spans.at(-1)!, "end")]));
      other?.forEach((read, offset) => { result[from + offset] = { read, whole: false }; });
    }
    from = to;
  }
  return result;
}

function usesOf(line: Line, read: Read): PresenterSuggestedUse[] {
  const { words } = line.sentence;
  const here = new Set(words.map((word) => word.wordId));
  const spans = read.spans.map((span) => ({ ...span, tokenAt: span.reading.words.map((word) => here.has(word.wordId) ? word.wordId : null) }));
  const starts = spanStarts(line.sentence, spans);
  return spans.map(({ reading, from, to, tokenAt }, index) => ({
    sentence: line.number, takeId: read.take.takeId, takeNumber: read.take.number, readingId: reading.id, from, to,
    startTokenId: words[starts[index]!]!.wordId, endTokenId: words[(starts[index + 1] ?? words.length) - 1]!.wordId,
    wordIds: tokenAt.slice(from, to + 1),
  }));
}

function presenterUseCommand(
  rowId: string, uses: readonly PresenterSuggestedUse[], chosenBy: "editor" | "suggestion", newId: () => string,
): PresenterChoicesCommandV2 {
  const readings = uses.map(({ startTokenId, endTokenId, readingId, from, to, wordIds }) => ({
    kind: "use_reading" as const, rowId, id: newId(), words: { startTokenId, endTokenId }, readingId, from, to, wordIds, chosenBy,
  }));
  const shortlist = [...new Set(uses.map(use => use.takeId))].map(takeId => ({
    kind: "set_shortlist" as const, rowId, takeId, shortlisted: true,
  }));
  return { kind: "edit_presenter_choices", changes: [...readings, ...shortlist] };
}

// ---- what plays ------------------------------------------------------------

/** Footage without a cut in it. `playsOn`: it follows the one before without a break. */
interface Stretch { pieces: Piece[] | null; line: Line; playsOn: boolean }

/**
 * A cut is a change of take, a jump inside one, or the edit between two rows,
 * even where the recording runs on there. Only one take split by a row break
 * plays straight across it, unless another row plays between.
 */
function stretchesOf(lines: readonly Line[], apart: ReadonlyMap<string, Between>): Stretch[] {
  const stretches: Stretch[] = [];
  for (const line of lines) {
    if (!line.pieces) stretches.push({ pieces: null, line, playsOn: false });
    for (const piece of line.pieces ?? []) {
      const last = stretches.at(-1);
      const before = last?.pieces?.at(-1);
      const newRow = before !== undefined && before.rowId !== piece.rowId;
      const playsOn = before !== undefined && !(newRow && apart.has(piece.rowId)) && runsOn(before, piece);
      if (playsOn && !(newRow && before.reading.takeId !== piece.reading.takeId)) last!.pieces!.push(piece);
      else stretches.push({ pieces: [piece], line, playsOn });
    }
  }
  return stretches;
}

/** What plays in one go, across the cuts where the footage runs on. */
function unbroken(stretches: readonly Stretch[]): Stretch[] {
  const result: Stretch[] = [];
  for (const { pieces, line, playsOn } of stretches) {
    if (playsOn) result.at(-1)!.pieces!.push(...pieces!);
    else result.push({ pieces: pieces && [...pieces], line, playsOn });
  }
  return result;
}

function playOf(stretch: Stretch, sources?: WeakMap<PresenterPiece, Piece>): PresenterPlay {
  const { pieces, line } = stretch;
  if (!pieces) return { kind: "temp_narration", rowId: line.row.id, sentence: line.number, startTokenId: firstToken(line), endTokenId: lastToken(line) };
  const { reading } = pieces[0]!;
  const start = edgeOf(pieces[0]!, "start");
  const end = edgeOf(pieces.at(-1)!, "end");
  return {
    kind: "take", takeId: reading.takeId, takeNumber: reading.takeNumber, recordingId: reading.recordingId, hasPicture: reading.hasPicture,
    start, end, durationMs: start.frame === null || end.frame === null ? null : (end.frame - start.frame) * reading.frameMs,
    pieces: pieces.map((piece) => {
      const result = {
        rowId: piece.rowId, sentence: piece.sentence, startTokenId: piece.startTokenId, endTokenId: piece.endTokenId,
        takeId: piece.reading.takeId, takeNumber: piece.reading.takeNumber, readingId: piece.reading.id, from: piece.from, to: piece.to,
        choiceId: piece.choice.id, chosenBy: piece.choice.chosenBy,
      };
      sources?.set(result, piece);
      return result;
    }),
  };
}

/** What each word that says something is saved as using, in script order: how a cut's record names its two sides. */
function savedReadings(rows: readonly NarrationBlockV2[]) {
  const words = rows.flatMap((row) => {
    const chosen = presenterWordChoicesV2(row);
    return row.tokens.filter((token) => token.spoken !== false && says(token.value))
      .map((token) => ({ tokenId: token.id, readingId: chosen.get(token.id)?.choice.readingId ?? null }));
  });
  const places = new Map(words.map((word, index) => [word.tokenId, index]));
  /** At the first of these words that says something. */
  return (tokenIds: readonly string[]): PresenterCutV2["at"] => {
    const tokenId = tokenIds.find((id) => places.has(id)) ?? tokenIds[0]!;
    const index = places.get(tokenId);
    return index === undefined ? { tokenId, fromReadingId: null, toReadingId: null }
      : { tokenId, fromReadingId: words[index - 1]?.readingId ?? null, toReadingId: words[index]!.readingId };
  };
}

const sameCut = (left: PresenterCutV2["at"], right: PresenterCutV2["at"]): boolean =>
  left.tokenId === right.tokenId && left.fromReadingId === right.fromReadingId && left.toReadingId === right.toReadingId;

type Between = "footage" | "unread_row";

/**
 * What plays between a row and the one before it, by the later row's ID. Only
 * rows of footage and narration take time in the build; headings and
 * directions do not. An unread row's words play, but nobody can say how.
 */
function betweenRowsOf(document: ScriptDocumentV2, rowsNotRead: readonly string[]): Map<string, Between> {
  const found = new Map<string, Between>();
  let between: Between | null = null;
  for (const block of document.activeDraft.blocks) {
    if (block.type === "visual_only") between ??= "footage";
    if (block.type !== "narration" || block.state !== "active" || !block.tokens.some((token) => token.spoken !== false)) continue;
    if (rowsNotRead.includes(block.id)) {
      between = "unread_row";
      continue;
    }
    if (between) found.set(block.id, between);
    between = null;
  }
  return found;
}

function cutsOf(
  document: ScriptDocumentV2, rows: readonly NarrationBlockV2[], stretches: readonly Stretch[],
  pictures: ReadonlyMap<string, WordPicture>, apart: ReadonlyMap<string, Between>,
): (PresenterCut | null)[] {
  const atWord = savedReadings(rows);
  const unfilled = unfilledPayloads(document);
  const pictureAt = (tokenId: string) => pictures.get(tokenId) ?? UNKNOWN;
  const side = (piece: Piece | undefined, picture: WordPicture, edge: "start" | "end"): PresenterCutSide | null => piece ? {
    takeId: piece.reading.takeId, takeNumber: piece.reading.takeNumber, recordingId: piece.reading.recordingId, readingId: piece.reading.id,
    hasPicture: piece.reading.hasPicture, framing: picture.framing, framingBy: picture.framingBy,
    tokenId: edge === "start" ? piece.startTokenId : piece.endTokenId, frame: edgeOf(piece, edge).frame,
  } : null;

  return stretches.map((right, index): PresenterCut | null => {
    const left = stretches[index - 1];
    if (!left || (!left.pieces && !right.pieces)) return null;
    const last = left.pieces?.at(-1);
    const first = right.pieces?.[0];
    const after = { rowId: last?.rowId ?? left.line.row.id, sentence: last?.sentence ?? left.line.number };
    const into = { rowId: right.line.row.id, sentence: right.line.number };
    const betweenRows = after.rowId !== into.rowId;
    const spoken = right.line.sentence.words;
    const startsAt = spoken.findIndex((word) => word.wordId === (first?.startTokenId ?? spoken[0]!.wordId));
    const at = atWord(spoken.slice(startsAt).map((word) => word.wordId));
    const before = pictureAt(last?.endTokenId ?? lastToken(left.line));
    const next = pictureAt(spoken[startsAt]!.wordId);
    const from = side(last, before, "end");
    const to = side(first, next, "start");
    const shown = [before.shows, next.shows];
    const other = betweenRows ? apart.get(into.rowId) : undefined;
    const picture = shown.includes("visual") || other === "footage" ? "hidden" : shown.includes("unknown") || other ? "unknown" : "visible";
    const jumps = !right.playsOn && picture === "visible" && from?.hasPicture === true && to?.hasPicture === true && from.framing === to.framing;
    // Two people can decide about one cut at the same instant; `set_cut` puts the records together the same way.
    const record = (right.line.row.presenterCuts ?? []).filter((cut) => sameCut(cut.at, at))
      .toReversed().reduce<Partial<PresenterCutV2>>((all, cut) => ({ ...all, ...cut }), {});
    const covering = record.coverPayloadId;
    return {
      rowId: into.rowId, at, after, into,
      canFlag: at.fromReadingId !== at.toReadingId || presenterCutAppliesV2(document, { id: at.tokenId, at }),
      from, to, betweenRows, playsOn: right.playsOn, picture,
      withinTake: from !== null && from.takeId === to?.takeId,
      insideSentence: !betweenRows && after.sentence === into.sentence,
      jumpCut: !jumps ? null : record.flag ? "flagged" : record.keptJumpCut ? "kept" : "warns",
      flag: record.flag ?? null,
      cover: covering === undefined ? null
        : { payloadId: covering, overTheCut: before.payloadId === covering || next.payloadId === covering, toFill: unfilled.has(covering) },
    };
  });
}

/**
 * Readings in use whose timing is uncertain: a cut that isn't clean, or a first
 * or last word that was never placed exactly, whether it is cut there or plays on.
 */
function timingOf(stretches: readonly Stretch[], cuts: readonly (PresenterCut | null)[]): PresenterTimingIssue[] {
  return stretches.flatMap(({ pieces }, index): PresenterTimingIssue[] => {
    if (!pieces) return [];
    const readings: Piece[][] = [];
    for (const piece of pieces) {
      if (readings.at(-1)?.[0]!.reading === piece.reading) readings.at(-1)!.push(piece);
      else readings.push([piece]);
    }
    return readings.flatMap((parts, order): PresenterTimingIssue[] => {
      const opens = order === 0;
      const closes = order === readings.length - 1;
      const problem = (piece: Piece, side: "start" | "end", isCut: boolean): PresenterTimingReason | null =>
        (isCut ? edgeOf(piece, side).uncertain : null) ?? (edgeWordNotPlaced(piece, side) ? "edge_word_not_placed" : null);
      const found = [
        { piece: parts[0]!, reason: problem(parts[0]!, "start", opens) },
        { piece: parts.at(-1)!, reason: problem(parts.at(-1)!, "end", closes) },
      ].flatMap(({ piece, reason }) => reason === null ? [] : [{ piece, reason }]);
      if (found.length === 0) return [];
      const { piece } = found[0]!;
      const [leading, trailing] = [cuts[index], cuts[index + 1]].map((item) => item?.canFlag ? item : null);
      const cut = opens || !closes ? leading ?? trailing : trailing ?? leading;
      return [{
        rowId: piece.rowId, sentence: piece.sentence, startTokenId: parts[0]!.startTokenId,
        takeNumber: piece.reading.takeNumber, readingId: piece.reading.id,
        choiceIds: [...new Set(parts.map((part) => part.choice.id))], reasons: [...new Set(found.map(({ reason }) => reason))], cut: cut?.at ?? null,
        settled: found.every((item) => item.piece.choice.timingAccepted) ? "accepted" : cut?.flag?.clearedTiming ? "flagged" : null,
      }];
    });
  });
}

// ---- putting it together ---------------------------------------------------

function sentenceRead({ take, spans }: Read): PresenterSentenceRead {
  const sides = [[spans[0]!, "start"], [spans.at(-1)!, "end"]] as const;
  const edges = sides.map(([span, side]) => edgeOf(span, side));
  const reasons = sides.flatMap(([span, side], index): PresenterTimingReason[] => {
    const { uncertain } = edges[index]!;
    return [...uncertain && !uncertain.startsWith("runs_on") ? [uncertain] : [], ...edgeWordNotPlaced(span, side) ? ["edge_word_not_placed" as const] : []];
  });
  return {
    takeId: take.takeId, takeNumber: take.number, recordingId: take.recordingId, hasPicture: take.hasPicture,
    pieces: spans.map(({ reading, from, to }) => ({ readingId: reading.id, from, to })),
    uncertain: [...new Set(reasons)], cannotUse: canCut(edges) ? null : "no_measured_time",
  };
}

function picturesOf(line: Line, pictures: ReadonlyMap<string, WordPicture>): PresenterPicture[] {
  const result: PresenterPicture[] = [];
  let previous: WordPicture | undefined;
  for (const { wordId } of line.sentence.words) {
    const picture = pictures.get(wordId) ?? UNKNOWN;
    if (picture === previous) result.at(-1)!.endTokenId = wordId;
    else {
      const { shows, framing, framingBy, payloadId } = picture;
      result.push({ startTokenId: wordId, endTokenId: wordId, shows, framing, framingBy, payloadId });
    }
    previous = picture;
  }
  return result;
}

function stripOf(lines: readonly Line[], gaps: ReadonlyMap<Line, Gap>, cuts: readonly PresenterCut[]): PresenterStripCell[] {
  const cells: PresenterStripCell[] = [];
  for (const line of lines) {
    const from = line.number;
    const last = cells.at(-1);
    if (!line.pieces) {
      cells.push({ kind: gaps.get(line) ?? "undecided", from, to: from });
      continue;
    }
    const takes = [...new Set(line.pieces.map((piece) => piece.reading.takeNumber))];
    const cut = cuts.some((item) => item.into.sentence === from);
    if (last?.kind === "takes" && !cut && last.takes.length === 1 && takes.length === 1 && last.takes[0] === takes[0]) last.to = from;
    else cells.push({ kind: "takes", from, to: from, takes });
  }
  return cells;
}

function takesOfRow(row: NarrationBlockV2, lines: readonly Line[], catalogue: Catalogue): PresenterRowResult["takes"] {
  const words = new Set(row.tokens.map((token) => token.id));
  const listedId = (takeId: string) => listedTakeId(catalogue, takeId);
  const shortlist = new Set((row.presenterShortlist ?? []).map((take) => listedId(take.id)));
  const using = (takeId: string) => lines.flatMap((line) => line.pieces?.some((piece) => listedId(piece.reading.takeId) === takeId) ? [line.number] : []);
  const found = catalogue.candidates.filter((take) => take.readings.some((reading) => reading.words.some((word) => words.has(word.wordId))));
  const known = new Set(found.map((take) => take.takeId));
  // Older picks and shortlist ticks stay visible even when the latest analysis omits their take.
  const older = new Map(lines.flatMap((line) => line.pieces ?? []).map(({ reading }) => [listedId(reading.takeId), {
    number: reading.takeNumber, recordingId: reading.recordingId,
  }]));
  for (const takeId of shortlist) {
    const take = catalogue.retainedTakes.get(takeId);
    if (take) older.set(takeId, take);
  }
  return [
    ...[...older].filter(([takeId]) => !known.has(takeId)).map(([takeId, take]) => ({
      takeId, number: take.number, recordingId: take.recordingId, reads: using(takeId), inUse: using(takeId), shortlisted: shortlist.has(takeId),
    })),
    ...found.map((take) => ({
      takeId: take.takeId, number: take.number, recordingId: take.recordingId,
      reads: lines.flatMap((line) => line.reads.some((read) => read.take === take) ? [line.number] : []),
      inUse: using(take.takeId), shortlisted: shortlist.has(take.takeId),
    })),
  ];
}

/** The current edit, what needs fixing in it, and VERA's suggested takes. */
export function presenterEdit(document: ScriptDocumentV2, takes: PresenterTakes, options: PresenterEditOptions = {}): PresenterEditResult {
  return editFromCatalogue(document, readCatalogue(takes), options);
}

/** Evaluate the cuts of the proposed edit, including the far side of a join.
 * Sentence timing on its own cannot tell whether a range runs straight through. */
export function presenterChoiceOptions(
  document: ScriptDocumentV2, takes: PresenterTakes, scope: PresenterChoiceScope, newId: () => string,
): PresenterChoiceOptions {
  const { rowId, takeId } = scope;
  const catalogue = readCatalogue(takes);
  const before = readScript(document, catalogue);
  const mine = before.lines.filter(line => line.row.id === rowId);
  const existing = unmeasuredEdges(document, before);
  const listedId = (id: string) => listedTakeId(catalogue, id);
  const listed = new Set(mine[0]?.row.presenterShortlist?.map(take => listedId(take.id)));
  const inUseIds = new Set(mine.flatMap(line => line.pieces?.map(piece => piece.reading.takeId) ?? []));
  const option = (command: PresenterChoicesCommandV2): PresenterChoiceOption | undefined => {
    // Older choices may be in use without an explicit tick. Keep their place in the Shortlist.
    const includes = new Set(command.changes.flatMap(change => change.kind === "set_shortlist" ? [listedId(change.takeId)] : []));
    for (const takeId of inUseIds) if (!listed.has(listedId(takeId)) && !includes.has(listedId(takeId))) {
      command.changes.push({ kind: "set_shortlist", rowId, takeId, shortlisted: true });
      includes.add(listedId(takeId));
    }
    const candidate = structuredClone(document);
    if (applyPresenterChoicesV2(candidate, command, new Set())) return undefined;
    return [...unmeasuredEdges(candidate, readScript(candidate, catalogue))].some(edge => !existing.has(edge))
      ? { reason: "no_measured_time" } : { command };
  };
  if (takeId === undefined) {
    const suggested = suggestRow(mine, before.pictures);
    const uses = mine.flatMap((line, index) => suggested[index] ? usesOf(line, suggested[index].read) : []);
    return uses.length ? { suggested: option(presenterUseCommand(rowId, uses, "suggestion", newId)) } : {};
  }
  const { from, to } = scope;
  const picked = mine.slice(from - 1, to);
  if (from < 1 || to < from || picked.length !== to - from + 1) return {};
  const read = (line: Line) => line.reads.find(item => item.take.takeId === takeId);
  const uses = (lines: Line[]) => lines.flatMap(line => {
    const reading = read(line);
    return reading ? usesOf(line, reading) : [];
  });
  const selected = uses(picked);
  const usesTake = (piece: Piece) => listedId(piece.reading.takeId) === takeId;
  const inUse = picked.every(line => line.pieces?.some(usesTake));
  const result: PresenterChoiceOptions = {};
  const use = (uses: PresenterSuggestedUse[]) => option(presenterUseCommand(rowId, uses, "editor", newId));
  if (inUse) {
    result.clear = option({ kind: "edit_presenter_choices", changes: [{
      kind: "clear_readings", rowId, words: { startTokenId: firstToken(picked[0]!), endTokenId: lastToken(picked.at(-1)!) },
    }] });
  }
  const entirelyInUse = inUse && picked.every(line => line.pieces?.every(usesTake));
  if (entirelyInUse) result.auditionCurrent = true;
  if (!entirelyInUse && picked.every(line => read(line))) result.use = use(selected);
  const whole = uses(mine);
  if (whole.length > selected.length && mine.some(line => read(line) &&
      !line.pieces?.every(usesTake))) result.whole = use(whole);
  return result;
}

function unmeasuredEdges(document: ScriptDocumentV2, { lines, rowsNotRead }: ReadScript): Set<string> {
  return new Set(unbroken(stretchesOf(lines, betweenRowsOf(document, rowsNotRead))).flatMap(({ pieces }) =>
    pieces ? (["start", "end"] as const).flatMap(side => {
      const piece = pieces.at(side === "start" ? 0 : -1)!;
      return edgeOf(piece, side).cannotCut
        ? [JSON.stringify([side, piece.rowId, piece.reading.id, side === "start" ? piece.from : piece.to,
          side === "start" ? piece.startTokenId : piece.endTokenId])] : [];
    }) : []));
}

/** The same edit, with access to the exact catalogue evidence used by that edit. */
export function presenterEditWithSource(
  document: ScriptDocumentV2, takes: PresenterTakes,
  onSourceClock: (recordingId: string, analysisId: string, reading: PublishedReading) => PublishedReading,
  options: PresenterEditOptions = {},
) {
  const catalogue = readCatalogue(takes);
  const sources = new WeakMap<PresenterPiece, Piece>();
  return {
    edit: editFromCatalogue(document, catalogue, options, sources),
    sourceFor: (piece: PresenterPiece) => {
      const source = sources.get(piece)!;
      const { reading } = source;
      const evidence = onSourceClock(reading.recordingId, reading.analysisId, reading.evidence);
      const span = { ...source, reading: { ...reading, evidence } };
      return {
        words: evidence.words,
        wordIds: source.wordIds,
        edge: (side: "start" | "end") => edgeOf(span, side),
        edgeWordIndex: (side: "start" | "end") => edgeWordIndex(span, side),
        startAt: (from: number) => edgeOf({ ...span, from }, "start"),
        writtenWord: (index: number) => reading.words[index]!.text,
      };
    },
  };
}

function editFromCatalogue(
  document: ScriptDocumentV2, catalogue: Catalogue, options: PresenterEditOptions, sources?: WeakMap<PresenterPiece, Piece>,
): PresenterEditResult {
  const { lines, pictures, rowsNotRead, notFound } = readScript(document, catalogue, options.before);
  const wanted = options.rowIds && new Set(options.rowIds);
  const include = (rowId: string) => wanted === undefined || wanted.has(rowId);

  const apart = betweenRowsOf(document, rowsNotRead);
  const stretches = stretchesOf(lines, apart);
  const allCuts = cutsOf(document, activeRows(document), stretches, pictures, apart);
  const cuts = allCuts.filter((cut) => cut !== null && include(cut.rowId)) as PresenterCut[];
  const played = unbroken(stretches);
  // Where the footage runs on, no word can be clipped, however unclean a cut there would be.
  const timing = timingOf(played, allCuts.filter((_cut, index) => !stretches[index]!.playsOn)).filter((issue) => include(issue.rowId));
  const plays = played.filter(({ pieces, line }) => pieces ? pieces.some((piece) => include(piece.rowId)) : include(line.row.id))
    .map((stretch) => playOf(stretch, sources));
  const cannotCut = plays.flatMap((play) => play.kind === "take" ? (["start", "end"] as const).flatMap((side) => {
    const piece = play.pieces.at(side === "start" ? 0 : -1)!;
    return play[side].cannotCut && include(piece.rowId)
      ? [{ rowId: piece.rowId, sentence: piece.sentence, readingId: piece.readingId, side, reason: "no_measured_time" as const }] : [];
  }) : []);

  const suggestions: PresenterSuggestion[] = [];
  const pickups: PresenterEditResult["pickups"] = [];
  const toFix: PresenterToFix[] = [];
  const rows: PresenterRowResult[] = [];
  const recordingsPending = options.recordingsNeedAttention === true || catalogue.anyUnsettled;

  for (const row of activeRows(document)) {
    const mine = lines.filter((line) => line.row === row);
    if (!include(row.id) || mine.length === 0) continue;
    const suggested = suggestRow(mine, pictures);
    const uses = mine.flatMap((line, index) => suggested[index] ? usesOf(line, suggested[index].read) : []);
    if (uses.length > 0) {
      const whole = suggested.find((item) => item?.whole)?.read.take;
      suggestions.push({ rowId: row.id, wholeRow: whole ? { takeId: whole.takeId, takeNumber: whole.number } : null, uses });
    }

    const rowTakes = takesOfRow(row, mine, catalogue);
    const sentences = mine.map((line): PresenterSentenceResult => ({
      sentence: line.number, startTokenId: firstToken(line), endTokenId: lastToken(line),
      state: line.pieces ? "plays" : line.choices.length > 0 ? "changed" : "none",
      choices: line.choices.map(({ id, readingId, chosenBy }) => ({ id, readingId, chosenBy })),
      readBy: line.reads.map(sentenceRead), pictures: picturesOf(line, pictures),
    }));

    // To fix speaks only for what was imported: no takes at all proves nothing while a recording is still waiting.
    const canTell = catalogue.anyTakes && (rowTakes.length > 0 || !recordingsPending);
    const started = mine.some((line) => line.choices.length > 0);
    const gaps = new Map(mine.flatMap((line, index): [Line, Gap][] => {
      if (line.pieces) return [];
      const usable = suggested[index] !== null || sentences[index]!.readBy.some((read) => read.cannotUse === null);
      return [[line, !usable && canTell ? "missing" : usable && started && options.rowInHand !== row.id ? "no_take_chosen" : "undecided"]];
    }));
    const rowCuts = cuts.filter((cut) => cut.rowId === row.id);
    const rowTiming = timing.filter((issue) => issue.rowId === row.id && issue.settled === null);
    for (const line of mine) {
      const add = (kind: PresenterToFix["kind"], tokenId: string) => toFix.push({
        id: JSON.stringify([kind, row.id, tokenId]), kind, rowId: row.id, sentence: line.number,
      });
      for (const cut of rowCuts) if (cut.into.sentence === line.number && cut.jumpCut === "warns") add("jump_cut", cut.at.tokenId);
      const gap = gaps.get(line);
      if (gap && gap !== "undecided") add(gap, firstToken(line));
      for (const issue of rowTiming) if (issue.sentence === line.number) add("uncertain_timing", issue.startTokenId);
    }

    const rowPickups = (row.presenterPickups ?? []).flatMap((pickup) => {
      const words = new Set(presenterRunTokenIdsV2(row, pickup.words));
      const marked = mine.filter((line) => line.sentence.words.some((word) => words.has(word.wordId))).map((line) => line.number);
      return marked.length > 0 ? [{ id: pickup.id, rowId: row.id, sentences: marked, note: pickup.note }] : [];
    }).sort((left, right) => left.sentences[0]! - right.sentences[0]!);
    pickups.push(...rowPickups);

    const count = (kind: Gap) => [...gaps.values()].filter((gap) => gap === kind).length;
    const missing = count("missing");
    const noTakeChosen = count("no_take_chosen");
    const jumpCuts = rowCuts.filter((cut) => cut.jumpCut === "warns").length;
    const allChosen = mine.every((line) => line.pieces !== null);
    rows.push({
      rowId: row.id, sentences, strip: stripOf(mine, gaps, rowCuts), cuts: rowCuts, takes: rowTakes,
      mark: missing + noTakeChosen + jumpCuts > 0 ? "warning" : allChosen ? "ok" : null,
      allChosen, fromSuggestions: mine.some((line) => line.pieces?.some((piece) => piece.choice.chosenBy === "suggestion")),
      missing, noTakeChosen, jumpCuts, uncertainTiming: rowTiming.length, pickups: rowPickups.length,
    });
  }
  return {
    plays, cuts, flags: cuts.filter((cut) => cut.flag !== null), timing, cannotCut, toFix, pickups, suggestions, rows,
    nothingRecorded: !catalogue.anyTakes, readingsNotFound: [...notFound], rowsNotRead,
  };
}

/** The rows with any take from one shoot day, for `rowIds`. Their takes from every other day still compete. */
export function presenterRowsShotOn(document: ScriptDocumentV2, takes: PresenterTakes, shotOn: string): string[] {
  const days = new Map(takes.recordings.map((recording) => [recording.recordingId, recording.shotOn]));
  const words = new Set(readCatalogue(takes).takes.filter((take) => days.get(take.recordingId) === shotOn)
    .flatMap((take) => take.readings.flatMap((reading) => reading.words.map((word) => word.wordId))));
  return activeRows(document).filter((row) => row.tokens.some((token) => words.has(token.id))).map((row) => row.id);
}

export interface PresenterJumpCutSettings {
  allowJumpCuts: boolean;
  width: number;
  height: number;
}

type FramingChange = Extract<PresenterChoiceChangeV2, { kind: "frame_reading" }>;
type RepairSide = "before" | "after";

function cutFramingChoices(document: ScriptDocumentV2, edit: PresenterEditResult, cut: PresenterCut,
  takes: PresenterTakes, settings: PresenterJumpCutSettings) {
  return (["after", "before"] as const).flatMap(side => {
    const after = side === "after";
    const view = after ? cut.to : cut.from;
    const { rowId } = after ? cut.into : cut.after;
    if (!view?.framing) return [];
    const play = edit.plays.find(play => play.kind === "take" &&
      play.pieces.some(piece => (after ? piece.startTokenId : piece.endTokenId) === view.tokenId));
    if (play?.kind !== "take") return [];
    const row = document.activeDraft.blocks.find(row => row.id === rowId);
    if (row?.type !== "narration") return [];
    const words = presenterWordsInOrder(row);
    const pieces = play.pieces.filter(piece => piece.rowId === rowId);
    const shots = edit.rows.find(row => row.rowId === rowId)?.sentences.flatMap(sentence => sentence.pictures) ?? [];
    const here = words.indexOf(view.tokenId);
    const shot = shots.findIndex(picture => words.indexOf(picture.startTokenId) <= here && here <= words.indexOf(picture.endTokenId));
    if (shot < 0 || !pieces.length) return [];
    const framing: OnCameraFramingV2 = view.framing === "wide" ? "tight" : "wide";
    const size = takes.recordings.find(item => item.recordingId === view.recordingId)?.pictureSize;
    const tooSmall = framing === "tight" && !!size && size.width <= settings.width && size.height <= settings.height;
    const fits = framing === "wide" || !!size && !tooSmall;
    const sameShot = (picture: PresenterPicture) => picture.shows === "on_camera" &&
      picture.framing === view.framing && picture.framingBy === view.framingBy;
    let edge = shot;
    const direction = after ? 1 : -1;
    while (shots[edge + direction] && sameShot(shots[edge + direction]!)) edge += direction;
    const start = after ? here : Math.max(words.indexOf(shots[edge]!.startTokenId), words.indexOf(pieces[0]!.startTokenId));
    const end = after ? Math.min(words.indexOf(shots[edge]!.endTokenId), words.indexOf(pieces.at(-1)!.endTokenId)) : here;
    const wordsToFrame = { startTokenId: words[start]!, endTokenId: words[end]! };
    const change: FramingChange = { kind: "frame_reading", rowId, words: wordsToFrame, framing, by: "vera" };
    return [{ side, framing, tooSmall, fits, byHand: view.framingBy === "hand", change }];
  });
}

function presenterWordsInOrder(row: NarrationBlockV2): string[] {
  return presenterScript([row]).sentences.flatMap(sentence => sentence.words.map(word => word.wordId));
}

function changedPresenterEdit(document: ScriptDocumentV2, takes: PresenterTakes, command: PresenterChoicesCommandV2) {
  const candidate = structuredClone(document);
  if (applyPresenterChoicesV2(candidate, command, new Set())) return;
  return { document: candidate, edit: presenterEdit(candidate, takes) };
}

const choiceCommand = (changes: PresenterChoiceChangeV2[]): PresenterChoicesCommandV2 => ({ kind: "edit_presenter_choices", changes });
const warningsOf = (edit: PresenterEditResult) => edit.cuts.filter(cut => cut.jumpCut === "warns");

function tryFraming(document: ScriptDocumentV2, takes: PresenterTakes, edit: PresenterEditResult,
  cut: PresenterCut, change: FramingChange) {
  const command = choiceCommand([change]);
  const next = changedPresenterEdit(document, takes, command);
  if (!next) return;
  const before = warningsOf(edit);
  const remaining = warningsOf(next.edit);
  if (remaining.some(other => sameCut(other.at, cut.at) || !before.some(known => sameCut(known.at, other.at)))) return;
  return { ...next, command };
}

/** Add framing to the same saved action, solely for jump cuts created by this choice. */
export function avoidNewPresenterJumpCuts(document: ScriptDocumentV2, takes: PresenterTakes, command: PresenterChoicesCommandV2,
  settings: PresenterJumpCutSettings): PresenterChoicesCommandV2 {
  if (settings.allowJumpCuts || !command.changes.some(change => change.kind === "use_reading")) return command;
  return frameNewPresenterCuts(document, takes, command, settings, "vera") ?? command;
}

/** A manual audition is offered only when Tight resolves every new jump in this choice. */
export function presenterChoiceWithTight(document: ScriptDocumentV2, takes: PresenterTakes, command: PresenterChoicesCommandV2,
  settings: PresenterJumpCutSettings): PresenterChoicesCommandV2 | undefined {
  return frameNewPresenterCuts(document, takes, command, settings, "hand");
}

function frameNewPresenterCuts(document: ScriptDocumentV2, takes: PresenterTakes, command: PresenterChoicesCommandV2,
  settings: PresenterJumpCutSettings, by: "hand" | "vera"): PresenterChoicesCommandV2 | undefined {
  const before = warningsOf(presenterEdit(document, takes));
  let current = changedPresenterEdit(document, takes, command);
  if (!current) return;
  const changes = [...command.changes];
  for (const cut of warningsOf(current.edit)) {
    if (before.some(old => sameCut(old.at, cut.at)) || !warningsOf(current.edit).some(item => sameCut(item.at, cut.at))) continue;
    const choices = cutFramingChoices(current.document, current.edit, cut, takes, settings);
    // Audition the new reading in Tight first, leaving the surrounding edit alone where possible.
    if (by === "hand" && !command.changes.some(change => change.kind === "use_reading" &&
      change.readingId === cut.to?.readingId)) choices.reverse();
    for (const offer of choices) {
      if (!offer.fits || offer.byHand || by === "hand" && offer.framing !== "tight") continue;
      const change = { ...offer.change, by };
      const next = tryFraming(current.document, takes, current.edit, cut, change);
      if (!next) continue;
      changes.push(change);
      current = next;
      break;
    }
  }
  if (changes.length === command.changes.length || by === "hand" &&
    warningsOf(current.edit).some(cut => !before.some(old => sameCut(old.at, cut.at)))) return;
  return choiceCommand(changes);
}

export interface PresenterCutRepairs {
  reading?: { takeNumber: number; from: number; to: number; command: PresenterChoicesCommandV2 };
  framing: { side: RepairSide; framing: OnCameraFramingV2; command: PresenterChoicesCommandV2 }[];
  release?: PresenterChoicesCommandV2;
  cover?: PresenterChoicesCommandV2;
  keep?: PresenterChoicesCommandV2;
  reason?: "size" | "hand" | "size_and_hand";
}

function readThroughCut(document: ScriptDocumentV2, takes: PresenterTakes, edit: PresenterEditResult, cut: PresenterCut,
  settings: PresenterJumpCutSettings, newId: () => string): PresenterCutRepairs["reading"] {
  const from = cut.after.sentence, to = cut.into.sentence;
  const first = edit.rows.find(row => row.rowId === cut.after.rowId)!.sentences[from - 1]!;
  const last = edit.rows.find(row => row.rowId === cut.into.rowId)!.sentences[to - 1]!;
  const ranges = cut.betweenRows ? [
    { rowId: cut.after.rowId, from, to: from }, { rowId: cut.into.rowId, from: to, to },
  ] : [{ rowId: cut.rowId, from, to }];
  for (const read of first.readBy.toReversed()) {
    if (!read.hasPicture || !last.readBy.some(other => other.takeId === read.takeId)) continue;
    const options = ranges.map(range => presenterChoiceOptions(document, takes, { ...range, takeId: read.takeId }, newId));
    if (options.some(option => !option.auditionCurrent && (!option.use || !("command" in option.use)))) continue;
    const changes = options.flatMap(({ use }) => use && "command" in use ? use.command.changes : []);
    if (!changes.length) continue;
    const command = avoidNewPresenterJumpCuts(document, takes, choiceCommand(changes), settings);
    const next = changedPresenterEdit(document, takes, command);
    if (next && !next.edit.cuts.some(other => other.at.tokenId === cut.at.tokenId && !other.playsOn)) {
      return { takeNumber: read.takeNumber, from, to, command };
    }
  }
}

function coverRange(document: ScriptDocumentV2, edit: PresenterEditResult, cut: PresenterCut) {
  const row = document.activeDraft.blocks.find(row => row.id === cut.rowId);
  if (row?.type !== "narration") return;
  const words = presenterWordsInOrder(row);
  const pictures = edit.rows.find(row => row.rowId === cut.rowId)!.sentences.flatMap(sentence => sentence.pictures);
  const camera = new Set(pictures.filter(picture => picture.shows === "on_camera").flatMap(picture =>
    words.slice(words.indexOf(picture.startTokenId), words.indexOf(picture.endTokenId) + 1)));
  const at = words.indexOf(cut.at.tokenId);
  if (!camera.has(words[at]!)) return;
  let start = at, end = at;
  while (start > Math.max(0, at - 3) && camera.has(words[start - 1]!)) start--;
  while (end < Math.min(words.length - 1, at + 2) && camera.has(words[end + 1]!)) end++;
  return { startTokenId: words[start]!, endTokenId: words[end]! };
}

/** Offers are proved against the same saved script and recordings as the player. */
export function presenterCutRepairs(document: ScriptDocumentV2, takes: PresenterTakes, edit: PresenterEditResult, cut: PresenterCut,
  settings: PresenterJumpCutSettings, newId: () => string): PresenterCutRepairs {
  const repairs: PresenterCutRepairs = { framing: [] };
  if (cut.jumpCut !== "warns") return repairs;
  const reading = readThroughCut(document, takes, edit, cut, settings, newId);
  if (reading) repairs.reading = reading;
  const candidates = cutFramingChoices(document, edit, cut, takes, settings);
  for (const offer of candidates) {
    if (!offer.fits) continue;
    const { side, framing, change } = offer;
    if (offer.byHand) {
      const released = tryFraming(document, takes, edit, cut, { ...change, by: "released" });
      if (released && !repairs.release) repairs.release = released.command;
    } else {
      const tried = tryFraming(document, takes, edit, cut, { ...change, by: "hand" });
      if (tried) repairs.framing.push({ side, framing, command: tried.command });
    }
  }
  if (repairs.framing.length === 0) {
    const size = candidates.some(offer => offer.tooSmall), hand = candidates.some(offer => offer.byHand);
    if (candidates.length === 2 && candidates.every(offer => offer.tooSmall || offer.byHand)) {
      repairs.reason = size && hand ? "size_and_hand" : size ? "size" : "hand";
    }
  }
  if (cut.canFlag) {
    const basis = { rowId: cut.rowId, at: cut.at };
    const words = coverRange(document, edit, cut);
    if (words) {
      const cover = choiceCommand([{ ...basis, kind: "cover_cut", id: newId(), slotId: newId(), coverPayloadId: newId(), words }]);
      if (changedPresenterEdit(document, takes, cover)) repairs.cover = cover;
    }
    repairs.keep = choiceCommand([{ ...basis, kind: "set_cut", id: newId(), keptJumpCut: true }]);
  }
  return repairs;
}
