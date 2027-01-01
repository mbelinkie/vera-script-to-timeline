import { describe, expect, it } from "vitest";

import {
  applyRowEditV2, projectPrimarySequenceV2, serializeAuthoringDocumentV2, validateScriptDocumentV2, type PresenterChoiceChangeV2, type RowEditCommandV2,
} from "../src/authoring-v2.js";
import type {
  CatalogueRecording, ContentSlot, NarrationBlockV2, PresenterReadingRecordV1, ScriptDocumentV2,
} from "../src/generated/contracts-v2.js";
import {
  presenterRecordingStatusV2, prospectiveRecordedEditV2, recordedSentencesTouchedV2, type PresenterRecordingStatusInputV2,
} from "../src/presenter-recording-status.js";
import { docOf, id, narration, rowOf, still } from "./support/row-direction-examples-v2.js";
import { recordingsExample } from "./support/presenter-recordings-example.js";
import { sameNarrationSpokenWordsV2 } from "../src/presenter-sentences.js";
import { buildPickupScriptV2 } from "../src/pickup-script.js";
import { compareLastPrompterExportV2 } from "../src/prompter-staleness.js";

/** TL#1928. Section 3 of the plan names words a to j; "T1 0-4" is Take 1's words 0 to 4. */
const ONE = "a b c d e f g h i j.";
const TWO = "a b c d e. F g h i j.";
const T1 = id(70_001), T1S2 = id(70_002), T2 = id(70_003), T3 = id(70_004);
const NAMES = new Map([[T1, "T1"], [T1S2, "T1s2"], [T2, "T2"], [T3, "T3"]]);
const CAMERA = id(71_001), DAY_TWO = id(71_002), SOUND = id(71_003);
const ANALYSIS = id(72_001);
let next = 900_000;
const fresh = () => id(next += 1);

const recording = (recordingId: string, facts: Partial<CatalogueRecording> = {}): CatalogueRecording => ({
  recordingId, importOrder: 1, latestAnalysisId: ANALYSIS,
  file: { name: "A001.mov", sha256: `sha256:${"a".repeat(64)}`, byteSize: 1 }, separateSound: null,
  hasPicture: true, pictureSize: { width: 1920, height: 1080 }, frameRate: "25/1", durationMs: 60_000,
  shotOn: "2026-11-14", shotAt: "10:00:00", sync: { state: "not_needed", offsetMs: null }, ...facts,
});
const RECORDINGS = [
  recording(CAMERA),
  recording(DAY_TWO, { importOrder: 2, shotOn: "2026-12-08", shotAt: null }),
  recording(SOUND, { importOrder: 3, hasPicture: false, pictureSize: null, shotOn: "2026-12-09" }),
];

const bare = (value: string) => value.replace(/\W/gu, "").toLowerCase();
const rowAt = (document: ScriptDocumentV2, index = 0): NarrationBlockV2 => narration(document)[index]!;
const spoken = (row: NarrationBlockV2) => row.tokens.filter((token) => token.spoken !== false);
const word = (row: NarrationBlockV2, name: string) => {
  const token = row.tokens.find((item) => bare(item.value) === name);
  if (!token) throw new Error(`No word ${name} in "${row.text}"`);
  return token.id;
};
const run = (row: NarrationBlockV2, first: string, last: string) => ({ startTokenId: word(row, first), endTokenId: word(row, last) });
const edit = (document: ScriptDocumentV2, command: RowEditCommandV2): ScriptDocumentV2 => {
  const result = applyRowEditV2(document, document.rowEditRevision ?? 0, command);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return result.document;
};
const change = (document: ScriptDocumentV2, ...changes: PresenterChoiceChangeV2[]) =>
  edit(document, { kind: "edit_presenter_choices", changes });
const use = (row: NarrationBlockV2, first: string, last: string, readingId: string, from: number, to: number): PresenterChoiceChangeV2 =>
  ({ kind: "use_reading", rowId: row.id, id: fresh(), words: run(row, first, last), readingId, from, to, chosenBy: "editor" });
const retype = (document: ScriptDocumentV2, from: string, to: string, index = 0) => {
  const row = rowAt(document, index);
  const startOffset = row.text.indexOf(from);
  expect(startOffset).toBeGreaterThanOrEqual(0);
  return edit(document, { kind: "edit_narration_text", rowId: row.id, startOffset, endOffset: startOffset + from.length, insertedText: to, editId: fresh() });
};
const split = (document: ScriptDocumentV2, before: string, index = 0) => {
  const row = rowAt(document, index);
  return edit(document, { kind: "split_row", rowId: row.id, newRowId: fresh(), at: { beforeTokenId: word(row, before) } });
};

interface Heard {
  recordingId?: string;
  camera?: "on" | "off" | "unknown";
  /** What was said for some words, by position. "" is a word left out. */
  said?: Record<number, string>;
}

/** One reading, as the catalogue publishes it, of words `first` to `last` of a row. */
function heard(row: NarrationBlockV2, first: string, last: string, readingId: string, options: Heard = {}): PresenterReadingRecordV1 {
  const tokens = spoken(row);
  const words = tokens.slice(tokens.findIndex((token) => token.id === word(row, first)), tokens.findIndex((token) => token.id === word(row, last)) + 1);
  const saidWords: string[] = [];
  const differences: PresenterReadingRecordV1["reading"]["differences"] = [];
  const timed = words.map((token, index) => {
    const said = options.said?.[index];
    const saidFrom = saidWords.length;
    saidWords.push(...(said ?? bare(token.value)).split(" ").filter(Boolean));
    const saidTo = saidWords.length;
    if (said !== undefined) differences.push({ kind: said === "" ? "omitted" : "changed", scriptFrom: index, scriptTo: index + 1, saidFrom, saidTo });
    const shared = { scriptWordId: token.id, camera: options.camera ?? "on" };
    return saidTo === saidFrom
      ? { ...shared, heard: null, timing: "missing" as const, startMs: null, endMs: null }
      : { ...shared, heard: { first: saidFrom, last: saidTo - 1 }, timing: "measured" as const, startMs: index * 200, endMs: index * 200 + 150 };
  });
  return {
    analysisId: ANALYSIS, recordingId: options.recordingId ?? CAMERA, takeId: fresh(),
    sentence: { rowId: row.id, words: words.map((token) => ({ id: token.id, text: bare(token.value) })) as PresenterReadingRecordV1["sentence"]["words"] },
    reading: {
      readingId, sentenceIndex: 0, cut: null, noCutReason: "not_worked_out",
      said: { firstHeard: 0, words: saidWords as [string, ...string[]] },
      words: timed as unknown as PresenterReadingRecordV1["reading"]["words"], differences,
      reachesStart: options.said?.[0] === undefined, reachesEnd: options.said?.[words.length - 1] === undefined, quietGaps: [],
    },
  };
}

const status = (document: ScriptDocumentV2, readings: PresenterReadingRecordV1[], options: Partial<PresenterRecordingStatusInputV2> = {}) =>
  presenterRecordingStatusV2({ document, readings, recordings: RECORDINGS, ...options });
const states = (document: ScriptDocumentV2, readings: PresenterReadingRecordV1[], options: Partial<PresenterRecordingStatusInputV2> = {}) =>
  status(document, readings, options).sentences.map(({ state }) => state);
/** "recorded T1 0-4 + T2 0-4": the state, and which readings are behind it. */
const told = (document: ScriptDocumentV2, readings: PresenterReadingRecordV1[], options: Partial<PresenterRecordingStatusInputV2> = {}) =>
  status(document, readings, options).sentences.map(({ state, choice, readings: pieces }) =>
    `${state} ${choice}: ${pieces.map((piece) => `${NAMES.get(piece.readingId)} ${piece.from}-${piece.to}`).join(" + ")}`);

/** T1 read the whole of `ONE`, and is chosen. */
function whole() {
  const document = docOf(rowOf(1, ONE));
  const row = rowAt(document);
  return { document: change(document, use(row, "a", "j", T1, 0, 9)), readings: [heard(row, "a", "j", T1)] };
}
/** Sentence 1 uses Take 1 and sentence 2 uses Take 2. */
function twoTakes() {
  const document = docOf(rowOf(1, TWO));
  const row = rowAt(document);
  return {
    document: change(document, use(row, "a", "e", T1, 0, 4), use(row, "f", "j", T2, 0, 4)),
    readings: [heard(row, "a", "e", T1), heard(row, "f", "j", T2, { recordingId: DAY_TWO })],
  };
}

describe("the worked examples in section 3", () => {
  it("join, two takes: one recorded sentence fed by both", () => {
    const { document, readings } = twoTakes();
    expect(told(document, readings)).toEqual(["recorded chosen: T1 0-4", "recorded chosen: T2 0-4"]);
    const joined = retype(document, "e. F", "e, f");
    expect(told(joined, readings)).toEqual(["recorded chosen: T1 0-4 + T2 0-4"]);
    // Two shoot days: there is no one date to name.
    expect(status(joined, readings).sentences[0]).toMatchObject({ shotOn: null });
    expect(status(document, readings).sentences.map(({ shotOn }) => shotOn)).toEqual(["2026-11-14", "2026-12-08"]);
  });

  it("join, one take", () => {
    const base = docOf(rowOf(1, TWO));
    const row = rowAt(base);
    const readings = [heard(row, "a", "e", T1), heard(row, "f", "j", T1S2)];
    const document = change(base, use(row, "a", "e", T1, 0, 4), use(row, "f", "j", T1S2, 0, 4));
    expect(told(retype(document, "e. F", "e, f"), readings)).toEqual(["recorded chosen: T1 0-4 + T1s2 0-4"]);
  });

  it("split: one reading spans two sentences", () => {
    const { document, readings } = whole();
    expect(told(retype(document, "e f", "e. F"), readings)).toEqual(["recorded chosen: T1 0-4", "recorded chosen: T1 5-9"]);
  });

  it("split, then Take 2 for the second half", () => {
    const { document, readings } = whole();
    const two = retype(document, "e f", "e. F");
    const row = rowAt(two);
    const chosen = change(two, use(row, "f", "j", T2, 0, 4));
    expect(told(chosen, [...readings, heard(row, "f", "j", T2)])).toEqual(["recorded chosen: T1 0-4", "recorded chosen: T2 0-4"]);
  });

  it("row break after e", () => {
    const { document, readings } = whole();
    const broken = split(document, "f");
    expect(told(broken, readings)).toEqual(["recorded chosen: T1 0-4", "recorded chosen: T1 5-9"]);
    expect(status(broken, readings).sentences.map(({ rowId }) => rowId)).toEqual(narration(broken).map((row) => row.id));
  });

  it("punctuation only", () => {
    const { document, readings } = twoTakes();
    expect(told(retype(document, "e.", "e!"), readings)).toEqual(["recorded chosen: T1 0-4", "recorded chosen: T2 0-4"]);
  });

  it("change word h after the split, then type it back", () => {
    const { document, readings } = whole();
    const changed = retype(retype(document, "e f", "e. F"), " h ", " x ");
    expect(told(changed, readings)).toEqual(["recorded chosen: T1 0-4", "changed suspended: T1 5-9"]);
    expect(states(retype(changed, " x ", " h "), readings)).toEqual(["recorded", "recorded"]);
  });

  it("pickup script follows saved recording status through split, changed words and restoration", () => {
    const { document, readings } = whole();
    const divided = retype(document, "e f", "e. F");
    expect(buildPickupScriptV2(divided, status(divided, readings)).canCreate).toBe(false);
    const changed = retype(divided, " h ", " x ");
    const result = buildPickupScriptV2(changed, status(changed, readings));
    expect(result.passages.map(({ lines }) => lines.map(({ text }) => text))).toEqual([["F g x i j."]]);
    expect(result.passages[0]!.before?.text).toBe("a b c d e.");
    const restored = retype(changed, " x ", " h ");
    expect(buildPickupScriptV2(restored, status(restored, readings)).canCreate).toBe(false);
  });

  it("change word b after the two-take join, then type it back", () => {
    const { document, readings } = twoTakes();
    const changed = retype(retype(document, "e. F", "e, f"), " b ", " x ");
    expect(told(changed, readings)).toEqual(["changed suspended: T1 0-4 + T2 0-4"]);
    expect(told(retype(changed, " x ", " b "), readings)).toEqual(["recorded chosen: T1 0-4 + T2 0-4"]);
  });
});

describe("moved, split, merged, deleted", () => {
  it("a moved row keeps its status and choice", () => {
    const base = docOf(rowOf(1, "a b c."), rowOf(2, "d e f."));
    const readings = [heard(rowAt(base), "a", "c", T1)];
    const document = change(base, use(rowAt(base), "a", "c", T1, 0, 2));
    const [one, two] = document.activeDraft.blocks;
    const moved = { ...document, activeDraft: { ...document.activeDraft, blocks: [two!, one!] } };
    expect(told(moved, readings)).toEqual(["never_recorded none: ", "recorded chosen: T1 0-2"]);
    expect(buildPickupScriptV2(moved, status(moved, readings)).passages.map(({ lines }) => lines.map(({ text }) => text)))
      .toEqual([["d e f."]]);
  });

  it("a partly deleted sentence is changed; its neighbour is not", () => {
    const { document, readings } = twoTakes();
    expect(states(retype(document, " b c", ""), readings)).toEqual(["changed", "recorded"]);
  });

  it("a whole deleted sentence adds nothing to the list and keeps its text, place and readings", () => {
    const { document, readings } = twoTakes();
    const after = status(retype(document, "a b c d e. ", ""), readings);
    expect(after.sentences.map(({ state }) => state)).toEqual(["recorded"]);
    expect(after.entries).toEqual([]);
    expect(after.removed).toHaveLength(1);
    expect(after.removed[0]).toMatchObject({
      rowId: rowAt(document).id, text: "a b c d e.", shotOn: "2026-11-14", availability: "unknown",
      place: { afterTokenId: null, beforeTokenId: word(rowAt(document), "f") }, readings: [{ readingId: T1, from: 0, to: 4 }],
    });
  });

  it("clearing a row down to its pictures leaves its recordings with the nearest row, and lists nothing", () => {
    const { document, readings } = twoTakes();
    const target = structuredClone(rowAt(document));
    const [first, second] = [still(60_000, "one"), still(60_010, "two")];
    second.relation = { kind: "sequential" };
    second.boundaryBefore = { kind: "spoken_word", anchor: { blockId: target.id, tokenId: word(target, "c"), affinity: "before", quotedWord: "c", anchorVersion: 1 } };
    target.primaryVisualSequence!.slots = [first, second];
    const pictures = docOf(rowOf(2, "k l m."), target);
    const before = status(pictures, readings);
    expect(before.sentences.map(({ state }) => state)).toEqual(["never_recorded", "recorded", "recorded"]);
    const cleared = edit(pictures, { kind: "edit_narration_text", rowId: target.id, startOffset: 0, endOffset: target.text.length, insertedText: "", editId: fresh() });
    expect(cleared.activeDraft.blocks[1]).toMatchObject({ type: "visual_only", id: target.id });
    const after = status(cleared, readings);
    expect(after.sentences.map(({ state }) => state)).toEqual(["never_recorded"]);
    expect(after.entries).toEqual(before.entries);
    expect(after.removed.map(({ rowId, text, readings: kept }) => [rowId, text, kept.map(({ readingId }) => readingId)]))
      .toEqual([[rowAt(cleared).id, "a b c d e.", [T1]], [rowAt(cleared).id, "F g h i j.", [T2]]]);
  });

  it("a sentence typed again after it was deleted is never recorded; undo brings it back", () => {
    const { document, readings } = twoTakes();
    const deleted = retype(document, "a b c d e. ", "");
    const again = retype(deleted, "F g", "A b c d e. F g");
    expect(states(again, readings)).toEqual(["never_recorded", "recorded"]);
    expect(status(again, readings).removed).toHaveLength(1);
    expect(states(document, readings)).toEqual(["recorded", "recorded"]);
  });

  it("a repeated line is never recorded until someone chooses, even where the take fits both", () => {
    const base = docOf(rowOf(1, "a b c."), rowOf(2, "a b c."));
    const readings = [heard(rowAt(base), "a", "c", T1)];
    expect(states(base, readings)).toEqual(["recorded", "never_recorded"]);
    // The reading is filed under row 1; the choice names row 2's own words.
    const chosen = change(base, use(rowAt(base, 1), "a", "c", T1, 0, 2));
    expect(told(chosen, readings)).toEqual(["recorded none: T1 0-2", "recorded chosen: T1 0-2"]);
  });
});

describe("the states", () => {
  it("recorded with nothing chosen is recorded, and is not in the list", () => {
    const document = docOf(rowOf(1, TWO));
    const after = status(document, [heard(rowAt(document), "a", "e", T1), heard(rowAt(document), "f", "j", T2)]);
    expect(after.sentences.map(({ state, choice }) => `${state} ${choice}`)).toEqual(["recorded none", "recorded none"]);
    expect(after.entries).toEqual([]);
  });

  it("joining two recorded sentences nobody chose, each read well only in its own take, stays recorded", () => {
    const base = docOf(rowOf(1, TWO));
    const row = rowAt(base);
    const readings = [heard(row, "a", "e", T1), heard(row, "f", "j", T2)];
    expect(told(retype(base, "e. F", "e, f"), readings)).toEqual(["recorded none: T1 0-4 + T2 0-4"]);
  });

  it("joining a chosen sentence to one with an unchosen take keeps the choice and the recording", () => {
    // Take 1 is filed under row 2, so only the choice links it to row 1.
    const base = docOf(rowOf(1, TWO), rowOf(2, "a b c d e."));
    const row = rowAt(base);
    const readings = [heard(rowAt(base, 1), "a", "e", T1), heard(row, "f", "j", T2)];
    const document = change(base, use(row, "a", "e", T1, 0, 4));
    expect(told(retype(document, "e. F", "e, f"), readings)[0]).toBe("recorded partly: T1 0-4 + T2 0-4");
    expect(told(retype(document, "e. F", "e, f"), [readings[0]!])[0]).toBe("changed suspended: T1 0-4");
  });

  it("a chosen take filed under another row is changed when this row loses a word that row still has", () => {
    const base = docOf(rowOf(1, "a b c d e."), rowOf(2, "a b c d e."));
    const readings = [heard(rowAt(base, 1), "a", "e", T1)];
    const document = change(base, use(rowAt(base), "a", "e", T1, 0, 4));
    expect(states(retype(document, " d e.", " d."), readings)).toEqual(["changed", "recorded"]);
  });

  it("where a live merge left two choices on a word, the later one has it", () => {
    const { document, readings } = whole();
    const merged = structuredClone(document);
    const row = rowAt(merged);
    row.presenterReadings!.push(...rowAt(change(docOf(rowOf(1, ONE)), use(row, "f", "j", T2, 0, 4))).presenterReadings!);
    expect(told(merged, [...readings, heard(row, "f", "j", T2)])).toEqual(["recorded chosen: T1 0-4 + T2 0-4"]);
  });

  it("a false start is not a usable recording", () => {
    const base = docOf(rowOf(1, "a b c d e."));
    const falseStart = heard(rowAt(base), "a", "e", T1, { said: { 3: "", 4: "" } });
    const after = status(base, [falseStart]);
    expect(after.sentences[0]).toMatchObject({ state: "never_recorded", choice: "none", hasTakes: true });
    expect(after.entries).toMatchObject([{ kind: "never_recorded", hasTakes: true }]);
    // Cutting the line down to what was said makes that recording usable.
    expect(states(retype(base, " d e.", "."), [falseStart])).toEqual(["recorded"]);
    // The editor may still choose it.
    expect(states(change(base, use(rowAt(base), "a", "e", T1, 0, 4)), [falseStart])).toEqual(["recorded"]);
  });

  /** T1 read all of `ONE`; one half was split off and reworded, and T3 read the new wording. */
  const rewordedHalf = (from: string, to: string, first: string, last: string, said?: Heard["said"]) => {
    const base = docOf(rowOf(1, ONE));
    const halves = retype(retype(base, "e f", "e. F"), from, to);
    return { base, halves, rejoined: retype(halves, "e. F", "e, f"),
      readings: [heard(rowAt(base), "a", "j", T1, said && { said }), heard(rowAt(halves), first, last, T3, { recordingId: DAY_TWO })] };
  };

  it("joining halves again keeps the part of a longer take that is still valid", () => {
    const first = rewordedHalf(" b ", " x ", "a", "e");
    expect(told(first.halves, first.readings)).toEqual(["recorded none: T3 0-4", "recorded none: T1 5-9"]);
    expect(told(first.rejoined, first.readings)).toEqual(["recorded none: T3 0-4 + T1 5-9"]);
    const second = rewordedHalf(" h ", " x ", "f", "j");
    expect(told(second.halves, second.readings)).toEqual(["recorded none: T1 0-4", "recorded none: T3 0-4"]);
    expect(told(second.rejoined, second.readings)).toEqual(["recorded none: T1 0-4 + T3 0-4"]);
    // Also around a middle sentence, and beside a choice.
    const base = docOf(rowOf(1, ONE));
    const three = retype(retype(retype(base, "c d", "c. D"), "g h", "g. H"), " e ", " x ");
    const readings = [heard(rowAt(base), "a", "j", T1), heard(rowAt(three), "d", "g", T3)];
    const joined = (document: ScriptDocumentV2) => retype(retype(document, "c. D", "c, d"), "g. H", "g, h");
    expect(told(joined(three), readings)).toEqual(["recorded none: T1 0-2 + T3 0-3 + T1 7-9"]);
    expect(told(joined(change(three, use(rowAt(three), "d", "g", T3, 0, 3))), readings)).toEqual(["recorded partly: T1 0-2 + T3 0-3 + T1 7-9"]);
  });

  it("part of a longer take does not stand in for words it lacks, said badly, or lost", () => {
    // The other half's new wording was never read.
    const { rejoined, readings } = rewordedHalf(" b ", " x ", "a", "e");
    expect(states(rejoined, readings.slice(0, 1))).toEqual(["changed"]);
    expect(states(retype(rejoined, " h ", " y "), readings)).toEqual(["changed"]);
    expect(states(retype(rejoined, " h ", " "), readings)).toEqual(["changed"]);
    expect(states(retype(rejoined, "e, f", "e, z f"), readings)).toEqual(["changed"]);
    // Take 1 left out the end of the half that is needed, whether or not its other half is chosen.
    const skipped = rewordedHalf(" b ", " x ", "a", "e", { 8: "", 9: "" });
    expect(states(skipped.rejoined, skipped.readings)).toEqual(["changed"]);
    const base = docOf(rowOf(1, ONE));
    const chosen = change(base, use(rowAt(base), "a", "e", T1, 0, 4));
    expect(states(chosen, [heard(rowAt(base), "a", "j", T1, { said: { 8: "", 9: "" } }), heard(rowAt(base), "a", "e", T2)])).toEqual(["changed"]);
    // A take that stopped inside a sentence is no place to cut another one.
    const changed = retype(base, " b ", " x ");
    const falseStart = heard(rowAt(changed), "a", "j", T3, { said: Object.fromEntries([3, 4, 5, 6, 7, 8, 9].map((at) => [at, ""])) });
    expect(states(changed, [heard(rowAt(base), "a", "j", T1), falseStart])).toEqual(["changed"]);
    // A deleted word is not skipped by using one take twice.
    const lost = retype(base, " e f", " f");
    expect(states(lost, [heard(rowAt(base), "a", "j", T1), heard(rowAt(base), "a", "d", T2)])).toEqual(["changed"]);
  });

  it("finds the valid halves among many takes of an old wording", () => {
    const { base, rejoined, readings } = rewordedHalf(" b ", " x ", "a", "e");
    // Each old take differs, is newer than Take 1, and lost a word of the second half.
    const old = Array.from({ length: 9 }, (_, index) => heard(rowAt(base), "a", "j", fresh(), { recordingId: DAY_TWO,
      said: { 8: "", 9: `wrong${index}` } }));
    expect(told(rejoined, [...old, ...readings])).toEqual(["recorded none: T3 0-4 + T1 5-9"]);
  });

  it("a take that skipped a sentence split off since has not recorded it", () => {
    const base = docOf(rowOf(1, ONE));
    const readings = [heard(rowAt(base), "a", "j", T1, { said: { 4: "", 5: "" } })];
    const parts = retype(retype(base, "d e", "d. E"), "f g", "f. G");
    const after = status(parts, readings);
    expect(after.sentences.map(({ state }) => state)).toEqual(["recorded", "never_recorded", "recorded"]);
    expect(after.sentences[1]!.video).toMatchObject([{ video: "missing" }]);
  });

  it("punctuation that leaves a short sentence round the one word a take got wrong changes nothing", () => {
    const base = docOf(rowOf(1, ONE));
    for (const said of [{ 1: "x" }, { 1: "" }, { 0: "x" }, { 2: "" }]) {
      const readings = [heard(rowAt(base), "a", "j", T1, { said })];
      expect(states(base, readings)).toEqual(["recorded"]);
      expect(states(retype(base, "c d", "c. D"), readings), JSON.stringify(said)).toEqual(["recorded", "recorded"]);
      expect(states(retype(retype(base, "c d", "c. D"), " b ", " y "), readings)).toEqual(["changed", "recorded"]);
    }
    // One of two words is half the sentence. Two of its three words wrong, or its only word, is no better.
    expect(states(retype(base, "b c", "b. C"), [heard(rowAt(base), "a", "j", T1, { said: { 0: "" } })])).toEqual(["never_recorded", "recorded"]);
    expect(states(retype(base, "c d", "c. D"), [heard(rowAt(base), "a", "j", T1, { said: { 1: "x", 2: "x" } })])).toEqual(["never_recorded", "recorded"]);
    expect(states(retype(base, "a b", "a. B"), [heard(rowAt(base), "a", "j", T1, { said: { 0: "" } })])).toEqual(["never_recorded", "recorded"]);
    // Nor is part of a take that was no good as a whole.
    const poor = [heard(rowAt(base), "a", "j", T1, { said: { 1: "x", 5: "x", 6: "x" } })];
    expect(states(base, poor)).toEqual(["never_recorded"]);
    expect(states(retype(base, "c d", "c. D"), poor)[0]).toBe("never_recorded");
  });

  it("one word said differently at either end is still a usable reading, as in the take finder", () => {
    const base = docOf(rowOf(1, "a b c d e."));
    for (const at of [0, 2, 4]) {
      const readings = [heard(rowAt(base), "a", "e", T1, { said: { [at]: "zulu" } })];
      expect(states(base, readings)).toEqual(["recorded"]);
      expect(states(retype(base, " b ", " x "), readings)).toEqual(["changed"]);
    }
    // Two words lost at one end, or more than a quarter in all, is not.
    expect(states(base, [heard(rowAt(base), "a", "e", T1, { said: { 0: "", 1: "" } })])).toEqual(["never_recorded"]);
    expect(states(base, [heard(rowAt(base), "a", "e", T1, { said: { 1: "x", 3: "x" } })])).toEqual(["never_recorded"]);
    const long = docOf(rowOf(1, ONE));
    for (const said of [{ 0: "", 1: "" }, { 8: "", 9: "" }]) {
      expect(states(long, [heard(rowAt(long), "a", "j", T1, { said })])).toEqual(["never_recorded"]);
    }
  });

  it("a closing dash nobody says does not make a reading unusable", () => {
    const base = docOf(rowOf(1, "a b c —"));
    const reading = heard(rowAt(base), "a", "c", T1);
    const dash = rowAt(base).tokens[3]!.id;
    (reading.sentence.words as { id: string; text: string }[]).push({ id: dash, text: "—" });
    (reading.reading.words as unknown[]).push({ scriptWordId: dash, camera: "on", heard: null, timing: "missing", startMs: null, endMs: null });
    reading.reading.differences.push({ kind: "omitted", scriptFrom: 3, scriptTo: 4, saidFrom: 3, saidTo: 3 });
    reading.reading.reachesEnd = false;
    expect(states(base, [reading])).toEqual(["recorded"]);
  });

  it("the words actually said also match", () => {
    const base = docOf(rowOf(1, "a b c d e."));
    const readings = [heard(rowAt(base), "a", "e", T1, { said: { 1: "bee" } })];
    expect(states(retype(base, " b ", " bee "), readings)).toEqual(["recorded"]);
    expect(states(retype(base, " b ", " bat "), readings)).toEqual(["changed"]);
  });

  it("extra words said before the first one keep their order", () => {
    const base = docOf(rowOf(1, "a b c."));
    const reading = heard(rowAt(base), "a", "c", T1);
    const { said, words, differences } = reading.reading;
    said.words.unshift("well", "now");
    for (const { heard: place } of words) if (place) { place.first += 2; place.last += 2; }
    differences.push({ kind: "added", scriptFrom: 0, scriptTo: 0, saidFrom: 0, saidTo: 2 });
    expect(status(base, [reading]).sentences[0]!.readings[0]!.saidText).toBe("well now a b c");
    expect(states(retype(base, "a b", "Well now a b"), [reading])).toEqual(["recorded"]);
    expect(states(retype(base, "a b", "Now well a b"), [reading])).toEqual(["changed"]);
    // Also when the first word itself was said differently.
    said.words[2] = "ay";
    differences.push({ kind: "changed", scriptFrom: 0, scriptTo: 1, saidFrom: 2, saidTo: 3 });
    expect(status(change(base, use(rowAt(base), "a", "c", T1, 0, 2)), [reading]).sentences[0]!.readings[0]!.saidText).toBe("well now ay b c");
  });

  it("meaningful number punctuation counts, using the script as it was recorded", () => {
    const base = docOf(rowOf(1, "It cost $3.5 today."));
    const row = rowAt(base);
    const reading = heard(row, "it", "today", T1);
    // The catalogue keeps a word without its signs.
    reading.sentence.words[2]!.text = "3.5";
    const recordedScripts = new Map([[ANALYSIS, { revision: 0, document: base }]]);
    expect(states(base, [reading], { recordedScripts })).toEqual(["recorded"]);
    expect(states(retype(base, "3.5", "35"), [reading], { recordedScripts })).toEqual(["changed"]);
    expect(states(retype(base, "$3.5", "€3.5"), [reading], { recordedScripts })).toEqual(["changed"]);
  });

  it("a newer take of the new words makes a changed sentence recorded again, with the old choice waiting", () => {
    const { document, readings } = whole();
    const changed = retype(document, " h ", " x ");
    const newer = heard(rowAt(changed), "a", "j", T2, { recordingId: DAY_TWO });
    expect(told(changed, [...readings, newer])).toEqual(["recorded suspended: T2 0-9"]);
    expect(status(changed, [...readings, newer]).sentences[0]!.suspended).toMatchObject([{ readingId: T1 }]);
  });

  it("a word inside the chosen words makes the choice wait; one beside them does not", () => {
    const base = docOf(rowOf(1, "a b c d e."));
    const chosen = change(base, use(rowAt(base), "a", "e", T1, 0, 4));
    const read = (document: ScriptDocumentV2, last: string, availability?: PresenterRecordingStatusInputV2["availability"],
      earlier: PresenterRecordingStatusInputV2["earlier"] = []) =>
      status(document, [heard(rowAt(base), "a", "e", T1), heard(rowAt(document), "a", last, T2, { recordingId: DAY_TWO })],
        { earlier, ...(availability && { availability }) }).sentences[0]!;
    const inside = read(retype(chosen, " b ", " b z "), "e");
    expect(inside).toMatchObject({ state: "recorded", choice: "suspended", readings: [{ readingId: T2 }], suspended: [{ readingId: T1, from: 0, to: 4 }] });
    const beside = retype(chosen, "e.", "e z.");
    expect(read(beside, "z")).toMatchObject({ state: "recorded", choice: "partly", readings: [{ readingId: T2 }], suspended: [] });
    // It also waits when its recording is offline and its words were changed and typed back.
    const offline = new Map([[CAMERA, "offline" as const]]);
    expect(read(beside, "z", offline)).toMatchObject({ state: "recorded", choice: "partly", suspended: [] });
    expect(read(beside, "z", offline, [saved(1, retype(chosen, " b ", " x "))]))
      .toMatchObject({ state: "recorded", choice: "suspended", suspended: [{ readingId: T1 }] });
  });

  it("a choice whose reading the catalogue does not have is changed, never recorded or a crash", () => {
    const { document } = whole();
    expect(status(document, []).sentences[0]).toMatchObject({ state: "changed", choice: "suspended", missingReadingIds: [T1] });
  });

  it("gives the original words, what was said and the date for a changed sentence", () => {
    const base = docOf(rowOf(1, "a b c d e."));
    const row = rowAt(base);
    const readings = [heard(row, "a", "e", T1, { said: { 1: "bee" } })];
    const chosen = change(base, use(row, "a", "e", T1, 0, 4));
    const changed = retype(chosen, " d ", " x ");
    const [sentence] = status(changed, readings, { recordedScripts: new Map([[ANALYSIS, { revision: 0, document: base }]]) }).sentences;
    expect(sentence).toMatchObject({
      state: "changed", choice: "suspended", text: "a b c x e.", shotOn: "2026-11-14",
      changedTokenIds: [word(rowAt(changed), "x")],
      suspended: [{ readingId: T1, recordingId: CAMERA, scriptText: "a b c d e.", saidText: "a bee c d e.", shotOn: "2026-11-14", hasPicture: true }],
    });
    expect(status(changed, readings).entries).toMatchObject([{ kind: "changed", rowId: row.id, picture: "on_camera" }]);
  });

  it("in a sentence that is still changed, a word deleted and typed back is not one of the changed ones", () => {
    const base = docOf(rowOf(1, ONE));
    const readings = [heard(rowAt(base), "a", "j", T1, { said: { 3: "dee" } })];
    const marked = (document: ScriptDocumentV2) => {
      const [sentence] = status(document, readings).sentences;
      expect(sentence!.state).toBe("changed");
      return sentence!.changedTokenIds.map((tokenId) => rowAt(document).tokens.find((token) => token.id === tokenId)!.value);
    };
    const changed = retype(base, " h ", " x ");
    for (const document of [changed, change(changed, use(rowAt(changed), "a", "g", T1, 0, 6))]) {
      // Words beside a partly chosen take are marked too, whatever is typed back.
      const others = marked(document);
      expect(others[0]).toBe("x");
      expect(marked(retype(retype(document, " c d", " d"), " d", " c d"))).toEqual(others);
      // At the start, at the end, and two at once.
      expect(marked(retype(retype(document, "a b", "b"), "b", "a b"))).toEqual(others);
      expect(marked(retype(retype(document, " i j.", "."), ".", " i j."))).toEqual(others);
      expect(marked(retype(retype(document, " c d e", " e"), " e", " c d e"))).toEqual(others);
      // The take's own word for it, which differs from the script it was read from, or another word, one too many, the wrong order, or a word from elsewhere still counts.
      expect(marked(retype(retype(document, " c d e", " e"), " e", " c dee e"))).toEqual(["dee", ...others]);
      expect(marked(retype(retype(document, " c d e", " e"), " e", " c zz e"))).toEqual(["zz", ...others]);
      expect(marked(retype(retype(document, " c d", " d"), " d", " c c d"))).toEqual(["c", ...others]);
      expect(marked(retype(retype(document, " c d e", " e"), " e", " d c e"))).toHaveLength(others.length + 1);
      expect(marked(retype(document, " c d", " c g d"))).toEqual(["g", ...others]);
    }
  });

  it("marks a word that moved, and only one of two copies of a word that was there once", () => {
    const base = docOf(rowOf(1, "a b c d e."));
    const readings = [heard(rowAt(base), "a", "e", T1)];
    const marked = (document: ScriptDocumentV2) => status(document, readings).sentences.map(({ changedTokenIds }) =>
      changedTokenIds.map((tokenId) => rowAt(document).tokens.find((token) => token.id === tokenId)!.value));
    expect(marked(retype(retype(base, "a b", "b"), "c d", "c. A d"))).toEqual([[], ["A"]]);
    expect(marked(retype(retype(base, " c d", " d"), "b d", "b c. C d"))).toEqual([[], ["C"]]);
  });

  it("stage directions are not sentences and never count", () => {
    const base = docOf(rowOf(1, "a b [waves here] c d e."));
    const readings = [heard(rowAt(base), "a", "e", T1)];
    expect(status(base, readings).sentences).toMatchObject([{ state: "recorded", text: "a b c d e." }]);
  });
});

describe("pickups", () => {
  it("is a separate mark with a note, on a recorded and on an unrecorded sentence", () => {
    const { document, readings } = twoTakes();
    const row = rowAt(document);
    const marked = change(document, { kind: "set_pickup", rowId: row.id, id: id(80_001), words: run(row, "f", "g"), note: "Slower" });
    const after = status(marked, readings);
    expect(after.sentences.map(({ state, choice }) => `${state} ${choice}`)).toEqual(["recorded chosen", "recorded chosen"]);
    expect(after.sentences.map(({ pickups }) => pickups)).toEqual([[], [{ id: id(80_001), note: "Slower", ...run(row, "f", "g") }]]);
    expect(after.entries).toMatchObject([{ kind: "pickup", pickups: [{ note: "Slower" }] }]);
    expect(status(marked, []).sentences[1]!.pickups).toMatchObject([{ note: "Slower" }]);
    const never = change(docOf(rowOf(1, TWO)), { kind: "set_pickup", rowId: row.id, id: id(80_002), words: run(row, "a", "e"), note: "" });
    expect(status(never, []).entries).toMatchObject([{ kind: "never_recorded", pickups: [{ id: id(80_002) }] }]);
  });
});

// ---- video -----------------------------------------------------------------

/** On Camera, then a cutaway from `from`, then On Camera again from `to`. */
function withCutaway(document: ScriptDocumentV2, from: string, to: string | null, kind: "still" | "undefined" = "still"): ScriptDocumentV2 {
  const copy = structuredClone(document);
  const row = rowAt(copy);
  const camera = row.primaryVisualSequence!.slots[0] as ContentSlot;
  const at = (name: string): ContentSlot["boundaryBefore"] => {
    const token = row.tokens.find((item) => bare(item.value) === name)!;
    return { kind: "spoken_word", anchor: { blockId: row.id, tokenId: token.id, affinity: "before", quotedWord: token.value, anchorVersion: row.version } };
  };
  const cutaway = still(60_001, "Dark band");
  const sequence = row.primaryVisualSequence!;
  sequence.slots = [camera,
    { ...cutaway, relation: { kind: "sequential" }, boundaryBefore: at(from),
      ...(kind === "undefined" ? { payload: { kind: "undefined", payloadId: id(60_002), description: "Nothing chosen" } } : {}) },
    ...(to === null ? [] : [{ ...structuredClone(camera), id: id(60_003), relation: { kind: "sequential" as const }, boundaryBefore: at(to) }]),
  ] as typeof sequence.slots;
  expect(projectPrimarySequenceV2(copy).diagnostics).toEqual([]);
  return copy;
}
const videoOf = (document: ScriptDocumentV2, readings: PresenterReadingRecordV1[]) => {
  const names = new Map(narration(document).flatMap((row) => row.tokens.map((token) => [token.id, bare(token.value)])));
  return status(document, readings).sentences.map(({ video }) =>
    video.map((range) => `${names.get(range.startTokenId)}-${names.get(range.endTokenId)} ${range.video}`));
};

describe("the presenter's video, word range by word range", () => {
  const base = () => docOf(rowOf(1, "a b c d e. F g h i j."));
  const both = (document: ScriptDocumentV2, options: Heard) =>
    [heard(rowAt(document), "a", "e", T1, options), heard(rowAt(document), "f", "j", T1S2, options)];

  it("present, not needed under a visual, and undecided with no visual chosen", () => {
    const covered = withCutaway(base(), "c", "g");
    expect(videoOf(covered, both(covered, {}))).toEqual([["a-b present", "c-e not_needed"], ["f-f not_needed", "g-j present"]]);
    const open = withCutaway(base(), "f", null, "undefined");
    expect(videoOf(open, both(open, {}))).toEqual([["a-e present"], ["f-j undecided"]]);
  });

  it("a voice-only line recorded with picture has usable video once it is on screen (Producer, December 22)", () => {
    const covered = withCutaway(base(), "c", null);
    const readings = both(covered, { camera: "off" });
    const shortened = withCutaway(base(), "c", "f");
    expect(videoOf(shortened, readings)).toEqual([["a-b present", "c-e not_needed"], ["f-j present"]]);
    expect(status(shortened, readings).entries).toEqual([]);
  });

  it("sound fine, picture missing: only those words, the cutaway that caused it, and not a pickup", () => {
    const shortened = withCutaway(base(), "c", "h");
    const row = rowAt(shortened);
    const readings = [heard(row, "a", "e", T1), heard(row, "f", "j", T2, { recordingId: SOUND, camera: "off" })];
    expect(videoOf(shortened, readings)).toEqual([["a-b present", "c-e not_needed"], ["f-g not_needed", "h-j missing"]]);
    const after = status(shortened, readings);
    expect(after.sentences[1]).toMatchObject({ state: "recorded", pickups: [] });
    const cutaway = { slotId: id(60_001), payloadId: id(60_002), side: "before" };
    expect(after.sentences[1]!.video[1]).toMatchObject({ ...run(row, "h", "j"), video: "missing", hasTakes: true, cutaway });
    expect(after.entries).toMatchObject([{ kind: "video_missing", picture: "on_camera", ...run(row, "h", "j"), cutaway, hasTakes: true, pickups: [] }]);
    // Covering the words again ends it.
    expect(status(withCutaway(base(), "c", null), readings).entries).toEqual([]);
  });

  it("no cutaway is blamed for words that were always on camera", () => {
    const shortened = withCutaway(base(), "c", "h");
    const readings = [heard(rowAt(shortened), "a", "e", T1), heard(rowAt(shortened), "f", "j", T2, { recordingId: SOUND, camera: "on" })];
    expect(status(shortened, readings).entries).toMatchObject([{ kind: "video_missing", cutaway: null }]);
  });

  it("the gap runs across sentences as one entry", () => {
    const document = base();
    const readings = both(document, { recordingId: SOUND });
    expect(status(document, readings).entries).toMatchObject([{ kind: "video_missing", ...run(rowAt(document), "a", "j") }]);
  });

  it("the chosen reading decides; with none chosen, any usable reading with picture will do", () => {
    const document = docOf(rowOf(1, "a b c d e."));
    const row = rowAt(document);
    const readings = [heard(row, "a", "e", T1), heard(row, "a", "e", T2, { recordingId: SOUND })];
    expect(videoOf(document, readings)).toEqual([["a-e present"]]);
    expect(videoOf(change(document, use(row, "a", "e", T2, 0, 4)), readings)).toEqual([["a-e missing"]]);
    // Also when only the reading without picture says the words as they are now written.
    const said = [readings[0]!, heard(row, "a", "e", T2, { recordingId: SOUND, said: { 1: "bee" } })];
    expect(videoOf(retype(document, " b ", " bee "), said)).toEqual([["a-e missing"]]);
  });

  it("one take with picture throughout wins over a later mix that has gaps", () => {
    const one = docOf(rowOf(1, ONE));
    const two = retype(one, "e f", "e. F");
    const readings = [heard(rowAt(one), "a", "j", T1), heard(rowAt(two), "a", "e", T2, { recordingId: DAY_TWO }),
      heard(rowAt(two), "f", "j", T3, { recordingId: SOUND })];
    expect(videoOf(one, readings)).toEqual([["a-j present"]]);
    expect(told(one, readings)).toEqual(["recorded none: T1 0-9"]);
  });

  it("a word typed back where two takes meet belongs to the take that said it", () => {
    const document = base();
    const row = rowAt(document);
    for (const [first, second, before, after] of [[CAMERA, SOUND, "present", "missing"], [SOUND, CAMERA, "missing", "present"]] as const) {
      const readings = [heard(row, "a", "e", T1, { recordingId: first }), heard(row, "f", "j", T2, { recordingId: second })];
      const chosen = change(document, use(row, "a", "e", T1, 0, 4), use(row, "f", "j", T2, 0, 4));
      const back = retype(retype(retype(chosen, "e. F", "e, f"), " f g", " g"), " g", " f g");
      expect(videoOf(back, readings)).toEqual([[`a-e ${before}`, `f-j ${after}`]]);
    }
  });

  it("a joined sentence takes each word's answer from its own take", () => {
    const base2 = base();
    const row = rowAt(base2);
    const chosen = change(base2, use(row, "a", "e", T1, 0, 4), use(row, "f", "j", T2, 0, 4));
    const readings = [heard(row, "a", "e", T1), heard(row, "f", "j", T2, { recordingId: SOUND })];
    expect(videoOf(retype(chosen, "e. F", "e, f"), readings)).toEqual([["a-e present", "f-j missing"]]);
  });
});

// ---- availability ----------------------------------------------------------

const saved = (revision: number, document: ScriptDocumentV2) => ({ revision, rows: narration(document) });

describe("whether the recording's file is there", () => {
  const availability = (value: "available" | "offline") => new Map([[CAMERA, value]]);

  it("is passed in, and unknown is its own answer", () => {
    const { document, readings } = whole();
    expect(status(document, readings).sentences[0]!.availability).toBe("unknown");
    expect(status(document, readings, { availability: availability("available") }).sentences[0]!.availability).toBe("available");
    expect(status(document, readings, { availability: availability("offline") }).sentences[0]).toMatchObject({ state: "recorded", availability: "offline" });
    expect(status(docOf(rowOf(1, ONE)), []).sentences[0]!.availability).toBeNull();
  });

  it("typing the original back does not restore an offline recording, until it is back", () => {
    const { document, readings } = whole();
    const changed = retype(document, " h ", " x ");
    const back = retype(changed, " x ", " h ");
    const earlier = [saved(1, document), saved(2, changed)];
    expect(status(back, readings, { earlier, availability: availability("offline") }).sentences[0])
      .toMatchObject({ state: "changed", choice: "suspended", availability: "offline", waitingForRecording: true, suspended: [{ readingId: T1 }] });
    expect(states(back, readings, { earlier, availability: availability("available") })).toEqual(["recorded"]);
    expect(states(back, readings, { earlier })).toEqual(["recorded"]);
    // Only a change made after the recording counts.
    const recordedScripts = new Map([[ANALYSIS, { revision: 2, document }]]);
    expect(states(back, readings, { earlier, recordedScripts, availability: availability("offline") })).toEqual(["recorded"]);
    // A sentence nobody touched is still recorded while its drive is away.
    expect(states(document, readings, { earlier: [saved(1, document)], availability: availability("offline") })).toEqual(["recorded"]);
  });

  it("a join or split since the recording is no change, even to a line nobody recorded", () => {
    const base = docOf(rowOf(1, TWO));
    const readings = [heard(rowAt(base), "a", "e", T1)];
    const offline = { availability: availability("offline") };
    const joined = retype(base, "e. F", "e, f");
    const apart = retype(joined, "e, f", "e. F");
    expect(states(apart, readings, { ...offline, earlier: [saved(1, base), saved(2, joined)] })).toEqual(["recorded", "never_recorded"]);
    expect(states(base, readings, { ...offline, earlier: [saved(1, split(base, "c"))] })).toEqual(["recorded", "never_recorded"]);
    // A word added at either end and taken out again is one.
    for (const [from, to] of [["e. F", "e too. F"], ["a b", "so a b"]] as const) {
      expect(states(base, readings, { ...offline, earlier: [saved(1, retype(base, from, to))] })).toEqual(["changed", "never_recorded"]);
    }
    expect(states(base, readings, { ...offline, earlier: [saved(1, retype(base, "a b", "a x b"))] })).toEqual(["changed", "never_recorded"]);
  });

  it("joining a waiting sentence to a newer recording does not end the wait", () => {
    const base = docOf(rowOf(1, TWO));
    const changed = retype(base, " b ", " x ");
    const back = retype(changed, " x ", " b ");
    const later = id(72_002);
    const newer = { ...heard(rowAt(base), "f", "j", T2, { recordingId: DAY_TWO }), analysisId: later };
    const readings = [heard(rowAt(base), "a", "e", T1), newer];
    const recordedScripts = new Map([[ANALYSIS, { revision: 1, document: base }], [later, { revision: 10, document: back }]]);
    const joined = retype(back, "e. F", "e, f");
    const read = (document: ScriptDocumentV2, earlier: PresenterRecordingStatusInputV2["earlier"] & object, chosen = false) => {
      const row = rowAt(document);
      return status(chosen ? change(document, use(row, "a", "e", T1, 0, 4), use(row, "f", "j", T2, 0, 4)) : document,
        readings, { earlier, recordedScripts, availability: availability("offline") }).sentences.map(({ state, waitingForRecording }) => `${state} ${waitingForRecording}`);
    };
    const earlier = [saved(5, changed), saved(8, back), saved(10, back), saved(11, back)];
    expect(read(back, earlier)).toEqual(["changed true", "recorded false"]);
    for (const chosen of [false, true]) {
      expect(read(joined, earlier, chosen)).toEqual(["changed true"]);
      // The newer recording's own words may have changed before it was made.
      expect(read(joined, [saved(5, retype(base, " h ", " x ")), saved(10, back)], chosen)).toEqual(["recorded false"]);
      // Words lost and typed back where the two meet count for the offline one.
      expect(read(retype(retype(joined, " e, f", " f"), " f", " e, f"), [saved(11, retype(joined, " e, f", " f"))], chosen)).toEqual(["changed true"]);
    }
  });

  it("another usable take that is there restores it", () => {
    const { document, readings } = whole();
    const changed = retype(document, " h ", " x ");
    const other = heard(rowAt(document), "a", "j", T2, { recordingId: DAY_TWO });
    expect(told(retype(changed, " x ", " h "), [...readings, other], { earlier: [saved(1, changed)], availability: availability("offline") }))
      .toEqual(["recorded suspended: T2 0-9"]);
  });
});

// ---- what the next tickets need ---------------------------------------------

describe("the Recording list (#1929)", () => {
  it("before the first shoot: one entry a row, by section, on camera if any part is", () => {
    const section = { type: "section" as const, id: id(50_001), orderKey: "s", title: "Opening", version: 1 };
    const partly = rowAt(withCutaway(docOf(rowOf(1, TWO)), "b", null));
    const covered = rowOf(3, "Birds fly.");
    covered.primaryVisualSequence!.slots = [still(61_001, "Birds")];
    const open = rowOf(4, "Fish swim.");
    open.primaryVisualSequence!.slots = [{ ...still(62_001, ""), payload: { kind: "undefined", payloadId: id(62_002), description: "Nothing" } }];
    const document = docOf(partly, section, covered, open);
    const after = status(document, [], { recordings: [] });
    expect(after.nothingRecorded).toBe(true);
    expect(after.entries).toMatchObject([
      { kind: "never_recorded", sectionId: null, rowId: partly.id, picture: "on_camera", sentences: 2, hasTakes: false,
        startTokenId: partly.tokens[0]!.id, endTokenId: partly.tokens.at(-1)!.id },
      { kind: "never_recorded", sectionId: section.id, rowId: covered.id, picture: "voice_only", sentences: 1 },
      { kind: "never_recorded", sectionId: section.id, rowId: open.id, picture: null },
    ]);
    expect(after.sections).toEqual([{ sectionId: null, title: null, entries: 1 }, { sectionId: section.id, title: "Opening", entries: 2 }]);
    expect(status(document, []).nothingRecorded).toBe(false);
  });

  it("unrecorded sentences either side of a recorded one are two entries, in script order with the rest", () => {
    const document = docOf(rowOf(1, "a b. C d. E f."));
    const row = rowAt(document);
    const after = status(retype(document, "C d", "C x"), [heard(row, "c", "d", T1)]);
    expect(after.entries.map(({ kind, sentences }) => `${kind} ${sentences}`)).toEqual(["never_recorded 1", "changed 1", "never_recorded 1"]);
  });
});

describe("before an edit is applied (#1930)", () => {
  const touched = (document: ScriptDocumentV2, proposed: ScriptDocumentV2, readings: PresenterReadingRecordV1[]) =>
    recordedSentencesTouchedV2({ document, readings, recordings: RECORDINGS }, proposed)
      .map(({ sentence, effect }) => `${sentence.text} ${effect}`);

  it("names the recorded sentences the edit would change or remove", () => {
    const { document, readings } = twoTakes();
    expect(touched(document, retype(document, " b ", " x "), readings)).toEqual(["a b c d e. changed"]);
    expect(touched(document, retype(document, "d e. F g", "x y"), readings)).toEqual(["a b c d e. changed", "F g h i j. changed"]);
    expect(touched(document, retype(document, "a b c d e. ", ""), readings)).toEqual(["a b c d e. removed"]);
    // With the script as it is now to compare with, only the half that lost its word is named.
    const one = whole();
    const two = retype(one.document, "e f", "e. F");
    expect(touched(two, retype(two, "d e.", "d."), one.readings)).toEqual(["a b c d e. changed"]);
  });

  it("says nothing for punctuation, a split, a join, new sentences or lines that need recording anyway", () => {
    const { document, readings } = twoTakes();
    for (const [from, to] of [["e. F", "e, f"], ["e.", "e!"], ["c d", "c. D"], ["j.", "j. New line."]] as const) {
      expect(touched(document, retype(document, from, to), readings)).toEqual([]);
    }
    const changed = retype(document, " b ", " x ");
    expect(touched(changed, retype(changed, " x ", " y "), readings)).toEqual([]);
    // The join changes no word of the recorded line; the word that changed is in another sentence.
    const three = docOf(rowOf(1, "a b c. D e f. K l m."));
    const joined = retype(three, "c. D", "c, d");
    expect(touched(three, retype(joined, " m.", " mm."), [heard(rowAt(three), "a", "c", T1)])).toEqual([]);
    // One of two recorded lines changes as they are joined: both switch to temporary voiceover.
    expect(touched(document, retype(document, "d e. F", "x e, f"), readings)).toEqual(["a b c d e. changed", "F g h i j. changed"]);
    // Joined by a comma to a line nobody recorded: no spoken word changed.
    expect(touched(document, retype(document, "e. F", "e, f"), [readings[0]!])).toEqual([]);
  });
});

describe("prospective edit and removed recording provenance (#1930)", () => {
  it("keeps an unchosen recording without choosing a take or changing either input", () => {
    const document = docOf(rowOf(1, TWO));
    const row = rowAt(document);
    const readings = [heard(row, "a", "e", T1), heard(row, "f", "j", T2)];
    const proposed = retype(document, "a b c d e. ", "");
    const beforeBytes = serializeAuthoringDocumentV2(document), proposedBytes = serializeAuthoringDocumentV2(proposed);
    const { touched, retention } = prospectiveRecordedEditV2({ document, readings, recordings: RECORDINGS }, proposed);
    expect(touched).toMatchObject([{ effect: "removed", sentence: { choice: "none", text: "a b c d e." } }]);
    expect(retention.ok).toBe(true);
    if (!retention.ok) throw new Error(retention.diagnostic.message);
    const entry = retention.retained[0]!.entry;
    expect(entry).toMatchObject({
      text: "a b c d e.", readings: [], place: { afterTokenId: null, beforeTokenId: word(row, "f") },
      recordedEvidence: { tokenIds: row.tokens.slice(0, 5).map(({ id }) => id), readings: [{ readingId: T1, from: 0, to: 4 }] },
    });
    expect(rowAt(retention.document).presenterReadings).toBeUndefined();
    expect(validateScriptDocumentV2(retention.document).valid).toBe(true);
    expect(status(retention.document, readings)).toMatchObject({ entries: [], removed: [{
      id: entry.id, text: entry.text, readings: [{ readingId: T1, from: 0, to: 4 }],
    }] });
    expect(serializeAuthoringDocumentV2(document)).toBe(beforeBytes);
    expect(serializeAuthoringDocumentV2(proposed)).toBe(proposedBytes);
    const copy = retype(retention.document, "F g", "A b c d e. F g");
    expect(states(copy, readings)).toEqual(["never_recorded", "recorded"]);
    expect(status(copy, readings).removed).toHaveLength(1);
    expect(states(document, readings)).toEqual(["recorded", "recorded"]);
  });

  it("augments rather than duplicates a removed chosen reading and keeps its exact choice", () => {
    const { document, readings } = twoTakes();
    const proposed = retype(document, "a b c d e. ", "");
    const chosen = rowAt(proposed).presenterRemoved?.[0];
    if (!chosen) throw new Error("missing removed chosen reading");
    const { retention } = prospectiveRecordedEditV2({ document, readings, recordings: RECORDINGS }, proposed);
    if (!retention.ok) throw new Error(retention.diagnostic.message);
    expect(rowAt(retention.document).presenterRemoved).toHaveLength(1);
    expect(retention.retained[0]!.entry).toMatchObject({ ...chosen, recordedEvidence: {
      readings: [{ readingId: T1, from: 0, to: 4 }],
    } });
    expect(status(retention.document, readings).removed[0]!.readings).toHaveLength(1);
  });

  it("retains all removed sentences in order at the nearest surviving narration and refuses no destination", () => {
    const document = docOf(rowOf(1, TWO), rowOf(2, "k l m."));
    const row = rowAt(document);
    const readings = [heard(row, "a", "e", T1), heard(row, "f", "j", T2)];
    const proposed = edit(document, { kind: "delete_rows", rowIds: [row.id] });
    const { retention } = prospectiveRecordedEditV2({ document, readings, recordings: RECORDINGS }, proposed);
    if (!retention.ok) throw new Error(retention.diagnostic.message);
    expect(retention.retained.map(({ rowId, entry }) => [rowId, entry.text])).toEqual([
      [rowAt(proposed).id, "a b c d e."], [rowAt(proposed).id, "F g h i j."],
    ]);
    const empty = edit(document, { kind: "delete_rows", rowIds: narration(document).map(({ id }) => id) });
    expect(prospectiveRecordedEditV2({ document, readings, recordings: RECORDINGS }, empty).retention)
      .toMatchObject({ ok: false, diagnostic: { code: "RECORDED_SENTENCE_DESTINATION_REQUIRED" } });
    const losesEvidence = applyRowEditV2(retention.document, retention.document.rowEditRevision ?? 0,
      { kind: "delete_rows", rowIds: [rowAt(proposed).id] });
    expect(losesEvidence).toMatchObject({ ok: false, document: retention.document });
  });

  it("only takes the spoken fast path with unchanged word identities and canonical wording", () => {
    const document = docOf(rowOf(1, "a b. C d."));
    const row = rowAt(document);
    expect(sameNarrationSpokenWordsV2(row, rowAt(retype(document, "b. C", "b, c")))).toBe(true);
    expect(sameNarrationSpokenWordsV2(row, rowAt(retype(document, " b", " x")))).toBe(false);
    const reidentified = structuredClone(row);
    reidentified.tokens[0]!.id = fresh();
    expect(sameNarrationSpokenWordsV2(row, reidentified)).toBe(false);
    const numbers = docOf(rowOf(1, "It cost 3.5 dollars."));
    expect(sameNarrationSpokenWordsV2(rowAt(numbers), rowAt(retype(numbers, "3.5", "35")))).toBe(false);
  });
});

describe("a script that was never recorded", () => {
  it("is only read: its saved bytes stay the same", () => {
    const document = docOf(rowOf(1, TWO), rowOf(2, "Hello [waves] there."));
    const before = serializeAuthoringDocumentV2(document);
    const after = status(document, [], { recordings: [] });
    expect(after.sentences.every(({ state, choice, availability }) => state === "never_recorded" && choice === "none" && availability === null)).toBe(true);
    expect(serializeAuthoringDocumentV2(document)).toBe(before);
  });

  it("a row whose stage direction is damaged is named, not guessed at", () => {
    const bad = rowOf(1, "a b c.");
    bad.tokens[1]!.spoken = false;
    const after = status(docOf(bad, rowOf(2, "d e.")), []);
    expect(after.unreadableRowIds).toEqual([bad.id]);
    expect(after.sentences).toHaveLength(1);
  });
});

describe("the catalogue's shared example", () => {
  it("reads as the example says", () => {
    const { script, rewordedScript, analyses } = recordingsExample;
    const records = analyses.flatMap((analysis) => analysis.takes.flatMap((take) => take.readings.map((reading): PresenterReadingRecordV1 =>
      ({ analysisId: analysis.analysisId, recordingId: take.recordingId, takeId: take.takeId, sentence: analysis.sentences[reading.sentenceIndex]!, reading }))));
    const recordings = analyses[0].recordings.map((facts, index) => ({ importOrder: index + 1, latestAnalysisId: analyses[1].analysisId, ...facts }));
    const recordedScripts = new Map([
      [analyses[0].analysisId, { revision: 0, document: script }], [analyses[1].analysisId, { revision: 1, document: rewordedScript }]]);
    const first = records.filter(({ analysisId }) => analysisId === analyses[0].analysisId);
    const read = (document: ScriptDocumentV2, readings: PresenterReadingRecordV1[]) =>
      presenterRecordingStatusV2({ document, readings, recordings, recordedScripts }).sentences.map(({ state }) => state);
    expect(read(script, first)).toEqual(["recorded", "recorded", "recorded", "recorded"]);
    expect(read(rewordedScript, first)).toEqual(["recorded", "changed", "recorded", "recorded"]);
  });
});

it("clears last-export staleness when Recording recognizes a new reading of the changed words (TL#2014)", () => {
  const document = docOf(rowOf(1, "Keep the blue lantern."));
  const recording = status(document, []);
  const last = { document, recording, lines: recording.sentences };
  const edited = retype(document, "blue", "red");
  expect(compareLastPrompterExportV2(last, { document: edited, recording: status(edited, []) }).count).toBe(1);
  const newReading = heard(rowAt(edited), "keep", "lantern", T1);
  const completed = status(edited, [newReading]);
  expect(completed.sentences[0]?.state).toBe("recorded");
  expect(compareLastPrompterExportV2(last, { document: edited, recording: completed })).toEqual({
    count: 0, passageIdsNotInLastExport: [],
  });
});
