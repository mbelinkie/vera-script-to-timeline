import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type {
  PresenterAnalysisSubmissionV1, PresenterAnalysisV1, PresenterRecordingsV1, ScriptDocumentV2,
} from "@vera/contracts/v2";
import type { SuiteIdentityPort } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";

import { createProjectApiHandler } from "../src/api.js";
import { applyProjectPresenterRecordingsMigration } from "../src/migration.js";
import { checkedPresenterSubmission, PresenterRecordingsService, spokenKey } from "../src/presenter-recordings.js";
import { harness, initialProject } from "./helpers.js";

/* eslint-disable @typescript-eslint/require-await -- the fake identity port is synchronous */
vi.setConfig({ testTimeout: 120_000 });

interface Example {
  script: ScriptDocumentV2;
  rewordedScript: ScriptDocumentV2;
  submissions: [PresenterAnalysisSubmissionV1, PresenterAnalysisSubmissionV1];
  analyses: [PresenterAnalysisV1, PresenterAnalysisV1];
  catalogue: PresenterRecordingsV1;
}
const exampleText = readFileSync(new URL(
  "../../../tests/data/presenter_recordings/example.v1.json", import.meta.url), "utf8");
const example = () => JSON.parse(exampleText) as Example;
const PROJECT = example().script.projectId;
const exampleId = (group: number, n: number) =>
  `${String(group).padStart(8, "0")}-0000-4000-8000-${String(n).padStart(12, "0")}`;

const cleaners: Array<() => Promise<void>> = [];
afterEach(async () => { for (const close of cleaners.splice(0)) await close(); });

async function setup() {
  const h = await harness();
  cleaners.push(async () => { await h.db.close(); });
  await applyProjectPresenterRecordingsMigration(h.db);
  const { script, rewordedScript } = example();
  await h.service.createProject(h.owner, { projectId: PROJECT, title: "Harbor gate",
    clientRequestId: randomUUID(), document: script });
  await h.service.putDocument(PROJECT, h.owner, { expectedRevision: 0, clientMutationId: randomUUID(),
    document: rewordedScript });
  await h.auth.changeMembership(PROJECT, h.owner, h.editor.principalId, "editor");
  await h.auth.changeMembership(PROJECT, h.owner, h.viewer.principalId, "viewer");
  let ids = 0, days = 0;
  const recordings = new PresenterRecordingsService(h.auth, () => exampleId(7, ++ids),
    () => new Date(Date.UTC(2026, 11, 16 + days++, 9)));
  const count = async () => (await h.db.query<{ n: number }>(
    "SELECT ((SELECT count(*) FROM stt_presenter_recordings)+(SELECT count(*) FROM stt_presenter_analyses)+" +
      "(SELECT count(*) FROM stt_presenter_analysis_recordings)+(SELECT count(*) FROM stt_presenter_takes)+" +
      "(SELECT count(*) FROM stt_presenter_readings))::integer AS n")).rows[0]!.n;
  return { ...h, recordings, count };
}

/** Moves everything timed in a submission along the recording. */
function shifted(submission: PresenterAnalysisSubmissionV1, frames: number): PresenterAnalysisSubmissionV1 {
  const copy = structuredClone(submission), ms = frames * 1001 / 24;
  const range = (value: { startFrame: number; endFrame: number }) => {
    value.startFrame += frames; value.endFrame += frames;
  };
  for (const take of copy.takes) {
    range(take.span);
    for (const reading of take.readings) {
      if (reading.cut) range(reading.cut);
      for (const word of reading.words) if (word.timing !== "missing") { word.startMs += ms; word.endMs += ms; }
      for (const gap of reading.quietGaps) { gap.startMs += ms; gap.endMs += ms; }
    }
  }
  return copy;
}
const ids = (analysis: PresenterAnalysisV1) => analysis.takes.map((take) => ({ row: take.rowId, take: take.takeId,
  number: take.number, readings: take.readings.map(({ readingId }) => readingId) }));

describe("presenter recordings catalogue", () => {
  it("measures the complete take, including lead-ins and trailing speech outside the sentence readings", async () => {
    const h = await setup(), [submission] = example().submissions;
    const take = submission.takes[0]!;
    take.said = { firstHeard: 0,
      words: ["okay", "so", ...take.readings.flatMap(({ said }) => said.words), "there", "you", "go"] };
    const { analysis } = await h.recordings.publish(PROJECT, h.editor, submission);
    const sampleMediaReferenceId = analysis.takes[0]!.takeId;
    const measured = { sampleMediaReferenceId, spokenWords: 18, durationMs: 6256, wordsPerMinute: 173 };
    const { samples } = await h.recordings.paceSamples(PROJECT, h.viewer);
    expect(samples.find(({ takeId }) => takeId === sampleMediaReferenceId)).toMatchObject({
      spokenWords: 18, durationMs: 6256, wordsPerMinute: 173, excerpt: take.said.words.join(" "),
    });
    const save = (measurement: typeof measured) => h.service.patchSetting(PROJECT, h.owner, {
      baseSettingsRevision: 0, clientMutationId: randomUUID(), setting: "narrationPace",
      value: { source: "measured", manualWordsPerMinute: 150, measured: measurement },
    });
    await expect(save({ ...measured, spokenWords: 13, wordsPerMinute: 125 })).rejects.toMatchObject({ status: 400 });
    await expect(save(measured)).resolves.toMatchObject({ settingsRevision: 1, value: { measured } });
  });

  it("measures only words heard in a take across its own frames and keeps the facts stable on reanalysis", async () => {
    const h = await setup(), [first, second] = example().submissions;
    expect(await h.recordings.paceSamples(PROJECT, h.viewer)).toEqual({ projectId: PROJECT, samples: [] });
    first.takes[2]!.readings[0]!.said.words[2] = "[pause]";
    first.takes[2]!.said!.words[2] = "[pause]";
    const { analysis } = await h.recordings.publish(PROJECT, h.editor, first);
    const response = await h.recordings.paceSamples(PROJECT, h.viewer);
    expect(response.samples).toHaveLength(5);
    expect(response.samples[2]).toEqual({ takeId: analysis.takes[2]!.takeId, recordingName: "A001_C003.mov", takeNumber: 1,
      shotOn: "2026-12-14", startMs: 14598, durationMs: 3754, spokenWords: 5, excerpt: "nobody could explain the bell", wordsPerMinute: 80 });
    await h.recordings.publish(PROJECT, h.editor, second);
    expect(await h.recordings.paceSamples(PROJECT, h.viewer)).toEqual(response);
  });

  it("excludes takes with a gap in the heard words and refuses to save the partial measurement", async () => {
    const h = await setup(), [submission] = example().submissions;
    delete submission.takes[0]!.said;
    const secondReading = submission.takes[0]!.readings[1]!;
    // The transcript had an ad-lib between the two readings that neither claimed.
    secondReading.said.firstHeard++;
    for (const word of secondReading.words) {
      if (word.heard) { word.heard.first++; word.heard.last++; }
    }
    const { analysis } = await h.recordings.publish(PROJECT, h.editor, submission);
    const takeId = analysis.takes[0]!.takeId;
    const value = { source: "measured", manualWordsPerMinute: 150,
      measured: { sampleMediaReferenceId: takeId, spokenWords: 13, durationMs: 6256, wordsPerMinute: 125 } };
    await expect(h.service.patchSetting(PROJECT, h.owner, { baseSettingsRevision: 0,
      clientMutationId: randomUUID(), setting: "narrationPace", value })).rejects.toMatchObject({ status: 400 });
    expect((await h.service.getSettings(PROJECT, h.viewer)).settingsRevision).toBe(0);
    const { samples } = await h.recordings.paceSamples(PROJECT, h.viewer);
    expect(samples.map(sample => sample.takeId)).toEqual(analysis.takes.slice(1).map(take => take.takeId));
  });

  it("uses the first complete evidence for a take published before whole-take speech was recorded", async () => {
    const h = await setup(), [complete] = example().submissions;
    const legacy = structuredClone(complete);
    delete legacy.takes[0]!.said;
    const { analysis } = await h.recordings.publish(PROJECT, h.editor, legacy);
    const takeId = analysis.takes[0]!.takeId;
    const sample = async () => (await h.recordings.paceSamples(PROJECT, h.viewer)).samples
      .find((candidate) => candidate.takeId === takeId);
    expect(await sample()).toBeUndefined();
    await h.recordings.publish(PROJECT, h.editor, complete);
    expect(await sample()).toMatchObject({ takeId, spokenWords: 13, wordsPerMinute: 125 });
    const first = await sample();
    complete.takes[0]!.span.endFrame += 1;
    await h.recordings.publish(PROJECT, h.editor, complete);
    expect(await sample()).toEqual(first);
  });

  it("refuses forged, missing, foreign, out-of-range, stale and non-Producer measured pace saves", async () => {
    const h = await setup(), [first] = example().submissions;
    first.takes[0]!.span.endFrame = 300; // 13 heard words across a longer take than the clean readings.
    const { analysis } = await h.recordings.publish(PROJECT, h.editor, first);
    const [slow, valid] = (await h.recordings.paceSamples(PROJECT, h.viewer)).samples;
    expect(slow?.wordsPerMinute).toBe(67);
    // The three-word take in the sound-only recording comes in below 60 with a longer span.
    const tooSlow = structuredClone(first);
    tooSlow.takes[3]!.span = { startFrame: 0, endFrame: 100 };
    // Publish it in a second project where it has a new take ID.
    const otherId = randomUUID();
    const script = { ...example().script, id: randomUUID(), projectId: otherId };
    await h.service.createProject(h.owner, { ...initialProject(), projectId: otherId, document: script });
    const { revision, digest } = await h.service.getDocument(otherId, h.owner);
    const { analysis: foreign } = await h.recordings.publish(otherId, h.owner, {
      ...tooSlow, projectId: otherId, script: { documentId: script.id, revision, digest },
    });
    const outOfRange = (await h.recordings.paceSamples(otherId, h.owner)).samples.find(
      ({ takeId }) => takeId === foreign.takes[3]!.takeId)!;
    expect(outOfRange.wordsPerMinute).toBe(43);

    const measured = { sampleMediaReferenceId: analysis.takes[1]!.takeId, spokenWords: 8, durationMs: 3337, wordsPerMinute: 144 };
    expect(valid).toMatchObject({ takeId: measured.sampleMediaReferenceId, spokenWords: 8, durationMs: 3337, wordsPerMinute: 144 });
    const value = { source: "measured" as const, manualWordsPerMinute: 156, measured };
    const patch = (updates: Partial<typeof measured> = {}, who = h.owner, baseSettingsRevision = 0, projectId = PROJECT) =>
      h.service.patchSetting(projectId, who, { baseSettingsRevision, clientMutationId: randomUUID(),
        setting: "narrationPace", value: { ...value, measured: { ...measured, ...updates } } });
    for (const updates of [
      { spokenWords: 9, durationMs: 3750 }, // same pace, but the submitted count and length differ
      { durationMs: 3338 }, { wordsPerMinute: 145 },
      { sampleMediaReferenceId: randomUUID() }, { sampleMediaReferenceId: foreign.takes[1]!.takeId },
    ]) {
      await expect(patch(updates)).rejects.toMatchObject({ status: 400 });
    }
    await expect(patch({ sampleMediaReferenceId: outOfRange.takeId, spokenWords: outOfRange.spokenWords,
      durationMs: outOfRange.durationMs, wordsPerMinute: outOfRange.wordsPerMinute }, h.owner, 0, otherId))
      .rejects.toMatchObject({ status: 400 });
    await expect(patch({ sampleMediaReferenceId: outOfRange.takeId, spokenWords: 4,
      durationMs: 4000, wordsPerMinute: 60 }, h.owner, 0, otherId)).rejects.toMatchObject({ status: 400 });
    await expect(patch({}, h.viewer)).rejects.toMatchObject({ status: 403 });
    await expect(patch({}, h.editor)).rejects.toMatchObject({ status: 403 });
    expect((await h.service.getSettings(PROJECT, h.viewer)).settingsRevision).toBe(0);
    const full = { schemaVersion: "authoring-project-settings/v2" as const, projectId: PROJECT,
      id: randomUUID(), version: 1, settingsHash: "sha256:" + "0".repeat(64), narrationPace: value };
    const put = (settings = full) => h.service.putSettings(PROJECT, h.owner,
      { expectedSettingsRevision: 0, clientMutationId: randomUUID(), settings });
    await expect(put({ ...full, narrationPace: { ...value, measured: { ...measured, durationMs: 3338 } } }))
      .rejects.toMatchObject({ status: 400 });
    await expect(put()).resolves.toMatchObject({ revision: 1 });
    await expect(patch()).rejects.toMatchObject({ status: 409 });
    await expect(patch({}, h.owner, 1)).resolves.toMatchObject({ settingsRevision: 2, value });
    await h.service.patchSetting(PROJECT, h.owner, {
      baseSettingsRevision: 2, clientMutationId: randomUUID(), setting: "hideEncodedBars", value: true,
    });
    await expect(patch({}, h.owner, 2)).resolves.toMatchObject({ settingsRevision: 4, value });
    expect((await h.service.getSettings(PROJECT, h.viewer)).effective.narrationPace).toEqual(value);
  });

  it("publishes the shared example exactly", async () => {
    const h = await setup(), expected = example();
    const analyses = [];
    for (const submission of expected.submissions) {
      analyses.push((await h.recordings.publish(PROJECT, h.owner, submission)).analysis);
    }
    const catalogue = await h.recordings.list(PROJECT, h.viewer);
    const actual = JSON.parse(JSON.stringify({ analyses, catalogue })
      .replaceAll(h.owner.principalId, exampleId(8, 1))) as Pick<Example, "analyses" | "catalogue">;
    expect(actual).toEqual({ analyses: expected.analyses, catalogue: expected.catalogue });
    expect(await h.recordings.getAnalysis(PROJECT, h.viewer, analyses[0]!.analysisId)).toEqual(analyses[0]);
  });

  it("changes nothing when the same analysis is published again, by anyone and in any key order", async () => {
    const h = await setup(), [first, second] = example().submissions;
    const published = await h.recordings.publish(PROJECT, h.owner, first);
    await h.recordings.publish(PROJECT, h.owner, second);
    const before = await h.count(), list = await h.recordings.list(PROJECT, h.owner);
    const reordered = Object.fromEntries(Object.entries(first).reverse());
    const again = await h.recordings.publish(PROJECT, h.editor, reordered);
    expect(again).toEqual({ duplicateDelivery: true, analysis: published.analysis });
    expect(await h.count()).toBe(before);
    expect(await h.recordings.list(PROJECT, h.owner)).toEqual(list);
  });

  it("keeps reading IDs and take numbers when another sentence of the row was reworded", async () => {
    const h = await setup(), [first, second] = example().submissions;
    const one = (await h.recordings.publish(PROJECT, h.editor, first)).analysis;
    const two = (await h.recordings.publish(PROJECT, h.editor, second)).analysis;
    expect(two.takes[0]!.readings[0]!.readingId).toBe(one.takes[0]!.readings[0]!.readingId);
    expect(two.takes[2]!.readings[0]!.readingId).toBe(one.takes[2]!.readings[0]!.readingId);
    // The reworded sentence is a new reading; the old one is still there with its old words.
    const old = one.takes[0]!.readings[1]!;
    expect(ids(two).flatMap(({ readings }) => readings)).not.toContain(old.readingId);
    const [saved] = await h.recordings.getReadings(PROJECT, h.viewer, [old.readingId, randomUUID()]);
    expect(saved).toEqual({ analysisId: one.analysisId, recordingId: one.takes[0]!.recordingId,
      takeId: one.takes[0]!.takeId, sentence: first.sentences[1], reading: old });
    expect(two.takes.map(({ takeId, number }) => ({ takeId, number })))
      .toEqual(one.takes.slice(0, 3).map(({ takeId, number }) => ({ takeId, number })));
  });

  it("allows two frames, never adds up small moves, and needs the same words said", async () => {
    const h = await setup(), [first] = example().submissions;
    const one = ids((await h.recordings.publish(PROJECT, h.owner, first)).analysis);
    expect(ids((await h.recordings.publish(PROJECT, h.owner, shifted(first, 2))).analysis)).toEqual(one);
    // Four frames from the first record, though only two from the second.
    const far = ids((await h.recordings.publish(PROJECT, h.owner, shifted(first, 4))).analysis);
    expect(far.map(({ take, number }) => [take, number])).toEqual(one.map(({ take, number }) => [take, number]));
    const old = one.flatMap(({ readings }) => readings);
    expect(far.flatMap(({ readings }) => readings).filter((id) => old.includes(id))).toEqual([]);
    // Capitals and punctuation in what was heard are not different words; another word is.
    const heard = structuredClone(first);
    heard.takes[0]!.readings[0]!.said.words[0] = "The,";
    heard.takes[0]!.said!.words[0] = "The,";
    heard.takes[2]!.readings[0]!.said.words[2] = "er";
    heard.takes[2]!.said!.words[2] = "er";
    const third = ids((await h.recordings.publish(PROJECT, h.owner, heard)).analysis);
    expect(third[0]!.readings).toEqual(one[0]!.readings);
    expect(third[2]!.readings).not.toEqual(one[2]!.readings);
  });

  it("keeps readings when only the sync of paired sound is corrected", async () => {
    const h = await setup(), [first] = example().submissions;
    const one = ids((await h.recordings.publish(PROJECT, h.owner, first)).analysis);
    // The main file is found to start five frames earlier in the sound, so the
    // same speech falls five frames later on its clock.
    const nudged = shifted(first, 5);
    nudged.recordings[0].sync.offsetMs! -= 5 * 1001 / 24;
    nudged.takes = nudged.takes.slice(0, 3);
    const two = (await h.recordings.publish(PROJECT, h.owner, nudged)).analysis;
    expect(ids(two)).toEqual(one.slice(0, 3));
    expect((await h.recordings.list(PROJECT, h.owner)).recordings.map(({ sync, latestAnalysisId }) =>
      [sync.offsetMs, latestAnalysisId === two.analysisId])).toEqual([[1520.5 - 5 * 1001 / 24, true], [null, true]]);
  });

  it("never reuses a take number, even for a take that a later analysis no longer finds", async () => {
    const h = await setup(), [first] = example().submissions;
    await h.recordings.publish(PROJECT, h.owner, first);
    const without = structuredClone(first);
    without.takes = without.takes.filter((_, i) => i !== 1);
    expect(ids((await h.recordings.publish(PROJECT, h.owner, without)).analysis)[0]!.number).toBe(1);
    const later = structuredClone(without);
    later.takes.push({ rowId: first.takes[0]!.rowId, recordingSha256: first.takes[0]!.recordingSha256,
      order: 9, span: { startFrame: 600, endFrame: 650 }, readings: [] });
    const numbers = ids((await h.recordings.publish(PROJECT, h.owner, later)).analysis)
      .filter(({ row }) => row === first.takes[0]!.rowId).map(({ number }) => number);
    expect(numbers).toEqual([1, 3]);
  });

  it("keeps numbering a row's takes in order past the ninth", async () => {
    const h = await setup(), [first] = example().submissions;
    const { rowId, recordingSha256 } = first.takes[0]!;
    const shoot = structuredClone(first);
    const take = (order: number) => ({ rowId, recordingSha256, order,
      span: { startFrame: order * 20, endFrame: order * 20 + 15 }, readings: [] });
    shoot.takes = Array.from({ length: 10 }, (_, i) => take(i + 1));
    const ten = ids((await h.recordings.publish(PROJECT, h.owner, shoot)).analysis);
    expect(ten.map(({ number }) => number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    for (const next of [11, 12]) {
      shoot.takes.push(take(next));
      const numbered = ids((await h.recordings.publish(PROJECT, h.owner, shoot)).analysis);
      expect(numbered.slice(0, 10)).toEqual(ten);
      expect(numbered.at(-1)!.number).toBe(next);
    }
  });

  it("keeps a reading with no cut and no timed words, but only at the same heard words", async () => {
    const h = await setup(), [first] = example().submissions;
    const untimed = structuredClone(first), reading = untimed.takes[1]!.readings[0]!;
    reading.words = reading.words.map(({ scriptWordId, camera, heard }) =>
      ({ scriptWordId, camera, heard, timing: "missing", startMs: null, endMs: null })) as typeof reading.words;
    const one = ids((await h.recordings.publish(PROJECT, h.owner, untimed)).analysis);
    const again = structuredClone(untimed);
    again.recordings[0].shotAt = "10:42:08";
    expect(ids((await h.recordings.publish(PROJECT, h.owner, again)).analysis)).toEqual(one);
    // The same words heard elsewhere in the recording are another performance.
    const elsewhere = structuredClone(untimed), moved = elsewhere.takes[1]!.readings[0]!;
    moved.said.firstHeard += 1;
    elsewhere.takes[1]!.said!.firstHeard += 1;
    for (const word of moved.words) if (word.heard) { word.heard.first += 1; word.heard.last += 1; }
    const other = ids((await h.recordings.publish(PROJECT, h.owner, elsewhere)).analysis);
    expect(other[1]!.take).toBe(one[1]!.take);
    expect(other[1]!.readings).not.toEqual(one[1]!.readings);
  });

  it("treats a renamed file as the same recording, but refuses changed frames for the same bytes", async () => {
    const h = await setup(), [first] = example().submissions;
    const one = (await h.recordings.publish(PROJECT, h.owner, first)).analysis;
    const renamed = structuredClone(first);
    renamed.recordings[0].file.name = "Harbor day 1.mov";
    const two = (await h.recordings.publish(PROJECT, h.owner, renamed)).analysis;
    expect(two.recordings[0].recordingId).toBe(one.recordings[0].recordingId);
    expect(ids(two)).toEqual(ids(one));
    const list = await h.recordings.list(PROJECT, h.owner);
    expect(list.recordings.map(({ file, importOrder }) => [file.name, importOrder]))
      .toEqual([["Harbor day 1.mov", 1], ["pickups.wav", 2]]);
    const retimed = structuredClone(first);
    retimed.recordings[1]!.frameRate = "24/1";
    await expect(h.recordings.publish(PROJECT, h.owner, retimed))
      .rejects.toMatchObject({ code: "content_mismatch", metadata: { reason: "recording_changed", recording: 1 } });
  });

  it("lets members read and only editors publish", async () => {
    const h = await setup(), [first, second] = example().submissions;
    const outsider = await h.auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "outsider" });
    for (const principal of [h.viewer, outsider]) {
      await expect(h.recordings.publish(PROJECT, principal, first)).rejects.toMatchObject({ status: 403 });
    }
    expect(await h.count()).toBe(0);
    const { analysis } = await h.recordings.publish(PROJECT, h.editor, first);
    // A replay needs the same permission as the first publish.
    await expect(h.recordings.publish(PROJECT, h.viewer, first)).rejects.toMatchObject({ status: 403 });
    const reading = analysis.takes[0]!.readings[0]!.readingId;
    for (const read of [
      (who: typeof outsider) => h.recordings.list(PROJECT, who),
      (who: typeof outsider) => h.recordings.getAnalysis(PROJECT, who, analysis.analysisId),
      (who: typeof outsider) => h.recordings.getReadings(PROJECT, who, [reading]),
    ]) {
      await expect(read(h.viewer)).resolves.toBeDefined();
      await expect(read(outsider)).rejects.toMatchObject({ status: 403 });
    }
    const session = await h.auth.openWriteSession(PROJECT, h.editor);
    await h.auth.changeMembership(PROJECT, h.owner, h.editor.principalId, "viewer");
    await expect(h.recordings.publish(PROJECT, h.editor, second, session)).rejects.toMatchObject({ status: 403 });
  });

  it("refuses another project's data and hides this project's from it", async () => {
    const h = await setup(), [first] = example().submissions;
    const { analysis } = await h.recordings.publish(PROJECT, h.owner, first);
    const before = await h.count();
    const other = initialProject();
    await h.service.createProject(h.owner, other);
    await expect(h.recordings.publish(other.projectId, h.owner, first))
      .rejects.toMatchObject({ code: "content_mismatch", metadata: { reason: "project" } });
    await expect(h.recordings.publish(other.projectId, h.owner, { ...first, projectId: other.projectId }))
      .rejects.toMatchObject({ code: "content_mismatch", metadata: { reason: "script_revision" } });
    // The other project's real script, but this project's rows and words.
    const { digest } = await h.service.getDocument(other.projectId, h.owner);
    await expect(h.recordings.publish(other.projectId, h.owner, { ...first, projectId: other.projectId,
      script: { documentId: other.document.id, revision: 0, digest } }))
      .rejects.toMatchObject({ code: "content_mismatch", metadata: { reason: "script_row", sentence: 0 } });
    expect(await h.count()).toBe(before);
    expect(await h.recordings.list(other.projectId, h.owner)).toMatchObject({ recordings: [], analyses: [] });
    await expect(h.recordings.getAnalysis(other.projectId, h.owner, analysis.analysisId))
      .rejects.toMatchObject({ status: 404 });
    expect(await h.recordings.getReadings(other.projectId, h.owner, [analysis.takes[0]!.readings[0]!.readingId]))
      .toEqual([]);
  });

  it("refuses script words that differ from the saved revision", async () => {
    const h = await setup();
    const cases: Array<[string, (s: PresenterAnalysisSubmissionV1) => void]> = [
      ["script_revision", (s) => { s.script.revision = 1; }],
      ["script_revision", (s) => { s.script.revision = 99; }],
      ["script_revision", (s) => { s.script.documentId = randomUUID(); }],
      ["script_words", (s) => { s.sentences[0]!.words[1]!.text = "harbour"; }],
      ["script_words", (s) => { s.sentences.reverse(); s.takes = []; }],
      ["script_words", (s) => { s.sentences[0]!.words.splice(2, 1); s.takes = []; }],
      ["script_words", (s) => { s.sentences[3]!.rowId = s.sentences[0]!.rowId; s.takes = []; }],
    ];
    for (const [reason, change] of cases) {
      const submission = example().submissions[0];
      change(submission);
      await expect(h.recordings.publish(PROJECT, h.owner, submission))
        .rejects.toMatchObject({ code: "content_mismatch", metadata: { reason } });
    }
    expect(await h.count()).toBe(0);
  });

  it("cannot edit or delete anything already published", async () => {
    const h = await setup(), [first] = example().submissions;
    await h.recordings.publish(PROJECT, h.owner, first);
    for (const [table, column] of [["recordings", "import_order"], ["analyses", "sequence"],
      ["analysis_recordings", "facts_json"], ["takes", "take_number"], ["readings", "record_json"]]) {
      await expect(h.db.query(`UPDATE stt_presenter_${table} SET ${column}=${column}`)).rejects.toThrow(/append-only/u);
      await expect(h.db.query(`DELETE FROM stt_presenter_${table}`)).rejects.toThrow(/append-only/u);
    }
  });

  it("holds a whole shoot without slowing a publish to a crawl", async () => {
    const h = await setup(), [first] = example().submissions;
    const big = structuredClone(first), template = first.takes[0]!;
    big.recordings[0].durationMs = 30_000 * 700;
    big.takes = Array.from({ length: 600 }, (_, i) => {
      const take = shifted({ ...first, takes: [template] }, i * 200).takes[0]!;
      take.order = i + 1;
      return take;
    });
    const one = ids((await h.recordings.publish(PROJECT, h.owner, big)).analysis);
    expect(one.map(({ number }) => number)).toEqual(big.takes.map((_, i) => i + 1));
    big.recordings[0].shotAt = "10:42:08";
    expect(ids((await h.recordings.publish(PROJECT, h.owner, big)).analysis)).toEqual(one);
  }, 60_000);
});

describe("what a submission must prove", () => {
  type Edit = (s: PresenterAnalysisSubmissionV1) => void;
  // Deliberately bypasses the types: these are bytes from outside.
  const set = (target: object, values: object) => { Object.assign(target, values); };
  const reading = (s: PresenterAnalysisSubmissionV1, take = 0, n = 0) => s.takes[take]!.readings[n]!;
  const refusal = (edit: Edit) => {
    const submission = example().submissions[0];
    edit(submission);
    try { checkedPresenterSubmission(submission, PROJECT); } catch (error) { return error; }
    return null;
  };

  it("accepts the shared example", () => { expect(refusal(() => undefined)).toBeNull(); });

  it.each<[string, Edit]>([
    ["no time and no missing mark", (s) => { set(reading(s).words[2]!, { startMs: null, endMs: null }); }],
    ["no timing at all", (s) => {
      const word = reading(s).words[2]! as Partial<PresenterAnalysisSubmissionV1["takes"][0]["readings"][0]["words"][0]>;
      delete word.timing; delete word.startMs; delete word.endMs;
    }],
    ["a missing mark with a time", (s) => { set(reading(s).words[2]!, { timing: "missing" }); }],
    ["a measured time for a word nobody heard", (s) => { set(reading(s).words[2]!, { heard: null }); }],
    ["a Mac path as a file name", (s) => { s.recordings[0].file.name = "/Users/someone/A001.mov"; }],
    ["a relative path", (s) => { s.recordings[0].separateSound!.name = "day1/ZOOM0007.wav"; }],
    ["a Windows path", (s) => { s.recordings[0].file.name = "C:\\footage\\A001.mov"; }],
    ["a drive name", (s) => { s.recordings[0].file.name = "C:A001.mov"; }],
    ["a parent folder", (s) => { s.recordings[0].file.name = ".."; }],
    ["an extra path field", (s) => { set(s.recordings[0].file, { path: "/Users/someone/A001.mov" }); }],
    ["a suggestion", (s) => { set(s.takes[0]!, { suggested: true }); }],
    ["a permanent ID chosen by the caller", (s) => { set(reading(s), { readingId: randomUUID() }); }],
  ])("refuses %s", (_, edit) => {
    const error = refusal(edit);
    expect(error).toMatchObject({ code: "invalid_request", status: 400, metadata: { reason: "schema" } });
    expect(JSON.stringify((error as { metadata: unknown }).metadata)).not.toMatch(/someone|footage/u);
  });

  it.each<[string, string, Edit]>([
    ["overlapping words", "word_times", (s) => { set(reading(s).words[1]!, { startMs: 1300 }); }],
    ["a word that ends before it starts", "word_times", (s) => { set(reading(s).words[1]!, { endMs: 1390 }); }],
    ["a word outside the cut", "word_times", (s) => { reading(s).cut!.startFrame = 31; }],
    ["a word after the recording ends", "word_times", (s) => {
      s.recordings[1]!.durationMs = 7480;
      set(reading(s, 4), { cut: null, noCutReason: "recording_edge" });
      set(reading(s, 4).words[3]!, { endMs: 7500 });
    }],
    ["a sentence with a word left out", "reading_words", (s) => { reading(s).words.splice(2, 1); }],
    ["a transcript that disagrees with its reading", "take_said_words", (s) => { s.takes[0]!.said!.words[0] = "other"; }],
    ["words in the wrong order", "reading_words", (s) => { reading(s).words.reverse(); }],
    ["one heard word used twice", "heard_words", (s) => { set(reading(s).words[1]!, { heard: { first: 2, last: 2 } }); }],
    ["an unheard word not listed as a difference", "heard_words", (s) => {
      set(reading(s, 0, 0).words[2]!, { heard: null, timing: "missing", startMs: null, endMs: null });
    }],
    ["a word matched to an added word", "heard_words", (s) => { set(reading(s, 2).words[2]!, { heard: { first: 32, last: 33 } }); }],
    ["a heard word that is neither matched nor listed", "said_words", (s) => { reading(s, 2).differences = []; }],
    ["differences out of range", "differences", (s) => { reading(s, 2).differences[0]!.saidTo = 40; }],
    ["an added word with script words", "differences", (s) => { reading(s, 2).differences[0]!.scriptTo = 3; }],
    ["a wrong claim to reach the start", "reaches_ends", (s) => { reading(s, 3).reachesStart = true; }],
    ["a wrong claim to miss the end", "reaches_ends", (s) => { reading(s).reachesEnd = false; }],
    ["neither a cut nor a reason", "cut", (s) => { reading(s).cut = null; }],
    ["a cut outside the take", "cut", (s) => { reading(s).cut!.startFrame = 1; }],
    ["a quiet gap over a measured word", "quiet_gaps", (s) => { reading(s).quietGaps[0]!.endMs = 2600; }],
    ["a quiet gap with no frame edge in it", "quiet_gaps", (s) => { reading(s).quietGaps = [{ startMs: 2130, endMs: 2160 }]; }],
    ["a quiet gap after the last word", "quiet_gaps", (s) => { reading(s).quietGaps = [{ startMs: 3400, endMs: 3600 }]; }],
    ["two readings of one sentence in a take", "reading_sentence", (s) => { reading(s, 0, 1).sentenceIndex = 0; }],
    ["a sentence from another row", "reading_sentence", (s) => { reading(s).sentenceIndex = 2; }],
    ["a take of a recording that is not listed", "unknown_recording", (s) => { s.takes[0]!.recordingSha256 = "sha256:" + "d".repeat(64); }],
    ["a take past the end", "take_span", (s) => { s.takes[2]!.span.endFrame = 9999; }],
    ["two takes in one place in the order", "take_order", (s) => { s.takes[1]!.order = 1; }],
    ["an order that disagrees with the times", "take_order", (s) => { s.takes[0]!.order = 8; }],
    ["the same recording twice", "repeated_recording", (s) => { s.recordings.push(structuredClone(s.recordings[0])); }],
    ["paired sound without an offset", "sync", (s) => { s.recordings[0].sync.offsetMs = null; }],
    ["a sync state without separate sound", "sync", (s) => { s.recordings[1]!.sync.state = "unsure"; }],
    ["a picture without a size", "picture_size", (s) => { s.recordings[0].pictureSize = null; }],
    ["a time of day without a date", "shoot_time_without_date", (s) => { s.recordings[0].shotOn = null; }],
  ])("refuses %s", (_, reason, edit) => {
    expect(refusal(edit)).toMatchObject({ code: "invalid_request", status: 400, metadata: { reason } });
  });
});

describe("spoken identity", () => {
  it("ignores capitals and punctuation but not numbers", () => {
    for (const [a, b] of [["Dawn.", "dawn"], ["“Gate”", "gate"], ["don’t", "Don't"], ["wait…", "wait"]] as const) {
      expect(spokenKey(a)).toBe(spokenKey(b));
    }
    for (const [a, b] of [["3.5", "35"], ["-5", "5"], ["50%", "50"], ["$5", "5"], ["its", "it's"]] as const) {
      expect(spokenKey(a)).not.toBe(spokenKey(b));
    }
    expect(spokenKey("—")).toBe("");
  });
});

describe("presenter recordings routes", () => {
  const identity: SuiteIdentityPort = { authenticate: async (request) => {
    const subject = request.headers.get("X-Test-Suite-Identity");
    if (!subject) throw new Error("No trusted suite identity");
    return { issuer: "https://trusted.suite.test", subject };
  } };

  it("serves the catalogue to members and publishing to editors, with no way to edit", async () => {
    const h = await setup(), [first] = example().submissions;
    const api = createProjectApiHandler({ identity, authorization: h.auth, documents: h.service,
      presenterRecordings: h.recordings });
    const send = async (path: string, subject = "viewer", method = "GET", data?: unknown) => {
      const reply = await api(new Request(`https://offline.test/v1/projects/${PROJECT}/presenter-recordings${path}`, {
        method, headers: { ...(subject && { "X-Test-Suite-Identity": subject }), "Content-Type": "application/json" },
        ...(data === undefined ? {} : { body: JSON.stringify(data) }) }));
      return { status: reply.status, body: await reply.json() as Record<string, unknown> };
    };
    expect(await send("")).toMatchObject({ status: 200, body: { recordings: [], analyses: [] } });
    expect((await send("/analyses", "", "POST", first)).status).toBe(401);
    expect((await send("/analyses", "viewer", "POST", first)).status).toBe(403);
    expect((await send("", "stranger")).status).toBe(403);
    const created = await send("/analyses", "editor", "POST", first);
    expect(created).toMatchObject({ status: 201, body: { duplicateDelivery: false } });
    expect(await send("/analyses", "editor", "POST", first))
      .toEqual({ status: 200, body: { ...created.body, duplicateDelivery: true } });
    const analysis = created.body.analysis as PresenterAnalysisV1;
    expect(await send(`/analyses/${analysis.analysisId}`)).toEqual({ status: 200, body: analysis });
    const { readingId } = analysis.takes[0]!.readings[0]!;
    expect(await send(`/readings/${readingId}`)).toMatchObject({ status: 200, body: { reading: { readingId } } });
    expect((await send(`/readings/${randomUUID()}`)).status).toBe(404);
    expect((await send("/readings")).status).toBe(404);
    expect((await send("?all=1")).status).toBe(400);
    for (const method of ["PUT", "PATCH", "DELETE", "POST"]) {
      expect((await send(`/analyses/${analysis.analysisId}`, "owner", method, first)).status).toBe(404);
    }
    first.recordings[0].file.name = "/Users/someone/A001.mov";
    expect(await send("/analyses", "editor", "POST", first)).toEqual({ status: 400,
      body: { error: "invalid_request", reason: "schema", at: "/recordings/0/file/name" } });
    const unmounted = createProjectApiHandler({ identity, authorization: h.auth, documents: h.service });
    expect((await unmounted(new Request(`https://offline.test/v1/projects/${PROJECT}/presenter-recordings`,
      { headers: { "X-Test-Suite-Identity": "viewer" } }))).status).toBe(503);
  });
});
