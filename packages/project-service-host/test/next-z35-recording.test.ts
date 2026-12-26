import { applyVisualSequenceEditV2 } from "@vera/contracts/authoring-v2";
import type { CatalogueRecording, NarrationBlockV2, PresenterReadingRecordV1, TimedWord } from "@vera/contracts/v2";
import { presenterRecordingStatusV2, type PresenterRecordingEntryV2 } from "@vera/contracts/presenter-recording-status";
import { presenterScript } from "@vera/contracts/presenter-sentences";
import { expect, it } from "vitest";
import { keepRecordingRead, startRecordingRead } from "../browser/next/recording-read.js";
import { compactReturns, compactReturnsWithRecording } from "../browser/next/z35-data.js";
import { base, camera, clip, cutaway, id, narration, script } from "./review-pilot/harbor.js";

function fixture() {
  const makeRow = (back: string) => narration(6, "Again [hold] over then Again here end.",
    at => [base(61, camera("wide")), ...cutaway(62, 61, at("over"), at(back), clip(62, "Cutaway"))]) as unknown as NarrationBlockV2;
  const row = makeRow("then");
  const words = row.tokens.filter(token => token.spoken !== false);
  const token = (index: number) => words[index]!.id;
  const project = { projectId: id(5) };
  const saved = { project, head: { revision: 4, digest: "revision-4",
    document: { id: id(1), activeDraft: { blocks: [row] } } } };
  const cutawayRef = { slotId: id(62), payloadId: id(620), side: "before" } as const;
  const gap = (start: number, end = start): PresenterRecordingEntryV2 => ({
    kind: "video_missing", rowId: row.id, startTokenId: token(start), endTokenId: token(end),
    sectionId: null, sentences: 1, picture: "on_camera", hasTakes: true, pickups: [], cutaway: cutawayRef,
  });
  const status = { projectId: project.projectId, script: { documentId: saved.head.document.id,
    revision: saved.head.revision, digest: saved.head.digest }, sections: [], entries: [gap(2, 3)] };
  const read = startRecordingRead(() => Promise.resolve(Response.json(status)), project.projectId);
  keepRecordingRead(saved, read);
  const returns = (at = saved) => compactReturnsWithRecording(at, row.id);
  return { saved, read, status, returns, row, makeRow, gap, words, token, cutawayRef };
}

it("joins a gap at the return by identity and keeps the cutaway reference", async () => {
  const f = fixture();
  await f.read.refresh();
  expect(f.returns()).toEqual([{
    ...compactReturns(f.row)[0], rowId: f.row.id, slotId: id(61), start: 2, end: 6, framing: "wide",
    missingPicture: [{ startTokenId: f.token(2), endTokenId: f.token(3), hasTakes: true, cutaway: f.cutawayRef }],
  }]);
});

it("intersects the word ranges and ignores other rows, non-video entries and invalid endpoints", async () => {
  const f = fixture();
  f.status.entries = [f.gap(1, 2), { ...f.gap(3), rowId: id(7) }, { ...f.gap(3), kind: "never_recorded" },
    { ...f.gap(3), startTokenId: "removed" }, f.gap(4, 3)];
  await f.read.refresh();
  expect(f.returns()[0]?.missingPicture).toEqual([
    { startTokenId: f.token(2), endTokenId: f.token(2), hasTakes: true, cutaway: f.cutawayRef },
  ]);
});

it("distinguishes repeated words elsewhere on camera in the same row", async () => {
  const f = fixture();
  expect(f.words[0]?.value).toBe(f.words[3]?.value);
  f.status.entries = [f.gap(0)];
  await f.read.refresh();
  expect(f.returns()).toEqual(compactReturns(f.row));
  f.status.entries = [f.gap(3)];
  await f.read.refresh();
  expect(f.returns()[0]?.missingPicture).toMatchObject([{ startTokenId: f.token(3), endTokenId: f.token(3) }]);
});

it("suppresses the warning when the cutaway covers the missing words", async () => {
  const f = fixture();
  await f.read.refresh();
  expect(f.returns()[0]?.missingPicture).toHaveLength(1);
  const row = f.makeRow("here");
  expect(row.tokens.map(token => token.id)).toEqual(f.row.tokens.map(token => token.id));
  const head = { revision: 5, digest: "revision-5", document: { ...f.saved.head.document, activeDraft: { blocks: [row] } } };
  // Even a range ending right at the new boundary has no word in the return.
  f.status.script = { ...f.status.script, revision: head.revision, digest: head.digest };
  await f.read.refresh();
  expect(f.returns({ ...f.saved, head })).toEqual(compactReturns(row));
});

it("clears the warning when the shared read reports restored video on the same revision", async () => {
  const f = fixture();
  await f.read.refresh();
  expect(f.returns()[0]?.missingPicture).toHaveLength(1);
  f.status.entries = [];
  await f.read.refresh();
  expect(f.returns()).toEqual(compactReturns(f.row));
});

it("ignores status from before an edit even when the gap still has matching word IDs", async () => {
  const f = fixture();
  await f.read.refresh();
  expect(f.returns()[0]?.missingPicture).toHaveLength(1);
  const head = { ...f.saved.head, revision: 5, digest: "revision-5" };
  expect(f.returns({ ...f.saved, head })).toEqual(compactReturns(f.row));
  expect(compactReturnsWithRecording(f.saved, f.row.id, { ...f.saved.head, save: "saving" }))
    .toEqual(compactReturns(f.row));
});

it("maps computed recording status after shortening a saved cutaway and clears it when picture is covered", async () => {
  const original = script([narration(6, "Start. Cover these words. Finish.",
    at => [base(61, camera("wide")), ...cutaway(62, 61, at("Cover"), at("Finish"), clip(62, "Cutaway"))])]);
  const row = original.activeDraft.blocks[0] as NarrationBlockV2;
  const [, , these, words, finish] = row.tokens;
  const analysisId = id(70), cameraId = id(71), soundId = id(72);
  const recording = (recordingId: string, hasPicture: boolean): CatalogueRecording => ({
    recordingId, hasPicture, importOrder: recordingId === cameraId ? 1 : 2, latestAnalysisId: analysisId,
    file: { name: hasPicture ? "camera.mov" : "sound.wav", sha256: `sha256:${"a".repeat(64)}`, byteSize: 1 },
    pictureSize: hasPicture ? { width: 1920, height: 1080 } : null, frameRate: "25/1",
    separateSound: null, durationMs: 60_000, shotOn: null, shotAt: null, sync: { state: "not_needed", offsetMs: null },
  });
  const readings = presenterScript([row]).sentences.map(({ words: [first, ...rest] }, sentenceIndex): PresenterReadingRecordV1 => {
    if (!first) throw new Error("Fixture sentence must have a spoken word");
    const camera = sentenceIndex === 1 ? "off" : "on";
    const savedWord = ({ wordId, text }: typeof first) => ({ id: wordId, text: text.replace(/\W/gu, "") });
    const timedWord = ({ wordId }: typeof first, index: number): TimedWord => ({
      scriptWordId: wordId, camera, timing: "measured", heard: { first: index, last: index },
      startMs: sentenceIndex * 1000 + index * 200, endMs: sentenceIndex * 1000 + index * 200 + 150,
    });
    return { analysisId, recordingId: camera === "on" ? cameraId : soundId, takeId: id(80 + sentenceIndex),
      sentence: { rowId: row.id, words: [savedWord(first), ...rest.map(savedWord)] },
      reading: { readingId: id(90 + sentenceIndex), sentenceIndex, cut: null, noCutReason: "not_worked_out",
        said: { firstHeard: 0, words: [savedWord(first).text, ...rest.map(word => savedWord(word).text)] },
        words: [timedWord(first, 0), ...rest.map((word, index) => timedWord(word, index + 1))],
        reachesStart: true, reachesEnd: true, quietGaps: [], differences: [] } };
  });
  const moveReturn = (document: typeof original, tokenId: string) => {
    const current = document.activeDraft.blocks[0] as NarrationBlockV2;
    const edit = applyVisualSequenceEditV2(document, current.primaryVisualSequence!.version,
      { kind: "move_word_boundary", blockId: row.id, boundaryOwnerId: id(67), tokenId });
    expect(edit.ok, JSON.stringify(edit.diagnostics)).toBe(true);
    return edit.document;
  };
  const project = { projectId: original.projectId };
  const recordedScripts = new Map([[analysisId, { document: original, revision: 1 }]]);
  const returns = async (document: typeof original, revision: number, restored = false) => {
    const head = { document, revision, digest: `revision-${revision}` };
    const status = presenterRecordingStatusV2({ document, readings, recordedScripts,
      recordings: [recording(cameraId, true), recording(soundId, restored)] });
    const read = startRecordingRead(() => Promise.resolve(Response.json({
      ...status, projectId: project.projectId, script: { documentId: document.id, revision, digest: head.digest },
    })), project.projectId);
    const saved = { project, head };
    keepRecordingRead(saved, read);
    await read.refresh();
    expect(read.status).toMatchObject({ script: { revision, digest: head.digest } });
    return compactReturnsWithRecording(saved, row.id);
  };
  const shortened = moveReturn(original, these!.id);
  expect(await returns(shortened, 2)).toMatchObject([{
    rowId: row.id, slotId: id(61), start: 2, end: 5,
    missingPicture: [{ startTokenId: these!.id, endTokenId: words!.id, hasTakes: true,
      cutaway: { slotId: id(62), payloadId: id(620), side: "before" } }],
  }]);
  expect(await returns(shortened, 2, true)).toEqual(compactReturns(shortened.activeDraft.blocks[0]!));
  const lengthened = moveReturn(shortened, finish!.id);
  const coveredReturns = compactReturns(lengthened.activeDraft.blocks[0]!);
  expect(coveredReturns).toMatchObject([{ slotId: id(61), start: 4, end: 5 }]);
  expect(await returns(lengthened, 3)).toEqual(coveredReturns);
});
