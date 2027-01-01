/** The project's permanent record of presenter recordings, takes and readings.
 *
 * It holds what was found in the footage. Choices live in the script document
 * and suggestions are worked out later; neither belongs here. */
import { randomUUID } from "node:crypto";

import { applyRowEditV2, validateScriptDocumentV2, type RetainedRecordedSentenceV2, type RowEditCommandV2 } from "@vera/contracts/authoring-v2";
import type { PrincipalRef } from "@vera/contracts";
import type {
  AnalysisSummary, CatalogueRecording, NarrationBlockV2, PresenterAnalysisSubmissionV1, PresenterAnalysisV1,
  PresenterReadingRecordV1, PresenterRecordingsV1, PublishedTake, ReadingEvidence, Recording,
  RecordingFacts, ScriptDocumentV2, ScriptSentence,
} from "@vera/contracts/v2";
import {
  ProjectAuthError, type ProjectAuthorizationService, ProjectSerializationConflictError,
  type SqlClient,
} from "@vera/project-authorization";
import {
  presenterRecordingStatusV2, prospectiveRecordedEditV2, type TouchedRecordedSentenceV2,
  type PresenterRecordingStatusInputV2, type PresenterAvailabilityV2, type PresenterRecordingStatusV2, type SavedScriptV2,
} from "@vera/contracts/presenter-recording-status";
import {
  presenterEntryQuestionsV2, presenterEntryWordsV2, type PresenterEntryQuestionV2, type PresenterRecordingListEntryV2,
} from "@vera/contracts/presenter-recording-list";
import { avoidNewPresenterJumpCuts, presenterChoiceOptions, presenterChoiceWithTight, presenterCutRepairs, presenterEdit, type PresenterChoiceScope,
  type PresenterCutRepairs, type PresenterEditResult, type PresenterJumpCutSettings } from "@vera/contracts/presenter-edit";
import { compareLastPrompterExportV2, type LastPrompterExportV2, type PrompterStalenessV2 } from "@vera/contracts/prompter-staleness";
import { Ajv2020 } from "ajv/dist/2020.js";
import * as formatsModule from "ajv-formats";
import recordingsSchema from "../../../contracts/presenter-recordings-v1.schema.json" with { type: "json" };

import { fingerprint, ProjectDocumentError, requireUuid, requireRevision, requireObject, sha256 } from "./model.js";
import { SavedVersions, STORED_VERSION_COLUMNS, type OpenedVersion, type StoredVersion } from "./version-storage.js";
import { presenterPlayback, presenterPlaybackEdit } from "./presenter-playback.js";

/** A whole shoot day of word times; far larger than an ordinary request. */
export const MAX_PRESENTER_ANALYSIS_BODY_BYTES = 16 * 1024 * 1024;
/** A new analysis may move a cut this far and still be the same reading. */
export const SAME_READING_FRAMES = 2;
const MAX_READING_IDS = 5_000;
const EPSILON_MS = 1e-3;
/** Saved scripts read at a time when looking for a sentence that was changed and typed back. */
const EARLIER_SCRIPTS_PAGE = 50;

/** Which recordings' files are there. One left out is unknown. Only a computer holding the files can answer. */
export type PresenterAvailabilityPort =
  (projectId: string, recordingIds: readonly string[]) => Promise<ReadonlyMap<string, PresenterAvailabilityV2>>;

/** The recording status of the saved script, which `script` names exactly. */
export interface PresenterStatusView extends PresenterRecordingStatusV2 {
  projectId: string;
  script: { documentId: string; revision: number; digest: string };
  entries: PresenterRecordingListEntryV2[];
  /** The day of the latest recording, where its date is known. */
  lastShotOn: string | null;
  lastPrompter?: LastPrompterView;
  prompterExportSequence?: string;
}

export interface PrompterSnapshot extends Omit<LastPrompterExportV2, "document"> {
  scope: "full" | "pickups";
  text: string;
}

export interface LastPrompterView extends PrompterStalenessV2 {
  createdAt: string;
  scope: PrompterSnapshot["scope"];
}

interface PrompterExportResult {
  output: Record<string, unknown>;
  lastPrompter?: Omit<LastPrompterView, "createdAt">;
}

export interface PrompterExportReceipt extends PrompterExportResult {
  createdAt: string;
}

interface PrompterExportRow {
  created_at: Date | string;
  export_result: PrompterExportResult;
}

export interface PrompterExportStore {
  replay(projectId: string, creationId: string): Promise<PrompterExportReceipt | undefined>;
  save(projectId: string, creationId: string, revision: number, digest: string, snapshot: PrompterSnapshot,
    result: PrompterExportResult): Promise<PrompterExportReceipt>;
}

function exportReceipt(row: PrompterExportRow): PrompterExportReceipt {
  return { ...row.export_result, createdAt: new Date(row.created_at).toISOString() };
}

async function findPrompterExport(db: SqlClient, projectId: string, actor: string, creationId: string) {
  const { rows } = await db.query<PrompterExportRow>(
    "SELECT created_at,export_result FROM stt_prompter_exports WHERE project_id=$1 AND created_by=$2 AND creation_id=$3",
    [projectId, actor, creationId],
  );
  return rows[0] && exportReceipt(rows[0]);
}

export interface PresenterTakesView {
  projectId: string;
  script: PresenterStatusView["script"];
  catalogueRevision: string | null;
  edit: PresenterEditResult;
  playbackByRow: ReturnType<typeof presenterPlaybackEdit>["playbackByRow"];
  recordings: (Pick<CatalogueRecording, "recordingId" | "shotOn" | "hasPicture" | "frameRate" | "pictureSize"> & { name: string })[];
  takeLengthsMs: Record<string, number>;
  recordingsNeedingAttention: number;
}

export interface PresenterEditPreviewView {
  projectId: string;
  script: PresenterStatusView["script"];
  /** Canonical SHA-256 of the exact model-produced proposed document. */
  proposalDigest: string;
  touched: TouchedRecordedSentenceV2[];
  /** Evidence to add to the exact proposed document in the same edit. */
  retainedRemovals: RetainedRecordedSentenceV2[];
  retainedDigest: string;
}

const MAX_PREVIEW_COMMANDS = 32;
const MAX_PREVIEW_INSERTED_TEXT = 64 * 1024;

function recordingProposalDigest(document: ScriptDocumentV2): string {
  // The saved head still authenticates its collaboration envelope. The
  // proposal also exists in the live client, which does not have those stamps.
  const liveFields = new Set(["liveHeadSequence", "liveStateVector", "liveContentHash"]);
  return fingerprint(Object.fromEntries(Object.entries(document).filter(([key]) => !liveFields.has(key))));
}

function parsePresenterEditPreview(value: unknown): { script: PresenterStatusView["script"]; commands: RowEditCommandV2[] } {
  const exact = (value: unknown, keys: readonly string[]) => {
    const object = requireObject(value);
    if (Object.keys(object).length !== keys.length || keys.some((key) => !Object.hasOwn(object, key))) {
      refuse("invalid_preview_fields");
    }
    return object;
  };
  const body = exact(value, ["script", "commands"]);
  const base = exact(body.script, ["documentId", "revision", "digest"]);
  if (typeof base.digest !== "string" || !/^sha256:[0-9a-f]{64}$/u.test(base.digest)) refuse("invalid_preview_digest");
  const script = { documentId: requireUuid(base.documentId), revision: requireRevision(base.revision), digest: base.digest as string };
  if (!Array.isArray(body.commands) || body.commands.length === 0 || body.commands.length > MAX_PREVIEW_COMMANDS) {
    return refuse("invalid_preview_commands");
  }
  const selection = (value: unknown) => {
    const item = exact(value, ["startTokenId", "endTokenId"]);
    return { startTokenId: requireUuid(item.startTokenId), endTokenId: requireUuid(item.endTokenId) };
  };
  let inserted = 0;
  const commands = body.commands.map((value): RowEditCommandV2 => {
    const command = requireObject(value);
    switch (command.kind) {
      case "edit_narration_text": {
        const row = exact(command, ["kind", "rowId", "startOffset", "endOffset", "insertedText", "editId"]);
        if (typeof row.insertedText !== "string") return refuse("invalid_preview_text");
        inserted += row.insertedText.length;
        if (inserted > MAX_PREVIEW_INSERTED_TEXT) return refuse("preview_text_limit");
        return { kind: command.kind, rowId: requireUuid(row.rowId), startOffset: requireRevision(row.startOffset),
          endOffset: requireRevision(row.endOffset), insertedText: row.insertedText, editId: requireUuid(row.editId) };
      }
      case "split_row": {
        const row = exact(command, ["kind", "rowId", "newRowId", "at"]);
        const at = requireObject(row.at);
        return { kind: command.kind, rowId: requireUuid(row.rowId), newRowId: requireUuid(row.newRowId),
          at: Object.hasOwn(at, "beforeTokenId")
            ? { beforeTokenId: exact(at, ["beforeTokenId"]).beforeTokenId === null ? null : requireUuid(at.beforeTokenId) }
            : selection(at) };
      }
      case "join_rows": {
        const row = exact(command, ["kind", "rowId", "direction", "words"]);
        if (row.direction !== "previous" && row.direction !== "next") return refuse("invalid_preview_direction");
        return { kind: command.kind, rowId: requireUuid(row.rowId), direction: row.direction,
          words: row.words === null ? null : selection(row.words) };
      }
      case "delete_rows": {
        const row = exact(command, ["kind", "rowIds"]);
        if (!Array.isArray(row.rowIds) || row.rowIds.length === 0 || row.rowIds.length > MAX_PREVIEW_COMMANDS) return refuse("invalid_preview_rows");
        return { kind: command.kind, rowIds: row.rowIds.map(requireUuid) };
      }
      default: return refuse("invalid_preview_command");
    }
  });
  return { script, commands };
}

export interface PresenterAnalysisReceipt {
  /** True when this exact analysis had already been published; nothing changed. */
  duplicateDelivery: boolean;
  analysis: PresenterAnalysisV1;
}

export interface PresenterPaceSample {
  takeId: string;
  recordingName: string;
  takeNumber: number;
  shotOn: string | null;
  startMs: number;
  durationMs: number;
  spokenWords: number;
  excerpt: string;
  wordsPerMinute: number;
}

const ajv = new Ajv2020({ strict: true, strictTypes: false });
formatsModule.default.default(ajv);
ajv.addSchema(recordingsSchema);
const validSubmission = ajv.compile<PresenterAnalysisSubmissionV1>({
  $ref: recordingsSchema.$id + "#/$defs/PresenterAnalysisSubmissionV1",
});

type Where = Readonly<Record<string, string | number>>;
const refuse = (reason: string, where: Where = {}): never => {
  throw new ProjectDocumentError("invalid_request", 400, { reason, ...where });
};
const mismatch = (reason: string, where: Where = {}): never => {
  throw new ProjectDocumentError("content_mismatch", 409, { reason, ...where });
};
const missing = (): ProjectDocumentError => new ProjectDocumentError("not_found", 404);
const unavailable = (): ProjectDocumentError => new ProjectDocumentError("service_unavailable", 503);

const msPerFrame = (rate: string): number => {
  const [numerator, denominator] = rate.split("/").map(Number) as [number, number];
  return denominator * 1000 / numerator;
};

/** Spoken identity of a word: capitals and ordinary punctuation never count, but
 * anything that changes what is said does (3.5 is not 35). Same rule as
 * passage_signature in presenter_approvals.py. */
export function spokenKey(text: string): string {
  const value = text.normalize("NFC").toLowerCase()
    .replace(/\u2019/gu, "'").replace(/[\u2010\u2011]/gu, "-");
  const chars = [...value];
  const is = (pattern: RegExp, char: string | undefined) => char !== undefined && pattern.test(char);
  const alphanumeric = /[\p{L}\p{N}]/u, digit = /\p{Nd}/u;
  const parts: string[] = [];
  let run = "";
  const flush = () => { if (run) parts.push(run); run = ""; };
  chars.forEach((char, i) => {
    const before = chars[i - 1], after = chars[i + 1];
    if (/[\p{L}\p{N}\p{M}]/u.test(char) ||
        (/[.,:/]/u.test(char) && is(digit, before) && is(digit, after)) ||
        (/['-]/u.test(char) && is(alphanumeric, before) && is(alphanumeric, after)) ||
        (/[.+\-\u2212\u2013\u2014]/u.test(char) && is(digit, after)) ||
        (/[%‰]/u.test(char) && is(digit, before))) {
      run += char;
    } else if (/[-\u2212\u2013\u2014]/u.test(char)) {
      const following = chars.slice(i + 1).join("").trimStart();
      flush();
      if (char === "\u2212" || (is(digit, before) && char !== "\u2014") || /^\.?\p{Nd}/u.test(following)) {
        parts.push(char);
      }
    } else {
      flush();
      if (/[\p{S}%‰&@#/]/u.test(char)) parts.push(char);
    }
  });
  flush();
  return is(alphanumeric, value) ? parts.join(" ") : "";
}

// --- What a submission must prove about itself -----------------------------

function checkRecording(facts: RecordingFacts, recording: number): void {
  const { state, offsetMs } = facts.sync;
  if (facts.hasPicture !== (facts.pictureSize !== null)) refuse("picture_size", { recording });
  if (!facts.hasPicture && facts.separateSound) refuse("sound_only_with_separate_sound", { recording });
  if ((facts.separateSound === null) !== (state === "not_needed") ||
      (state === "not_needed" && offsetMs !== null) ||
      (state === "paired" && offsetMs === null)) refuse("sync", { recording });
  if (facts.separateSound?.sha256 === facts.file.sha256) refuse("sync", { recording });
  if (facts.shotAt !== null && facts.shotOn === null) refuse("shoot_time_without_date", { recording });
  if (facts.durationMs <= 0) refuse("duration", { recording });
}

function checkReading(
  reading: ReadingEvidence, sentence: ScriptSentence, facts: RecordingFacts,
  span: { startFrame: number; endFrame: number }, where: Where,
): void {
  const frame = msPerFrame(facts.frameRate);
  const { cut, said, words, differences, quietGaps } = reading;
  if ((cut === null) !== (reading.noCutReason !== null)) refuse("cut", where);
  if (cut && (cut.startFrame >= cut.endFrame || cut.startFrame < span.startFrame ||
      cut.endFrame > span.endFrame)) refuse("cut", where);
  // Everything timed must lie inside the cut, or inside the take without one.
  const bounds = cut ?? span;
  const from = bounds.startFrame * frame - EPSILON_MS;
  const to = Math.min(bounds.endFrame * frame, facts.durationMs) + EPSILON_MS;

  if (words.length !== sentence.words.length ||
      words.some((word, i) => word.scriptWordId !== sentence.words[i]!.id)) refuse("reading_words", where);

  // Differences tell apart words that were said as written from all others.
  const changedWords = new Set<number>(), changedSaid = new Set<number>();
  const omitted = new Set<number>();
  let lastScript = 0, lastSaid = 0;
  for (const { kind, scriptFrom, scriptTo, saidFrom, saidTo } of differences) {
    if (scriptFrom < lastScript || saidFrom < lastSaid || scriptTo < scriptFrom || saidTo < saidFrom ||
        scriptTo > words.length || saidTo > said.words.length ||
        (scriptTo > scriptFrom) !== (kind !== "added") ||
        (saidTo > saidFrom) !== (kind !== "omitted")) refuse("differences", where);
    for (let i = scriptFrom; i < scriptTo; i++) {
      changedWords.add(i);
      if (kind === "omitted") omitted.add(i);
    }
    for (let i = saidFrom; i < saidTo; i++) changedSaid.add(i);
    lastScript = scriptTo;
    lastSaid = saidTo;
  }
  if (reading.reachesStart !== !changedWords.has(0) ||
      reading.reachesEnd !== !changedWords.has(words.length - 1)) refuse("reaches_ends", where);

  let nextHeard = said.firstHeard, clock = 0;
  const placed = new Set<number>();
  words.forEach((word, i) => {
    const at = { ...where, word: i };
    if (word.heard) {
      if (word.heard.first < nextHeard || word.heard.last < word.heard.first ||
          word.heard.last >= said.firstHeard + said.words.length || omitted.has(i)) refuse("heard_words", at);
      for (let n = word.heard.first - said.firstHeard; n <= word.heard.last - said.firstHeard; n++) {
        // A word said as written cannot rest on a changed or added one, or the reverse.
        if (changedSaid.has(n) !== changedWords.has(i)) refuse("heard_words", at);
        placed.add(n);
      }
      nextHeard = word.heard.last + 1;
    } else if (!changedWords.has(i)) refuse("heard_words", at);
    if (word.timing === "missing") return;
    if (word.endMs <= word.startMs || word.startMs < clock - EPSILON_MS ||
        word.startMs < from || word.endMs > to) refuse("word_times", at);
    clock = word.endMs;
  });
  if (said.words.some((_, i) => !placed.has(i) && !changedSaid.has(i))) refuse("said_words", where);

  const timed = words.flatMap((word) => word.timing === "missing" ? [] : [word]);
  let lastGap = timed[0]?.startMs ?? 0;
  for (const { startMs, endMs } of quietGaps) {
    if (startMs < lastGap - EPSILON_MS || endMs <= startMs || !timed.length || endMs > timed.at(-1)!.endMs + EPSILON_MS ||
        Math.ceil((startMs - EPSILON_MS) / frame) > Math.floor((endMs + EPSILON_MS) / frame) ||
        timed.some((word) => word.timing === "measured" &&
          startMs < word.endMs - EPSILON_MS && endMs > word.startMs + EPSILON_MS)) refuse("quiet_gaps", where);
    lastGap = endMs;
  }
}

/** Everything that can be checked without the database. */
export function checkedPresenterSubmission(input: unknown, projectId: string): PresenterAnalysisSubmissionV1 {
  if (!validSubmission(input)) {
    // Only the place is reported: the refused value may itself be a local path.
    return refuse("schema", { at: validSubmission.errors?.[0]?.instancePath ?? "" });
  }
  if (requireUuid(input.projectId) !== projectId) mismatch("project");
  const bySource = new Map<string, RecordingFacts>();
  input.recordings.forEach((facts, i) => {
    if (bySource.has(facts.file.sha256)) refuse("repeated_recording", { recording: i });
    bySource.set(facts.file.sha256, facts);
    checkRecording(facts, i);
  });
  const orders = new Map<string, Map<number, number>>();
  input.takes.forEach((take, i) => {
    const facts = bySource.get(take.recordingSha256) ?? refuse("unknown_recording", { take: i });
    if (take.span.startFrame >= take.span.endFrame ||
        take.span.endFrame > Math.ceil((facts.durationMs - EPSILON_MS) / msPerFrame(facts.frameRate))) {
      refuse("take_span", { take: i });
    }
    const order = orders.get(take.recordingSha256) ?? new Map<number, number>();
    orders.set(take.recordingSha256, order);
    if (order.has(take.order)) refuse("take_order", { take: i });
    order.set(take.order, take.span.startFrame);
    const read = new Set<number>();
    const takeSpeech = take.said;
    take.readings.forEach((reading, j) => {
      const where = { take: i, reading: j };
      const sentence = input.sentences[reading.sentenceIndex];
      if (!sentence || sentence.rowId !== take.rowId || read.has(reading.sentenceIndex)) {
        return refuse("reading_sentence", where);
      }
      read.add(reading.sentenceIndex);
      checkReading(reading, sentence, facts, take.span, where);
      if (takeSpeech) {
        const offset = reading.said.firstHeard - takeSpeech.firstHeard;
        if (offset < 0 || reading.said.words.some((word, index) => word !== takeSpeech.words[offset + index])) {
          refuse("take_said_words", where);
        }
      }
    });
  });
  for (const order of orders.values()) {
    const starts = [...order].sort(([a], [b]) => a - b).map(([, start]) => start);
    if (starts.some((start, i) => i > 0 && start < starts[i - 1]!)) refuse("take_order");
  }
  return input;
}

/** The rows and words must be this project's own saved script, word for word. */
function checkSentences(sentences: readonly ScriptSentence[], document: ScriptDocumentV2): void {
  const places = new Map<string, { row: string; index: number; at: number; text: string }>();
  const rows = new Set<string>();
  let at = 0;
  for (const block of document.activeDraft.blocks) {
    if (block.type !== "narration") continue;
    rows.add(block.id);
    block.tokens.filter((token) => token.spoken !== false).forEach((token, index) => {
      places.set(token.id, { row: block.id, index, at: at++, text: token.value });
    });
  }
  let last = -1;
  sentences.forEach(({ rowId, words }, sentence) => {
    if (!rows.has(rowId)) mismatch("script_row", { sentence });
    let previous: number | undefined;
    for (const word of words) {
      const place = places.get(word.id);
      if (!place || place.row !== rowId || place.text !== word.text || place.at <= last ||
          (previous !== undefined && place.index !== previous + 1)) {
        return mismatch("script_words", { sentence });
      }
      previous = place.index;
      last = place.at;
    }
  });
}

// --- Which readings and takes are already known ----------------------------

/** Where a reading sits in its source, in milliseconds on the sound's own clock
 * when separate sound is paired, so correcting sync leaves readings alone. */
interface Position {
  cut: readonly [number, number] | null;
  speech: readonly [number, number] | null;
  /** Its first word's place among the words heard: all there is to go by without a cut or a timed word. */
  heard: number;
}

function positionOf(reading: ReadingEvidence, facts: RecordingFacts): Position & { sound: string | null } {
  const paired = facts.sync.state === "paired" && facts.separateSound;
  const shift = paired ? facts.sync.offsetMs! : 0;
  const frame = msPerFrame(facts.frameRate);
  const timed = reading.words.flatMap((word) => word.timing === "missing" ? [] : [word]);
  return {
    sound: paired ? paired.sha256 : null,
    cut: reading.cut && [reading.cut.startFrame * frame + shift, reading.cut.endFrame * frame + shift],
    speech: timed.length ? [timed[0]!.startMs + shift, timed.at(-1)!.endMs + shift] : null,
    heard: reading.said.firstHeard,
  };
}

/** How many frames apart two readings are, or null when they are not the same place. */
function framesApart(a: ReturnType<typeof positionOf>, b: ReturnType<typeof positionOf>, frame: number): number | null {
  if (a.sound !== b.sound) return null;
  if (![a.cut, a.speech, b.cut, b.speech].some(Boolean)) return a.heard === b.heard ? 0 : null;
  const [one, two] = a.cut && b.cut ? [a.cut, b.cut] : [a.speech, b.speech];
  if (!one || !two) return null;
  const apart = Math.max(Math.abs(one[0] - two[0]), Math.abs(one[1] - two[1])) / frame;
  return apart <= SAME_READING_FRAMES + 1e-6 ? apart : null;
}

/** The words matched and the words said. A different script wording is a different
 * reading, because saved choices point at positions in its words. */
const wordsDigest = (reading: ReadingEvidence, sentence: ScriptSentence): string => fingerprint({
  script: sentence.words.map(({ text }) => spokenKey(text)),
  said: reading.said.words.map(spokenKey).filter(Boolean).join(" "),
});

/** Closest pairs first; ties go to the earlier entry. Each side is used once. */
function pairUp(candidates: { incoming: number; known: string; distance: number }[]): Map<number, string> {
  const pairs = new Map<number, string>(), used = new Set<string>();
  for (const { incoming, known } of candidates.sort((a, b) => a.distance - b.distance)) {
    if (pairs.has(incoming) || used.has(known)) continue;
    pairs.set(incoming, known);
    used.add(known);
  }
  return pairs;
}

interface KnownReading { reading_id: string; recording_id: string; take_id: string; words_digest: string; position_json: string }
interface KnownTake { take_id: string; row_id: string; take_number: string; recording_id: string; start_frame: string; end_frame: string }
interface AnalysisRow { analysis_json: string; content_digest: string }

const verified = <T>(json: string, digest: string): T => {
  if (sha256(json) !== digest) throw unavailable();
  return JSON.parse(json) as T;
};

function paceSample(take: PublishedTake, recording: Recording): PresenterPaceSample | undefined {
  if (!take.said) return;
  const words = take.said.words.join(" ").replace(/\[[^\]]*\]/gu, " ")
    .split(/\s+/u).filter((word) => /[\p{L}\p{N}]/u.test(word));
  if (!words.length) return;
  const text = [...words.join(" ")];
  const frameMs = msPerFrame(recording.frameRate);
  const startMs = Math.round(take.span.startFrame * frameMs);
  const durationMs = Math.round((take.span.endFrame - take.span.startFrame) * frameMs);
  return {
    takeId: take.takeId, recordingName: recording.file.name, takeNumber: take.number, shotOn: recording.shotOn,
    startMs, durationMs, spokenWords: words.length, excerpt: text.length > 140 ? text.slice(0, 140).join("").trimEnd() + "…" : text.join(""),
    wordsPerMinute: durationMs > 0 ? Math.round(words.length / (durationMs / 60_000)) : 0,
  };
}

/** Use the first published whole-take speech and its matching frame span. */
export async function presenterPaceSamples(db: SqlClient, projectId: string, takeId?: string): Promise<PresenterPaceSample[]> {
  const analyses = await db.query<AnalysisRow & { take_ids: string[] }>(
    "SELECT a.analysis_json,a.content_digest,array_agg(t.take_id::text) AS take_ids " +
    "FROM stt_presenter_takes t JOIN stt_presenter_analyses a " +
    "ON a.project_id=t.project_id AND a.analysis_id=t.first_analysis_id " +
    "WHERE t.project_id=$1 AND ($2::uuid IS NULL OR t.take_id=$2) " +
    "GROUP BY a.project_id,a.analysis_id ORDER BY a.sequence DESC",
    [projectId, takeId ?? null],
  );
  const samples: PresenterPaceSample[] = [];
  const withoutSpeech = new Map<string, string>();
  function collect(row: AnalysisRow, selected: ReadonlySet<string> | ReadonlyMap<string, string>, firstPublication: boolean) {
    const { recordings, takes } = verified<PresenterAnalysisV1>(row.analysis_json, row.content_digest);
    const byId = new Map(recordings.map((recording) => [recording.recordingId, recording]));
    for (const take of takes) {
      if (!selected.has(take.takeId)) continue;
      const recording = byId.get(take.recordingId);
      if (!recording) throw unavailable();
      if (!take.said) {
        if (firstPublication) withoutSpeech.set(take.takeId, take.recordingId);
        continue;
      }
      withoutSpeech.delete(take.takeId);
      const sample = paceSample(take, recording);
      if (sample) samples.push(sample);
    }
  }
  for (const row of analyses.rows) collect(row, new Set(row.take_ids), true);
  if (withoutSpeech.size) {
    // Old analyses hold only sentence readings. A later publication can supply
    // the full speech without changing the take's permanent ID or old records.
    const later = await db.query<AnalysisRow>(
      "SELECT a.analysis_json,a.content_digest FROM stt_presenter_analyses a " +
      "WHERE a.project_id=$1 AND EXISTS (SELECT 1 FROM stt_presenter_analysis_recordings r " +
      "WHERE r.project_id=a.project_id AND r.analysis_id=a.analysis_id AND r.recording_id=ANY($2::uuid[])) " +
      "ORDER BY a.sequence",
      [projectId, [...new Set(withoutSpeech.values())]],
    );
    for (const row of later.rows) {
      collect(row, withoutSpeech, false);
      if (!withoutSpeech.size) break;
    }
  }
  return samples;
}

export class PresenterRecordingsService {
  constructor(
    private readonly authorization: ProjectAuthorizationService,
    private readonly newId: () => string = randomUUID,
    private readonly now: () => Date = () => new Date(),
    private readonly availability?: PresenterAvailabilityPort,
    private readonly importCoverage?: (projectId: string) => { attention: number; pending: boolean } | undefined,
  ) {}

  private async authorized<T>(
    projectId: string, principal: PrincipalRef, action: "view_document" | "work_beside_script" | "edit_document",
    work: (db: SqlClient, actor: string) => Promise<T>, sessionId?: string,
  ): Promise<T> {
    for (let attempt = 0; attempt < 5; attempt++) {
      try {
        return await this.authorization.withAuthorizedMutation(projectId, principal, action, work, sessionId);
      } catch (error) {
        if (error instanceof ProjectDocumentError || error instanceof ProjectAuthError) throw error;
        const code = typeof error === "object" && error !== null && "code" in error ? error.code : undefined;
        // 23505: another publish took the same number or recorded the same file first.
        if (error instanceof ProjectSerializationConflictError ||
            code === "40001" || code === "40P01" || code === "23505") continue;
        throw unavailable();
      }
    }
    throw unavailable();
  }

  /** Every recording and a summary of every analysis. */
  async list(projectIdInput: string, principal: PrincipalRef): Promise<PresenterRecordingsV1> {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, "view_document", async (db) => {
      const recordings = await this.recordings(db, projectId);
      const analyses = await db.query<{
        analysis_id: string; sequence: string; published_at: Date | string; published_by: string;
        script_document_id: string; script_revision: string; script_digest: string; recording_ids: string[];
      }>(
        "SELECT a.analysis_id,a.sequence::text,a.published_at,a.published_by,a.script_document_id," +
          "a.script_revision::text,a.script_digest,array_agg(r.recording_id::text ORDER BY r.import_order) AS recording_ids " +
          "FROM stt_presenter_analyses a " +
          "JOIN stt_presenter_analysis_recordings f ON f.project_id=a.project_id AND f.analysis_id=a.analysis_id " +
          "JOIN stt_presenter_recordings r ON r.project_id=f.project_id AND r.recording_id=f.recording_id " +
          "WHERE a.project_id=$1 GROUP BY a.project_id,a.analysis_id ORDER BY a.sequence",
        [projectId],
      );
      return {
        schemaVersion: "presenter-recordings/v1", projectId, recordings,
        analyses: analyses.rows.map((row): AnalysisSummary => ({
          analysisId: row.analysis_id, sequence: Number(row.sequence),
          publishedAt: new Date(row.published_at).toISOString(), publishedBy: row.published_by,
          script: { documentId: row.script_document_id, revision: Number(row.script_revision),
            digest: row.script_digest },
          recordingIds: row.recording_ids as AnalysisSummary["recordingIds"],
        })),
      };
    });
  }

  async paceSamples(projectIdInput: string, principal: PrincipalRef) {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, "view_document", async (db) =>
      ({ projectId, samples: await presenterPaceSamples(db, projectId) }));
  }

  private async recordings(db: SqlClient, projectId: string): Promise<CatalogueRecording[]> {
    const found = await db.query<{ recording_id: string; import_order: string; analysis_id: string; facts_json: string }>(
      "SELECT DISTINCT ON (r.import_order) r.recording_id,r.import_order::text,f.analysis_id,f.facts_json " +
        "FROM stt_presenter_recordings r " +
        "JOIN stt_presenter_analysis_recordings f ON f.project_id=r.project_id AND f.recording_id=r.recording_id " +
        "JOIN stt_presenter_analyses a ON a.project_id=f.project_id AND a.analysis_id=f.analysis_id " +
        "WHERE r.project_id=$1 ORDER BY r.import_order,a.sequence DESC",
      [projectId],
    );
    return found.rows.map((row): CatalogueRecording => ({
      recordingId: row.recording_id, importOrder: Number(row.import_order),
      latestAnalysisId: row.analysis_id, ...JSON.parse(row.facts_json) as RecordingFacts,
    }));
  }

  private async takesSnapshot(projectId: string, principal: PrincipalRef, expectedRevision?: number) {
    return await this.authorized(projectId, principal, "view_document", async (db) => {
      const head = await this.scriptHead(db, projectId);
      const revision = Number(head.revision);
      if (expectedRevision !== undefined && expectedRevision !== revision) {
        mismatch("stale_script", { expectedRevision, revision });
      }
      const document = verified<ScriptDocumentV2>(head.document_json, head.content_digest);
      const recordings = await this.recordings(db, projectId);
      const latestIds = [...new Set(recordings.map(({ latestAnalysisId }) => latestAnalysisId))];
      const analyses = latestIds.length === 0 ? [] : (await db.query<AnalysisRow>(
        "SELECT analysis_json,content_digest FROM stt_presenter_analyses WHERE project_id=$1 AND analysis_id=ANY($2::uuid[]) ORDER BY sequence",
        [projectId, latestIds],
      )).rows.map((row) => verified<PresenterAnalysisV1>(row.analysis_json, row.content_digest));
      const chosenIds = [...new Set(document.activeDraft.blocks.flatMap((row) =>
        row.type === "narration" ? (row.presenterReadings ?? []).map(({ readingId }) => readingId) : []))];
      const records = chosenIds.length === 0 ? [] : await this.readingRecords(db, projectId, chosenIds);
      const savedTakeIds = [...new Set([...records.map(({ takeId }) => takeId), ...document.activeDraft.blocks.flatMap(row =>
        row.type === "narration" ? (row.presenterShortlist ?? []).map(take => take.id) : [])])];
      const retainedTakes = (savedTakeIds.length === 0 ? [] : (await db.query<Omit<KnownTake, "row_id">>(
        "SELECT take_id,recording_id,take_number::text,start_frame::text,end_frame::text FROM stt_presenter_takes WHERE project_id=$1 AND take_id=ANY($2::uuid[])",
        [projectId, savedTakeIds],
      )).rows).map(take => ({ takeId: take.take_id, recordingId: take.recording_id, number: Number(take.take_number),
        frameCount: Number(take.end_frame) - Number(take.start_frame) }));
      return { document, script: { documentId: head.document_id, revision, digest: head.content_digest }, recordings, analyses, records, retainedTakes };
    });
  }

  async takeChoiceOptions(projectIdInput: string, principal: PrincipalRef, expectedRevision: number, scope: PresenterChoiceScope,
    play: "current" | "proposed" | undefined, settings: PresenterJumpCutSettings) {
    const projectId = requireUuid(projectIdInput);
    const snapshot = await this.takesSnapshot(projectId, principal, expectedRevision);
    const { document, script } = snapshot;
    if (play === "current") {
      return { script, recordings: this.playbackRecordings(snapshot), playback: presenterPlayback(document, snapshot, scope.rowId) };
    }
    const options = presenterChoiceOptions(document, snapshot, scope, randomUUID);
    for (const option of [options.use, options.whole, options.suggested]) {
      if (option && "command" in option) option.command = avoidNewPresenterJumpCuts(document, snapshot, option.command, settings);
    }
    if (play !== "proposed") return { script, options };
    const option = scope.takeId ? options.use : options.suggested;
    const command = option && "command" in option ? option.command : undefined;
    const playback = command || options.auditionCurrent
      ? presenterPlayback(document, snapshot, scope.rowId, command)
      : null;
    const tightCommand = settings.allowJumpCuts && scope.takeId && command && playback?.jumpCuts.length
      ? presenterChoiceWithTight(document, snapshot, command, settings) : undefined;
    const tight = tightCommand && { command: tightCommand, playback: presenterPlayback(document, snapshot, scope.rowId, tightCommand) };
    return { script, options, playback, tight, recordings: this.playbackRecordings(snapshot),
      ...(scope.takeId === undefined && { takes: this.takesView(projectId, snapshot) }) };
  }

  async cutRepairOptions(projectIdInput: string, principal: PrincipalRef, expectedRevision: number, rowId: string,
    tokenId: string, repair: "current" | "reading" | "before" | "after" | "release" | undefined, settings: PresenterJumpCutSettings) {
    const snapshot = await this.takesSnapshot(requireUuid(projectIdInput), principal, expectedRevision);
    const { document, script } = snapshot;
    const edit = presenterEdit(document, snapshot);
    const cut = edit.cuts.find(cut => cut.rowId === rowId && cut.at.tokenId === tokenId);
    if (!cut) return { script };
    const repairs: PresenterCutRepairs = repair === "current" ? { framing: [] }
      : presenterCutRepairs(document, snapshot, edit, cut, settings, randomUUID);
    if (!repair) return { script, repairs };
    const command = repair === "reading" ? repairs.reading?.command : repair === "release" ? repairs.release :
      repairs.framing.find(offer => offer.side === repair)?.command;
    if (repair !== "current" && !command) return { script };
    return { script, command, playback: presenterPlayback(document, snapshot, rowId, command, cut),
      recordings: this.playbackRecordings(snapshot) };
  }

  /** The saved edit and its evidence are read under one authorized snapshot. */
  async takes(projectIdInput: string, principal: PrincipalRef, expectedRevision?: number): Promise<PresenterTakesView> {
    const projectId = requireUuid(projectIdInput);
    const snapshot = await this.takesSnapshot(projectId, principal, expectedRevision);
    return this.takesView(projectId, snapshot);
  }

  private playbackRecordings({ recordings }: { recordings: CatalogueRecording[] }): PresenterTakesView["recordings"] {
    return recordings.map(({ recordingId, file, shotOn, hasPicture, frameRate, pictureSize }) =>
      ({ recordingId, name: file.name, shotOn, hasPicture, frameRate, pictureSize }));
  }

  private takesView(projectId: string, snapshot: Awaited<ReturnType<PresenterRecordingsService["takesSnapshot"]>>): PresenterTakesView {
    const { document, script, recordings, analyses } = snapshot;
    const latest = new Map(recordings.map((recording) => [recording.recordingId, recording]));
    const takeLengthsMs = Object.fromEntries(analyses.flatMap((analysis) => analysis.takes.flatMap((take) => {
      const recording = latest.get(take.recordingId);
      return recording?.latestAnalysisId === analysis.analysisId ?
        [[take.takeId, (take.span.endFrame - take.span.startFrame) * msPerFrame(recording.frameRate)]] : [];
    })));
    const coverage = this.importCoverage?.(projectId);
    const recordingsNeedingAttention = (coverage?.attention ?? 0) + recordings.filter(recording => recording.sync.state === "unsure").length;
    const playback = presenterPlaybackEdit(document, snapshot, recordingsNeedingAttention > 0 || coverage?.pending === true);
    for (const { takeId, recordingId, frameCount } of snapshot.retainedTakes) {
      const recording = latest.get(recordingId);
      if (recording) takeLengthsMs[takeId] ??= frameCount * msPerFrame(recording.frameRate);
    }
    return {
      projectId, script, ...playback, takeLengthsMs, recordingsNeedingAttention, catalogueRevision: analyses.at(-1)?.analysisId ?? null,
      recordings: this.playbackRecordings(snapshot),
    };
  }

  private async scriptHead(db: SqlClient, projectId: string) {
    const head = (await db.query<{ document_id: string; revision: string; document_json: string; content_digest: string }>(
      "SELECT document_id,revision::text,document_json,content_digest FROM stt_document_heads WHERE project_id=$1", [projectId],
    )).rows[0];
    if (!head) throw missing();
    return head;
  }

  /** The host prepares exports from a saved head. Creating a shared baseline
   * is an authoring action beside the script, including while it is locked. */
  prompterExports(principal: () => PrincipalRef | Promise<PrincipalRef>): PrompterExportStore {
    return {
      replay: async (projectId, creationId) => this.authorized(projectId, await principal(), "work_beside_script",
        (db, actor) => findPrompterExport(db, projectId, actor, creationId)),
      save: async (projectId, creationId, revision, digest, snapshot, result) =>
        this.authorized(projectId, await principal(), "work_beside_script", async (db, actor) => {
          // The original call may have committed while the retry was preparing its export.
          const previous = await findPrompterExport(db, projectId, actor, creationId);
          if (previous) return previous;
          const { rows } = await db.query<PrompterExportRow>(
            "INSERT INTO stt_prompter_exports(project_id,sequence,script_revision,snapshot,created_by,creation_id,export_result) " +
            "SELECT h.project_id,coalesce((SELECT max(sequence) FROM stt_prompter_exports WHERE project_id=$1),0)+1," +
            "h.revision,$4::jsonb,$5,$6,$7::jsonb FROM stt_document_heads h " +
            "WHERE h.project_id=$1 AND h.revision=$2 AND h.content_digest=$3 RETURNING created_at,export_result",
            [projectId, revision, digest, JSON.stringify(snapshot), actor, creationId, JSON.stringify(result)],
          );
          if (!rows[0]) throw new ProjectDocumentError("content_mismatch", 409);
          return exportReceipt(rows[0]);
        }),
    };
  }

  /** A cheap check for a shared export made without a script edit. */
  async prompterExportSequence(projectIdInput: string, principal: PrincipalRef): Promise<string | null> {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, "view_document", async db => {
      const { rows } = await db.query<{ sequence: string }>(
        "SELECT sequence::text FROM stt_prompter_exports WHERE project_id=$1 ORDER BY stt_prompter_exports.sequence DESC LIMIT 1",
        [projectId],
      );
      return rows[0]?.sequence ?? null;
    });
  }

  private async statusInput(projectId: string, principal: PrincipalRef, action: "view_document" | "edit_document" = "view_document", sessionId?: string) {
    const saved = await this.authorized(projectId, principal, action, async (db) => {
      const head = await this.scriptHead(db, projectId);
      const scripts = await db.query<StoredVersion & { analysis_id: string; revision: string }>(
        "SELECT a.analysis_id,r.revision::text AS revision," + STORED_VERSION_COLUMNS + " FROM stt_presenter_analyses a " +
          "JOIN stt_document_revisions r ON r.project_id=a.project_id AND r.revision=a.script_revision " +
          "WHERE a.project_id=$1 AND EXISTS (SELECT 1 FROM stt_presenter_readings x " +
          "WHERE x.project_id=a.project_id AND x.first_analysis_id=a.analysis_id) ORDER BY r.revision",
        [projectId],
      );
      const readings = await db.query<{ record_json: string }>(
        "SELECT record_json FROM stt_presenter_readings WHERE project_id=$1 ORDER BY reading_id", [projectId],
      );
      const last = action === "view_document" ? (await db.query<{ revision: string; sequence: string; created_at: Date | string; snapshot: PrompterSnapshot } & StoredVersion>(
        "SELECT e.sequence::text,e.created_at,e.snapshot,r.revision::text AS revision," + STORED_VERSION_COLUMNS + " FROM stt_prompter_exports e " +
        "JOIN stt_document_revisions r ON r.project_id=e.project_id AND r.revision=e.script_revision " +
        "WHERE e.project_id=$1 ORDER BY e.sequence DESC LIMIT 1", [projectId],
      )).rows[0] : undefined;
      const lastDocument = last && (last.revision === head.revision ? head : await new SavedVersions(db, projectId).open(last));
      return { head, scripts: await this.opened(db, projectId, scripts.rows), readings: readings.rows, recordings: await this.recordings(db, projectId), last, lastDocument };
    }, sessionId);
    const { head, recordings } = saved;
    const readings = saved.readings.map((row) => JSON.parse(row.record_json) as PresenterReadingRecordV1);
    const recordedScripts = new Map(saved.scripts.map((row): [string, SavedScriptV2] => [row.analysis_id,
      { revision: Number(row.revision), document: verified<ScriptDocumentV2>(row.document_json, row.content_digest) }]));
    // Asked outside the transaction: looking for files can be slow. No answer means unknown.
    const availability = recordings.length === 0 ? undefined :
      await this.availability?.(projectId, recordings.map(({ recordingId }) => recordingId)).catch(() => undefined);
    const offline = readings.filter(({ recordingId }) => availability?.get(recordingId) === "offline")
      .map(({ analysisId }) => recordedScripts.get(analysisId)?.revision ?? 0);
    const earlier = offline.length === 0 ? [] :
      await this.earlierScripts(projectId, principal, Math.min(...offline), Number(head.revision));
    const document = verified<ScriptDocumentV2>(head.document_json, head.content_digest);
    const input: PresenterRecordingStatusInputV2 = {
      document, readings, recordings, recordedScripts, earlier, ...(availability && { availability }),
    };
    const script = { documentId: head.document_id, revision: Number(head.revision), digest: head.content_digest };
    return { input, script, recordedScripts, recordings, last: saved.last, lastDocument: saved.lastDocument };
  }

  /** A bounded, read-only simulation against the exact saved head, not caller-supplied script or status. */
  async previewEdit(projectIdInput: string, principal: PrincipalRef, value: unknown, sessionId?: string): Promise<PresenterEditPreviewView> {
    const projectId = requireUuid(projectIdInput);
    const { script: expected, commands } = parsePresenterEditPreview(value);
    const { input, script } = await this.statusInput(projectId, principal, "edit_document", sessionId);
    if (expected.documentId !== script.documentId || expected.revision !== script.revision || expected.digest !== script.digest) {
      throw new ProjectDocumentError("version_conflict", 409);
    }
    let proposed = input.document;
    for (const command of commands) {
      const activeIds = new Set(proposed.activeDraft.blocks.map(({ id }) => id));
      if (command.kind === "delete_rows" && command.rowIds.some((id) => !activeIds.has(id))) refuse("invalid_preview_target");
      const result = applyRowEditV2(proposed, proposed.rowEditRevision ?? 0, command);
      if (!result.ok) refuse("invalid_proposed_row_edit");
      proposed = result.document;
    }
    const { touched, retention } = prospectiveRecordedEditV2(input, proposed);
    if (!retention.ok) return refuse(retention.diagnostic.code);
    if (!validateScriptDocumentV2(retention.document).valid) return refuse("invalid_recorded_removal");
    // File availability is asked outside the transaction. Recheck permission,
    // lease and the exact saved head after that asynchronous work.
    await this.authorized(projectId, principal, "edit_document", async (db) => {
      const head = (await db.query<{ document_id: string; revision: string; content_digest: string }>(
        "SELECT document_id,revision::text,content_digest FROM stt_document_heads WHERE project_id=$1", [projectId],
      )).rows[0];
      if (!head || head.document_id !== script.documentId || Number(head.revision) !== script.revision || head.content_digest !== script.digest) {
        throw new ProjectDocumentError("version_conflict", 409);
      }
    }, sessionId);
    return { projectId, script, proposalDigest: recordingProposalDigest(proposed), touched,
      retainedRemovals: retention.retained, retainedDigest: recordingProposalDigest(retention.document) };
  }

  /** What is recorded, changed since or missing video in the saved script. Worked out each time, never stored. */
  async status(projectIdInput: string, principal: PrincipalRef): Promise<PresenterStatusView> {
    const projectId = requireUuid(projectIdInput);
    const { input, script, recordedScripts, recordings, last, lastDocument } = await this.statusInput(projectId, principal);
    const document = input.document;
    const status = presenterRecordingStatusV2(input);
    const lastPrompter = last && lastDocument && {
      ...compareLastPrompterExportV2({ ...last.snapshot,
        document: verified<ScriptDocumentV2>(lastDocument.document_json, lastDocument.content_digest) }, { document, recording: status }),
      createdAt: new Date(last.created_at).toISOString(), scope: last.snapshot.scope,
    };
    const words = presenterEntryWordsV2(document, status);
    const dates = await this.entryDates(projectId, principal, presenterEntryQuestionsV2(document, status, recordedScripts), script.revision);
    return {
      projectId, script,
      ...status,
      ...(lastPrompter && { lastPrompter }),
      ...(last && { prompterExportSequence: last.sequence }),
      entries: status.entries.map((entry, index) => ({
        ...entry, ...words[index]!,
        changedAt: entry.kind === "changed" ? dates.get(entry) ?? null : null,
        addedAt: entry.kind === "never_recorded" ? dates.get(entry) ?? null : null,
      })),
      lastShotOn: recordings.flatMap(({ shotOn }) => shotOn ?? []).sort().at(-1) ?? null,
    };
  }

  /**
   * The save that first had each entry as it is now. It looks halfway each
   * time, so a long History costs a few reads. Words changed there and back
   * more than once can get the date of an earlier change. Without a version it
   * needs, because that one is damaged, an entry has no date.
   */
  private async entryDates(
    projectId: string, principal: PrincipalRef, questions: readonly PresenterEntryQuestionV2[], headRevision: number,
  ): Promise<Map<PresenterEntryQuestionV2["entry"], string>> {
    const dates = new Map<PresenterEntryQuestionV2["entry"], string>();
    if (questions.length === 0) return dates;
    return await this.authorized(projectId, principal, "view_document", async (db) => {
      dates.clear();
      const saves = (await db.query<{ revision: string; created_at: Date | string }>(
        "SELECT revision::text,created_at FROM stt_document_revisions " +
          "WHERE project_id=$1 AND revision>=$2 AND revision<=$3 ORDER BY stt_document_revisions.revision",
        [projectId, Math.min(...questions.map(({ after }) => after)), headRevision],
      )).rows;
      const versions = new SavedVersions(db, projectId);
      const read = new Map<number, NarrationBlockV2[] | null>();
      const rowsAt = async (index: number) => {
        const known = read.get(index);
        if (known !== undefined) return known;
        const saved = (await db.query<StoredVersion>(
          "SELECT " + STORED_VERSION_COLUMNS + " FROM stt_document_revisions r WHERE r.project_id=$1 AND r.revision=$2",
          [projectId, saves[index]!.revision],
        )).rows[0]!;
        let rows: NarrationBlockV2[] | null = null;
        try {
          const { activeDraft } = verified<ScriptDocumentV2>((await versions.open(saved)).document_json, saved.content_digest);
          rows = activeDraft.blocks.flatMap((block) => block.type === "narration" ? [block] : []);
        } catch (error) {
          if (!(error instanceof ProjectDocumentError)) throw error;
        }
        read.set(index, rows);
        return rows;
      };
      questions: for (const { entry, after, asNow } of questions) {
        let before = saves.findIndex(({ revision }) => Number(revision) === after);
        let since = saves.length - 1;
        if (before < 0 || before >= since) continue;
        const first = await rowsAt(before);
        if (first === null || asNow(first)) continue;
        while (since - before > 1) {
          const middle = Math.floor((before + since) / 2);
          const rows = await rowsAt(middle);
          if (rows === null) continue questions;
          if (asNow(rows)) since = middle;
          else before = middle;
        }
        dates.set(entry, new Date(saves[since]!.created_at).toISOString());
      }
      return dates;
    });
  }

  private async opened<R extends StoredVersion>(db: SqlClient, projectId: string, rows: readonly R[]): Promise<OpenedVersion<R>[]> {
    const versions = new SavedVersions(db, projectId), opened: OpenedVersion<R>[] = [];
    for (const row of rows) opened.push(await versions.open(row));
    return opened;
  }

  /** All of them: leaving some out could bring back a sentence whose offline recording must wait. */
  private async earlierScripts(
    projectId: string, principal: PrincipalRef, after: number, before: number,
  ): Promise<{ revision: number; rows: NarrationBlockV2[] }[]> {
    const scripts: { revision: number; rows: NarrationBlockV2[] }[] = [];
    // Most rows stay the same from one save to the next, so each version is kept once.
    const versions = new Map<string, NarrationBlockV2>();
    for (let from = after; ;) {
      const page = await this.authorized(projectId, principal, "view_document", async (db) => this.opened(db, projectId, (await db.query<
        StoredVersion & { revision: string }
      >(
        "SELECT r.revision::text AS revision," + STORED_VERSION_COLUMNS + " FROM stt_document_revisions r " +
          "WHERE r.project_id=$1 AND r.revision>$2 AND r.revision<$3 ORDER BY r.revision LIMIT $4",
        [projectId, from, before, EARLIER_SCRIPTS_PAGE],
      )).rows));
      for (const row of page) {
        const { activeDraft } = verified<ScriptDocumentV2>(row.document_json, row.content_digest);
        scripts.push({ revision: Number(row.revision), rows: activeDraft.blocks.flatMap((block) => {
          if (block.type !== "narration") return [];
          const key = JSON.stringify([block.id, block.state, block.plainDirection, block.text, block.tokens]);
          const known = versions.get(key) ?? block;
          versions.set(key, known);
          return [known];
        }) });
      }
      if (page.length < EARLIER_SCRIPTS_PAGE) return scripts;
      from = scripts.at(-1)!.revision;
    }
  }

  async getAnalysis(
    projectIdInput: string, principal: PrincipalRef, analysisIdInput: string,
  ): Promise<PresenterAnalysisV1> {
    const projectId = requireUuid(projectIdInput), analysisId = requireUuid(analysisIdInput);
    return await this.authorized(projectId, principal, "view_document", async (db) => {
      const found = await db.query<AnalysisRow>(
        "SELECT analysis_json,content_digest FROM stt_presenter_analyses WHERE project_id=$1 AND analysis_id=$2",
        [projectId, analysisId],
      );
      if (!found.rows[0]) throw missing();
      return verified<PresenterAnalysisV1>(found.rows[0].analysis_json, found.rows[0].content_digest);
    });
  }

  /** Saved choices outlive the analysis that made them. Unknown IDs are left out. */
  async getReadings(
    projectIdInput: string, principal: PrincipalRef, readingIds: readonly string[],
  ): Promise<PresenterReadingRecordV1[]> {
    const projectId = requireUuid(projectIdInput);
    const ids = [...new Set(readingIds.map(requireUuid))];
    if (ids.length > MAX_READING_IDS) refuse("too_many_readings");
    return await this.authorized(projectId, principal, "view_document", (db) => this.readingRecords(db, projectId, ids));
  }

  private async readingRecords(db: SqlClient, projectId: string, ids: readonly string[]): Promise<PresenterReadingRecordV1[]> {
    const found = await db.query<{ record_json: string }>(
      "SELECT record_json FROM stt_presenter_readings WHERE project_id=$1 AND reading_id=ANY($2::uuid[]) ORDER BY reading_id",
      [projectId, ids],
    );
    return found.rows.map((row) => JSON.parse(row.record_json) as PresenterReadingRecordV1);
  }

  /** Adds one analysis and changes nothing already published. The content is the
   * idempotency key, so a retry by anyone returns the first result. */
  async publish(
    projectIdInput: string, principal: PrincipalRef, input: unknown, writeSessionId?: string,
  ): Promise<PresenterAnalysisReceipt> {
    const projectId = requireUuid(projectIdInput);
    const sessionId = writeSessionId === undefined ? undefined : requireUuid(writeSessionId);
    let checked: { submission: PresenterAnalysisSubmissionV1; digest: string } | undefined;
    return await this.authorized(projectId, principal, "work_beside_script", async (db, actor) => {
      if (!checked) {
        const submission = checkedPresenterSubmission(input, projectId);
        checked = { submission, digest: fingerprint(submission) };
      }
      const { submission, digest } = checked;
      const prior = await db.query<AnalysisRow>(
        "SELECT analysis_json,content_digest FROM stt_presenter_analyses WHERE project_id=$1 AND submission_digest=$2",
        [projectId, digest],
      );
      if (prior.rows[0]) {
        return { duplicateDelivery: true,
          analysis: verified<PresenterAnalysisV1>(prior.rows[0].analysis_json, prior.rows[0].content_digest) };
      }
      await this.checkScript(db, projectId, submission);
      return { duplicateDelivery: false, analysis: await this.add(db, projectId, actor, submission, digest) };
    }, sessionId);
  }

  private async checkScript(db: SqlClient, projectId: string, { script, sentences }: PresenterAnalysisSubmissionV1): Promise<void> {
    const found = await db.query<StoredVersion & { document_id: string }>(
      "SELECT r.document_id," + STORED_VERSION_COLUMNS +
        " FROM stt_document_revisions r WHERE r.project_id=$1 AND r.revision=$2",
      [projectId, script.revision],
    );
    const saved = found.rows[0];
    if (!saved || saved.document_id !== requireUuid(script.documentId) || saved.content_digest !== script.digest) {
      return mismatch("script_revision");
    }
    checkSentences(sentences, verified<ScriptDocumentV2>(
      (await new SavedVersions(db, projectId).open(saved)).document_json, saved.content_digest));
  }

  private async add(
    db: SqlClient, projectId: string, actor: string, submission: PresenterAnalysisSubmissionV1, digest: string,
  ): Promise<PresenterAnalysisV1> {
    const analysisId = this.newId();
    const { next } = (await db.query<{ next: string }>(
      "SELECT (COALESCE(max(sequence),0)+1)::text AS next FROM stt_presenter_analyses WHERE project_id=$1", [projectId],
    )).rows[0]!;

    // Recordings: the same bytes are the same recording, whatever the file is called now.
    const registered = await db.query<{ recording_id: string; source_sha256: string; facts_json: string; import_order: string }>(
      "SELECT DISTINCT ON (r.import_order) r.recording_id,r.source_sha256,r.import_order::text,f.facts_json " +
        "FROM stt_presenter_recordings r JOIN stt_presenter_analysis_recordings f " +
        "ON f.project_id=r.project_id AND f.recording_id=r.recording_id WHERE r.project_id=$1 ORDER BY r.import_order",
      [projectId],
    );
    const known = new Map(registered.rows.map((row) => [row.source_sha256, row]));
    let importOrder = Number(registered.rows.at(-1)?.import_order ?? 0);
    const newRecordings: { recording_id: string; source_sha256: string; import_order: number }[] = [];
    const recordings = submission.recordings.map((facts, recording): Recording => {
      const old = known.get(facts.file.sha256);
      if (!old) {
        const recordingId = this.newId();
        newRecordings.push({ recording_id: recordingId, source_sha256: facts.file.sha256, import_order: ++importOrder });
        return { recordingId, ...facts };
      }
      // Frame numbers in earlier analyses only stay true on the same frame grid.
      const before = JSON.parse(old.facts_json) as RecordingFacts;
      if (msPerFrame(before.frameRate) !== msPerFrame(facts.frameRate) || before.hasPicture !== facts.hasPicture ||
          fingerprint(before.pictureSize) !== fingerprint(facts.pictureSize)) mismatch("recording_changed", { recording });
      return { recordingId: old.recording_id, ...facts };
    });
    const bySource = new Map(recordings.map((recording) => [recording.file.sha256, recording]));
    const recordingIds = recordings.map(({ recordingId }) => recordingId);

    // Readings: match each one to the first published record of it, if any.
    const oldReadings = (await db.query<KnownReading>(
      "SELECT r.reading_id,r.recording_id,r.take_id,r.words_digest,r.position_json FROM stt_presenter_readings r " +
        "JOIN stt_presenter_analyses a ON a.project_id=r.project_id AND a.analysis_id=r.first_analysis_id " +
        "WHERE r.project_id=$1 AND r.recording_id=ANY($2::uuid[]) ORDER BY a.sequence,r.reading_id",
      [projectId, recordingIds],
    )).rows;
    const lookup = new Map<string, KnownReading[]>();
    for (const old of oldReadings) {
      const key = old.recording_id + old.words_digest;
      lookup.set(key, [...lookup.get(key) ?? [], old]);
    }
    const incoming = submission.takes.flatMap((take, takeIndex) => take.readings.map((reading) => {
      const recording = bySource.get(take.recordingSha256)!;
      return { takeIndex, reading, recording, position: positionOf(reading, recording),
        words: wordsDigest(reading, submission.sentences[reading.sentenceIndex]!) };
    }));
    const kept = pairUp(incoming.flatMap(({ recording, position, words }, index) =>
      (lookup.get(recording.recordingId + words) ?? []).flatMap((old) => {
        const distance = framesApart(position, JSON.parse(old.position_json) as typeof position, msPerFrame(recording.frameRate));
        return distance === null ? [] : [{ incoming: index, known: old.reading_id, distance }];
      })));

    // Takes: the same performance in the same row keeps its number. A shared
    // reading proves it; otherwise most of the shorter take must overlap.
    const rowIds = [...new Set(submission.takes.map(({ rowId }) => rowId.toLowerCase()))];
    // Order by the column: the bare name would mean the text selected beside it.
    const oldTakes = (await db.query<KnownTake>(
      "SELECT take_id,row_id,take_number::text,recording_id,start_frame::text,end_frame::text FROM stt_presenter_takes " +
        "WHERE project_id=$1 AND row_id=ANY($2::uuid[]) ORDER BY row_id,stt_presenter_takes.take_number",
      [projectId, rowIds],
    )).rows;
    const takeOfReading = new Map(oldReadings.map((old) => [old.reading_id, old.take_id]));
    const shared = new Map<string, number>();
    incoming.forEach(({ takeIndex }, index) => {
      const old = kept.get(index);
      if (old === undefined) return;
      const key = takeIndex + takeOfReading.get(old)!;
      shared.set(key, (shared.get(key) ?? 0) + 1);
    });
    const keptTakes = pairUp(submission.takes.flatMap((take, index) => oldTakes.flatMap((old) => {
      if (old.row_id !== take.rowId.toLowerCase() ||
          old.recording_id !== bySource.get(take.recordingSha256)!.recordingId) return [];
      const start = Number(old.start_frame), end = Number(old.end_frame);
      const overlap = Math.min(end, take.span.endFrame) - Math.max(start, take.span.startFrame);
      const share = overlap / Math.min(end - start, take.span.endFrame - take.span.startFrame);
      const readings = shared.get(index + old.take_id) ?? 0;
      return readings || share > 0.5 ? [{ incoming: index, known: old.take_id, distance: -readings - Math.max(share, 0) / 2 }] : [];
    })));
    const highest = new Map<string, number>();
    for (const old of oldTakes) highest.set(old.row_id, Number(old.take_number));
    const takeById = new Map(oldTakes.map((old) => [old.take_id, old]));
    const numbers = new Map<number, { takeId: string; number: number }>();
    const newTakes: object[] = [];
    // Numbers follow import order, then place in the recording.
    const importPlace = new Map([...registered.rows.map((row) => [row.recording_id, Number(row.import_order)] as const),
      ...newRecordings.map((row) => [row.recording_id, row.import_order] as const)]);
    submission.takes.map((take, index) => ({ take, index, recordingId: bySource.get(take.recordingSha256)!.recordingId }))
      .sort((a, b) => importPlace.get(a.recordingId)! - importPlace.get(b.recordingId)! || a.take.order - b.take.order)
      .forEach(({ take, index, recordingId }) => {
        const old = keptTakes.get(index);
        if (old !== undefined) {
          numbers.set(index, { takeId: old, number: Number(takeById.get(old)!.take_number) });
          return;
        }
        const rowId = take.rowId.toLowerCase(), takeId = this.newId(), number = (highest.get(rowId) ?? 0) + 1;
        highest.set(rowId, number);
        numbers.set(index, { takeId, number });
        newTakes.push({ take_id: takeId, row_id: rowId, take_number: number, recording_id: recordingId,
          start_frame: take.span.startFrame, end_frame: take.span.endFrame });
      });

    const newReadings: object[] = [];
    let place = 0;
    const takes = submission.takes.map(({ recordingSha256, readings, rowId, order, span, said }, index): PublishedTake => {
      const { recordingId } = bySource.get(recordingSha256)!, { takeId, number } = numbers.get(index)!;
      return { takeId, rowId, number, recordingId, order, span, ...(said && { said }), readings: readings.map((evidence) => {
        const at = place++, old = kept.get(at);
        const reading = { readingId: old ?? this.newId(), ...evidence };
        if (old === undefined) {
          const record: PresenterReadingRecordV1 = { analysisId, recordingId, takeId,
            sentence: submission.sentences[evidence.sentenceIndex]!, reading };
          newReadings.push({ reading_id: reading.readingId, recording_id: recordingId, take_id: takeId,
            words_digest: incoming[at]!.words, position_json: JSON.stringify(incoming[at]!.position),
            record_json: JSON.stringify(record) });
        }
        return reading;
      }) };
    });

    const publishedAt = this.now().toISOString();
    const analysis: PresenterAnalysisV1 = {
      schemaVersion: "presenter-analysis/v1", projectId, analysisId, sequence: Number(next), publishedAt,
      publishedBy: actor, script: submission.script, recordings: recordings as PresenterAnalysisV1["recordings"],
      sentences: submission.sentences, takes,
    };
    const analysisJson = JSON.stringify(analysis);
    await db.query(
      "INSERT INTO stt_presenter_analyses(project_id,analysis_id,sequence,script_document_id,script_revision," +
        "script_digest,submission_digest,analysis_json,content_digest,published_by,published_at) " +
        "VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
      [projectId, analysisId, next, submission.script.documentId, submission.script.revision,
        submission.script.digest, digest, analysisJson, sha256(analysisJson), actor, publishedAt],
    );
    const insert = async (table: string, columns: string, rows: readonly object[], extra: string, values: readonly string[]) => {
      if (!rows.length) return;
      const names = columns.replace(/ \w+(?=,|$)/gu, "");
      await db.query(
        `INSERT INTO ${table}(project_id,${extra},${names}) SELECT $1,$2,${names} FROM jsonb_to_recordset($3::jsonb) AS x(${columns})`,
        [projectId, ...values, JSON.stringify(rows)],
      );
    };
    await insert("stt_presenter_recordings", "recording_id uuid,source_sha256 text,import_order bigint",
      newRecordings, "created_by", [actor]);
    await insert("stt_presenter_analysis_recordings", "recording_id uuid,facts_json text",
      recordings.map(({ recordingId, ...facts }) => ({ recording_id: recordingId, facts_json: JSON.stringify(facts) })),
      "analysis_id", [analysisId]);
    await insert("stt_presenter_takes",
      "take_id uuid,row_id uuid,take_number bigint,recording_id uuid,start_frame bigint,end_frame bigint",
      newTakes, "first_analysis_id", [analysisId]);
    await insert("stt_presenter_readings",
      "reading_id uuid,recording_id uuid,take_id uuid,words_digest text,position_json text,record_json text",
      newReadings, "first_analysis_id", [analysisId]);
    return analysis;
  }
}
