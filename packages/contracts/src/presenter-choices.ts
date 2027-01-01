import type { AuthoringDiagnosticV2 } from "./authoring-v2.js";
import { derivedCoverageIdV2, isCoverageRefusalV2, setOnCameraFramingRangeV2, type OnCameraFramingV2 } from "./authoring-v2-coverage.js";
import { addVisualOnSelectionV2, deleteVisualV2 } from "./authoring-v2-visual-lifecycle.js";
import { markStashOriginEditedV2 } from "./authoring-v2-stash-origin.js";
import { inspectStageDirectionsV2 } from "./authoring-v2-stage-directions.js";
import type {
  NarrationBlockV2, NarrationToken, PresenterCutV2, PresenterPickupV2, PresenterReadingChoiceV2,
  PresenterRemovedSentenceV2, PresenterRemovedReadingV2, PresenterShortlistedTakeV2, ScriptDocumentV2,
} from "./generated/contracts-v2.js";
import { presenterScript, spokenWords } from "./presenter-sentences.js";

/**
 * Which take the editor chose for each run of words, saved on narration rows.
 *
 * - An item covers a run of words, never "a sentence", so punctuation edits
 *   change nothing saved and one item can span sentences.
 * - Words are followed by their IDs. Each item keeps a short mark for every
 *   word, so it still knows which reading word is which after other words were
 *   typed or deleted around them, including by a live merge.
 * - A word missing from the script means "changed since". It is never invalid
 *   and never removes a choice.
 * - Choosing a take does not change `row.version`: the words did not change,
 *   and the compiler treats a new row version as stale narration timing.
 *
 * Every place that moves, removes or replaces a row's words goes through
 * `movePresenterChoicesV2` or `settlePresenterChoicesV2`, and
 * `lostPresenterChoicesV2` refuses an edit that would still drop one.
 */

type Row = NarrationBlockV2;
type Problem = AuthoringDiagnosticV2;
type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];

interface Lists {
  presenterReadings: PresenterReadingChoiceV2[];
  presenterPickups: PresenterPickupV2[];
  presenterCuts: PresenterCutV2[];
  presenterShortlist: PresenterShortlistedTakeV2[];
  presenterRemoved: PresenterRemovedSentenceV2[];
}

export const PRESENTER_CHOICE_FIELDS = [
  "presenterReadings", "presenterPickups", "presenterCuts", "presenterShortlist", "presenterRemoved",
] as const satisfies readonly (keyof Lists)[];

const MARK = 4;
const NO_WORD = "----";

/** True when the row holds anything the editor chose about takes. Such a row is not empty. */
export function hasPresenterChoicesV2(row: object): boolean {
  return PRESENTER_CHOICE_FIELDS.some((field) => ((row as Partial<Lists>)[field]?.length ?? 0) > 0);
}

/** A copy of a row starts unrecorded; nobody has chosen a take for it. */
export function withoutPresenterChoicesV2<T extends object>(row: T): T {
  const copy = { ...row };
  for (const field of PRESENTER_CHOICE_FIELDS) delete (copy as Partial<Lists>)[field];
  return copy;
}

function listsOf(row: Row): Lists {
  return Object.fromEntries(PRESENTER_CHOICE_FIELDS.map((field) => [field, [...row[field] ?? []]])) as unknown as Lists;
}

/**
 * Never writes an empty list, so a script without choices keeps today's saved
 * bytes. Part IDs are derived, so dividing twice or merging two people's edits
 * can bring one ID back; the later item then gets another, and none is refused.
 */
function writeLists(row: Row, lists: Partial<Lists>): void {
  for (const field of PRESENTER_CHOICE_FIELDS) {
    const items = lists[field];
    if (items === undefined) continue;
    if (items.length > 0) (row as Record<string, unknown>)[field] = field === "presenterShortlist" ? items : distinct(items);
    else delete row[field];
  }
}

function distinct<T extends { id: string }>(items: readonly T[]): T[] {
  const used = new Set<string>();
  return items.map((item) => {
    let { id } = item;
    while (used.has(id)) id = partId(id, "again");
    used.add(id);
    return id === item.id ? item : { ...item, id };
  });
}

// ---- words -----------------------------------------------------------------

/** Four base-36 characters for a word ID. Only compared with words of the same row. */
export function presenterWordMarkV2(tokenId: string): string {
  let hash = 2166136261;
  for (let index = 0; index < tokenId.length; index += 1) {
    hash = Math.imul(hash ^ tokenId.charCodeAt(index), 16777619) >>> 0;
  }
  return (hash % 36 ** MARK).toString(36).padStart(MARK, "0");
}

const marksOf = (value: string): string[] => value.match(/.{4}/gu) ?? [];

type Words = { startTokenId: string; endTokenId: string; wordMarks: string; from?: number; to?: number };
interface RunItem { id: string; words: Words }

/** Where each mark, and each whole word ID, stands among a row's words. */
interface MarkIndex { marks: ReadonlyMap<string, readonly number[]>; ids: ReadonlyMap<string, number> }

function markIndex(tokens: readonly NarrationToken[]): MarkIndex {
  const places = new Map<string, number[]>();
  tokens.forEach((token, index) => {
    const mark = presenterWordMarkV2(token.id);
    const found = places.get(mark);
    if (found) found.push(index);
    else places.set(mark, [index]);
  });
  return { marks: places, ids: new Map(tokens.map((token, index) => [token.id, index])) };
}

/**
 * Where each marked word is among the row's words now; null when it is gone.
 * Two words of a row can share a mark, so the search starts at the run's own
 * first word while that word is still there.
 */
function locate(words: Pick<Words, "startTokenId" | "wordMarks">, index: MarkIndex): (number | null)[] {
  let last = (index.ids.get(words.startTokenId) ?? 0) - 1;
  return marksOf(words.wordMarks).map((mark) => {
    const found = index.marks.get(mark)?.find((place) => place > last);
    if (found === undefined) return null;
    last = found;
    return found;
  });
}

/** Part of a run, positions `first` to `last` included. */
function slice(words: Words, places: readonly (number | null)[], tokens: readonly NarrationToken[], first: number, last: number): Words {
  if (first === 0 && last === places.length - 1) return words;
  const here = places.slice(first, last + 1).filter((place) => place !== null);
  const { from } = words;
  return {
    startTokenId: first === 0 && places[0] === null ? words.startTokenId : tokens[here[0]!]!.id,
    endTokenId: last === places.length - 1 && places[last] === null ? words.endTokenId : tokens[here.at(-1)!]!.id,
    ...(from === undefined ? {} : { from: from + first, to: from + last }),
    wordMarks: words.wordMarks.slice(first * MARK, (last + 1) * MARK),
  };
}

const partId = (id: string, startTokenId: string): string => derivedCoverageIdV2(`presenter:${id}:${startTokenId}`);

type Side = "stay" | "go";

/**
 * Divide items by where each of their words goes. A missing word follows the
 * surviving word before it. An item whose words are all missing follows
 * `whenGone`. With `split`, a run also divides where another word lies inside it.
 */
function divide<T extends RunItem>(
  items: readonly T[], tokens: readonly NarrationToken[], side: (token: NarrationToken, index: number) => Side,
  options: { whenGone?: Side; drop?: Side; split?: (left: number, right: number) => boolean } = {},
): Record<Side, T[]> {
  const result: Record<Side, T[]> = { stay: [], go: [] };
  if (items.length === 0) return result;
  const index = markIndex(tokens);
  for (const item of items) {
    const places = locate(item.words, index);
    const firstPlace = places.find((place) => place !== null);
    if (firstPlace === undefined) {
      result[options.whenGone ?? "stay"].push(item);
      continue;
    }
    const parts: { side: Side; first: number; last: number }[] = [];
    let previous: number | null = null;
    places.forEach((place, position) => {
      const open = parts.at(-1);
      const where = place === null ? open?.side ?? side(tokens[firstPlace]!, firstPlace) : side(tokens[place]!, place);
      const divided = place !== null && previous !== null && options.split?.(previous, place) === true;
      if (open?.side === where && !divided) open.last = position;
      else parts.push({ side: where, first: position, last: position });
      if (place !== null) previous = place;
    });
    parts.filter((part) => part.side !== options.drop).forEach((part, order) => {
      const words = slice(item.words, places, tokens, part.first, part.last);
      const whole = words === item.words;
      result[part.side].push(whole ? item : {
        ...item, id: order === 0 ? item.id : partId(item.id, words.startTokenId), words,
      });
    });
  }
  return result;
}

function partition<T>(items: readonly T[], side: (item: T) => Side): Record<Side, T[]> {
  const result: Record<Side, T[]> = { stay: [], go: [] };
  for (const item of items) result[side(item)].push(item);
  return result;
}

const saysNothing = (token: NarrationToken): boolean => token.spoken === false || spokenWords(token.value).length === 0;

/** Put back together neighbouring runs that say the reading's next words, such as after rejoining a split row. */
function rejoin<T extends RunItem>(items: readonly T[], tokens: readonly NarrationToken[], same: (left: T, right: T) => boolean): T[] {
  const result = [...items];
  if (items.length < 2) return result;
  const index = markIndex(tokens);
  const ends = (item: T) => {
    const places = locate(item.words, index).filter((place) => place !== null);
    return places.length === 0 ? null : { first: places[0]!, last: places.at(-1)! };
  };
  for (let left = 0; left < result.length; left += 1) {
    for (let right = 0; right < result.length; right += 1) {
      const a = result[left]!;
      const b = result[right]!;
      if (left === right || !same(a, b)) continue;
      const before = ends(a);
      const after = ends(b);
      if (!before || !after || after.first <= before.last ||
          !tokens.slice(before.last + 1, after.first).every(saysNothing)) continue;
      result[left] = { ...a, words: {
        startTokenId: a.words.startTokenId, endTokenId: b.words.endTokenId,
        ...(a.words.from === undefined ? {} : { from: a.words.from, to: b.words.to }),
        wordMarks: a.words.wordMarks + b.words.wordMarks,
      } };
      result.splice(right, 1);
      if (right < left) left -= 1;
      right = -1;
    }
  }
  return result;
}

const rejoinReadings = (items: readonly PresenterReadingChoiceV2[], tokens: readonly NarrationToken[]) =>
  rejoin(items, tokens, (left, right) => left.readingId === right.readingId && left.words.to + 1 === right.words.from &&
    left.chosenBy === right.chosenBy && left.timingAccepted === right.timingAccepted);

/** Only the two halves of one pickup become one again; two separate marks stay two. */
const rejoinPickups = (items: readonly PresenterPickupV2[], tokens: readonly NarrationToken[]) =>
  rejoin(items, tokens, (left, right) => right.id === partId(left.id, right.words.startTokenId) && left.note === right.note);

// ---- reading the choices ---------------------------------------------------

export interface PresenterWordChoiceV2 {
  choice: PresenterReadingChoiceV2;
  /** Position of this word in the reading's words. */
  position: number;
}

/**
 * The reading chosen for each spoken word of a row, by word ID. When a live
 * merge left two choices on one word, the one chosen last applies.
 */
export function presenterWordChoicesV2(row: Row): Map<string, PresenterWordChoiceV2> {
  const chosen = new Map<string, PresenterWordChoiceV2>();
  if (row.plainDirection === true || !row.presenterReadings) return chosen;
  const index = markIndex(row.tokens);
  for (const choice of row.presenterReadings) {
    locate(choice.words, index).forEach((place, offset) => {
      const token = place === null ? undefined : row.tokens[place]!;
      if (token && token.spoken !== false) chosen.set(token.id, { choice, position: choice.words.from + offset });
    });
  }
  return chosen;
}

/**
 * Which word of the row stands at each position of a saved run, by word ID;
 * null for a word that is gone. A reading's run starts at its own `from`.
 */
export function presenterRunTokenIdsV2(row: Row, words: Pick<Words, "startTokenId" | "wordMarks">): (string | null)[] {
  return locate(words, markIndex(row.tokens)).map((place) => {
    const token = place === null ? undefined : row.tokens[place]!;
    return token && token.spoken !== false ? token.id : null;
  });
}

interface SpokenPlace { tokenId: string; readingId: string | null; position: number; end: number }

/** Every word that says something, in script order, with the reading chosen for it. */
function spokenPlaces(document: ScriptDocumentV2): SpokenPlace[] {
  const places: SpokenPlace[] = [];
  for (const row of document.activeDraft.blocks) {
    if (row.type !== "narration" || row.state !== "active" || row.plainDirection === true) continue;
    const chosen = presenterWordChoicesV2(row);
    for (const token of row.tokens) {
      if (token.spoken === false) continue;
      const word = chosen.get(token.id);
      if (saysNothing(token)) {
        const last = places.at(-1);
        // A dash the take was matched to is not a gap in what was said.
        if (last && word && last.readingId === word.choice.readingId && word.position === last.end + 1) last.end = word.position;
        continue;
      }
      places.push({ tokenId: token.id, readingId: word?.choice.readingId ?? null, position: word?.position ?? 0, end: word?.position ?? 0 });
    }
  }
  return places;
}

function cutApplies(places: readonly SpokenPlace[], at: PresenterCutV2["at"]): boolean {
  const index = places.findIndex((place) => place.tokenId === at.tokenId);
  if (index < 0) return false;
  const right = places[index]!;
  const left = places[index - 1];
  return (left?.readingId ?? null) === at.fromReadingId && right.readingId === at.toReadingId &&
    !(left && left.readingId !== null && left.readingId === right.readingId && right.position === left.end + 1);
}

/** Does the script still have the cut this record is about? If not, the record waits and does not apply. */
export function presenterCutAppliesV2(document: ScriptDocumentV2, cut: PresenterCutV2): boolean {
  return cutApplies(spokenPlaces(document), cut.at);
}

// ---- the command -----------------------------------------------------------

type CutPlace = PresenterCutV2["at"];
type WordRange = { startTokenId: string; endTokenId: string };

export type PresenterChoiceChangeV2 =
  | {
      /** Use the reading's words `from` to `to` for a run of script words, replacing what was chosen there. */
      kind: "use_reading"; rowId: string; id: string; words: WordRange; readingId: string; from: number; to: number;
      chosenBy: "editor" | "suggestion"; timingAccepted?: true;
      /**
       * The script word at each position from `from` to `to`, or null for a word
       * no longer in the script. Needed only when the run and the reading do
       * not have the same number of words.
       */
      wordIds?: (string | null)[];
    }
  | { kind: "clear_readings"; rowId: string; words: WordRange }
  /** Clear one saved item, even when none of its words are left. */
  | { kind: "clear_reading"; rowId: string; id: string }
  /** Give up the choices kept for a deleted sentence. */
  | { kind: "discard_removed"; rowId: string; id: string }
  | { kind: "accept_timing"; rowId: string; id: string; accepted: boolean }
  /** Mark words for pickup, or change the words or note of the pickup with this ID. */
  | { kind: "set_pickup"; rowId: string; id: string; words: WordRange; note: string }
  | { kind: "clear_pickup"; rowId: string; id: string }
  | { kind: "set_shortlist"; rowId: string; takeId: string; shortlisted: boolean }
  | { kind: "frame_reading"; rowId: string; words: WordRange; framing: OnCameraFramingV2; by: "hand" | "vera" | "released" }
  | { kind: "cover_cut"; rowId: string; id: string; at: CutPlace; words: WordRange; slotId: string; coverPayloadId: string }
  /** Flag, keep or cover one cut. A property left out stays as it is; null, false or null clears it. */
  | {
      kind: "set_cut"; rowId: string; id: string; at: CutPlace;
      flag?: { note: string; clearedTiming: boolean } | null; keptJumpCut?: boolean; coverPayloadId?: string | null;
    };

/** One press is one command and one Undo, however many changes it makes. Changes apply in order. */
export type PresenterChoicesCommandV2 = { kind: "edit_presenter_choices"; changes: PresenterChoiceChangeV2[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const MAX_CHANGES = 5000;
const NOTE_LIMIT = 500;

type Fields = Record<string, unknown>;
const isFields = (value: unknown): value is Fields =>
  value !== null && typeof value === "object" && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const isId = (value: unknown): value is string => typeof value === "string" && UUID.test(value);
const isPosition = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) >= 0;
const isNote = (value: unknown): value is string => typeof value === "string" && Array.from(value).length <= NOTE_LIMIT;
const has = (value: Fields, keys: readonly string[], optional: readonly string[] = []): boolean =>
  keys.every((key) => Object.hasOwn(value, key)) && Object.keys(value).every((key) => keys.includes(key) || optional.includes(key));
const isRange = (value: unknown): boolean =>
  isFields(value) && has(value, ["startTokenId", "endTokenId"]) && isId(value.startTokenId) && isId(value.endTokenId);

const isCutPlace = (at: unknown): boolean => isFields(at) &&
  has(at, ["tokenId", "fromReadingId", "toReadingId"]) && isId(at.tokenId) &&
  (at.fromReadingId === null || isId(at.fromReadingId)) && (at.toReadingId === null || isId(at.toReadingId));

function isChange(value: unknown): value is PresenterChoiceChangeV2 {
  if (!isFields(value) || !isId(value.rowId)) return false;
  switch (value.kind) {
    case "use_reading":
      return has(value, ["kind", "rowId", "id", "words", "readingId", "from", "to", "chosenBy"], ["timingAccepted", "wordIds"]) &&
        isId(value.id) && isRange(value.words) && isId(value.readingId) && isPosition(value.from) && isPosition(value.to) &&
        value.to >= value.from && (value.chosenBy === "editor" || value.chosenBy === "suggestion") &&
        (!Object.hasOwn(value, "timingAccepted") || value.timingAccepted === true) &&
        (!Object.hasOwn(value, "wordIds") || Array.isArray(value.wordIds) && value.wordIds.length === value.to - value.from + 1 &&
          value.wordIds.every((id) => id === null || isId(id)));
    case "clear_readings": return has(value, ["kind", "rowId", "words"]) && isRange(value.words);
    case "accept_timing": return has(value, ["kind", "rowId", "id", "accepted"]) && isId(value.id) && typeof value.accepted === "boolean";
    case "set_pickup":
      return has(value, ["kind", "rowId", "id", "words", "note"]) && isId(value.id) && isRange(value.words) && isNote(value.note);
    case "clear_pickup":
    case "clear_reading":
    case "discard_removed": return has(value, ["kind", "rowId", "id"]) && isId(value.id);
    case "set_shortlist":
      return has(value, ["kind", "rowId", "takeId", "shortlisted"]) && isId(value.takeId) && typeof value.shortlisted === "boolean";
    case "frame_reading":
      return has(value, ["kind", "rowId", "words", "framing", "by"]) && isRange(value.words) &&
        (value.framing === "wide" || value.framing === "tight") && (value.by === "hand" || value.by === "vera" || value.by === "released");
    case "cover_cut":
      return has(value, ["kind", "rowId", "id", "at", "words", "slotId", "coverPayloadId"]) &&
        isId(value.id) && isCutPlace(value.at) && isRange(value.words) && isId(value.slotId) && isId(value.coverPayloadId);
    case "set_cut": {
      const { flag } = value;
      return has(value, ["kind", "rowId", "id", "at"], ["flag", "keptJumpCut", "coverPayloadId"]) && isId(value.id) &&
        Object.keys(value).length > 4 && isCutPlace(value.at) &&
        (!Object.hasOwn(value, "flag") || flag === null || isFields(flag) && has(flag, ["note", "clearedTiming"]) &&
          isNote(flag.note) && typeof flag.clearedTiming === "boolean") &&
        (!Object.hasOwn(value, "keptJumpCut") || typeof value.keptJumpCut === "boolean") &&
        (!Object.hasOwn(value, "coverPayloadId") || value.coverPayloadId === null || isId(value.coverPayloadId));
    }
    default: return false;
  }
}

/** Exact command shape; anything else is refused before the document is read. */
export function isPresenterChoicesCommandV2(value: unknown): value is PresenterChoicesCommandV2 {
  return isFields(value) && has(value, ["kind", "changes"]) && value.kind === "edit_presenter_choices" &&
    Array.isArray(value.changes) && value.changes.length > 0 && value.changes.length <= MAX_CHANGES && value.changes.every(isChange);
}

function problem(code: string, message: string, rowId?: string, entityId?: string): Problem {
  return { code, message, jsonPath: "/activeDraft", ...(rowId ? { blockId: rowId } : {}), ...(entityId ? { entityId } : {}) };
}

const isProblem = (value: object): value is Problem => "code" in value && "message" in value;

/** The spoken words of a run, as positions among the row's words. */
function spokenRun(row: Row, words: WordRange): number[] | Problem {
  const first = row.tokens.findIndex((token) => token.id === words.startTokenId);
  const last = row.tokens.findIndex((token) => token.id === words.endTokenId);
  if (first < 0 || last < first || row.tokens[first]!.spoken === false || row.tokens[last]!.spoken === false) {
    return problem("PRESENTER_WORDS_STALE", "These words are no longer in this row. Choose them again.", row.id);
  }
  return row.tokens.slice(first, last + 1).flatMap((token, offset) => token.spoken === false ? [] : [first + offset]);
}

/** Which script word stands at each of the reading's words, by position among the row's words. */
function readingPlaces(row: Row, run: readonly number[], change: Extract<PresenterChoiceChangeV2, { kind: "use_reading" }>): (number | null)[] | Problem {
  const count = change.to - change.from + 1;
  if (change.wordIds) {
    const places = change.wordIds.map((id) => id === null ? null : row.tokens.findIndex((token) => token.id === id));
    const found = places.filter((place) => place !== null);
    if (found.length === 0 || found.some((place, index) => !run.includes(place) || index > 0 && place <= found[index - 1]!)) {
      return problem("PRESENTER_WORDS_STALE", "The reading's words no longer match these words. Choose them again.", row.id);
    }
    return places;
  }
  if (run.length === count) return [...run];
  // The script splits on spaces, so a dash standing alone is a word nobody says.
  const said = run.filter((index) => !saysNothing(row.tokens[index]!));
  return said.length === count ? said
    : problem("PRESENTER_WORDS_UNMATCHED", "Say which script word each word of the reading stands for: their numbers differ.", row.id);
}

function visualPayloadIds(document: ScriptDocumentV2): Set<string> {
  return new Set(document.activeDraft.blocks.flatMap((row) => row.type === "narration" ? [
    ...(row.primaryVisualSequence?.slots ?? []).flatMap((slot) => slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload.payloadId] : []),
    ...(row.unattachedVisuals ?? []).map((item) => item.payload.payloadId),
  ] : []));
}

/**
 * Replacing a reading, or moving a cut, ends what was decided about that cut:
 * its flag, "keep" and cover link go in the same change. Cuts elsewhere, and
 * records already waiting for words that are gone, are left alone.
 */
function endChangedCuts(document: ScriptDocumentV2, changed: ReadonlySet<string>): void {
  if (changed.size === 0 || !document.activeDraft.blocks.some((row) => row.type === "narration" && row.presenterCuts)) return;
  const places = spokenPlaces(document);
  const affected = new Set(places.flatMap((place, index) =>
    changed.has(place.tokenId) || index > 0 && changed.has(places[index - 1]!.tokenId) ? [place.tokenId] : []));
  const endedCovers = new Set<string>();
  for (const row of document.activeDraft.blocks) {
    if (row.type !== "narration" || !row.presenterCuts) continue;
    const kept = row.presenterCuts.filter((cut) => {
      if (!affected.has(cut.at.tokenId) || cutApplies(places, cut.at)) return true;
      if (cut.coverPayloadId) endedCovers.add(cut.coverPayloadId);
      return false;
    });
    if (kept.length !== row.presenterCuts.length) writeLists(row, { presenterCuts: kept });
  }
  removeUnusedPresenterCovers(document, endedCovers);
}

function removeUnusedPresenterCovers(document: ScriptDocumentV2, endedCovers: Set<string>, replacing = false): Problem | undefined {
  if (!endedCovers.size) return;
  for (const row of document.activeDraft.blocks) {
    if (row.type !== "narration") continue;
    for (const cut of row.presenterCuts ?? []) if (cut.coverPayloadId) endedCovers.delete(cut.coverPayloadId);
  }
  for (const row of document.activeDraft.blocks) {
    if (row.type !== "narration") continue;
    for (const { slotId, payload } of [
      ...(row.unattachedVisuals ?? []),
      ...(row.primaryVisualSequence?.slots ?? []).flatMap(slot => slot.kind === "content" ? [{ slotId: slot.id, payload: slot.payload }] : []),
    ]) {
      if (payload.kind !== "visual" || payload.source.kind !== "unresolved_visual" || !endedCovers.has(payload.payloadId)) continue;
      const deleted = deleteVisualV2(row, slotId, true);
      if (!isCoverageRefusalV2(deleted)) markStashOriginEditedV2(row);
      else if (replacing) return problem(deleted.code, deleted.message, row.id, slotId);
    }
  }
}

/** Apply every change to a working copy. A returned problem means the copy must be discarded. */
export function applyPresenterChoicesV2(
  working: ScriptDocumentV2, command: PresenterChoicesCommandV2, reservedIds: ReadonlySet<string>,
  pairedTakeIds?: ReadonlyMap<string, string>,
): Problem | null {
  const used = new Set(reservedIds);
  const claim = (id: string): boolean => {
    if (used.has(id.toLowerCase())) return false;
    used.add(id.toLowerCase());
    return true;
  };
  // Cuts are settled once for a run of reading changes, before the next cut is read.
  const changed = new Set<string>();
  const settleCuts = (): void => { endChangedCuts(working, changed); changed.clear(); };
  const taken = (row: Row, id: string) => problem("PRESENTER_CHOICE_ID_DUPLICATE", "A new choice needs an unused ID.", row.id, id);

  for (const change of command.changes) {
    const row = working.activeDraft.blocks.find((block) => block.id === change.rowId);
    if (row?.type !== "narration" || row.plainDirection === true || inspectStageDirectionsV2(row).issues.length > 0) {
      return problem("PRESENTER_ROW_INVALID", "Choose a spoken narration row in the script.", change.rowId);
    }
    if (change.kind === "set_cut" || change.kind === "cover_cut" || change.kind === "frame_reading") settleCuts();
    const lists = listsOf(row);
    switch (change.kind) {
      case "use_reading":
      case "clear_readings": {
        const run = spokenRun(row, change.words);
        if (isProblem(run)) return run;
        const selected = new Set(run);
        const kept = divide(lists.presenterReadings, row.tokens, (_token, index) => selected.has(index) ? "go" : "stay", {
          drop: "go", split: (left, right) => run.some((index) => left < index && index < right),
        }).stay.map((item) => {
          const whole = lists.presenterReadings.includes(item);
          if (whole || item.timingAccepted === undefined) return item;
          // The cut now falls somewhere the editor has not listened to.
          const trimmed = { ...item };
          delete trimmed.timingAccepted;
          return trimmed;
        });
        if (change.kind === "use_reading") {
          const places = readingPlaces(row, run, change);
          if (isProblem(places)) return places;
          if (!claim(change.id)) return taken(row, change.id);
          kept.push({
            id: change.id, readingId: change.readingId,
            words: {
              startTokenId: change.words.startTokenId, endTokenId: change.words.endTokenId, from: change.from, to: change.to,
              wordMarks: places.map((place) => place === null ? NO_WORD : presenterWordMarkV2(row.tokens[place]!.id)).join(""),
            },
            chosenBy: change.chosenBy, ...(change.timingAccepted ? { timingAccepted: true as const } : {}),
          });
        }
        const before = new Map([...presenterWordChoicesV2(row)].map(([id, word]) => [id, `${word.choice.readingId}:${word.position}`]));
        writeLists(row, { presenterReadings: rejoinReadings(kept, row.tokens) });
        const after = presenterWordChoicesV2(row);
        for (const index of run) {
          const { id } = row.tokens[index]!;
          const word = after.get(id);
          if (before.get(id) !== (word && `${word.choice.readingId}:${word.position}`)) changed.add(id);
        }
        break;
      }
      case "clear_reading": {
        const item = lists.presenterReadings.find((candidate) => candidate.id === change.id);
        if (!item) return problem("PRESENTER_CHOICE_NOT_FOUND", "This choice changed. Choose it again.", row.id, change.id);
        for (const place of locate(item.words, markIndex(row.tokens))) if (place !== null) changed.add(row.tokens[place]!.id);
        writeLists(row, { presenterReadings: lists.presenterReadings.filter((candidate) => candidate !== item) });
        break;
      }
      case "discard_removed": {
        const kept = lists.presenterRemoved.filter((entry) => entry.id !== change.id);
        if (kept.length === lists.presenterRemoved.length) return problem("PRESENTER_CHOICE_NOT_FOUND", "These choices are no longer kept.", row.id, change.id);
        writeLists(row, { presenterRemoved: kept });
        break;
      }
      case "accept_timing": {
        const item = lists.presenterReadings.find((candidate) => candidate.id === change.id);
        if (!item) return problem("PRESENTER_CHOICE_NOT_FOUND", "This choice changed. Choose it again.", row.id, change.id);
        const next = { ...item };
        if (change.accepted) next.timingAccepted = true;
        else delete next.timingAccepted;
        writeLists(row, { presenterReadings: lists.presenterReadings.map((candidate) => candidate === item ? next : candidate) });
        break;
      }
      case "set_pickup": {
        const run = spokenRun(row, change.words);
        if (isProblem(run)) return run;
        const existing = lists.presenterPickups.findIndex((item) => item.id === change.id);
        if (existing < 0 && !claim(change.id)) return taken(row, change.id);
        const item: PresenterPickupV2 = {
          id: change.id, note: change.note,
          words: { startTokenId: change.words.startTokenId, endTokenId: change.words.endTokenId,
            wordMarks: run.map((index) => presenterWordMarkV2(row.tokens[index]!.id)).join("") },
        };
        writeLists(row, { presenterPickups: existing < 0 ? [...lists.presenterPickups, item]
          : lists.presenterPickups.map((current, index) => index === existing ? item : current) });
        break;
      }
      case "clear_pickup": {
        const kept = lists.presenterPickups.filter((item) => item.id !== change.id);
        if (kept.length === lists.presenterPickups.length) return problem("PRESENTER_CHOICE_NOT_FOUND", "This pickup is no longer marked.", row.id, change.id);
        writeLists(row, { presenterPickups: kept });
        break;
      }
      case "set_shortlist": {
        const others = lists.presenterShortlist.filter((take) => take.id !== change.takeId &&
          (change.shortlisted || pairedTakeIds?.get(take.id) !== change.takeId));
        const listed = others.length < lists.presenterShortlist.length;
        if (listed !== change.shortlisted) writeLists(row, { presenterShortlist: change.shortlisted ? [...others, { id: change.takeId }] : others });
        break;
      }
      case "frame_reading": {
        const sequence = row.primaryVisualSequence;
        if (!sequence || sequence.version >= Number.MAX_SAFE_INTEGER || row.attachedFootage?.clip.payload.youtubePresentation) {
          return problem("PRESENTER_FRAMING_UNAVAILABLE", "This row’s picture cannot be framed here.", row.id);
        }
        const result = setOnCameraFramingRangeV2(row, change.words.startTokenId, change.words.endTokenId,
          change.framing, change.by === "hand" ? undefined : "vera", change.by === "released");
        if (isCoverageRefusalV2(result)) return problem(result.code, result.message, row.id);
        sequence.slots = result.slots;
        sequence.version++;
        break;
      }
      case "cover_cut":
      case "set_cut": {
        const adding = change.kind === "cover_cut";
        const flag = adding ? undefined : change.flag;
        const keep = adding ? undefined : change.keptJumpCut;
        // A record whose cut has gone can still be cleared.
        const clearing = !flag && !keep && !change.coverPayloadId;
        if (!adding && change.coverPayloadId && !visualPayloadIds(working).has(change.coverPayloadId)) {
          return problem("PRESENTER_COVER_NOT_FOUND", "Add the covering visual to the script first.", row.id, change.coverPayloadId);
        }
        // Two people can decide about one cut at the same instant; the records become one here.
        const same = (cut: PresenterCutV2) => cut.at.tokenId === change.at.tokenId &&
          cut.at.fromReadingId === change.at.fromReadingId && cut.at.toReadingId === change.at.toReadingId;
        const existing = lists.presenterCuts.filter(same);
        if (clearing ? existing.length === 0
          : !row.tokens.some((token) => token.id === change.at.tokenId) || !cutApplies(spokenPlaces(working), change.at)) {
          return problem("PRESENTER_CUT_STALE", "This cut changed. Choose it again.", row.id);
        }
        if (existing.length === 0 && !claim(change.id)) return taken(row, change.id);
        if (adding) {
          if (row.attachedFootage?.clip.payload.youtubePresentation || !claim(change.slotId) || !claim(change.coverPayloadId)) {
            return problem("PRESENTER_COVER_UNAVAILABLE", "This cut cannot take the new card here.", row.id);
          }
          const tokens = row.tokens.map(token => token.id);
          const first = tokens.indexOf(change.words.startTokenId), last = tokens.indexOf(change.words.endTokenId);
          const boundary = tokens.indexOf(change.at.tokenId);
          if (first < 0 || first > boundary || boundary > last) {
            return problem("PRESENTER_COVER_RANGE", "Place the card over the cut.", row.id);
          }
          const placed = addVisualOnSelectionV2(row, change.slotId, change.coverPayloadId, change.words.startTokenId,
            change.words.endTokenId, "need_to_find", "Cover the jump cut");
          if (isCoverageRefusalV2(placed)) return problem(placed.code, placed.message, row.id);
        }
        const cut: PresenterCutV2 = {
          ...existing.toReversed().reduce<Partial<PresenterCutV2>>((all, one) => ({ ...all, ...one }), {}),
          id: existing[0]?.id ?? change.id, at: { ...change.at },
        };
        if (flag) cut.flag = { ...flag };
        else if (flag === null) delete cut.flag;
        if (keep) cut.keptJumpCut = true;
        else if (keep === false) delete cut.keptJumpCut;
        if (change.coverPayloadId) cut.coverPayloadId = change.coverPayloadId;
        else if (change.coverPayloadId === null) delete cut.coverPayloadId;
        const decided = cut.flag !== undefined || cut.keptJumpCut !== undefined || cut.coverPayloadId !== undefined;
        const at = lists.presenterCuts.findIndex(same);
        const others = lists.presenterCuts.filter((item) => !same(item));
        if (decided) others.splice(at < 0 ? others.length : at, 0, cut);
        writeLists(row, { presenterCuts: others });
        if (adding) {
          const refused = removeUnusedPresenterCovers(working, new Set(existing.flatMap(item =>
            item.coverPayloadId ? [item.coverPayloadId] : [])), true);
          if (refused) return refused;
        }
        break;
      }
    }
    // A copied Stash note with choices is no longer interchangeable with its source.
    markStashOriginEditedV2(row);
  }
  settleCuts();
  return null;
}

// ---- words that move to another row ----------------------------------------

/**
 * Take the choices along when words move to another row: a split, a join, or
 * selected words sent to Stash. `destination` already holds the moved words.
 * `remaining` is null when the source row is removed.
 */
export function movePresenterChoicesV2(
  source: Row, movedTokenIds: ReadonlySet<string>, remaining: Row | null, destination: Row, side: "append" | "prepend",
  shortlist: "both" | "stay",
): void {
  if (!hasPresenterChoicesV2(source)) return;
  const from = listsOf(source);
  const own = listsOf(destination);
  const whenGone: Side = remaining ? "stay" : "go";
  const goes = (tokenId: string | null): Side => tokenId !== null && movedTokenIds.has(tokenId) ? "go" : "stay";
  const bySource = (token: NarrationToken) => goes(token.id);
  const readings = divide(from.presenterReadings, source.tokens, bySource, { whenGone });
  const pickups = divide(from.presenterPickups, source.tokens, bySource, { whenGone });
  const place = (token: string | null): Side => remaining ? goes(token) : "go";
  const cuts = partition(from.presenterCuts, (cut) => place(cut.at.tokenId));
  const removed = partition(from.presenterRemoved, (entry) => place(entry.place.afterTokenId ?? entry.place.beforeTokenId));
  const order = <T>(mine: T[], arriving: T[]): T[] => side === "append" ? [...mine, ...arriving] : [...arriving, ...mine];
  const takes = !remaining || shortlist === "both"
    ? from.presenterShortlist.filter((take) => !own.presenterShortlist.some((item) => item.id === take.id)) : [];
  if (remaining) writeLists(remaining, {
    presenterReadings: readings.stay, presenterPickups: pickups.stay, presenterCuts: cuts.stay, presenterRemoved: removed.stay,
  });
  writeLists(destination, {
    presenterReadings: rejoinReadings(order(own.presenterReadings, readings.go), destination.tokens),
    presenterPickups: rejoinPickups(order(own.presenterPickups, pickups.go), destination.tokens),
    presenterCuts: order(own.presenterCuts, cuts.go),
    presenterShortlist: order(own.presenterShortlist, takes),
    presenterRemoved: order(own.presenterRemoved, removed.go),
  });
}

// ---- words that are deleted ------------------------------------------------

type SavedRow = Exclude<Block, { type: "section" }>;
const savedRows = (document: ScriptDocumentV2): SavedRow[] => (document.stash ?? []).flatMap((bundle) => bundle.rows);
const narrationRows = (rows: readonly Block[]): Row[] => rows.filter((row): row is Row => row.type === "narration");

/** Were all the words these choices cover still there? If not, the text left is only a fragment. */
const wholeSentence = (marks: readonly string[], items: readonly RunItem[]): boolean =>
  items.every((item) => marksOf(item.words.wordMarks).every((mark) => mark === NO_WORD || marks.includes(mark)));

interface Sentence { tokenIds: string[]; saying: string[]; text: string }

function sentencesOf(row: Row): Sentence[] {
  if (row.plainDirection !== true && inspectStageDirectionsV2(row).issues.length === 0) {
    return presenterScript([row]).sentences.map((sentence) => {
      const saying = sentence.words.filter((word) => spokenWords(word.text).length > 0);
      return {
        tokenIds: sentence.words.map((word) => word.wordId),
        saying: (saying.length > 0 ? saying : sentence.words).map((word) => word.wordId),
        text: sentence.words.map((word) => word.text + (word.joinsNext ? "" : " ")).join("").trimEnd(),
      };
    });
  }
  const ids = row.tokens.map((token) => token.id);
  return ids.length === 0 ? [] : [{ tokenIds: ids, saying: ids, text: row.text }];
}

/**
 * After any edit: when every word of a sentence is gone from the script, its
 * choices move to `presenterRemoved`, with the sentence's text and place. A
 * sentence that lost only some words keeps its choices where they are.
 *
 * They stay there until someone gives them up. The same words typed again, or
 * a copy of them, are new words with no take: text alone cannot tell the two
 * apart (#2023). Undo brings the original words back, and their choices.
 *
 * A deleted script row, or one cleared down to its pictures, hands them to the
 * nearest narration row that is left.
 * Deleting a row from Stash is final, as it is for the rest of that row.
 */
export function settlePresenterChoicesV2(before: ScriptDocumentV2, after: ScriptDocumentV2): void {
  const active = narrationRows(before.activeDraft.blocks);
  const holding = [...active, ...narrationRows(savedRows(before))].filter(hasPresenterChoicesV2);
  if (holding.length === 0) return;
  const kept = new Map(narrationRows([...after.activeDraft.blocks, ...savedRows(after)]).map((row) => [row.id, row]));
  const alive = new Set([...kept.values()].flatMap((row) => row.tokens.map((token) => token.id)));
  const scriptRows = new Set(narrationRows(after.activeDraft.blocks).map((row) => row.id));

  for (const old of holding) {
    if (kept.has(old.id) && old.tokens.every((token) => alive.has(token.id))) continue;
    const same = kept.get(old.id);
    let holder = same;
    let above = false;
    if (!same) {
      const index = active.indexOf(old);
      // A joined row's words, and their choices, already live in the other row.
      if (index < 0 || old.tokens.some((token) => alive.has(token.id))) continue;
      const previous = active.slice(0, index).findLast((row) => scriptRows.has(row.id));
      const next = active.slice(index + 1).find((row) => scriptRows.has(row.id));
      above = previous !== undefined;
      holder = kept.get((previous ?? next)?.id ?? "");
    }
    if (!holder) continue;

    const lists = listsOf(same ?? old);
    if (!same) {
      // An empty row that was joined has no words to show it, but its lists have moved too.
      const moved = new Set([...kept.values()].flatMap((row) => PRESENTER_CHOICE_FIELDS.flatMap((field) => (row[field] ?? []).map((item) => item.id))));
      const left = <T extends { id: string }>(items: T[]) => items.filter((item) => !moved.has(item.id));
      lists.presenterReadings = left(lists.presenterReadings);
      lists.presenterPickups = left(lists.presenterPickups);
      lists.presenterCuts = left(lists.presenterCuts);
      lists.presenterRemoved = left(lists.presenterRemoved);
    }
    const entries: PresenterRemovedSentenceV2[] = [];
    for (const sentence of sentencesOf(old)) {
      if (sentence.saying.some((id) => alive.has(id))) continue;
      const gone = new Set(sentence.tokenIds);
      const side = (token: NarrationToken): Side => gone.has(token.id) ? "go" : "stay";
      const readings = divide(lists.presenterReadings, old.tokens, side);
      const pickups = divide(lists.presenterPickups, old.tokens, side);
      const cuts = partition(lists.presenterCuts, (cut) => gone.has(cut.at.tokenId) ? "go" : "stay");
      if (readings.go.length + pickups.go.length + cuts.go.length === 0) continue;
      lists.presenterReadings = readings.stay;
      lists.presenterPickups = pickups.stay;
      lists.presenterCuts = cuts.stay;
      const position = old.tokens.findIndex((token) => token.id === sentence.tokenIds[0]);
      const mine = new Set(holder.tokens.map((token) => token.id));
      entries.push({
        id: partId(old.id, sentence.tokenIds[0]!),
        text: wholeSentence(sentence.tokenIds.map(presenterWordMarkV2), [...readings.go, ...pickups.go]) ? sentence.text : null,
        wordMarks: sentence.tokenIds.map(presenterWordMarkV2).join(""),
        place: same ? {
          afterTokenId: old.tokens.slice(0, position).findLast((token) => mine.has(token.id))?.id ?? null,
          beforeTokenId: old.tokens.slice(position).find((token) => mine.has(token.id))?.id ?? null,
        } : {
          afterTokenId: above ? holder.tokens.at(-1)?.id ?? null : null,
          beforeTokenId: above ? null : holder.tokens[0]?.id ?? null,
        },
        readings: readings.go, ...(pickups.go.length > 0 ? { pickups: pickups.go as [PresenterPickupV2, ...PresenterPickupV2[]] } : {}),
        ...(cuts.go.length > 0 ? { cuts: cuts.go as [PresenterCutV2, ...PresenterCutV2[]] } : {}),
      });
    }
    if (same) {
      if (entries.length > 0) {
        writeLists(same, { ...lists, presenterRemoved: [...lists.presenterRemoved, ...entries] });
      }
      continue;
    }
    // Choices whose words were already gone have no sentence; keep them with the row's text.
    const { presenterReadings, presenterPickups, presenterCuts } = lists;
    if (presenterReadings.length + presenterPickups.length + presenterCuts.length > 0) {
      entries.push({
        id: partId(old.id, old.id), text: old.text, wordMarks: old.tokens.map((token) => presenterWordMarkV2(token.id)).join("") || NO_WORD,
        place: { afterTokenId: above ? holder.tokens.at(-1)?.id ?? null : null, beforeTokenId: above ? null : holder.tokens[0]?.id ?? null },
        readings: presenterReadings, ...(presenterPickups.length > 0 ? { pickups: presenterPickups as [PresenterPickupV2, ...PresenterPickupV2[]] } : {}),
        ...(presenterCuts.length > 0 ? { cuts: presenterCuts as [PresenterCutV2, ...PresenterCutV2[]] } : {}),
      });
    }
    const arriving = [...lists.presenterRemoved, ...entries];
    if (arriving.length > 0) {
      const held = holder.presenterRemoved ?? [];
      writeLists(holder, { presenterRemoved: above ? [...held, ...arriving] : [...arriving, ...held] });
    }
  }
}

/** Evidence calculated from the exact before/after documents and the project's
 * immutable recording catalogue. It is deliberately not a take choice. */
export interface RecordedSentenceRemovalV2 {
  rowId: string;
  startTokenId: string;
  endTokenId: string;
  readings: readonly PresenterRemovedReadingV2[];
}

export interface RetainedRecordedSentenceV2 {
  rowId: string;
  entry: PresenterRemovedSentenceV2;
}

/**
 * Complete the ordinary row model's removal bookkeeping with catalogue
 * evidence. The ordinary model has no catalogue, so it can only keep chosen
 * takes. Call this on the exact original and final model-produced documents,
 * with evidence from recordedSentencesTouchedV2. It never mutates either
 * document; refusal means the edit cannot safely be committed.
 */
export function retainRecordedSentenceRemovalsV2(
  before: ScriptDocumentV2, proposed: ScriptDocumentV2, removals: readonly RecordedSentenceRemovalV2[],
): { ok: true; document: ScriptDocumentV2; retained: RetainedRecordedSentenceV2[] } | { ok: false; diagnostic: Problem } {
  if (removals.length === 0) return { ok: true, document: proposed, retained: [] };
  const document = structuredClone(proposed);
  const active = narrationRows(before.activeDraft.blocks);
  const current = narrationRows(document.activeDraft.blocks);
  const kept = new Map(current.map((row) => [row.id, row]));
  const alive = new Set([...current, ...narrationRows(savedRows(document))].flatMap((row) => row.tokens.map((token) => token.id)));
  const retained: RetainedRecordedSentenceV2[] = [];
  for (const removal of removals) {
    const old = active.find((row) => row.id === removal.rowId);
    const sentence = old && sentencesOf(old).find(({ tokenIds }) =>
      tokenIds[0] === removal.startTokenId && tokenIds.at(-1) === removal.endTokenId);
    if (!old || !sentence || sentence.saying.some((id) => alive.has(id)) || removal.readings.length === 0 ||
        removal.readings.some(({ from, to }) => !Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to < from)) {
      return { ok: false, diagnostic: problem("RECORDED_SENTENCE_REMOVAL_STALE", "The removed sentence no longer matches the proposed edit.", removal.rowId) };
    }
    const same = kept.get(old.id);
    const index = active.indexOf(old);
    const previous = active.slice(0, index).findLast((row) => kept.has(row.id));
    const next = active.slice(index + 1).find((row) => kept.has(row.id));
    const holder = same ?? kept.get((previous ?? next)?.id ?? "");
    if (!holder) return { ok: false, diagnostic: problem("RECORDED_SENTENCE_DESTINATION_REQUIRED",
      "Keep a narration row so the removed recording can be restored.", old.id) };
    const id = partId(old.id, sentence.tokenIds[0]!);
    const existing = holder.presenterRemoved?.find((entry) => entry.id === id);
    const position = old.tokens.findIndex((token) => token.id === sentence.tokenIds[0]);
    const mine = new Set(holder.tokens.map((token) => token.id));
    const place = same ? {
      afterTokenId: old.tokens.slice(0, position).findLast((token) => mine.has(token.id))?.id ?? null,
      beforeTokenId: old.tokens.slice(position).find((token) => mine.has(token.id))?.id ?? null,
    } : {
      afterTokenId: previous ? holder.tokens.at(-1)?.id ?? null : null,
      beforeTokenId: previous ? null : holder.tokens[0]?.id ?? null,
    };
    const readingRefs = removal.readings.map(({ readingId, from, to }) => ({ readingId, from, to }));
    const entry: PresenterRemovedSentenceV2 = {
      ...existing, id, text: sentence.text, wordMarks: sentence.tokenIds.map(presenterWordMarkV2).join(""),
      place, readings: existing?.readings ?? [],
      recordedEvidence: {
        tokenIds: sentence.tokenIds as [string, ...string[]],
        readings: readingRefs as [PresenterRemovedReadingV2, ...PresenterRemovedReadingV2[]],
      },
    };
    writeLists(holder, { presenterRemoved: existing
      ? (holder.presenterRemoved ?? []).map((item) => item === existing ? entry : item)
      : [...(holder.presenterRemoved ?? []), entry] });
    retained.push({ rowId: holder.id, entry });
  }
  return { ok: true, document, retained };
}

// ---- the last check --------------------------------------------------------

/** One entry for every saved decision about every word, whichever item or row holds it. */
function decisions(row: Row): string[] {
  const readings = (items: readonly PresenterReadingChoiceV2[] = []) => items.flatMap((item) =>
    marksOf(item.words.wordMarks).map((mark, offset) => `reading ${item.readingId} ${item.words.from + offset} ${mark} ${item.chosenBy}`));
  const pickups = (items: readonly PresenterPickupV2[] = []) => items.flatMap((item) =>
    marksOf(item.words.wordMarks).map((mark) => `pickup ${mark} ${item.note}`));
  const cuts = (items: readonly PresenterCutV2[] = []) => items.map((cut) =>
    `cut ${cut.at.tokenId} ${cut.at.fromReadingId} ${cut.at.toReadingId} ${cut.flag?.note} ${cut.keptJumpCut} ${cut.coverPayloadId}`);
  return [
    ...readings(row.presenterReadings), ...pickups(row.presenterPickups), ...cuts(row.presenterCuts),
    ...(row.presenterRemoved ?? []).flatMap((entry) => [
      ...readings(entry.readings), ...pickups(entry.pickups), ...cuts(entry.cuts),
      ...(entry.recordedEvidence ? [`removed recording ${entry.id} ${JSON.stringify(entry.recordedEvidence)}`] : []),
    ]),
  ];
}

/**
 * The row whose saved choices an edit would drop, or null. Every row edit ends
 * with this, so a command that forgets the choices is refused instead of
 * losing them. Not counted: rows deleted from Stash, and the script's last
 * narration row, whose deletion the page confirms.
 */
export function lostPresenterChoicesV2(before: ScriptDocumentV2, after: ScriptDocumentV2): Problem | null {
  const afterRows = narrationRows([...after.activeDraft.blocks, ...savedRows(after)]);
  const afterIds = new Set([...after.activeDraft.blocks, ...savedRows(after)].map((row) => row.id));
  const lastRowGone = narrationRows(after.activeDraft.blocks).length === 0;
  let kept: Set<string> | undefined;
  const check = (row: Row, inScript: boolean): Problem | null => {
    if (!hasPresenterChoicesV2(row) || !afterIds.has(row.id) && !inScript) return null;
    if (!afterIds.has(row.id) && lastRowGone && !row.presenterRemoved?.some((entry) => entry.recordedEvidence)) return null;
    kept ??= new Set(afterRows.flatMap(decisions));
    const current = afterRows.find((candidate) => candidate.id === row.id);
    const takes = new Set(current?.presenterShortlist?.map((take) => take.id));
    return decisions(row).every((decision) => kept!.has(decision)) &&
      (!afterIds.has(row.id) || (row.presenterShortlist ?? []).every((take) => takes.has(take.id)))
      ? null
      : problem("PRESENTER_CHOICES_WOULD_BE_LOST", "This row has take choices that this edit would lose. Nothing was changed.", row.id);
  };
  for (const row of narrationRows(before.activeDraft.blocks)) {
    const lost = check(row, true);
    if (lost) return lost;
  }
  for (const row of narrationRows(savedRows(before))) {
    const lost = check(row, false);
    if (lost) return lost;
  }
  return null;
}
