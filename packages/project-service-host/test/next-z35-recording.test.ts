import type { NarrationBlockV2 } from "@vera/contracts/v2";
import type { PresenterRecordingEntryV2 } from "@vera/contracts/presenter-recording-status";
import { expect, it } from "vitest";
import { keepRecordingRead, startRecordingRead } from "../browser/next/recording-read.js";
import { compactReturns, compactReturnsWithRecording } from "../browser/next/z35-data.js";
import { base, camera, clip, cutaway, id, narration } from "./review-pilot/harbor.js";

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
