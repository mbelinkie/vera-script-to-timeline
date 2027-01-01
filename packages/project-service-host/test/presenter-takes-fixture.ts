import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { NarrationBlockV2, PresenterAnalysisSubmissionV1, PresenterAnalysisV1, ReadingEvidence, ScriptDocumentV2 } from "@vera/contracts/v2";
import { presenterWordMarkV2 } from "@vera/contracts/presenter-choices";
import { presenterScript } from "@vera/contracts/presenter-sentences";
import { expect } from "vitest";
import type { PresenterImportConfig } from "../src/presenter-import.js";
import type { PreviewVoice } from "../src/preview-voice.js";
import { accountFixture } from "./account-fixture.js";
import { narration } from "./next-live-studio.js";

const sample = JSON.parse(readFileSync(new URL("../../../tests/data/presenter_recordings/example.v1.json", import.meta.url), "utf8")) as {
  script: ScriptDocumentV2; submissions: PresenterAnalysisSubmissionV1[];
};

export const takesPath = (projectId: string) => `/authoring/projects/${projectId}/presenter-recordings/takes`;
export const narrationRow = (document: ScriptDocumentV2, index: number) =>
  document.activeDraft.blocks.filter((block): block is NarrationBlockV2 => block.type === "narration")[index]!;

export function choose(row: NarrationBlockV2, readingId: string, words: readonly { id: string }[]) {
  const choice = { id: randomUUID(), readingId, chosenBy: "editor" as const,
    words: { startTokenId: words[0]!.id, endTokenId: words.at(-1)!.id, from: 0, to: words.length - 1,
      wordMarks: words.map(({ id }) => presenterWordMarkV2(id)).join("") } };
  row.presenterReadings = row.presenterReadings ? [...row.presenterReadings, choice] : [choice];
}

function wordsOf<T>([first, ...rest]: T[]): [T, ...T[]] {
  if (first === undefined) throw new Error("Expected words in the synthetic reading");
  return [first, ...rest];
}

export async function takesFixture(crowded = false, { choices, imports, audioAlternate, playbackRows, review, voice }: {
  choices?: boolean; imports?: PresenterImportConfig; audioAlternate?: boolean; review?: boolean;
  playbackRows?: { text: string; frames?: number; otherDay?: boolean }[]; voice?: PreviewVoice;
} = {}) {
  const { script: seed, submissions } = structuredClone(sample);
  if (choices) {
    const row = narration("The gate opened. We crossed slowly. The bell rang. The ferry waited. Its lamps glowed.");
    const rows = review ? [row, narration("A new sentence needs a recording.")] : [row];
    seed.activeDraft.blocks = rows;
    const { recordings } = submissions[0]!;
    const source = { ...recordings[0], separateSound: null, sync: { state: "not_needed" as const, offsetMs: null } };
    const audio = { ...recordings[1]!, durationMs: source.durationMs };
    const sentences = presenterScript(rows).sentences.map(sentence => ({
      rowId: sentence.rowId, words: wordsOf(sentence.words.map(word => ({ id: word.wordId, text: word.text }))),
    }));
    const coverage = [review ? [0, 1, 2, 4] : [0, 1, 2, 3, 4], [1, 2, 4], [1, 2]];
    submissions[0] = { ...submissions[0]!, sentences, recordings: audioAlternate ? [source, audio] : [source], takes: coverage.map((indices, take) => {
      const start = 24 + 180 * take;
      const readings = indices.map((sentenceIndex, position): ReadingEvidence => {
        const frame = start + position * 28;
        const tokens = sentences[sentenceIndex]!.words;
        const firstHeard = take * 30 + position * 3;
        const missingEnd = take === 2 && position === 0;
        return {
          sentenceIndex, quietGaps: [], differences: [], reachesStart: true, reachesEnd: true,
          cut: missingEnd ? null : { startFrame: frame, endFrame: frame + 27 },
          noCutReason: missingEnd ? "runs_on_after" : null,
          said: { firstHeard, words: wordsOf(tokens.map(word => word.text.toLowerCase())) },
          words: wordsOf(tokens.map(({ id }, word): ReadingEvidence["words"][number] => {
            const heard = { first: firstHeard + word, last: firstHeard + word };
            const startMs = frame * 1001 / 24 + 40 + word * 240;
            return missingEnd && word === tokens.length - 1
              ? { scriptWordId: id, camera: "on", heard, timing: "missing", startMs: null, endMs: null }
              : { scriptWordId: id, camera: "on", heard, timing: review && take === 0 && sentenceIndex === 0 &&
                word === tokens.length - 1 ? "estimated" : "measured", startMs, endMs: startMs + 200 };
          })),
        };
      });
      return { rowId: row.id, recordingSha256: (audioAlternate && take === 1 ? audio : source).file.sha256, order: take + 1, readings,
        span: { startFrame: start, endFrame: start + 28 * indices.length },
        said: { firstHeard: take * 30, words: wordsOf(readings.flatMap(reading => reading.said.words)) } };
    }) };
  }
  if (playbackRows) {
    const rows = playbackRows.map(({ text }) => narration(text));
    seed.activeDraft.blocks = rows;
    const source = submissions[0]!;
    const camera = { ...source.recordings[0], separateSound: null, sync: { state: "not_needed" as const, offsetMs: null } };
    const other = { ...source.recordings[1]!, durationMs: camera.durationMs, shotOn: "2026-12-08" };
    const sentences = presenterScript(rows).sentences.map(sentence => ({
      rowId: sentence.rowId, words: wordsOf(sentence.words.map(word => ({ id: word.wordId, text: word.text }))),
    }));
    submissions[0] = { ...source, recordings: [camera, other], sentences, takes: rows.flatMap((row, index) => {
      const { frames, otherDay } = playbackRows[index]!;
      if (frames === undefined) return [];
      const sentenceIndex = sentences.findIndex(sentence => sentence.rowId === row.id);
      const tokens = sentences[sentenceIndex]!.words;
      const from = 24;
      const said = { firstHeard: index * 20, words: wordsOf(tokens.map(word => word.text.toLowerCase())) };
      const cut = { startFrame: from, endFrame: from + frames };
      const words = wordsOf(tokens.map(({ id }, word): ReadingEvidence["words"][number] => {
        const startMs = (from + frames * word / tokens.length) * 1001 / 24;
        return { scriptWordId: id, camera: "on", heard: { first: said.firstHeard + word, last: said.firstHeard + word },
          timing: "measured", startMs, endMs: startMs + frames * 1001 / 24 / tokens.length };
      }));
      return [{ rowId: row.id, recordingSha256: (otherDay ? other : camera).file.sha256, order: index + 1, said, span: cut,
        readings: [{ sentenceIndex, quietGaps: [], differences: [], reachesStart: true, reachesEnd: true, cut, noCutReason: null, said, words }] }];
    }) };
  }
  if (crowded) {
    const row = narrationRow(seed, 0);
    const extra = narrationRow(seed, 1);
    const picture = extra.primaryVisualSequence?.slots[0];
    if (picture?.kind !== "content") throw new Error("Expected a picture slot in the fixture");
    picture.payload = { kind: "undefined", payloadId: randomUUID(), description: "The bell" };
    for (let repeat = 0; repeat < 10; repeat++) {
      const offset = row.text.length + 1;
      row.text += " " + extra.text;
      row.tokens.push(...extra.tokens.map(token => ({ ...token, id: randomUUID(),
        startOffset: token.startOffset + offset, endOffset: token.endOffset + offset })));
    }
  }
  const h = await accountFixture(false, undefined, undefined, undefined, undefined, undefined, undefined, undefined,
    false, undefined, undefined, undefined, seed, undefined, voice, imports && { imports, edit: () => {} });
  const saved = () => h.documents.getDocument(h.projectId, h.actors.owner!);
  return {
    ...h, saved,
    async save(document: ScriptDocumentV2) {
      const { revision } = await saved();
      return h.documents.putDocument(h.projectId, h.actors.owner!, { expectedRevision: revision, clientMutationId: randomUUID(), document });
    },
    async publish(index: number, keepTake: (take: PresenterAnalysisSubmissionV1["takes"][number]) => boolean = () => true,
      newRecording = false) {
      const { digest, revision, document } = await saved();
      const submission = { ...submissions[index]!, projectId: h.projectId,
        takes: submissions[index]!.takes.filter(keepTake),
        script: { documentId: document.id, revision, digest } };
      if (newRecording) {
        const sha256 = "sha256:" + "d".repeat(64);
        const source = submission.recordings[0];
        submission.recordings = [{ ...source, file: { ...source.file, sha256, name: "New camera.mov" } }];
        submission.takes = submission.takes.map(take => ({ ...take, recordingSha256: sha256 }));
      }
      const response = await fetch(h.origin + `/v1/projects/${h.projectId}/presenter-recordings/analyses`, {
        method: "POST", headers: { authorization: h.bearers.editor!, "content-type": "application/json" },
        body: JSON.stringify(submission),
      });
      expect(response.status, await response.clone().text()).toBe(201);
      return (await response.json() as { analysis: PresenterAnalysisV1 }).analysis;
    },
  };
}
