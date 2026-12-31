import { describe, expect, it } from "vitest";

import {
  applyRowEditV2, applyVisualSequenceEditV2, replayCoverCoverageV2, type PresenterChoiceChangeV2, type RowEditCommandV2, type VisualSequenceEditCommandV2,
} from "../src/authoring-v2.js";
import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import {
  avoidNewPresenterJumpCuts, presenterChoiceOptions, presenterCutRepairs, presenterEdit, presenterRowsShotOn,
  type PresenterCut, type PresenterEditOptions, type PresenterEditResult, type PresenterRowResult, type PresenterTakes,
} from "../src/presenter-edit.js";
import { recordingsExample } from "./support/presenter-recordings-example.js";
import { madeTakes, readingOf, type MadeRecording, type MadeTake } from "./support/presenter-takes.js";
import { docOf, id, narration, rowOf, still } from "./support/row-direction-examples-v2.js";

/** TL#2084 (PT-7): what the saved take choices play, and what VERA suggests. */

let next = 800_000;
const fresh = () => id(next += 1);
const edit = (document: ScriptDocumentV2, command: RowEditCommandV2): ScriptDocumentV2 => {
  const result = applyRowEditV2(document, document.rowEditRevision ?? 0, command);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return result.document;
};
const visual = (document: ScriptDocumentV2, command: VisualSequenceEditCommandV2, row = 0): ScriptDocumentV2 => {
  const result = applyVisualSequenceEditV2(document, rowAt(document, row).primaryVisualSequence!.version, command);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return result.document;
};
const change = (document: ScriptDocumentV2, ...changes: PresenterChoiceChangeV2[]) =>
  edit(document, { kind: "edit_presenter_choices", changes });
const rowAt = (document: ScriptDocumentV2, index = 0): NarrationBlockV2 => narration(document)[index]!;
const bare = (value: string) => value.replace(/[^\w']/gu, "").toLowerCase();
const word = (row: NarrationBlockV2, name: string) => row.tokens.find((token) => bare(token.value) === name)!.id;
const run = (row: NarrationBlockV2, first: string, last: string) => ({ startTokenId: word(row, first), endTokenId: word(row, last) });
const retype = (document: ScriptDocumentV2, from: string, to: string, index = 0) => {
  const row = rowAt(document, index);
  const startOffset = row.text.indexOf(from);
  expect(startOffset).toBeGreaterThanOrEqual(0);
  return edit(document, { kind: "edit_narration_text", rowId: row.id, startOffset, endOffset: startOffset + from.length, insertedText: to, editId: fresh() });
};
const splitAt = (document: ScriptDocumentV2, name: string, index = 0) =>
  edit(document, { kind: "split_row", rowId: rowAt(document, index).id, newRowId: fresh(), at: { beforeTokenId: word(rowAt(document, index), name) } });
const rejoinRows = (document: ScriptDocumentV2) =>
  edit(document, { kind: "join_rows", rowId: rowAt(document, 1).id, direction: "previous", words: null });

/** Every word played, in order: "T1 a b c", with one entry for each unbroken piece and "temp" for temp narration. */
const plays = (document: ScriptDocumentV2, result: PresenterEditResult): string[] => {
  const words = narration(document).flatMap((row) => row.tokens).filter((token) => token.spoken !== false);
  const said = (from: string, to: string) => words.slice(
    words.findIndex((token) => token.id === from), words.findIndex((token) => token.id === to) + 1).map((token) => bare(token.value)).join(" ");
  return result.plays.map((play) => play.kind === "temp_narration"
    ? `temp ${said(play.startTokenId, play.endTokenId)}`
    : `T${play.takeNumber} ${play.pieces.map((piece) => said(piece.startTokenId, piece.endTokenId)).join(" ")}`);
};
/** Whatever the edit, each word of the script plays once and in order. */
const playsOnce = (document: ScriptDocumentV2, result: PresenterEditResult) =>
  expect(plays(document, result).map((line) => line.replace(/^\S+ /u, "")).join(" "))
    .toBe(narration(document).flatMap((row) => row.tokens).filter((token) => token.spoken !== false).map((token) => bare(token.value)).join(" "));
const check = (document: ScriptDocumentV2, takes: PresenterTakes, options: PresenterEditOptions = {}): PresenterEditResult => {
  const result = presenterEdit(document, takes, options);
  playsOnce(document, result);
  // The place given for a cut is one the saved-choice command accepts, exactly when it says so.
  for (const cut of result.cuts) {
    const flagged = applyRowEditV2(document, document.rowEditRevision ?? 0, { kind: "edit_presenter_choices",
      changes: [{ kind: "set_cut", rowId: cut.rowId, id: fresh(), at: cut.at, flag: { note: "can it be flagged?", clearedTiming: false } }] });
    expect(flagged.ok, JSON.stringify([cut.at, flagged.diagnostics])).toBe(cut.canFlag);
  }
  return result;
};

const toFix = (result: PresenterEditResult) => result.toFix.map((item) => `${item.kind} ${item.sentence}`);

// ---- the plan's worked examples --------------------------------------------

/** Sentence 1 is words a to e and sentence 2 is words f to j, as in section 3. */
const ONE = "a b c d e f g h i j.";
const TWO = "a b c d e. F g h i j.";
const letters = (document: ScriptDocumentV2, first: string, last: string, readingId: string, from: number, to: number): PresenterChoiceChangeV2 =>
  ({ kind: "use_reading", rowId: rowAt(document).id, id: fresh(), words: run(rowAt(document), first, last), readingId, from, to, chosenBy: "editor" });

describe("section 3's worked examples play what their row says", () => {
  const twoTakes = () => {
    const document = docOf(rowOf(1, TWO));
    const takes = madeTakes(document, [{ reads: "RR" }, { reads: "RR" }]);
    const row = rowAt(document);
    return { takes, document: change(document,
      letters(document, "a", "e", readingOf(takes, row, 1, 1).readingId, 0, 4),
      letters(document, "f", "j", readingOf(takes, row, 2, 2).readingId, 0, 4)) };
  };
  /** One recorded sentence, all of it chosen from Take 1, with a second take of the same words. */
  const oneTake = (quietAfter: number[] = [4], untimed: number[] = []) => {
    const document = docOf(rowOf(1, ONE));
    const takes = madeTakes(document, [{ reads: "R", readings: { 1: { quietAfter, untimed } } }, { reads: "R", readings: { 1: { quietAfter: [4] } } }]);
    const first = readingOf(takes, rowAt(document), 1, 1).readingId;
    const second = readingOf(takes, rowAt(document), 2, 1).readingId;
    return { takes, first, second, document: change(document, letters(document, "a", "j", first, 0, 9)) };
  };

  it("join, two takes: T1 then T2, with the same cut before f and its flag", () => {
    const { document, takes } = twoTakes();
    const before = check(document, takes);
    expect(plays(document, before)).toEqual(["T1 a b c d e", "T2 f g h i j"]);
    const flagged = change(document, { kind: "set_cut", rowId: rowAt(document).id, id: fresh(), at: before.cuts[0]!.at, flag: { note: "breath", clearedTiming: false } });
    const joined = retype(flagged, "e. F", "e, f");
    const result = check(joined, takes);
    expect(plays(joined, result)).toEqual(["T1 a b c d e", "T2 f g h i j"]);
    expect(result.cuts).toHaveLength(1);
    expect(result.cuts[0]).toMatchObject({ at: before.cuts[0]!.at, insideSentence: true, flag: { note: "breath" } });
    expect(result.flags).toHaveLength(1);
    // One column fed by two takes: both numbers.
    expect(result.rows[0]!.strip).toEqual([{ kind: "takes", from: 1, to: 1, takes: [1, 2] }]);
  });

  it("join, one take: T1 straight through, no cut", () => {
    const document = docOf(rowOf(1, TWO));
    const takes = madeTakes(document, [{ reads: "RR" }]);
    const chosen = change(document,
      letters(document, "a", "e", readingOf(takes, rowAt(document), 1, 1).readingId, 0, 4),
      letters(document, "f", "j", readingOf(takes, rowAt(document), 1, 2).readingId, 0, 4));
    const joined = retype(chosen, "e. F", "e, f");
    const result = check(joined, takes);
    expect(plays(joined, result)).toEqual(["T1 a b c d e f g h i j"]);
    expect(result.cuts).toEqual([]);
  });

  it("split: T1's reading once, no cut", () => {
    const { document, takes } = oneTake();
    const split = retype(document, "e f", "e. F");
    const result = check(split, takes);
    expect(plays(split, result)).toEqual(["T1 a b c d e f g h i j"]);
    expect(result.cuts).toEqual([]);
    expect(result.rows[0]!.sentences.map((sentence) => sentence.state)).toEqual(["plays", "plays"]);
  });

  describe("then choose Take 2 for the second half", () => {
    const chooseSecond = (made: ReturnType<typeof oneTake>) => {
      const split = retype(made.document, "e f", "e. F");
      return change(split, letters(split, "f", "j", made.second, 5, 9));
    };
    it("T1 up to its quiet gap after e, then T2", () => {
      const made = oneTake();
      const document = chooseSecond(made);
      const result = check(document, made.takes);
      expect(plays(document, result)).toEqual(["T1 a b c d e", "T2 f g h i j"]);
      const [left, right] = result.plays;
      expect(left).toMatchObject({ kind: "take", end: { from: "quiet_gap", uncertain: null } });
      expect(right).toMatchObject({ kind: "take", start: { from: "quiet_gap", uncertain: null } });
      const gap = readingOf(made.takes, rowAt(docOf(rowOf(1, ONE))), 1, 1).quietGaps[0]!;
      const frame = left!.kind === "take" ? left!.end.frame! : 0;
      expect(frame * 40).toBeGreaterThanOrEqual(gap.startMs);
      expect(frame * 40).toBeLessThanOrEqual(gap.endMs);
      expect(toFix(result)).toEqual(["jump_cut 2"]);
    });
    it("with no quiet gap, the cut uses the word times and is marked Timing uncertain", () => {
      const made = oneTake([]);
      const document = chooseSecond(made);
      const result = check(document, made.takes);
      expect(result.plays[0]).toMatchObject({ end: { from: "word_time", uncertain: "no_quiet_gap", cannotCut: false } });
      expect(result.timing).toMatchObject([{ sentence: 1, reasons: ["no_quiet_gap"], settled: null }]);
      expect(result.cannotCut).toEqual([]);
    });
    it("if those words have no measured time, it says the cut can't be made, and why", () => {
      const made = oneTake([], [4]);
      expect(check(made.document, made.takes).cannotCut).toEqual([]);
      const result = check(chooseSecond(made), made.takes);
      expect(result.cannotCut).toMatchObject([{ sentence: 1, readingId: made.first, side: "end", reason: "no_measured_time" }]);
    });
  });

  it("row break after e: T1 once, straight across the rows, and one item again when rejoined", () => {
    const { document, takes } = oneTake([]);
    const broken = splitAt(document, "f");
    const result = check(broken, takes);
    expect(plays(broken, result)).toEqual(["T1 a b c d e f g h i j"]);
    expect(result.cuts).toEqual([]);
    expect(result.rows.map((row) => row.strip)).toEqual([[{ kind: "takes", from: 1, to: 1, takes: [1] }], [{ kind: "takes", from: 1, to: 1, takes: [1] }]]);
    expect(toFix(result)).toEqual([]);
    const again = rejoinRows(broken);
    expect(check(again, takes).plays).toEqual(check(document, takes).plays);
  });

  it("punctuation only: no difference", () => {
    const { document, takes } = oneTake();
    const split = retype(document, "e f", "e. F");
    const changed = retype(split, "e.", "e!");
    expect(check(changed, takes)).toEqual(check(split, takes));
  });

  it.each([[[4], []], [[], ["uncertain_timing 1"]]])("change word h after the split (quiet after %j): temp for the second sentence only", (quiet, warned) => {
    const { document, takes } = oneTake(quiet);
    const split = retype(document, "e f", "e. F");
    const changed = retype(split, " h ", " hat ");
    const result = check(changed, takes);
    expect(plays(changed, result)).toEqual(["T1 a b c d e", "temp f g hat i j"]);
    expect(result.rows[0]!.sentences.map((sentence) => sentence.state)).toEqual(["plays", "changed"]);
    expect(toFix(result)).toEqual([...warned, "missing 2"]);
    // One saved reading runs across this cut, so there is nothing to hang a flag on.
    expect(result.cuts).toMatchObject([{ to: null, jumpCut: null, canFlag: false }]);
    expect(result.timing.map((issue) => issue.cut)).toEqual(warned.map(() => null));
    const back = retype(changed, " hat ", " h ");
    expect(plays(back, check(back, takes))).toEqual(["T1 a b c d e f g h i j"]);
  });

  it("change word b after the two-take join: the whole sentence is temp narration, and typing b back restores both", () => {
    const { document, takes } = twoTakes();
    const joined = retype(document, "e. F", "e, f");
    const changed = retype(joined, " b ", " bat ");
    expect(plays(changed, check(changed, takes))).toEqual(["temp a bat c d e f g h i j"]);
    const back = retype(changed, " bat ", " b ");
    expect(plays(back, check(back, takes))).toEqual(["T1 a b c d e", "T2 f g h i j"]);
  });
});

// ---- r5G's sample rows -----------------------------------------------------

const R5 = "Down at the piling, the sensor housing sits directly on the waterline. At high tide it disappears beneath the surface, but as the channel drains it is exposed again. Salt and algae build up around the opening, which changes how quickly the probe responds. [more quietly] A ferry wake can push water past the housing for only a few seconds. Once the wake passes, the reading settles back into the pattern we expect.";
const R6 = "From here, you can see how close the housing sits to the normal high-water mark. [gestures toward the piling behind her] Watch the dark band on the post behind me. The band is the line left by repeated tides, and the buildup around the sensor opening sits just below it. When we return to the wider view, compare that position with the keeper's written notes. Together, those details explain why the apparent spike is not a sudden change in the harbor.";
const R18 = "The keeper records every reading by hand before it enters the archive. Those notes tell us when the instrument was cleaned, moved, or exposed by the tide. [holds up the field notebook, page toward camera] This entry was written the morning the signal changed. The number alone looks alarming, but the note beside it explains exactly what happened. Once we compare the two, the pattern becomes ordinary again.";
const R19 = "The strange signal did not come from a sudden change in the harbor. It came from a familiar sensor meeting an ordinary tide in an unusual way. The footage, the public record, and the keeper's notes all point to the same explanation. [future Project Audio theme begins softly under narration] The lesson is simple: before treating a number as a discovery, look closely at how it was measured. That is where this story ends.";
const R24 = "By late afternoon the tide has turned, and the channel begins to fill again. The keeper walks back out along the pier with the logbook under one arm. Every hour she copies the gauge reading into the same narrow column. Her handwriting changes over the years, but the column never does. That consistency is what lets us compare a reading from last spring with one from today. When the numbers jumped in March, her notes were the first place we looked. They showed the housing had been cleaned that morning. A clean opening lets water in faster, so the sensor answers the tide more quickly. Nothing in the harbor had changed; only the instrument had. Once we knew that, the spike stopped looking like a warning. It became a record of someone doing careful work. And that is the part of the story the numbers alone could never tell.";
const reads = (...lines: string[]): MadeTake[] => lines.map((line) => ({ reads: line }));
const TAKES6 = reads("RREEE", "RRREE", "ERRRE", "EERRR", "EERRR", "RRRRR", "RRRRR", "EEREE", "ERREE", "EEERR", "ERRRE", "RRRRR");
const TAKES18 = reads("RREEE", "RRREE", "ERRRE", "RRREE", "EERRE", "EERRR", "ERRRR", "EEERR", "EEERR");
const TAKES19 = reads("RREEE", "RRREE", "EEREE", "ERREE", "EEEER", "RRREE", "EEEER", "EEREE");

/** Choose takes for sentences as the design's strip does: one take number each, or null for nothing chosen. */
const choose = (document: ScriptDocumentV2, takes: PresenterTakes, edits: (number | null)[], rowIndex = 0, chosenBy: "editor" | "suggestion" = "editor") => {
  const row = rowAt(document, rowIndex);
  const { sentences } = presenterEdit(document, takes).rows[rowIndex]!;
  return change(document, ...edits.flatMap((take, index): PresenterChoiceChangeV2[] => {
    if (take === null) return [];
    const reading = readingOf(takes, row, take, index + 1);
    const { startTokenId, endTokenId } = sentences[index]!;
    return [{ kind: "use_reading", rowId: row.id, id: fresh(), words: { startTokenId, endTokenId }, readingId: reading.readingId, from: 0, to: reading.words.length - 1, chosenBy }];
  }));
};
const frame = (document: ScriptDocumentV2, framing: "wide" | "tight", from: number, to: number, framingBy?: "vera", rowIndex = 0) => {
  const { sentences } = presenterEdit(document, { recordings: [], analyses: [] }).rows[rowIndex]!;
  return visual(document, {
    kind: "set_on_camera_framing_range", blockId: rowAt(document, rowIndex).id,
    startTokenId: sentences[from - 1]!.startTokenId, endTokenId: sentences[to - 1]!.endTokenId, framing, ...(framingBy && { framingBy }),
  }, rowIndex);
};
/** A picture over some words. A row that is voice only has one over all of them. */
const cover = (document: ScriptDocumentV2, startTokenId: string, endTokenId: string, payloadId = fresh(), rowIndex = 0) =>
  visual(document, { kind: "add_visual_on_selection", blockId: rowAt(document, rowIndex).id, slotId: fresh(), payloadId, startTokenId, endTokenId, visualType: "need_to_find" }, rowIndex);
const voiceOnly = (document: ScriptDocumentV2, rowIndex = 0) => {
  const row = rowAt(document, rowIndex);
  const spoken = row.tokens.filter((token) => token.spoken !== false);
  return cover(document, spoken[0]!.id, spoken.at(-1)!.id, fresh(), rowIndex);
};

/** The strip as the design writes it: "12 · 9 · 12", with ⚠ for a jump cut's notch and for a sentence with no take. */
const strip = (row: PresenterRowResult): string => {
  let out = "";
  for (const cell of row.strip) {
    const cut = row.cuts.find((item) => item.into.sentence === cell.from && !item.insideSentence && !item.betweenRows && item.from && item.to);
    const span = cell.from === cell.to ? `${cell.from}` : `${cell.from}–${cell.to}`;
    out += `${out === "" ? "" : cut ? cut.jumpCut === "warns" ? " ⚠notch " : " | " : " "}${cell.kind === "takes" ? cell.takes.join("+") : cell.kind}(${span})`;
  }
  return out;
};
const cutsOf = (row: PresenterRowResult) => row.cuts.filter((cut) => !cut.betweenRows && cut.from && cut.to)
  .map((cut: PresenterCut) => `${cut.after.sentence}: ${cut.from!.takeNumber} ${cut.from!.framing ?? "VO"} → ${cut.to!.takeNumber} ${cut.to!.framing ?? "VO"}${cut.jumpCut ? ` ${cut.jumpCut}` : ""}`);

describe("r5G's sample rows give the drawn strips and results", () => {
  it("row 5, voice only: 2 · 5, one ordinary notch that can't be a jump cut, all chosen", () => {
    const document = voiceOnly(docOf(rowOf(5, R5)));
    for (const soundOnly of [false, true]) {
      const takes = madeTakes(document, reads("RRRRR", "RRRRR", "RRREE", "EEERR", "EEERR"), [{ soundOnly }]);
      const chosen = choose(document, takes, [2, 2, 2, 5, 5]);
      const result = check(chosen, takes);
      const row = result.rows[0]!;
      expect(strip(row)).toBe("2(1–3) | 5(4–5)");
      expect(cutsOf(row)).toEqual(["3: 2 VO → 5 VO"]);
      expect(row.cuts[0]).toMatchObject({ picture: "hidden", jumpCut: null });
      expect(row).toMatchObject({ mark: "ok", allChosen: true, missing: 0, noTakeChosen: 0, jumpCuts: 0, uncertainTiming: 0 });
      expect(result.toFix).toEqual([]);
    }
  });

  describe("row 6", () => {
    const start = docOf(rowOf(6, R6));
    const takes = madeTakes(start, TAKES6);

    it("frame 1: nothing chosen, five undecided sentences, Take 12 suggested for all of them", () => {
      const result = check(start, takes);
      const row = result.rows[0]!;
      expect(strip(row)).toBe("undecided(1) undecided(2) undecided(3) undecided(4) undecided(5)");
      expect(row).toMatchObject({ mark: null, allChosen: false });
      expect(result.toFix).toEqual([]);
      expect(result.suggestions).toHaveLength(1);
      expect(result.suggestions[0]!.wholeRow).toMatchObject({ takeNumber: 12 });
      expect(result.suggestions[0]!.uses.map((use) => [use.sentence, use.takeNumber])).toEqual([[1, 12], [2, 12], [3, 12], [4, 12], [5, 12]]);
      expect(row.takes.map((take) => `${take.number} ${take.reads.join("")}`)).toEqual([
        "1 12", "2 123", "3 234", "4 345", "5 345", "6 12345", "7 12345", "8 3", "9 23", "10 45", "11 234", "12 12345"]);
    });

    it("frame 2: 12 · 9 · 12, Wide, Tight, Wide, two ordinary notches, all chosen", () => {
      const document = frame(choose(start, takes, [12, 12, 9, 12, 12]), "tight", 3, 3);
      const result = check(document, takes);
      const row = result.rows[0]!;
      expect(strip(row)).toBe("12(1–2) | 9(3) | 12(4–5)");
      expect(cutsOf(row)).toEqual(["2: 12 wide → 9 tight", "3: 9 tight → 12 wide"]);
      expect(row.cuts[0]!.to).toMatchObject({ framingBy: "hand" });
      expect(row).toMatchObject({ mark: "ok", allChosen: true });
      expect(row.takes.filter((take) => take.inUse.length > 0).map((take) => [take.number, take.inUse])).toEqual([[9, [3]], [12, [1, 2, 4, 5]]]);
      expect(result.suggestions).toEqual([]);
    });

    it("frame 8: the suggestions, applied as they stand, play Take 12 straight through and are still VERA's", () => {
      const [suggestion] = check(start, takes).suggestions;
      const document = change(start, ...suggestion!.uses.map((use): PresenterChoiceChangeV2 => ({
        kind: "use_reading", rowId: suggestion!.rowId, id: fresh(), words: { startTokenId: use.startTokenId, endTokenId: use.endTokenId },
        readingId: use.readingId, from: use.from, to: use.to, wordIds: use.wordIds, chosenBy: "suggestion",
      })));
      const result = check(document, takes);
      expect(strip(result.rows[0]!)).toBe("12(1–5)");
      expect(result.plays).toHaveLength(1);
      expect(result.cuts).toEqual([]);
      expect(result.rows[0]).toMatchObject({ mark: "ok", allChosen: true, fromSuggestions: true });
      const mixed = choose(document, takes, [null, null, 9, null, null]);
      expect(check(mixed, takes).rows[0]!.fromSuggestions).toBe(true);
    });

    it("frame 33: a sentence left empty warns once the editor has moved on, not while they are in the row", () => {
      const document = choose(start, takes, [12, 12, null, 12, 12]);
      const row = rowAt(document);
      const moved = check(document, takes);
      expect(strip(moved.rows[0]!)).toBe("12(1–2) no_take_chosen(3) 12(4–5)");
      expect(moved.rows[0]).toMatchObject({ mark: "warning", noTakeChosen: 1, missing: 0 });
      expect(toFix(moved)).toEqual(["no_take_chosen 3"]);
      // "Ten takes read it."
      expect(moved.rows[0]!.sentences[2]!.readBy).toHaveLength(10);
      const working = check(document, takes, { rowInHand: row.id });
      expect(strip(working.rows[0]!)).toBe("12(1–2) undecided(3) 12(4–5)");
      expect(working.toFix).toEqual([]);
      expect(working.rows[0]!.mark).toBeNull();
    });

    it("frame 34: a pickup on a sentence with a take keeps the take and never changes To fix", () => {
      const document = frame(choose(start, takes, [12, 12, 9, 12, 12]), "tight", 3, 3);
      const { startTokenId, endTokenId } = check(document, takes).rows[0]!.sentences[2]!;
      const marked = change(document, { kind: "set_pickup", rowId: rowAt(document).id, id: fresh(), words: { startTokenId, endTokenId }, note: "It's buildup." });
      const result = check(marked, takes);
      expect(result.pickups).toMatchObject([{ rowId: rowAt(document).id, sentences: [3], note: "It's buildup." }]);
      expect(result.toFix).toEqual([]);
      expect(result.rows[0]).toMatchObject({ mark: "ok", pickups: 1 });
      expect(result.plays).toEqual(check(document, takes).plays);
    });

    describe("frame 15: two shoot days", () => {
      const days: MadeRecording[] = [{ shotOn: "2026-11-14" }, { shotOn: "2026-12-08" }];
      const pickups: MadeTake[] = [{ reads: "ERREE", recording: 1 }, { reads: "EERRR", recording: 1 }];
      it("Take 13 for sentence 3 gives 12 · 13 · 12", () => {
        const both = madeTakes(start, [...TAKES6, ...pickups], days);
        const document = frame(choose(start, both, [12, 12, 13, 12, 12]), "tight", 3, 3);
        const result = check(document, both);
        expect(strip(result.rows[0]!)).toBe("12(1–2) | 13(3) | 12(4–5)");
        expect(result.rows[0]!.takes).toHaveLength(14);
      });
      it("a later clean read of the whole row wins, whichever was imported first", () => {
        const later: MadeTake = { reads: "RRRRR", recording: 1 };
        expect(check(start, madeTakes(start, [...TAKES6, later], days)).suggestions[0]!.wholeRow!.takeNumber).toBe(13);
        expect(check(start, madeTakes(start, [...TAKES6, later], [...days].reverse())).suggestions[0]!.wholeRow!.takeNumber).toBe(12);
        // The pickups read only part of the row, so the whole read is kept whole.
        expect(check(start, madeTakes(start, [...TAKES6, ...pickups], days)).suggestions[0]!.wholeRow!.takeNumber).toBe(12);
      });
    });
  });

  describe("row 18", () => {
    const start = frame(frame(docOf(rowOf(18, R18)), "tight", 1, 5, "vera"), "wide", 1, 5, "vera");
    const takes = madeTakes(start, TAKES18);
    const document = choose(start, takes, [4, 4, 4, 7, 7]);
    const [cut] = presenterEdit(document, takes).cuts;

    it("frame 11: 4 ⚠ 7, one jump cut", () => {
      const result = check(document, takes);
      expect(strip(result.rows[0]!)).toBe("4(1–3) ⚠notch 7(4–5)");
      expect(cutsOf(result.rows[0]!)).toEqual(["3: 4 wide → 7 wide warns"]);
      expect(result.rows[0]!.cuts[0]).toMatchObject({ from: { framingBy: "vera" }, to: { framingBy: "vera" } });
      expect(result.rows[0]).toMatchObject({ mark: "warning", allChosen: true, jumpCuts: 1 });
      expect(toFix(result)).toEqual(["jump_cut 4"]);
    });

    it("frame 24: Tight after the cut makes it ordinary", () => {
      const fixed = check(frame(document, "tight", 4, 5), takes);
      expect(strip(fixed.rows[0]!)).toBe("4(1–3) | 7(4–5)");
      expect(fixed.rows[0]).toMatchObject({ mark: "ok", jumpCuts: 0 });
      expect(fixed.toFix).toEqual([]);
    });

    it("keeping it or flagging it for Resolve clears the warning, and removing the flag brings it back", () => {
      const set = (changes: Partial<Extract<PresenterChoiceChangeV2, { kind: "set_cut" }>>, from = document) =>
        change(from, { kind: "set_cut", rowId: rowAt(from).id, id: fresh(), at: cut!.at, ...changes });
      const kept = check(set({ keptJumpCut: true }), takes);
      expect(kept.cuts[0]!.jumpCut).toBe("kept");
      expect([kept.toFix, kept.rows[0]!.mark]).toEqual([[], "ok"]);
      const flagged = set({ flag: { note: "", clearedTiming: false } });
      expect(check(flagged, takes).cuts[0]!.jumpCut).toBe("flagged");
      expect(check(flagged, takes).toFix).toEqual([]);
      expect(toFix(check(set({ flag: null }, flagged), takes))).toEqual(["jump_cut 4"]);
    });

    it("frame 32: a card to fill later clears it, and it comes back when the card is moved off the cut", () => {
      const { sentences } = check(document, takes).rows[0]!;
      const covered = (from: string, to: string) => {
        const payloadId = fresh();
        return change(cover(document, from, to, payloadId), { kind: "set_cut", rowId: rowAt(document).id, id: fresh(), at: cut!.at, coverPayloadId: payloadId });
      };
      const over = check(covered(sentences[2]!.endTokenId, sentences[3]!.startTokenId), takes);
      expect(over.cuts[0]).toMatchObject({ picture: "hidden", jumpCut: null, cover: { overTheCut: true, toFill: true } });
      expect([over.toFix, over.rows[0]!.mark]).toEqual([[], "ok"]);
      const off = check(covered(sentences[4]!.startTokenId, sentences[4]!.endTokenId), takes);
      expect(off.cuts[0]).toMatchObject({ jumpCut: "warns", cover: { overTheCut: false } });
      expect(toFix(off)).toEqual(["jump_cut 4"]);
    });
  });

  it("row 19: 6 · ⚠ · 7, because nobody read sentence 4, and marking a pickup changes nothing", () => {
    const start = frame(docOf(rowOf(19, R19)), "tight", 1, 5);
    const takes = madeTakes(start, TAKES19);
    const document = choose(start, takes, [6, 6, 6, null, 7]);
    const result = check(document, takes);
    const row = result.rows[0]!;
    expect(strip(row)).toBe("6(1–3) missing(4) 7(5)");
    expect(cutsOf(row)).toEqual([]);
    expect(result.plays.map((play) => play.kind)).toEqual(["take", "temp_narration", "take"]);
    expect(row).toMatchObject({ mark: "warning", allChosen: false, missing: 1, jumpCuts: 0 });
    expect(row.sentences[3]).toMatchObject({ state: "none", readBy: [], pictures: [{ shows: "on_camera", framing: "tight", framingBy: "hand" }] });
    expect(toFix(result)).toEqual(["missing 4"]);
    expect(result.suggestions).toEqual([]);
    const { startTokenId, endTokenId } = row.sentences[3]!;
    const marked = check(change(document, { kind: "set_pickup", rowId: row.rowId, id: fresh(), words: { startTokenId, endTokenId }, note: "" }), takes);
    expect(marked.toFix).toEqual(result.toFix);
    expect(marked.rows[0]).toMatchObject({ mark: "warning", missing: 1, pickups: 1 });
  });

  describe("row 24", () => {
    const start = frame(docOf(rowOf(24, R24)), "tight", 9, 10);
    const others = Array.from({ length: 27 }, (_, index) => index + 1).filter((number) => number !== 14 && number !== 22);
    const takes = madeTakes(start, [
      ...others.map((number): MadeTake => ({ number, reads: number === 15 ? "EEEEERRRRREE" : number % 2 ? "RREEEEEEEEEE" : "EEEEEERRREEE" })),
      { number: 14, reads: "EEEEEEEERRRR" },
      // "had", the last word of sentence 9, was heard but could not be placed exactly.
      { number: 22, reads: "EERRRRRRRRRE", readings: { 9: { estimated: [9] } } },
      { number: 30, reads: "RRRRRRRRRRRR" },
    ]);
    const document = choose(start, takes, [30, 30, 30, 30, 30, 30, 30, 30, 22, 22, 14, 14]);

    it("frame 10: 30 · 22 · 14, all chosen, and one uncertain timing at sentence 9", () => {
      const result = check(document, takes);
      const row = result.rows[0]!;
      expect(strip(row)).toBe("30(1–8) | 22(9–10) | 14(11–12)");
      expect(cutsOf(row)).toEqual(["8: 30 wide → 22 tight", "10: 22 tight → 14 wide"]);
      expect(row).toMatchObject({ mark: "ok", allChosen: true, uncertainTiming: 1 });
      expect(toFix(result)).toEqual(["uncertain_timing 9"]);
      expect(result.timing).toMatchObject([{ sentence: 9, takeNumber: 22, reasons: ["edge_word_not_placed"], settled: null }]);
    });

    it("frame 27: flagging it puts the flag on the cut where the reading starts and clears the warning; removing it brings it back", () => {
      const before = check(document, takes);
      const [first, second] = before.rows[0]!.cuts;
      expect(before.timing[0]!.cut).toEqual(first!.at);
      const flag = (from: ScriptDocumentV2, at: PresenterCut["at"], value: { note: string; clearedTiming: boolean } | null) =>
        change(from, { kind: "set_cut", rowId: rowAt(document).id, id: fresh(), at, flag: value });
      const flagged = flag(flag(document, first!.at, { note: "", clearedTiming: true }), second!.at, { note: "", clearedTiming: false });
      const result = check(flagged, takes);
      expect(result.flags.map((item) => item.after.sentence)).toEqual([8, 10]);
      expect(result.toFix).toEqual([]);
      expect(result.timing[0]!.settled).toBe("flagged");
      expect(toFix(check(flag(flagged, first!.at, null), takes))).toEqual(["uncertain_timing 9"]);
    });

    it("Sounds fine clears it too", () => {
      const saved = rowAt(document).presenterReadings!;
      const reading = readingOf(takes, rowAt(document), 22, 9).readingId;
      const accepted = change(document, { kind: "accept_timing", rowId: rowAt(document).id, id: saved.find((item) => item.readingId === reading)!.id, accepted: true });
      const result = check(accepted, takes);
      expect(result.toFix).toEqual([]);
      expect(result.timing[0]!.settled).toBe("accepted");
    });
  });
});

// ---- cuts ------------------------------------------------------------------

describe("cuts", () => {
  const S3 = "One two three. Four five six. Seven eight nine.";

  it("reports a jump inside one take as a cut, and as a jump cut on camera", () => {
    const start = docOf(rowOf(1, S3));
    // Something else was said between two sentences.
    const stray = madeTakes(start, [{ reads: "RRR", strayBefore: { 2: 2 } }]);
    const jumped = check(choose(start, stray, [1, 1, 1]), stray);
    expect(jumped.plays).toHaveLength(2);
    expect(jumped.cuts).toMatchObject([{ withinTake: true, jumpCut: "warns", into: { sentence: 2 } }]);
    expect(strip(jumped.rows[0]!)).toBe("1(1) ⚠notch 1(2–3)");
    // A sentence of the take was deleted from the script.
    const clean = madeTakes(start, [{ reads: "RRR" }]);
    const deleted = retype(choose(start, clean, [1, 1, 1]), " Four five six.", "");
    const result = check(deleted, clean);
    expect(plays(deleted, result)).toEqual(["T1 one two three", "T1 seven eight nine"]);
    expect(result.cuts).toMatchObject([{ withinTake: true, jumpCut: "warns", from: { framing: "wide" }, to: { framing: "wide" } }]);
  });

  const rowsOf = (count: number) => docOf(...Array.from({ length: count }, (_, index) => rowOf(index + 1, index % 2 ? "Four five six." : "One two three.")));

  it("reports the edit between two rows as a cut", () => {
    const start = rowsOf(2);
    const takes = madeTakes(start, [{ row: 0, reads: "R" }, { row: 1, reads: "R" }]);
    const document = choose(choose(start, takes, [1]), takes, [1], 1);
    const result = check(document, takes);
    expect(result.cuts).toMatchObject([{ betweenRows: true, withinTake: false, jumpCut: "warns", after: { rowId: rowAt(document).id, sentence: 1 }, into: { rowId: rowAt(document, 1).id, sentence: 1 } }]);
    expect(result.rows.map((row) => row.cuts.length)).toEqual([0, 1]);
    // It can be flagged with the place it gives.
    const flagged = change(document, { kind: "set_cut", rowId: rowAt(document, 1).id, id: fresh(), at: result.cuts[0]!.at, flag: { note: "", clearedTiming: false } });
    expect(check(flagged, takes).flags).toHaveLength(1);
  });

  /** Two rows read without stopping, each row's take in use. */
  const straightThrough = (pauseMs = 0, noCut = true) => {
    const start = rowsOf(2);
    const readings = (reason: "runs_on_after" | "runs_on_before") => noCut ? { readings: { 1: { noCut: reason } } } : {};
    const takes = madeTakes(start, [{ row: 0, reads: "R", ...readings("runs_on_after") },
      { row: 1, reads: "R", carriesOn: true, pauseMs, ...readings("runs_on_before") }]);
    return { takes, document: choose(choose(start, takes, [1]), takes, [1], 1) };
  };
  const withFootageBetween = (document: ScriptDocumentV2) => {
    const between = structuredClone(document);
    between.activeDraft.blocks.splice(1, 0, { type: "visual_only", id: id(77), orderKey: "m" } as never);
    return between;
  };

  it("the edit between two rows is a cut that can be flagged even where the recording runs on, but nothing jumps", () => {
    const { document, takes } = straightThrough();
    const result = check(document, takes);
    expect(result.cuts).toMatchObject([{ betweenRows: true, playsOn: true, withinTake: false, canFlag: true, jumpCut: null }]);
    expect([result.plays.length, result.timing, result.toFix]).toEqual([1, [], []]);
    const flagged = change(document, { kind: "set_cut", rowId: rowAt(document, 1).id, id: fresh(), at: result.cuts[0]!.at, flag: { note: "breath", clearedTiming: false } });
    expect(check(flagged, takes).flags).toMatchObject([{ playsOn: true, flag: { note: "breath" } }]);
    // The framing can change there too.
    const tight = check(frame(document, "tight", 1, 1, undefined, 1), takes);
    expect(tight.cuts).toMatchObject([{ playsOn: true, jumpCut: null, from: { framing: "wide" }, to: { framing: "tight" } }]);
    expect(tight.plays).toHaveLength(1);
  });

  it("cuts out a long silence between two takes, though nothing was said in it", () => {
    for (const [pauseMs, playsOn] of [[1000, true], [4000, false]] as const) {
      const { document, takes } = straightThrough(pauseMs, false);
      const result = check(document, takes);
      expect(result.cuts).toMatchObject([{ playsOn, jumpCut: playsOn ? null : "warns" }]);
      expect(result.plays).toHaveLength(playsOn ? 1 : 2);
    }
  });

  it("a row of footage between two rows breaks the take, even one read straight through", () => {
    const clean = straightThrough(1000, false);
    const document = withFootageBetween(clean.document);
    const result = presenterEdit(document, clean.takes);
    expect(result.plays.map((play) => play.kind === "take" && play.pieces.map((piece) => piece.rowId)))
      .toEqual([[rowAt(document).id], [rowAt(document, 1).id]]);
    expect(result.cuts).toMatchObject([{ betweenRows: true, playsOn: false, picture: "hidden", jumpCut: null }]);
    // Now it really is cut there, so an unclean place says so.
    const tightly = straightThrough();
    expect(presenterEdit(tightly.document, tightly.takes).timing).toEqual([]);
    expect(presenterEdit(withFootageBetween(tightly.document), tightly.takes).timing.length).toBeGreaterThan(0);
    // One reading split by a row break, too.
    const start = docOf(rowOf(1, "One two three four five six."));
    const takes = madeTakes(start, [{ reads: "R" }]);
    const broken = splitAt(choose(start, takes, [1]), "four");
    expect([presenterEdit(broken, takes).plays.length, presenterEdit(broken, takes).cuts]).toEqual([1, []]);
    expect(presenterEdit(withFootageBetween(broken), takes)).toMatchObject({ plays: [{}, {}], cuts: [{ withinTake: true, playsOn: false, picture: "hidden" }] });
  });

  it("a row VERA can't read breaks the take too, and a heading does not", () => {
    const { document, takes } = straightThrough(1000, false);
    const withBetween = (block: object) => {
      const between = structuredClone(document);
      between.activeDraft.blocks.splice(1, 0, block as never);
      return presenterEdit(between, takes);
    };
    const damaged = rowOf(9, "Seven eight nine.");
    damaged.tokens[1]!.spoken = false;
    const result = withBetween(damaged);
    expect(result.rowsNotRead).toEqual([damaged.id]);
    expect(result.plays).toHaveLength(2);
    expect(result.cuts).toMatchObject([{ playsOn: false, picture: "unknown", jumpCut: null }]);
    const heading = withBetween({ type: "section", id: id(78), orderKey: "m", title: "Next", version: 1 });
    expect(heading).toMatchObject({ plays: [{}], cuts: [{ playsOn: true }] });
  });

  it("footage in a row of its own between them hides the join", () => {
    const start = rowsOf(2);
    const takes = madeTakes(start, [{ row: 0, reads: "R" }, { row: 1, reads: "R" }]);
    const document = choose(choose(start, takes, [1]), takes, [1], 1);
    expect(presenterEdit(withFootageBetween(document), takes).cuts).toMatchObject([{ picture: "hidden", jumpCut: null }]);
  });

  it("a sound-only reading has no picture to jump", () => {
    const start = docOf(rowOf(1, S3));
    const takes = madeTakes(start, [{ reads: "RRR" }, { reads: "RRR", recording: 1 }], [{}, { soundOnly: true }]);
    expect(check(choose(start, takes, [1, 2, 2]), takes).cuts).toMatchObject([{ jumpCut: null, to: { hasPicture: false } }]);
  });

  it("a deletion that is only proposed shows its jump cut, with the framing each side and who set it", () => {
    const start = frame(docOf(rowOf(1, S3)), "tight", 3, 3);
    const takes = madeTakes(start, [{ reads: "RRR" }]);
    const document = choose(start, takes, [1, 1, 1]);
    const proposed = retype(document, " Four five six.", "");
    expect(check(document, takes).cuts).toEqual([]);
    expect(check(proposed, takes).cuts).toMatchObject([{ jumpCut: null, from: { framing: "wide", framingBy: "vera" }, to: { framing: "tight", framingBy: "hand" } }]);
  });
});

// ---- suggestions -----------------------------------------------------------

describe("suggestions", () => {
  const S3 = "One two three. Four five six. Seven eight nine.";
  const start = docOf(rowOf(1, S3));
  const suggested = (document: ScriptDocumentV2, takes: PresenterTakes) =>
    check(document, takes).suggestions.flatMap((row) => row.uses).map((use) => `${use.sentence}:${use.takeNumber}`).join(" ");

  it("without a whole read, stays with the take in hand on camera and takes the latest where the join is hidden", () => {
    const takes = madeTakes(start, reads("RRE", "ERE", "EER"));
    expect(suggested(start, takes)).toBe("1:1 2:1 3:3");
    expect(suggested(voiceOnly(start), takes)).toBe("1:1 2:2 3:3");
    // Only this join is hidden: the picture covers sentence 2.
    const { sentences } = check(start, takes).rows[0]!;
    expect(suggested(cover(start, sentences[1]!.startTokenId, sentences[1]!.endTokenId), takes)).toBe("1:1 2:2 3:3");
  });

  it("fills only undecided sentences, and carries on from what the editor chose", () => {
    const takes = madeTakes(start, reads("RRE", "RRE", "EER"));
    expect(suggested(start, takes)).toBe("1:2 2:2 3:3");
    expect(suggested(choose(start, takes, [1, null, null]), takes)).toBe("2:1 3:3");
    expect(suggested(choose(start, takes, [1, 1, 3]), takes)).toBe("");
  });

  it("passes over a read that can't be cut cleanly for one that can", () => {
    const unclean: MadeTake = { reads: "RRR", readings: { 1: { noCut: "no_quiet_gap" } } };
    expect(suggested(start, madeTakes(start, [{ reads: "RRR" }, unclean]))).toBe("1:1 2:1 3:1");
    expect(suggested(start, madeTakes(start, [unclean]))).toBe("1:1 2:1 3:1");
    // Sentences that run into each other inside one read are still a clean read of the row.
    const runsOn: MadeTake = { reads: "RRR", readings: { 1: { noCut: "runs_on_after" }, 2: { noCut: "runs_on_both" }, 3: { noCut: "runs_on_before" } } };
    expect(suggested(start, madeTakes(start, [{ reads: "RRR" }, runsOn]))).toBe("1:2 2:2 3:2");
    expect(suggested(start, madeTakes(start, [{ reads: "REE" }, { reads: "REE", readings: { 1: { noCut: "runs_on_after" } } }]))).toBe("1:1");
  });

  it("never suggests a reading whose cut has no measured time; nobody can use it, so the sentence still needs a take", () => {
    const takes = madeTakes(start, [{ reads: "REE", readings: { 1: { noCut: "word_not_placed", untimed: [0] } } }]);
    const result = check(start, takes);
    expect(result.suggestions).toEqual([]);
    expect(toFix(result)).toEqual(["missing 1", "missing 2", "missing 3"]);
    expect(result.rows[0]!.sentences[0]!.readBy).toMatchObject([{ takeNumber: 1, cannotUse: "no_measured_time" }]);
  });

  it("an abandoned read doesn't count, a changed word does, and a sentence rewritten to what was said is read word for word", () => {
    const long = docOf(rowOf(1, "One two three four five six seven eight."));
    const half = madeTakes(long, [{ reads: "R", readings: { 1: { said: { 4: "", 5: "", 6: "", 7: "" } } } }]);
    expect(toFix(check(long, half))).toEqual(["missing 1"]);
    const adlib = madeTakes(long, [{ reads: "R", readings: { 1: { said: { 3: "fore" } } } }]);
    expect(suggested(long, adlib)).toBe("1:1");
    expect(suggested(retype(long, "four", "fore"), adlib)).toBe("1:1");
    expect(toFix(check(retype(long, "four", "forty"), adlib))).toEqual(["missing 1"]);
  });

  it("latest is shoot date and time, then place in the recording; without them, import order", () => {
    const order = (...recordings: MadeRecording[]) => {
      const takes = madeTakes(start, recordings.map((_, index): MadeTake => ({ reads: "RRR", recording: index })), recordings);
      return check(start, takes).suggestions[0]!.wholeRow!.takeNumber;
    };
    expect(order({ shotOn: "2026-12-08" }, { shotOn: "2026-11-14" })).toBe(1);
    expect(order({ shotAt: "15:00:00" }, { shotAt: "09:30:00" })).toBe(1);
    expect(order({ shotAt: "15:00:00" }, { shotAt: null })).toBe(2);
    expect(order({ shotOn: "2026-12-08" }, { shotOn: null })).toBe(2);
    expect(order({ shotOn: null }, { shotOn: "2026-11-14" })).toBe(2);
    // Undated between two dated ones: the answer never depends on the order they are compared in.
    expect(order({ shotOn: "2026-12-08" }, { shotOn: null }, { shotOn: "2026-11-14" })).toBe(1);
    // It doesn't split a day in two either: the times of that day are still compared.
    const day = "2026-12-08";
    expect(order({ shotOn: day, shotAt: "15:00:00" }, { shotOn: null }, { shotOn: day, shotAt: "09:00:00" })).toBe(1);
    expect(order({ shotOn: day, shotAt: "09:00:00" }, { shotOn: null }, { shotOn: day, shotAt: "15:00:00" })).toBe(3);
  });

  it("a recording waiting for Check sync offers nothing yet, but a choice from it still plays", () => {
    const takes = madeTakes(start, [{ reads: "RRR" }, { reads: "RRR", recording: 1 }], [{}, { unsureSync: true }]);
    expect(suggested(start, takes)).toBe("1:1 2:1 3:1");
    expect(strip(check(choose(start, takes, [2, 2, 2]), takes).rows[0]!)).toBe("2(1–3)");
  });

  it("on camera, a sound-only read is suggested only when no picture reads the sentence", () => {
    const takes = madeTakes(start, [{ reads: "RRE" }, { reads: "RRR", recording: 1 }], [{}, { soundOnly: true }]);
    expect(suggested(start, takes)).toBe("1:1 2:1 3:2");
    expect(suggested(voiceOnly(start), takes)).toBe("1:2 2:2 3:2");
  });

  it("a choice whose words changed is not overwritten", () => {
    const takes = madeTakes(start, reads("RRR", "RRR"));
    const changed = retype(choose(start, takes, [1, 1, 1]), "Four", "Forty");
    const result = check(changed, takes);
    expect(result.suggestions).toEqual([]);
    expect(result.rows[0]!.sentences[1]).toMatchObject({ state: "changed", choices: [{ readingId: readingOf(takes, rowAt(start), 1, 2).readingId }] });
  });
});

// ---- found in review -------------------------------------------------------

describe("found in review", () => {
  const S2 = "One two three. Four five six.";
  const S3 = "One two three. Four five six. Seven eight nine.";
  const suggested = (result: PresenterEditResult) => result.suggestions.flatMap((row) => row.uses).map((use) => `${use.sentence}:${use.takeNumber}`).join(" ");
  /** Choose exactly what VERA suggests. */
  const accept = (document: ScriptDocumentV2, takes: PresenterTakes) => change(document, ...check(document, takes).suggestions.flatMap(({ rowId, uses }) =>
    uses.map((use): PresenterChoiceChangeV2 => ({ kind: "use_reading", rowId, id: fresh(), words: { startTokenId: use.startTokenId, endTokenId: use.endTokenId },
      readingId: use.readingId, from: use.from, to: use.to, wordIds: use.wordIds, chosenBy: "suggestion" }))));

  describe("one reading chosen for two copies of a line", () => {
    const start = docOf(rowOf(1, "One two three. One two three."));
    const takes = madeTakes(start, [{ reads: "RE", readings: { 1: { noCut: "no_quiet_gap" } } }]);
    const { readingId } = readingOf(takes, rowAt(start), 1, 1);
    const { sentences } = presenterEdit(start, takes).rows[0]!;
    const document = change(start, ...sentences.map(({ startTokenId, endTokenId }): PresenterChoiceChangeV2 =>
      ({ kind: "use_reading", rowId: rowAt(start).id, id: fresh(), words: { startTokenId, endTokenId }, readingId, from: 0, to: 2, chosenBy: "editor" })));

    it("each keeps its own choice, so settling one leaves the other", () => {
      const [first, second] = rowAt(document).presenterReadings!;
      const before = check(document, takes);
      expect(before.timing.map((issue) => issue.choiceIds)).toEqual([[first.id], [second!.id]]);
      const settled = change(document, { kind: "accept_timing", rowId: rowAt(document).id, id: second!.id, accepted: true });
      expect(check(settled, takes).timing.map((issue) => issue.settled)).toEqual([null, "accepted"]);
    });
    it("plays twice, with a cut, when the sentences are joined", () => {
      const joined = retype(document, "three. One", "three, one");
      const result = check(joined, takes);
      expect(plays(joined, result)).toEqual(["T1 one two three", "T1 one two three"]);
      expect(result.cuts).toMatchObject([{ withinTake: true, insideSentence: true }]);
    });
  });

  it("a sentence made of words the take left out does not play", () => {
    const start = docOf(rowOf(1, "It was a long quiet night there, right."));
    const takes = madeTakes(start, [{ reads: "R", readings: { 1: { said: { 7: "" } } } }]);
    const split = retype(accept(start, takes), "there, right", "there. Right");
    const result = check(split, takes);
    expect(plays(split, result)).toEqual(["T1 it was a long quiet night there", "temp right"]);
    expect(toFix(result)).toContain("missing 2");
    expect(result.rows[0]).toMatchObject({ mark: "warning", allChosen: false });
  });

  it("joining two rows read in one unbroken stretch changes nothing", () => {
    const start = docOf(rowOf(1, "One two three."), rowOf(2, "Four five six."));
    const takes = madeTakes(start, [{ row: 0, reads: "R", readings: { 1: { noCut: "runs_on_after" } } },
      { row: 1, reads: "R", number: 7, carriesOn: true, readings: { 1: { noCut: "runs_on_before" } } }]);
    const result = check(rejoinRows(choose(choose(start, takes, [1]), takes, [7], 1)), takes);
    expect([result.plays.length, result.cuts, result.toFix]).toEqual([1, [], []]);
    expect(result.rows[0]!.strip).toEqual([{ kind: "takes", from: 1, to: 1, takes: [1] }, { kind: "takes", from: 2, to: 2, takes: [7] }]);
  });

  it("never suggests a take that would need a cut nobody can make", () => {
    const three = docOf(rowOf(1, S3));
    const unplaced = { noCut: "word_not_placed" as const, untimed: [0] };
    const between = madeTakes(three, [{ reads: "RRR" }, { reads: "RRR", readings: { 1: { noCut: "runs_on_after" }, 2: unplaced, 3: { noCut: "runs_on_before" } } }]);
    expect(suggested(check(choose(three, between, [1, null, 1]), between))).toBe("2:1");

    const two = docOf(rowOf(1, S2));
    const stray = madeTakes(two, [{ reads: "RR", strayBefore: { 2: 3 }, readings: { 2: unplaced } }]);
    expect(suggested(check(two, stray))).toBe("1:1");
    expect(suggested(check(choose(two, stray, [1, null]), stray))).toBe("");
    for (const [document, takes] of [[three, between], [two, stray]] as const) expect(check(accept(document, takes), takes).cannotCut).toEqual([]);
  });

  it("a take that can't be cut at one sentence does not cost the others their suggestion", () => {
    const start = docOf(rowOf(1, S3));
    const takes = madeTakes(start, [{ reads: "REE" }, { reads: "ERE" }, { reads: "RRE", readings: { 1: { noCut: "word_not_placed", untimed: [0] } } }]);
    expect(suggested(check(start, takes))).toBe("1:1 2:3");
    expect(check(accept(start, takes), takes).cannotCut).toEqual([]);
  });

  it("a word typed back at a join stays on its own side of the cut", () => {
    const start = docOf(rowOf(1, S2));
    const takes = madeTakes(start, [{ reads: "RR" }, { reads: "RR" }]);
    const joined = retype(choose(start, takes, [1, 2]), "three. Four", "three, four");
    const row = rowAt(joined);
    const covered = cover(joined, word(row, "one"), word(row, "three"));
    expect(check(covered, takes).toFix).toEqual([]);
    const back = retype(retype(covered, " four", ""), "three,", "three, four");
    const result = check(back, takes);
    expect(plays(back, result)).toEqual(["T1 one two three", "T2 four five six"]);
    expect(result.cuts).toMatchObject([{ at: { tokenId: word(rowAt(back), "four") } }]);
  });

  describe("words said as a different number of words", () => {
    // "kinda" was heard, but the catalogue can't say which of "kind" and "of" it is, so neither has a time.
    const start = docOf(rowOf(1, "In fact the band was kind of ready to play."));
    const read = { quietAfter: [4], reworded: { from: 5, to: 6, said: ["kinda"] } };
    const takes = madeTakes(start, [{ reads: "R", readings: { 1: read } }, { reads: "R", readings: { 1: { quietAfter: [6] } } }]);
    const chosen = choose(start, takes, [1]);

    it("are never cut away at a quiet gap that may be before them", () => {
      const split = retype(chosen, "of ready", "of. Ready");
      const second = readingOf(takes, rowAt(start), 2, 1).readingId;
      const document = change(split, letters(split, "ready", "play", second, 7, 9));
      const result = check(document, takes);
      expect(plays(document, result)).toEqual(["T1 in fact the band was kind of", "T2 ready to play"]);
      expect(result.plays[0]).toMatchObject({ end: { from: "word_time", frame: null, uncertain: "no_measured_time", cannotCut: true } });
      expect(result.cannotCut).toMatchObject([{ sentence: 1, side: "end", reason: "no_measured_time" }]);
      expect(toFix(result)).toContain("uncertain_timing 1");
      // Nor may the other side start in that gap, which would let the word in.
      const first = readingOf(takes, rowAt(start), 1, 1).readingId;
      const other = change(split, letters(split, "in", "of", second, 0, 6), letters(split, "ready", "play", first, 7, 9));
      expect(check(other, takes).plays[1]).toMatchObject({ start: { from: "word_time", uncertain: "no_quiet_gap", cannotCut: false } });
    });

    it("still play as a sentence of their own, and leave a cut when that sentence is deleted", () => {
      const split = retype(chosen, "was kind of ready", "was. Kind of. Ready");
      expect(plays(split, check(split, takes))).toEqual(["T1 in fact the band was kind of ready to play"]);
      const deleted = retype(split, " Kind of.", "");
      const result = check(deleted, takes);
      expect(plays(deleted, result)).toEqual(["T1 in fact the band was", "T1 ready to play"]);
      expect(result.cuts).toMatchObject([{ withinTake: true, jumpCut: "warns" }]);
    });

    it("at the end of a row raise no doubt about a recording that runs on, or a clean cut", () => {
      const two = docOf(rowOf(1, "The band was kind of."), rowOf(2, "Four five six."));
      const ending = { reworded: { from: 3, to: 4, said: ["kinda"] } };
      const on = madeTakes(two, [{ row: 0, reads: "R", readings: { 1: { ...ending, noCut: "runs_on_after" } } },
        { row: 1, reads: "R", carriesOn: true, readings: { 1: { noCut: "runs_on_before" } } }]);
      expect(check(choose(choose(two, on, [1]), on, [1], 1), on).cuts).toMatchObject([{ playsOn: true, jumpCut: null }]);
      const clean = madeTakes(two, [{ row: 0, reads: "R", readings: { 1: ending } }]);
      expect(check(choose(two, clean, [1]), clean).timing).toEqual([]);
    });
  });

  it("a clean cut beside a word placed only roughly is still uncertain timing", () => {
    const start = docOf(rowOf(1, S2));
    const takes = madeTakes(start, [{ reads: "RR", readings: { 1: { estimated: [2] } } }, { reads: "RR", readings: { 2: { estimated: [0] } } }]);
    const result = check(choose(start, takes, [1, 2]), takes);
    expect(result.plays).toMatchObject([{ end: { from: "clean_cut", uncertain: null } }, { start: { from: "clean_cut", uncertain: null } }]);
    expect(result.timing).toMatchObject([
      { sentence: 1, takeNumber: 1, reasons: ["edge_word_not_placed"] }, { sentence: 2, takeNumber: 2, reasons: ["edge_word_not_placed"] }]);
    expect(toFix(result)).toEqual(["uncertain_timing 1", "jump_cut 2", "uncertain_timing 2"]);
  });

  it("keeps each jump cut's warning ID when its sentence number changes", () => {
    const start = docOf(rowOf(1, S3));
    const takes = madeTakes(start, reads("RRR", "RRR"));
    const chosen = choose(start, takes, [1, 2, 1]);
    const jumpCuts = (document: ScriptDocumentV2) => check(document, takes).toFix.filter(item => item.kind === "jump_cut");
    const before = jumpCuts(chosen);
    const joined = retype(retype(chosen, ". Four", ", Four"), ". Seven", ", Seven");
    expect(before.map(item => item.sentence)).toEqual([2, 3]);
    expect(new Set(before.map(item => item.id)).size).toBe(2);
    expect(jumpCuts(joined)).toEqual(before.map(item => ({ ...item, sentence: 1 })));
  });

  describe("round what the editor chose, a whole read doesn't leave the take in hand on camera", () => {
    const start = docOf(rowOf(1, S3));
    const from = (document: ScriptDocumentV2, takes: PresenterTakes, ...edits: (number | null)[]) => {
      const result = check(edits.length > 0 ? choose(document, takes, edits) : document, takes);
      return [suggested(result), result.suggestions[0]!.wholeRow?.takeNumber ?? null];
    };

    it("stays with it on either side, and takes the latest where the join is hidden", () => {
      const takes = madeTakes(start, reads("RRR", "RRR"));
      expect(from(start, takes)).toEqual(["1:2 2:2 3:2", 2]);
      expect(from(start, takes, 1, null, null)).toEqual(["2:1 3:1", 1]);
      expect(from(start, takes, null, null, 1)).toEqual(["1:1 2:1", 1]);
      expect(from(voiceOnly(start), takes, 1, null, null)).toEqual(["2:2 3:2", 2]);
      expect(check(accept(choose(start, takes, [1, null, null]), takes), takes).toFix).toEqual([]);
    });

    it("works out each gap by itself", () => {
      const six = docOf(rowOf(1, `${S3} Ten eleven twelve. Thirteen fourteen fifteen. Sixteen seventeen eighteen.`));
      const takes = madeTakes(six, reads("RRRRRR", "RRRRRR", "RRRRRR"));
      expect(from(six, takes, 1, null, 1, 2, null, 2)).toEqual(["2:1 5:2", null]);
    });

    it("also when that take doesn't read the whole row, but not when it can't fill the gap", () => {
      const takes = madeTakes(start, [...reads("RRR", "EER"), { reads: "RRE" }]);
      expect(from(start, takes, null, 3, null)).toEqual(["1:3 3:1", null]);
      expect(from(start, takes, 3, null, null)).toEqual(["2:1 3:1", 1]);
    });
  });

  it("a take stays in one piece when a later analysis keeps only some of its readings", () => {
    const start = docOf(rowOf(1, S2));
    const takes = madeTakes(start, [{ reads: "RR" }]);
    const document = choose(start, takes, [1, 1]);
    const old = takes.analyses[0]!;
    const take = old.takes[0]!;
    const newer = { ...old, analysisId: id(400_001), sequence: 2, takes: [{ ...take, readings: [take.readings[0]!] }] };
    const recordings = takes.recordings.map((recording) => ({ ...recording, latestAnalysisId: newer.analysisId }));
    const records = take.readings.map((reading) => ({ analysisId: old.analysisId, recordingId: take.recordingId, takeId: take.takeId,
      sentence: old.sentences[reading.sentenceIndex]!, reading }));
    for (const found of [{ recordings, analyses: [old, newer] }, { recordings, analyses: [newer], records }]) {
      const result = check(document, found);
      expect([result.plays.length, result.cuts]).toEqual([1, []]);
    }
  });
});

// ---- a given set of rows ---------------------------------------------------

describe("a given set of rows", () => {
  const start = docOf(rowOf(1, "One two three."), rowOf(2, "Four five six."), rowOf(3, "Seven eight nine."));
  const takes = madeTakes(start, [{ row: 0, reads: "R" }, { row: 1, reads: "R", recording: 1 }, { row: 1, reads: "R", recording: 0 }],
    [{ shotOn: "2026-11-14" }, { shotOn: "2026-12-08" }]);

  it("a shoot day picks rows, and a matching row's takes from every day still compete", () => {
    const rowIds = presenterRowsShotOn(start, takes, "2026-12-08");
    expect(rowIds).toEqual([rowAt(start, 1).id]);
    const result = presenterEdit(start, takes, { rowIds });
    expect(result.rows.map((row) => row.rowId)).toEqual(rowIds);
    expect(result.rows[0]!.takes).toHaveLength(2);
    expect(result.suggestions).toHaveLength(1);
    expect(result.toFix).toEqual([]);
    expect(presenterRowsShotOn(start, takes, "2026-11-14")).toEqual([rowAt(start).id, rowAt(start, 1).id]);
  });

  it("gives the same answer for a row as the whole script does, including the cut into it", () => {
    const document = choose(choose(start, takes, [1]), takes, [1], 1);
    const whole = check(document, takes);
    for (const row of whole.rows) {
      const one = presenterEdit(document, takes, { rowIds: [row.rowId] });
      expect(one.rows).toEqual([row]);
      expect(one.cuts).toEqual(row.cuts);
      expect(one.toFix).toEqual(whole.toFix.filter((item) => item.rowId === row.rowId));
    }
  });

  it("rows with no takes are not To fix while a recording still needs attention, or before anything is imported", () => {
    expect(toFix(check(start, takes))).toEqual(["missing 1"]);
    expect(check(start, takes, { recordingsNeedAttention: true }).toFix).toEqual([]);
    const nothing = check(start, { recordings: [], analyses: [] });
    expect(nothing).toMatchObject({ nothingRecorded: true, toFix: [], suggestions: [], cuts: [] });
    expect(takes.recordings.length > 0 && check(start, takes).nothingRecorded).toBe(false);
  });
});

// ---- saved data that is not neat -------------------------------------------

describe("saved data that is not neat", () => {
  const start = docOf(rowOf(1, "One two three. Four five six."));
  const takes = madeTakes(start, reads("RR", "RR"));

  it("a reading the caller did not supply is named and not played", () => {
    const document = change(start, letters(start, "one", "three", id(999_999), 0, 2));
    const result = check(document, takes);
    expect(result.readingsNotFound).toEqual([id(999_999)]);
    expect(plays(document, result)).toEqual(["temp one two three", "temp four five six"]);
  });

  it("choices kept from a row cleared down to its pictures wait in the nearest row and do not play there", () => {
    const above = docOf(rowOf(2, "Seven eight nine."), rowAt(start));
    const both = madeTakes(above, [{ row: 0, reads: "R" }, { row: 1, reads: "RR" }]);
    const chosen = choose(above, both, [1, null], 1);
    const target = structuredClone(rowAt(chosen, 1));
    const [first, second] = [still(60_000, "one"), still(60_010, "two")];
    second.relation = { kind: "sequential" };
    second.boundaryBefore = { kind: "spoken_word", anchor: { blockId: target.id, tokenId: word(target, "four"), affinity: "before", quotedWord: "Four", anchorVersion: 1 } };
    target.primaryVisualSequence!.slots = [first, second];
    const pictures = docOf(rowAt(chosen), target);
    expect(plays(pictures, check(pictures, both))).toEqual(["temp seven eight nine", "T1 one two three", "temp four five six"]);
    const cleared = edit(pictures, { kind: "edit_narration_text", rowId: target.id, startOffset: 0, endOffset: target.text.length, insertedText: "", editId: fresh() });
    expect(rowAt(cleared).presenterRemoved).toHaveLength(1);
    const result = check(cleared, both);
    expect(plays(cleared, result)).toEqual(["temp seven eight nine"]);
    expect(result.cuts).toEqual([]);
    expect(result.readingsNotFound).toEqual([]);
  });

  it("a reading from an older analysis still plays from its own record", () => {
    const document = choose(start, takes, [1, 1]);
    const analysis = takes.analyses[0]!;
    const records = analysis.takes[0]!.readings.map((reading) => ({
      analysisId: analysis.analysisId, recordingId: analysis.takes[0]!.recordingId, takeId: analysis.takes[0]!.takeId,
      sentence: analysis.sentences[reading.sentenceIndex]!, reading,
    }));
    const newer = { recordings: takes.recordings, analyses: [{ ...analysis, takes: [analysis.takes[1]!] }], records };
    const result = check(document, newer);
    expect(result.readingsNotFound).toEqual([]);
    expect(result.plays).toHaveLength(1);
    expect(result.plays[0]).toMatchObject({ takeId: analysis.takes[0]!.takeId, takeNumber: null });
  });

  it("when a live merge left two choices on one word, the one chosen last plays, and each word plays once", () => {
    const document = structuredClone(choose(start, takes, [1, 1]));
    const other = choose(start, takes, [null, 2]);
    rowAt(document).presenterReadings!.push(...rowAt(other).presenterReadings!);
    expect(plays(document, check(document, takes))).toEqual(["T1 one two three", "T2 four five six"]);
  });

  it("a flag whose cut has gone waits and is not counted", () => {
    const document = choose(start, takes, [1, 2]);
    const { at } = check(document, takes).cuts[0]!;
    const flagged = change(document, { kind: "set_cut", rowId: rowAt(document).id, id: fresh(), at, flag: { note: "", clearedTiming: false } });
    const row = rowAt(flagged);
    const waiting = structuredClone(choose(start, takes, [1, 1]));
    rowAt(waiting).presenterCuts = row.presenterCuts!;
    expect(check(waiting, takes).flags).toEqual([]);
  });

  it("does not change what it is given", () => {
    const document = choose(start, takes, [1, 2]);
    const before = JSON.stringify([document, takes]);
    presenterEdit(document, takes);
    expect(JSON.stringify([document, takes])).toBe(before);
  });
});

it("keeps distinct sound takes and lists a take chosen before pairing only once", () => {
  const document = docOf(rowOf(1, TWO));
  const takes = madeTakes(document, [
    { reads: "RR", pauseMs: 520 }, { reads: "RR" }, { reads: "RR", recording: 1 },
  ], [{ soundOnly: true }, {}]);
  const chosen = choose(document, takes, [1, 1]);
  const before = check(chosen, takes).plays;
  const [sound, clip] = takes.recordings;
  clip!.separateSound = sound!.file;
  clip!.sync = { state: "paired", offsetMs: 520 };
  expect(check(document, takes).rows[0]!.takes.map(({ number }) => number)).toEqual([2, 3]);
  const after = check(chosen, takes);
  expect(after.plays).toEqual(before);
  expect(plays(chosen, after)).toEqual(["T1 a b c d e f g h i j"]);
  expect(after.rows[0]!.takes.map(({ number, inUse }) => ({ number, inUse }))).toEqual([
    { number: 2, inUse: [] }, { number: 3, inUse: [1, 2] },
  ]);
});

function soundAndClip(document: ScriptDocumentV2, clipTake: Partial<MadeTake> = {}, soundTake: Partial<MadeTake> = {}) {
  const takes = madeTakes(document, [{ reads: "R", ...soundTake }, { reads: "R", recording: 1, ...clipTake }],
    [{ soundOnly: true, shotOn: "2026-11-14" }, { shotOn: "2026-11-15" }]);
  const [sound, clip] = takes.recordings;
  clip!.separateSound = sound!.file;
  return { takes, clip: clip! };
}

it("clears a saved sound reading from its paired camera box", () => {
  const document = docOf(rowOf(1, ONE));
  const { takes, clip } = soundAndClip(document);
  const chosen = choose(document, takes, [1]);
  clip.sync = { state: "paired", offsetMs: 0 };
  const [camera] = check(chosen, takes).rows[0]!.takes;
  expect(camera).toMatchObject({ number: 2, inUse: [1] });
  const { use, clear, auditionCurrent } = presenterChoiceOptions(chosen, takes, { rowId: rowAt(chosen).id, takeId: camera!.takeId, from: 1, to: 1 }, fresh);
  expect(use).toBeUndefined();
  expect(auditionCurrent).toBe(true);
  if (!clear || !("command" in clear)) throw new Error("The selected camera box should offer Don't use");
  expect(clear.command.changes[0]).toMatchObject({ kind: "clear_readings" });
  const cleared = edit(chosen, clear.command);
  expect(check(cleared, takes).rows[0]!.takes).toMatchObject([{ number: 2, inUse: [], shortlisted: true }]);
});

it("matches a paired performance when one analysis estimates a word", () => {
  const document = docOf(rowOf(1, ONE));
  const { takes, clip } = soundAndClip(document, { readings: { 1: { estimated: [0] } } });
  clip.sync = { state: "paired", offsetMs: 0 };
  expect(check(document, takes).rows[0]!.takes.map(({ number }) => number)).toEqual([2]);
});

it.each([[700, [2]], [701, [1, 2]]] as const)("matches at a recorder-clock shift of %d ms according to the half-overlap rule", (offsetMs, listed) => {
  const document = docOf(rowOf(1, TWO));
  const { takes, clip } = soundAndClip(document, { reads: "RE" }, { reads: "RE" });
  clip.sync = { state: "paired", offsetMs };
  // The first sentence is 1,400 ms long in both analyses.
  expect(check(document, takes).rows[0]!.takes.map(({ number }) => number)).toEqual(listed);
});

it("lists the same take once after a word is inserted in the second script sentence", () => {
  const document = docOf(rowOf(1, TWO));
  const { takes, clip } = soundAndClip(document, { reads: "RR" }, { reads: "RR" });
  const revised = retype(document, "h i", "h new i");
  const next = madeTakes(revised, [{ reads: "RR", recording: 1 }], [{ soundOnly: true }, {}]).analyses[0]!;
  next.analysisId = fresh();
  next.sequence = 2;
  next.takes[0]!.takeId = takes.analyses[0]!.takes[1]!.takeId;
  next.takes[0]!.number = 2;
  for (const reading of next.takes[0]!.readings) reading.readingId = fresh();
  clip.latestAnalysisId = next.analysisId;
  clip.sync = { state: "paired", offsetMs: 0 };
  expect(check(revised, { ...takes, analyses: [...takes.analyses, next] }).rows[0]!.takes.map(({ number }) => number)).toEqual([2]);
});

it("lists the same take once when a word is heard differently", () => {
  const document = docOf(rowOf(1, ONE));
  const { takes, clip } = soundAndClip(document, { readings: { 1: { said: { 3: "different" } } } });
  clip.sync = { state: "paired", offsetMs: 0 };
  expect(check(document, takes).rows[0]!.takes.map(({ number }) => number)).toEqual([2]);
});

it.each([
  ["a different reading at another time", { reads: "RR", pauseMs: 5000 }],
  ["a clip missing the second sentence", { reads: "RE" }],
] as const)("keeps both takes for %s", (_name, clipTake) => {
  const document = docOf(rowOf(1, TWO));
  const { takes, clip } = soundAndClip(document, clipTake, { reads: "RR" });
  clip.sync = { state: "paired", offsetMs: 0 };
  expect(check(document, takes).rows[0]!.takes.map(({ number }) => number)).toEqual([1, 2]);
});

it("keeps a take shortlisted before pairing visible in the row", () => {
  const document = docOf(rowOf(1, ONE));
  const { takes, clip } = soundAndClip(document);
  const [soundTake, clipTake] = takes.analyses[0]!.takes;
  const listed = change(document, { kind: "set_shortlist", rowId: rowAt(document).id, takeId: soundTake!.takeId, shortlisted: true });
  clip.sync = { state: "paired", offsetMs: 0 };
  expect(check(listed, takes).rows[0]!.takes).toMatchObject([{ takeId: clipTake!.takeId, shortlisted: true }]);
  expect(rowAt(listed).presenterShortlist).toEqual([{ id: soundTake!.takeId }]);
});

it("finds a paired row on the shoot date of either original", () => {
  const document = docOf(rowOf(1, ONE));
  const { takes, clip } = soundAndClip(document);
  clip.sync = { state: "paired", offsetMs: 0 };
  expect(presenterRowsShotOn(document, takes, "2026-11-14")).toEqual([rowAt(document).id]);
  expect(presenterRowsShotOn(document, takes, "2026-11-15")).toEqual([rowAt(document).id]);
  expect(check(document, takes).rows[0]!.sentences[0]!.readBy.map(({ takeNumber }) => takeNumber)).toEqual([2]);
});

describe("the catalogue's shared example", () => {
  it("suggests a take for every row, across both recordings and both analyses", () => {
    const shared = recordingsExample as typeof recordingsExample & { catalogue: { recordings: PresenterTakes["recordings"] } };
    const result = check(shared.rewordedScript, { recordings: shared.catalogue.recordings, analyses: shared.analyses });
    // Row 1 now ends "euros" where Take 1 says "dollars": one changed word is still a read, as for the take finder.
    // Row 2's later, sound-only take starts at its third word, so it does not read the sentence.
    expect(result.suggestions.map((row) => row.uses.map((use) => [use.sentence, use.takeNumber]))).toEqual([[[1, 1], [2, 1]], [[1, 1]], [[1, 1]]]);
    expect(result.toFix).toEqual([]);
  });
});

describe("r5G jump cut repairs", () => {
  const settings = { width: 1920, height: 1080, allowJumpCuts: false };
  const start = docOf(rowOf(18, R18));
  const takes = madeTakes(start, TAKES18);
  const saved = () => choose(start, takes, [4, 4, 4, 7, 7]);
  const offers = (document: ScriptDocumentV2, format = settings) => {
    const projection = presenterEdit(document, takes);
    return presenterCutRepairs(document, takes, projection, projection.cuts.find(cut => cut.jumpCut === "warns")!, format, fresh);
  };

  it("offers a continuous take, Tight on either side, and Keep", () => {
    const document = saved();
    const { reading, framing, keep } = offers(document);
    expect(reading).toMatchObject({ from: 3, to: 4 });
    const continuous = edit(document, reading!.command);
    const joined = presenterEdit(continuous, takes);
    expect(joined.cuts.some(cut => cut.after.sentence === 3 && cut.into.sentence === 4)).toBe(false);
    expect(framing.map(offer => offer.side)).toEqual(["after", "before"]);
    for (const { side, command } of framing) {
      const applied = presenterEdit(edit(document, command), takes).cuts[0]!;
      expect(applied.jumpCut).toBeNull();
      expect(side === "after" ? applied.to : applied.from).toMatchObject({ framing: "tight", framingBy: "hand" });
    }
    expect(presenterEdit(edit(document, keep!), takes).cuts[0]!.jumpCut).toBe("kept");
  });

  it("uses the same take through a join after the script row was split", () => {
    const document = saved();
    const originalCut = presenterEdit(document, takes).cuts[0]!;
    const broken = edit(document, { kind: "split_row", rowId: originalCut.rowId, newRowId: fresh(),
      at: { beforeTokenId: originalCut.at.tokenId } });
    const crossing = presenterEdit(broken, takes).cuts[0]!;
    expect(crossing).toMatchObject({ jumpCut: "warns", betweenRows: true });
    const reading = offers(broken).reading!;
    const continuous = presenterEdit(edit(broken, reading.command), takes);
    expect(continuous.cuts.find(cut => cut.at.tokenId === crossing.at.tokenId)?.jumpCut ?? null).toBeNull();
    expect(continuous.plays.some(play => play.kind === "take" &&
      play.pieces.some(piece => piece.rowId === crossing.after.rowId) && play.pieces.some(piece => piece.rowId === crossing.into.rowId))).toBe(true);
  });

  it("uses known recording dimensions and the editor can explicitly release hand framing", () => {
    const document = saved();
    const equal = offers(document, { ...settings, width: 3840, height: 2160 });
    expect(equal).toMatchObject({ reason: "size", framing: [] });
    expect(equal.cover).toBeDefined();
    const larger = offers(document, { ...settings, width: 3840, height: 1080 });
    expect(larger.reason).toBeUndefined();
    expect(larger.framing).toHaveLength(2);
    const hand = frame(document, "wide", 1, 5);
    const repair = offers(hand);
    expect(repair).toMatchObject({ reason: "hand", framing: [] });
    const released = presenterEdit(edit(hand, repair.release!), takes);
    expect(released.cuts[0]).toMatchObject({
      jumpCut: null, from: { framing: "wide", framingBy: "hand" }, to: { framing: "tight", framingBy: "vera" },
    });
  });

  it.each([true, false])("applies only new automatic framing with Allow jump cuts=%s and protects saved hand framing", allowJumpCuts => {
    const document = choose(start, takes, [4, 4, 4, null, null]);
    const { takeId } = presenterEdit(document, takes).rows[0]!.takes.find(take => take.number === 7)!;
    const apply = (before: ScriptDocumentV2) => {
      const option = presenterChoiceOptions(before, takes, { rowId: rowAt(before).id, takeId, from: 4, to: 5 }, fresh).use!;
      if (!("command" in option)) throw new Error("The synthetic reading must be usable");
      const command = avoidNewPresenterJumpCuts(before, takes, option.command, { ...settings, allowJumpCuts });
      return edit(before, command);
    };
    const cut = presenterEdit(apply(document), takes).cuts[0]!;
    expect(cut.jumpCut).toBe(allowJumpCuts ? "warns" : null);
    expect(cut.to).toMatchObject({ framing: allowJumpCuts ? "wide" : "tight", framingBy: allowJumpCuts ? null : "vera" });
    const hand = frame(document, "wide", 1, 5);
    const next = apply(hand);
    expect(rowAt(next).primaryVisualSequence).toEqual(rowAt(hand).primaryVisualSequence);
    expect(presenterEdit(next, takes).cuts[0]!.jumpCut).toBe("warns");
  });

  it("offers and applies Tight after when only the preceding Wide was set by hand", () => {
    const hand = frame(start, "wide", 1, 3);
    const document = choose(hand, takes, [4, 4, 4, 7, 7]);
    expect(presenterEdit(document, takes).cuts[0]).toMatchObject({
      from: { framing: "wide", framingBy: "hand" }, to: { framing: "wide", framingBy: null },
    });
    expect(offers(document).framing.map(offer => offer.side)).toEqual(["after"]);
    const first = choose(hand, takes, [4, 4, 4, null, null]);
    const { takeId } = presenterEdit(first, takes).rows[0]!.takes.find(take => take.number === 7)!;
    const option = presenterChoiceOptions(first, takes, { rowId: rowAt(first).id, takeId, from: 4, to: 5 }, fresh).use!;
    if (!("command" in option)) throw new Error("Expected a use command");
    const chosen = edit(first, avoidNewPresenterJumpCuts(first, takes, option.command, settings));
    expect(presenterEdit(chosen, takes).cuts[0]).toMatchObject({
      jumpCut: null, from: { framing: "wide", framingBy: "hand" }, to: { framing: "tight", framingBy: "vera" },
    });
  });

  it.each([false, true])("retires a superseded moved cover only when empty (filled: %s)", filled => {
    const document = saved();
    const command = offers(document).cover!;
    const placement = command.changes[0]!;
    if (placement.kind !== "cover_cut") throw new Error("Expected a cover");
    const { slotId, rowId } = placement;
    const covered = edit(document, command);
    const last = presenterEdit(covered, takes).rows[0]!.sentences[4]!;
    let moved = visual(covered, { kind: "set_visual_range", blockId: rowId, slotId,
      startTokenId: last.startTokenId, endTokenId: last.endTokenId });
    if (filled) moved = visual(moved, { kind: "change_visual_type", blockId: rowId, slotId,
      to: { type: "onscreen_placeholder", text: "Synthetic cover" } });
    const replaced = edit(moved, offers(moved).cover!);
    const joined = edit(replaced, offers(document).reading!.command);
    const cards = (script: ScriptDocumentV2) => rowAt(script).primaryVisualSequence!.slots
      .filter(slot => slot.kind === "content" && slot.payload.kind === "visual").map(slot => slot.id);
    expect(cards(replaced)).toHaveLength(filled ? 2 : 1);
    expect(cards(joined)).toEqual(filled ? [slotId] : []);
  });

  it("replays a cover inverse alongside a disjoint visual, and refuses a change to the original card", () => {
    const document = saved();
    const command = offers(document).cover!;
    const placement = command.changes[0]!;
    if (placement.kind !== "cover_cut") throw new Error("Expected a cover");
    const covered = edit(document, command);
    const last = presenterEdit(covered, takes).rows[0]!.sentences[4]!;
    const peerId = fresh();
    const peer = cover(covered, last.startTokenId, last.endTokenId, peerId);
    expect(replayCoverCoverageV2(rowAt(peer), rowAt(covered), rowAt(document))).toBe(true);
    const pictureIds = rowAt(peer).primaryVisualSequence!.slots.flatMap(slot =>
      slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload.payloadId] : []);
    expect(pictureIds).toEqual([peerId]);
    expect(replayCoverCoverageV2(rowAt(peer), rowAt(document), rowAt(covered))).toBe(true);
    const filled = visual(covered, { kind: "change_visual_type", blockId: placement.rowId, slotId: placement.slotId,
      to: { type: "onscreen_placeholder", text: "Peer’s card edit" } });
    const prior = structuredClone(filled);
    expect(replayCoverCoverageV2(rowAt(filled), rowAt(covered), rowAt(document))).toBe(false);
    expect(filled).toEqual(prior);
  });

  it("refuses to undo automatic Tight when another editor chose Tight by hand on those words", () => {
    const document = saved();
    const command = offers(document).framing[0]!.command;
    const frame = command.changes[0]!;
    if (frame.kind !== "frame_reading") throw new Error("Expected a framing change");
    const automatic = edit(document, { ...command, changes: [{ ...frame, by: "vera" }] });
    const peer = edit(automatic, command);
    const prior = structuredClone(peer);
    expect(replayCoverCoverageV2(rowAt(peer), rowAt(automatic), rowAt(document))).toBe(false);
    expect(peer).toEqual(prior);
  });

  it("adds a linked Need to Find card, brings back warnings on move or delete, and only removes empty cards when a cut goes", () => {
    const document = saved();
    const command = offers(document).cover!;
    const placement = command.changes[0]!;
    if (placement.kind !== "cover_cut") throw new Error("Expected a cover");
    const { slotId, coverPayloadId, rowId } = placement;
    const covered = edit(document, command);
    const card = (script: ScriptDocumentV2) => rowAt(script).primaryVisualSequence!.slots.find(slot => slot.id === slotId);
    const cut = (script: ScriptDocumentV2) => presenterEdit(script, takes).cuts[0]!;
    expect(card(covered)).toMatchObject({ payload: { payloadId: coverPayloadId, source: {
      kind: "unresolved_visual", description: "Cover the jump cut",
    } } });
    expect(cut(covered)).toMatchObject({ jumpCut: null, cover: { overTheCut: true, toFill: true } });
    const last = presenterEdit(covered, takes).rows[0]!.sentences[4]!;
    const moved = visual(covered, { kind: "set_visual_range", blockId: rowId, slotId,
      startTokenId: last.startTokenId, endTokenId: last.endTokenId });
    expect(cut(moved)).toMatchObject({ jumpCut: "warns", cover: { overTheCut: false } });
    const deleted = visual(covered, { kind: "delete_visual", blockId: rowId, slotId });
    expect(card(deleted)).toBeUndefined();
    expect(cut(deleted).jumpCut).toBe("warns");

    const filled = visual(covered, { kind: "change_visual_type", blockId: rowId, slotId,
      to: { type: "onscreen_placeholder", text: "Synthetic cover" } });
    expect(cut(filled)).toMatchObject({ jumpCut: null, cover: { overTheCut: true, toFill: false } });
    // Take 4 ends at sentence 3. Replace the cut with a take that runs through it.
    const reading = offers(document, { ...settings, allowJumpCuts: true }).reading!.command;
    const emptied = edit(covered, reading);
    expect(card(emptied)).toBeUndefined();
    expect(rowAt(emptied).presenterCuts?.some(item => item.coverPayloadId === coverPayloadId)).toBeFalsy();
    expect(card(edit(filled, reading))).toEqual(card(filled));
  });
});
