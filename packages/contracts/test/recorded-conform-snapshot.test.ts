import { describe, expect, it } from "vitest";

import { applyRowEditV2, applyVisualSequenceEditV2, type RowEditCommandV2 } from "../src/authoring-v2.js";
import { canonicalJson } from "../src/compiler-core.js";
import type { PresenterRecordingsV1, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import { presenterEdit, type PresenterTakes } from "../src/presenter-edit.js";
import { freezeRecordedConform } from "../src/recorded-conform-snapshot.js";
import { madeTakes, readingOf } from "./support/presenter-takes.js";
import { docOf, id, narration, rowOf, still } from "./support/row-direction-examples-v2.js";

let nextId = 700_000;
const fresh = () => id(nextId += 1);
const row = (document: ScriptDocumentV2) => narration(document)[0]!;
const edit = (document: ScriptDocumentV2, command: RowEditCommandV2) => {
  const result = applyRowEditV2(document, document.rowEditRevision ?? 0, command);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return result.document;
};
const choose = (
  document: ScriptDocumentV2, takes: PresenterTakes, number: number, sentence: number, first: number, last: number, from = 0,
) => edit(document, {
  kind: "edit_presenter_choices", changes: [{
    kind: "use_reading", id: fresh(), rowId: row(document).id, chosenBy: "editor",
    readingId: readingOf(takes, row(document), number, sentence).readingId,
    from, to: from + last - first,
    words: { startTokenId: row(document).tokens[first]!.id, endTokenId: row(document).tokens[last]!.id },
  }],
});
const replace = (document: ScriptDocumentV2, old: string, insertedText: string) => {
  const startOffset = row(document).text.indexOf(old);
  return edit(document, {
    kind: "edit_narration_text", rowId: row(document).id, editId: fresh(),
    startOffset, endOffset: startOffset + old.length, insertedText,
  });
};

function inputs(document: ScriptDocumentV2, { recordings, analyses, records = [] }: PresenterTakes) {
  const catalogue: PresenterRecordingsV1 = {
    schemaVersion: "presenter-recordings/v1", projectId: document.projectId, recordings: [...recordings],
    analyses: analyses.map(({ recordings, analysisId, script, publishedAt, publishedBy, sequence }) => ({
      analysisId, script, publishedAt, publishedBy, sequence,
      recordingIds: recordings.map(({ recordingId }) => recordingId) as [string, ...string[]],
    })),
  };
  return { document, catalogue, analyses, records };
}

const freeze = (document: ScriptDocumentV2, takes: PresenterTakes) => freezeRecordedConform(inputs(document, takes));

describe("recorded-conform-snapshot/2", () => {
  const mixed = () => {
    const script = docOf(rowOf(1, "One two. Three four."));
    const takes = madeTakes(script, [{ reads: "RE" }, { reads: "ER", recording: 1 }], [{}, {}]);
    return { document: choose(choose(script, takes, 1, 1, 0, 1), takes, 2, 2, 2, 3), takes };
  };

  it("freezes a row from two recordings by hash with exact frames and catalogue word times", () => {
    const { document, takes } = mixed();
    const snapshot = freeze(document, takes);
    expect(snapshot.schemaVersion).toBe("recorded-conform-snapshot/2");
    expect(snapshot.sources.map(({ sha256 }) => sha256)).toEqual(takes.recordings.map(({ file }) => file.sha256));
    expect(snapshot.plays).toMatchObject(takes.recordings.map(({ file }, index) => ({
      kind: "take", sourceSha256: file.sha256, start: { frame: 149 }, end: { frame: 164 }, durationFrames: 15,
      pieces: [{ rowId: row(document).id, sentence: index + 1, endFrame: 164, words: [
        { tokenId: row(document).tokens[2 * index]!.id, startMs: 6000, endMs: 6200, timing: "measured" },
        { tokenId: row(document).tokens[2 * index + 1]!.id, startMs: 6300, endMs: 6500, timing: "measured" },
      ] }],
    })));
    const bytes = canonicalJson(snapshot);
    expect(bytes).toBe(canonicalJson(freeze(document, takes)));
    expect(bytes).not.toContain(".mov");
  });

  it("freezes two takes in a joined sentence with the flag's note and stable location", () => {
    const script = docOf(rowOf(1, "One two. Three four."));
    const takes = madeTakes(script, [{ reads: "RE" }, { reads: "ER" }]);
    const chosen = choose(choose(script, takes, 1, 1, 0, 1), takes, 2, 2, 2, 3);
    const { at } = presenterEdit(chosen, takes).cuts[0]!;
    const flagged = edit(chosen, { kind: "edit_presenter_choices", changes: [{
      kind: "set_cut", rowId: row(chosen).id, id: fresh(), at, flag: { note: "Check the breath", clearedTiming: false },
    }] });
    const joined = replace(flagged, "two. Three", "two, three");
    const snapshot = freeze(joined, takes);
    expect(snapshot.plays).toMatchObject([
      { kind: "take", start: { frame: 149 }, end: { frame: 164 }, pieces: [{ sentence: 1, takeNumber: 1 }] },
      { kind: "take", start: { frame: 289 }, end: { frame: 304 }, pieces: [{ sentence: 1, takeNumber: 2 }] },
    ]);
    const place = { rowId: row(joined).id, sentence: 1 };
    expect(snapshot.flags).toEqual([{ at, after: place, into: place, playsOn: false, note: "Check the breath", clearedTiming: false }]);
  });

  it("plays one reading across two rows once with distinct word ranges", () => {
    const script = docOf(rowOf(1, "One two three four."));
    const takes = madeTakes(script, [{ reads: "R", readings: { 1: { quietAfter: [1] } } }]);
    const chosen = choose(script, takes, 1, 1, 0, 3);
    const split = edit(chosen, {
      kind: "split_row", rowId: row(chosen).id, newRowId: fresh(), at: { beforeTokenId: row(chosen).tokens[2]!.id },
    });
    expect(freeze(split, takes).plays).toMatchObject([{
      kind: "take", start: { frame: 149 }, end: { frame: 189 }, durationFrames: 40,
      pieces: [
        { rowId: row(split).id, from: 0, to: 1, endFrame: 169 },
        { rowId: narration(split)[1]!.id, from: 2, to: 3, start: { frame: 169, from: "quiet_gap" }, endFrame: 189 },
      ],
    }]);
  });

  it.each([true, false])("requires a place for a flagged continuous join (measured: %s)", (measured) => {
    const script = docOf(rowOf(1, "One two."), rowOf(2, "Three four."));
    const takes = madeTakes(script, [
      { row: 0, reads: "R" },
      { row: 1, reads: "R", carriesOn: true, readings: { 1: { noCut: "runs_on_before", estimated: measured ? [] : [0] } } },
    ]);
    const incoming = narration(script)[1]!;
    const reading = readingOf(takes, incoming, 1, 1);
    const chosen = edit(choose(script, takes, 1, 1, 0, 1), { kind: "edit_presenter_choices", changes: [{
      kind: "use_reading", id: fresh(), rowId: incoming.id, chosenBy: "editor", readingId: reading.readingId,
      from: 0, to: 1, words: { startTokenId: incoming.tokens[0]!.id, endTokenId: incoming.tokens[1]!.id },
    }] });
    const cut = presenterEdit(chosen, takes).cuts[0]!;
    expect(cut.playsOn).toBe(true);
    expect(freeze(chosen, takes).plays).toHaveLength(1);
    const flagged = edit(chosen, { kind: "edit_presenter_choices", changes: [{
      kind: "set_cut", rowId: incoming.id, id: fresh(), at: cut.at, flag: { note: "Check the join", clearedTiming: false },
    }] });
    if (!measured) {
      expect(() => freeze(flagged, takes)).toThrow(/Cannot cut at "Three".*no measured word time/u);
      return;
    }
    const snapshot = freeze(flagged, takes);
    expect(snapshot.flags).toMatchObject([{ at: cut.at, playsOn: true, note: "Check the join" }]);
    expect(snapshot.plays).toMatchObject([{
      kind: "take", pieces: [{ endFrame: 165 }, { start: { frame: 165, from: "word_time" } }],
    }]);
    expect(snapshot.plays[0]).toMatchObject({ durationFrames: 29 });
  });

  it("uses temp narration only for the changed sentence between two good ones", () => {
    const script = docOf(rowOf(1, "One two. Three four. Five six."));
    const takes = madeTakes(script, [{ reads: "RRR" }]);
    const chosen = choose(choose(choose(script, takes, 1, 1, 0, 1), takes, 1, 2, 2, 3), takes, 1, 3, 4, 5);
    const document = replace(chosen, "Three", "Thirty");
    expect(freeze(document, takes).plays).toMatchObject([
      { kind: "take", pieces: [{ sentence: 1 }] },
      { kind: "temp_narration", sentence: 2, reason: "changed_words", text: "Thirty four.", pictures: [{ framing: "wide" }] },
      { kind: "take", pieces: [{ sentence: 3 }] },
    ]);
  });

  it("takes Wide–Tight–Wide from the On Camera slots after a restored word is saved and reloaded", () => {
    const script = docOf(rowOf(1, "One two three four five six."));
    const takes = madeTakes(script, [{ reads: "R", readings: { 1: { quietAfter: [1, 3] } } }]);
    const chosen = choose(script, takes, 1, 1, 0, 5);
    const reloaded = JSON.parse(JSON.stringify(replace(replace(chosen, "three ", ""), "four", "three four"))) as ScriptDocumentV2;
    const { id: blockId, tokens, primaryVisualSequence } = row(reloaded);
    expect(tokens[2]!.id).not.toBe(row(chosen).tokens[2]!.id);
    const result = applyVisualSequenceEditV2(reloaded, primaryVisualSequence!.version, {
      kind: "set_on_camera_framing_range", blockId, startTokenId: tokens[2]!.id, endTokenId: tokens[3]!.id, framing: "tight",
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(presenterEdit(result.document, takes).plays).toMatchObject([{ kind: "take" }]);
    const snapshot = freeze(result.document, takes);
    expect(snapshot.plays).toMatchObject([{
      kind: "take", pieces: [{ pictures: [
        { framing: "wide", startTokenId: tokens[0]!.id, endTokenId: tokens[1]!.id, sourceStart: { frame: 149 } },
        { framing: "tight", startTokenId: tokens[2]!.id, endTokenId: tokens[3]!.id, sourceStart: { frame: 169, from: "quiet_gap" } },
        { framing: "wide", startTokenId: tokens[4]!.id, endTokenId: tokens[5]!.id, sourceStart: { frame: 194, from: "quiet_gap" } },
      ] }],
    }]);
    const play = snapshot.plays[0];
    if (play?.kind !== "take") throw new Error("Expected the restored reading to play.");
    expect(play.pieces[0]?.words[2]).toMatchObject({
      position: 2, tokenId: tokens[2]!.id, startMs: 7000, timing: "measured",
    });
  });

  it("keeps audio-only readings under the authored visual", () => {
    const visual = still(9, "A diagram");
    const line = rowOf(1, "One two.");
    line.primaryVisualSequence!.slots = [visual];
    const script = docOf(line);
    const takes = madeTakes(script, [{ reads: "R" }], [{ soundOnly: true }]);
    const snapshot = freeze(choose(script, takes, 1, 1, 0, 1), takes);
    expect(snapshot.sources).toMatchObject([{ hasPicture: false, pictureSize: null }]);
    expect(snapshot.plays).toMatchObject([{
      kind: "take", pieces: [{ pictures: [{ shows: "visual", payloadId: id(10), framing: null }] }],
    }]);
  });

  it("uses temp narration for a missing reading and never accepts a suggestion on export", () => {
    const { document, takes } = mixed();
    const firstChoice = row(document).presenterReadings?.[0];
    if (!firstChoice) throw new Error("Expected a saved choice in the mixed row fixture.");
    firstChoice.readingId = fresh();
    const snapshot = freeze(document, takes);
    expect(snapshot.plays).toMatchObject([
      { kind: "temp_narration", sentence: 1, reason: "missing_reading", text: "One two." }, { kind: "take" },
    ]);
    delete row(document).presenterReadings;
    expect(freeze(document, takes).plays).toMatchObject([
      { kind: "temp_narration", sentence: 1, reason: "no_take" }, { kind: "temp_narration", sentence: 2, reason: "no_take" },
    ]);
  });

  it("refuses mixed frame rates among the recordings used", () => {
    const { document, takes } = mixed();
    takes.recordings[1]!.frameRate = "30/1";
    takes.analyses[0]!.recordings[1]!.frameRate = "30/1";
    expect(() => freeze(document, takes)).toThrow(/Mixed presenter frame rates/u);
  });

  it("keeps a saved choice when its original publication is supplied after a newer analysis", () => {
    const script = docOf(rowOf(1, "One two."));
    const takes = madeTakes(script, [{ reads: "R" }]);
    const document = choose(script, takes, 1, 1, 0, 1);
    const original = takes.analyses[0]!;
    const take = original.takes[0]!;
    const latest = { ...original, analysisId: fresh(), sequence: 2, takes: [] };
    const input = inputs(document, {
      recordings: [{ ...takes.recordings[0]!, latestAnalysisId: latest.analysisId }],
      analyses: [original, latest],
      records: [{
        analysisId: original.analysisId, recordingId: take.recordingId, takeId: take.takeId,
        sentence: original.sentences[0]!, reading: take.readings[0]!,
      }],
    });
    expect(freezeRecordedConform(input).plays).toMatchObject([{
      kind: "take", durationFrames: 15, pieces: [{ readingId: take.readings[0]!.readingId }],
    }]);
  });

  it("keeps the same separate-sound in-point when an earlier reading's sync is corrected", () => {
    const script = docOf(rowOf(1, "One two three four."));
    const takes = madeTakes(script, [{ reads: "R", readings: { 1: { quietAfter: [1] } } }]);
    const document = choose(script, takes, 1, 1, 0, 3);
    const { id: blockId, tokens, primaryVisualSequence } = row(document);
    const framed = applyVisualSequenceEditV2(document, primaryVisualSequence!.version, {
      kind: "set_on_camera_framing_range", blockId, startTokenId: tokens[2]!.id, endTokenId: tokens[3]!.id, framing: "tight",
    });
    expect(framed.ok).toBe(true);
    const original = takes.analyses[0]!;
    const before = original.recordings[0];
    before.separateSound = { name: "external.wav", sha256: `sha256:${"f".repeat(64)}`, byteSize: 1 };
    before.sync = { state: "paired", offsetMs: 1000 };
    const after: typeof before = { ...before, sync: { state: "paired", offsetMs: 800 } };
    const latest: typeof original = { ...original, analysisId: fresh(), sequence: 2, recordings: [after], takes: [] };
    const take = original.takes[0]!;
    const input = inputs(framed.document, {
      recordings: [{ ...after, importOrder: 1, latestAnalysisId: latest.analysisId }],
      analyses: [original, latest],
      records: [{
        analysisId: original.analysisId, recordingId: take.recordingId, takeId: take.takeId,
        sentence: original.sentences[0]!, reading: take.readings[0]!,
      }],
    });
    const snapshot = freezeRecordedConform(input);
    expect(snapshot.sources).toMatchObject([{ separateSound: { offsetMs: 800 } }]);
    expect(snapshot.plays).toMatchObject([{
      kind: "take", start: { frame: 154 }, end: { frame: 194 }, pieces: [{
        words: [{ startMs: 6200 }, { startMs: 6500 }, { startMs: 7200 }, { startMs: 7500 }],
        pictures: [{ sourceStart: { frame: 154 } }, { sourceStart: { frame: 174, from: "quiet_gap" } }],
      }],
    }]);
    const play = snapshot.plays[0]!;
    if (play.kind !== "take") throw new Error("Expected the earlier reading to remain in use.");
    expect(play.start.frame! * 40 + snapshot.sources[0]!.separateSound!.offsetMs).toBe(6960);
    expect(() => freezeRecordedConform({ ...input, analyses: [latest] })).toThrow(/recording facts.*publication/iu);
    after.separateSound = { ...before.separateSound, sha256: `sha256:${"e".repeat(64)}` };
    input.catalogue.recordings[0]!.separateSound = after.separateSound;
    expect(() => freezeRecordedConform(input)).toThrow(/Cannot reconcile recording clocks/u);
  });

  it.each([
    { quietAfter: [1], expected: { frame: 169, from: "quiet_gap", uncertain: null } },
    { quietAfter: [], expected: { frame: 163, from: "word_time", uncertain: "no_quiet_gap" } },
  ])("uses the app's cut evidence $expected.from", ({ quietAfter, expected }) => {
    const script = docOf(rowOf(1, "One two three four."));
    const takes = madeTakes(script, [{ reads: "R", readings: { 1: { quietAfter } } }, { reads: "R" }]);
    const chosen = choose(choose(script, takes, 1, 1, 0, 1), takes, 2, 1, 2, 3, 2);
    expect(freeze(chosen, takes).plays).toMatchObject([{ end: expected }, { kind: "take" }]);
  });

  it("refuses a cut that needs an unmeasured word and names the word", () => {
    const script = docOf(rowOf(1, "One two three four."));
    const takes = madeTakes(script, [{ reads: "R", readings: { 1: { untimed: [1] } } }, { reads: "R" }]);
    const chosen = choose(choose(script, takes, 1, 1, 0, 1), takes, 2, 1, 2, 3, 2);
    expect(() => freeze(chosen, takes)).toThrow(/Cannot cut at "two".*no measured word time/u);
  });
});
