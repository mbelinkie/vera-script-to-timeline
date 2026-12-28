import { Ajv2020 } from "ajv/dist/2020.js";
import * as formatsModule from "ajv-formats";
import recordingsSchema from "../../../contracts/presenter-recordings-v1.schema.json" with { type: "json" };

import { validateScriptDocumentV2 } from "./authoring-v2-validation.js";
import { sha256CanonicalJson } from "./compiler-core.js";
import type {
  CatalogueRecording, NarrationBlockV2, PresenterAnalysisV1, PresenterReadingRecordV1, PresenterRecordingsV1, PublishedReading,
  ScriptDocumentV2,
} from "./generated/contracts-v2.js";
import {
  presenterEditWithSource, type PresenterEdge, type PresenterPicture, type PresenterPiece,
} from "./presenter-edit.js";
import { presenterWords } from "./presenter-sentences.js";

const ajv = new Ajv2020({ strict: true, strictTypes: false });
formatsModule.default.default(ajv);
ajv.addSchema(recordingsSchema);
const catalogueSchema = ajv.compile<PresenterRecordingsV1>({ $ref: recordingsSchema.$id });
const analysisSchema = ajv.compile<PresenterAnalysisV1>({ $ref: `${recordingsSchema.$id}#/$defs/PresenterAnalysisV1` });
const recordSchema = ajv.compile<PresenterReadingRecordV1>({ $ref: `${recordingsSchema.$id}#/$defs/PresenterReadingRecordV1` });

function frameRateOf(recording: Pick<CatalogueRecording, "frameRate">) {
  const [numerator, denominator] = recording.frameRate.split("/").map(Number) as [number, number];
  return { numerator, denominator };
}

const frameRateKey = ({ numerator, denominator }: ReturnType<typeof frameRateOf>): string => {
  let a = numerator;
  let b = denominator;
  while (b !== 0) [a, b] = [b, a % b];
  return `${numerator / a}/${denominator / a}`;
};

function freezeSource(recording: CatalogueRecording) {
  const { file, separateSound, sync, hasPicture, pictureSize, durationMs } = recording;
  if (sync.state === "unsure") throw new Error(`Recording ${file.sha256} still needs a sound sync check.`);
  if (sync.state === "paired" && (separateSound === null || sync.offsetMs === null)) {
    throw new Error(`Recording ${file.sha256} has incomplete sound sync evidence.`);
  }
  return {
    sha256: file.sha256, byteSize: file.byteSize, hasPicture, pictureSize, durationMs, frameRate: frameRateOf(recording),
    separateSound: sync.state === "paired" ? { sha256: separateSound!.sha256, offsetMs: sync.offsetMs! } : null,
  };
}

type PieceTiming = ReturnType<ReturnType<typeof presenterEditWithSource>["sourceFor"]>;
type PublishedRecording = PresenterAnalysisV1["recordings"][number];

function soundClock(recording: PublishedRecording) {
  const { sync, file, separateSound } = recording;
  if (sync.state === "unsure") return null;
  if (sync.state !== "paired") return { sha256: file.sha256, offsetMs: 0 };
  return separateSound && sync.offsetMs !== null ? { sha256: separateSound.sha256, offsetMs: sync.offsetMs } : null;
}

function onCurrentClock(reading: PublishedReading, before: PublishedRecording, current: CatalogueRecording): PublishedReading {
  const oldClock = soundClock(before);
  const newClock = soundClock(current);
  if (before.file.sha256 !== current.file.sha256 ||
      frameRateKey(frameRateOf(before)) !== frameRateKey(frameRateOf(current)) ||
      !oldClock || !newClock || oldClock.sha256 !== newClock.sha256) {
    throw new Error(`Cannot reconcile recording clocks for reading ${reading.readingId}.`);
  }
  // Keep the same instants on the shared sound file while moving the picture to the corrected clock.
  const shift = oldClock.offsetMs - newClock.offsetMs;
  if (shift === 0) return reading;
  const { numerator, denominator } = frameRateOf(current);
  const frameMs = 1000 * denominator / numerator;
  const move = ({ startMs, endMs }: { startMs: number; endMs: number }) => ({ startMs: startMs + shift, endMs: endMs + shift });
  return {
    ...reading,
    cut: reading.cut && {
      startFrame: Math.floor(reading.cut.startFrame + (shift + 0.001) / frameMs),
      endFrame: Math.ceil(reading.cut.endFrame + (shift - 0.001) / frameMs),
    },
    words: reading.words.map((word) =>
      word.timing === "missing" ? word : { ...word, ...move(word) }) as PublishedReading["words"],
    quietGaps: reading.quietGaps.map(move),
  };
}

/** Freeze the app's saved edit using the same catalogue and source clock as playback. */
export function freezeRecordedConform(input: {
  document: unknown; catalogue: unknown; analyses: readonly unknown[]; records: readonly unknown[];
}) {
  const checked = validateScriptDocumentV2(input.document);
  if (!checked.valid) {
    throw new Error(`Invalid VERA script: ${checked.diagnostics[0]?.message ?? "no document"}`);
  }
  const document = input.document as ScriptDocumentV2;
  const { catalogue } = input;
  if (!catalogueSchema(catalogue)) throw new Error("Invalid presenter-recordings/v1 catalogue.");
  if (catalogue.projectId !== document.projectId) throw new Error("Presenter catalogue belongs to another project.");
  if (new Set(catalogue.recordings.map((recording) => recording.file.sha256)).size !== catalogue.recordings.length ||
    new Set(catalogue.recordings.map((recording) => recording.recordingId)).size !== catalogue.recordings.length) {
    throw new Error("Repeated recording in the presenter catalogue.");
  }

  const summaries = new Map(catalogue.analyses.map((summary) => [summary.analysisId, summary]));
  const analyses = input.analyses.map((analysis) => {
    if (!analysisSchema(analysis)) throw new Error("Invalid presenter-analysis/v1 document.");
    const summary = summaries.get(analysis.analysisId);
    if (analysis.projectId !== document.projectId || summary?.sequence !== analysis.sequence ||
      summary.script.digest !== analysis.script.digest || summary.script.documentId !== analysis.script.documentId ||
      summary.script.revision !== analysis.script.revision ||
      !analysis.recordings.every(({ recordingId }) => summary.recordingIds.includes(recordingId))) {
      throw new Error(`Analysis ${analysis.analysisId} does not match a publication in this project.`);
    }
    return analysis;
  });
  const records = input.records.map((record) => {
    if (!recordSchema(record)) throw new Error("Invalid published presenter reading record.");
    if (!summaries.get(record.analysisId)?.recordingIds.includes(record.recordingId)) {
      throw new Error(`Reading ${record.reading.readingId} does not match a publication in this project.`);
    }
    return record;
  });
  const recordings = new Map(catalogue.recordings.map((recording) => [recording.recordingId, recording]));
  const publicationFacts = new Map(analyses.map(({ analysisId, recordings }) =>
    [analysisId, new Map(recordings.map((recording) => [recording.recordingId, recording]))]));
  const { edit, sourceFor } = presenterEditWithSource(document, { recordings: catalogue.recordings, analyses, records },
    (recordingId, analysisId, reading) => {
      const before = publicationFacts.get(analysisId)?.get(recordingId);
      if (!before) throw new Error(`Missing recording facts for reading ${reading.readingId} from publication ${analysisId}.`);
      return onCurrentClock(reading, before, recordings.get(recordingId)!);
    });
  if (edit.rowsNotRead.length) throw new Error(`Cannot read stage directions in rows ${edit.rowsNotRead.join(", ")}.`);

  // Continuous cuts in presenterEdit only occur where the take changes between rows.
  const flaggedJoins = new Set(edit.flags.filter(({ playsOn }) => playsOn).map(({ into }) => into.rowId));
  const sources = new Map<string, ReturnType<typeof freezeSource>>();
  const rows = new Map(document.activeDraft.blocks.flatMap((row) =>
    row.type === "narration" ? [[row.id, row] as const] : []));
  const sentences = new Map(edit.rows.map((row) => [row.rowId, row.sentences]));
  const missing = new Set(edit.readingsNotFound);
  const plays = edit.plays.map((play) => {
    if (play.kind === "temp_narration") {
      const sentence = sentences.get(play.rowId)![play.sentence - 1]!;
      const words = presenterWords(rows.get(play.rowId)!);
      const text = words.slice(words.findIndex((word) => word.wordId === play.startTokenId),
        words.findIndex((word) => word.wordId === play.endTokenId) + 1)
        .map((word) => word.text + (word.joinsNext ? "" : " ")).join("").trimEnd();
      const reason = sentence.choices.some(({ readingId }) => missing.has(readingId)) ? "missing_reading"
        : sentence.state === "changed" ? "changed_words" : "no_take";
      return { ...play, text, reason, pictures: sentence.pictures };
    }
    const recording = recordings.get(play.recordingId)!;
    const source = freezeSource(recording);
    sources.set(source.sha256, source);
    const { pieces } = play;
    const timings = pieces.map(sourceFor);
    const start = timings[0]!.edge("start");
    const end = timings.at(-1)!.edge("end");
    for (const [edge, index, side] of [[start, 0, "start"], [end, pieces.length - 1, "end"]] as const) {
      if (edge.cannotCut) {
        const timing = timings[index]!;
        throw unmeasured(pieces[index]!, timing.writtenWord(timing.edgeWordIndex(side)));
      }
    }
    if (start.frame === null || end.frame === null || start.frame < 0 || end.frame <= start.frame ||
      end.frame > Math.ceil((source.durationMs - 0.001) * source.frameRate.numerator / (1000 * source.frameRate.denominator))) {
      throw new Error(`Invalid recorded range for reading ${pieces[0]!.readingId}.`);
    }
    const parts = pieces.map((piece, index) => {
      const timing = timings[index]!;
      const part = freezePiece(piece, rows.get(piece.rowId)!,
        sentences.get(piece.rowId)![piece.sentence - 1]!.pictures, timing, index === 0 ? start : null);
      if (index > 0 && pieces[index - 1]!.rowId !== piece.rowId && flaggedJoins.has(piece.rowId)) {
        const boundary = part.start.frame;
        if (boundary === null) throw unmeasured(piece, timing.writtenWord(timing.edgeWordIndex("start")));
        if (boundary <= start.frame! || boundary >= end.frame!) {
          throw new Error(`Invalid flagged boundary in reading ${piece.readingId}.`);
        }
      }
      return part;
    });
    let previous: PresenterPicture | undefined;
    let frame = start.frame;
    for (const part of parts) {
      const row = rows.get(part.rowId)!;
      for (const picture of part.pictures) {
        const boundary = picture.sourceStart?.frame;
        const changesPresenterPicture = source.hasPicture && previous &&
          (previous.shows === "on_camera" || picture.shows === "on_camera") &&
          (previous.shows !== picture.shows || previous.framing !== picture.framing);
        if (changesPresenterPicture && boundary == null) {
          throw unmeasured(part, row.tokens.find(({ id }) => id === picture.startTokenId)!.value);
        }
        if (boundary != null) {
          if (boundary < frame || boundary > end.frame) throw new Error(`Invalid boundary in reading ${part.readingId}.`);
          frame = boundary;
        }
        previous = picture;
      }
    }
    return {
      kind: "take" as const, sourceSha256: source.sha256, start, end, durationFrames: end.frame - start.frame,
      pieces: parts.map((part, index) => {
        const endFrame = index + 1 === parts.length ? end.frame : parts[index + 1]!.start.frame;
        return { ...part, endFrame };
      }),
    };
  });
  const used = [...sources.values()];
  if (new Set(used.map((source) => frameRateKey(source.frameRate))).size > 1) {
    throw new Error("Mixed presenter frame rates cannot be frozen in one snapshot.");
  }

  return {
    schemaVersion: "recorded-conform-snapshot/2" as const,
    script: { documentId: document.id, projectId: document.projectId, sha256: sha256CanonicalJson(document) },
    frameRate: used[0]?.frameRate ?? null,
    sources: used,
    plays,
    timing: edit.timing,
    flags: edit.flags.map(({ at, after, into, playsOn, flag }) => ({ at, after, into, playsOn, ...flag! })),
  };
}

function unmeasured(piece: PresenterPiece, word: string): Error {
  return new Error(`Cannot cut at ${JSON.stringify(word)} in row ${piece.rowId}, sentence ${piece.sentence}: no measured word time.`);
}

function freezePiece(
  piece: PresenterPiece, row: NarrationBlockV2, pictures: readonly PresenterPicture[], timing: PieceTiming,
  playStart: PresenterEdge | null,
) {
  const places = new Map(row.tokens.map((token, index) => [token.id, index]));
  const left = places.get(piece.startTokenId)!;
  const right = places.get(piece.endTokenId)!;
  const words = timing.words.slice(piece.from, piece.to + 1).map((word, offset) => {
    const position = piece.from + offset;
    const chosen = timing.wordIds[offset] ?? null;
    const index = chosen === null ? undefined : places.get(chosen);
    const tokenId = index !== undefined && index >= left && index <= right ? chosen : null;
    return { position, tokenId, scriptWordId: word.scriptWordId, timing: word.timing, startMs: word.startMs, endMs: word.endMs };
  });
  const startAt = (position: number): PresenterEdge => {
    const edge = timing.startAt(position);
    return edge.cannotCut ? { ...edge, frame: null } : edge;
  };
  const start = playStart ?? startAt(piece.from);
  return {
    ...piece, start, words,
    pictures: pictures.flatMap((picture) => {
      const from = Math.max(left, places.get(picture.startTokenId)!);
      const to = Math.min(right, places.get(picture.endTokenId)!);
      if (from > to) return [];
      const startTokenId = row.tokens[from]!.id;
      const at = words.find((word) => word.tokenId === startTokenId);
      const sourceStart = from === left ? start : at ? startAt(at.position) : null;
      return [{ ...picture, startTokenId, endTokenId: row.tokens[to]!.id, sourceStart }];
    }),
  };
}
