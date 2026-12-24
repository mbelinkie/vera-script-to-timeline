import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import {
  applyRowEditV2, createRowEditSessionV2, deserializeAuthoringDocumentV2, hasPresenterChoicesV2, lostPresenterChoicesV2,
  presenterCutAppliesV2, presenterWordChoicesV2, presenterWordMarkV2, serializeAuthoringDocumentV2, validateScriptDocumentV2,
  type PresenterChoiceChangeV2, type RowEditCommandV2,
} from "../src/authoring-v2.js";
import { compileTimelineV2 } from "../src/compiler-core-v2.js";
import type {
  CompilerDependenciesV2, NarrationBlockV2, PresenterReadingChoiceV2, ScriptDocumentV2,
} from "../src/generated/contracts-v2.js";
import { matchPresenterSentence, presenterScript, presenterWords } from "../src/presenter-sentences.js";
import { docOf, id, narration, rowOf, still } from "./support/row-direction-examples-v2.js";

/**
 * TL#1965. The words of section 3's examples are written a to j, so
 * "a-e: T1 0-4" reads as in the plan: words a to e use Take 1's words 0 to 4.
 */
const ONE = "a b c d e f g h i j.";
const T1 = id(70_001);
const T1S2 = id(70_002);
const T2 = id(70_003);
const NAMES = new Map([[T1, "T1"], [T1S2, "T1s2"], [T2, "T2"]]);
let next = 800_000;
const fresh = () => id(next += 1);

const apply = (document: ScriptDocumentV2, command: RowEditCommandV2) =>
  applyRowEditV2(document, document.rowEditRevision ?? 0, command);
const edit = (document: ScriptDocumentV2, command: RowEditCommandV2): ScriptDocumentV2 => {
  const result = apply(document, command);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  // Every saved step must open again.
  expect(serializeAuthoringDocumentV2(result.document)).toBe(JSON.stringify(result.document));
  return result.document;
};
const refused = (document: ScriptDocumentV2, command: RowEditCommandV2): string => {
  const before = JSON.stringify(document);
  const result = apply(document, command);
  expect(result.ok).toBe(false);
  expect(result.document).toBe(document);
  expect(JSON.stringify(document)).toBe(before);
  return result.diagnostics[0]!.code;
};
const change = (document: ScriptDocumentV2, ...changes: PresenterChoiceChangeV2[]) =>
  edit(document, { kind: "edit_presenter_choices", changes });

const rowAt = (document: ScriptDocumentV2, index = 0): NarrationBlockV2 => narration(document)[index]!;
const bare = (value: string) => value.replace(/\W/gu, "").toLowerCase();
const word = (row: NarrationBlockV2, name: string) => {
  const token = row.tokens.find((item) => bare(item.value) === name);
  if (!token) throw new Error(`No word ${name} in "${row.text}"`);
  return token.id;
};
const run = (row: NarrationBlockV2, first: string, last: string) => ({ startTokenId: word(row, first), endTokenId: word(row, last) });
const use = (row: NarrationBlockV2, first: string, last: string, readingId: string, from: number, to: number,
  chosenBy: "editor" | "suggestion" = "editor"): PresenterChoiceChangeV2 =>
  ({ kind: "use_reading", rowId: row.id, id: fresh(), words: run(row, first, last), readingId, from, to, chosenBy });

/** What the row saves: "a-e: T1 0-4". A word that is gone shows as "?". */
const saved = (row: NarrationBlockV2): string[] => (row.presenterReadings ?? []).map((item) => {
  const name = (tokenId: string) => bare(row.tokens.find((token) => token.id === tokenId)?.value ?? "") || "?";
  return `${name(item.words.startTokenId)}-${name(item.words.endTokenId)}: ${NAMES.get(item.readingId)} ${item.words.from}-${item.words.to}`;
});
/** What each word uses: "a T1 0". */
const byWord = (row: NarrationBlockV2): string[] => {
  const chosen = presenterWordChoicesV2(row);
  return row.tokens.flatMap((token) => {
    const found = chosen.get(token.id);
    return found ? [`${bare(token.value)} ${NAMES.get(found.choice.readingId)} ${found.position}`] : [];
  });
};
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
const rejoin = (document: ScriptDocumentV2, index = 1) =>
  edit(document, { kind: "join_rows", rowId: rowAt(document, index).id, direction: "previous", words: null });

const start = (text = ONE) => docOf(rowOf(1, text));
const whole = (text = ONE) => { const document = start(text); return change(document, use(rowAt(document), "a", "j", T1, 0, 9)); };
const twoTakes = (text = "a b c d e. F g h i j.") => {
  const document = start(text);
  return change(document, use(rowAt(document), "a", "e", T1, 0, 4), use(rowAt(document), "f", "j", T2, 0, 4));
};

describe("section 3 worked examples save exactly what their row says", () => {
  it("join, two takes", () => {
    let document = twoTakes();
    const row = rowAt(document);
    document = change(document, { kind: "set_cut", rowId: row.id, id: fresh(),
      at: { tokenId: word(row, "f"), fromReadingId: T1, toReadingId: T2 }, flag: { note: "breath", clearedTiming: false } });
    const { presenterReadings, presenterCuts } = rowAt(document);
    const joined = retype(document, "e. F", "e, f");
    expect(rowAt(joined).presenterReadings).toEqual(presenterReadings);
    expect(rowAt(joined).presenterCuts).toEqual(presenterCuts);
    expect(saved(rowAt(joined))).toEqual(["a-e: T1 0-4", "f-j: T2 0-4"]);
    expect(presenterCutAppliesV2(joined, presenterCuts![0])).toBe(true);
    expect(presenterScript(narration(joined)).sentences).toHaveLength(1);
  });

  it("join, one take", () => {
    const document = start("a b c d e. F g h i j.");
    const chosen = change(document, use(rowAt(document), "a", "e", T1, 0, 4), use(rowAt(document), "f", "j", T1S2, 0, 4));
    const joined = retype(chosen, "e. F", "e, f");
    expect(rowAt(joined).presenterReadings).toEqual(rowAt(chosen).presenterReadings);
    expect(saved(rowAt(joined))).toEqual(["a-e: T1 0-4", "f-j: T1s2 0-4"]);
  });

  it("split, then choose Take 2 for the second half", () => {
    const document = whole();
    const two = retype(document, "e f", "e. F");
    expect(presenterScript(narration(two)).sentences).toHaveLength(2);
    expect(rowAt(two).presenterReadings).toEqual(rowAt(document).presenterReadings);
    expect(saved(rowAt(two))).toEqual(["a-j: T1 0-9"]);

    const chosen = change(two, use(rowAt(two), "f", "j", T2, 0, 4));
    expect(saved(rowAt(chosen))).toEqual(["a-e: T1 0-4", "f-j: T2 0-4"]);
  });

  it("row break after e, and rejoining makes one item again", () => {
    const document = whole();
    const broken = split(document, "f");
    expect(narration(broken).map(saved)).toEqual([["a-e: T1 0-4"], ["f-j: T1 5-9"]]);
    expect(rowAt(rejoin(broken)).presenterReadings).toEqual(rowAt(document).presenterReadings);
  });

  it("a row break whose first part goes to a new row above saves the same", () => {
    const document = whole();
    const row = rowAt(document);
    const broken = edit(document, { kind: "split_row", rowId: row.id, newRowId: fresh(), at: run(row, "a", "e") });
    expect(narration(broken).map(saved)).toEqual([["a-e: T1 0-4"], ["f-j: T1 5-9"]]);
    const ids = narration(broken).map((item) => item.presenterReadings![0].id);
    expect(new Set(ids).size).toBe(2);
  });

  it("punctuation only", () => {
    const document = whole("a b c d e. F g h i j.");
    const edited = retype(document, "e.", "e!");
    expect(rowAt(edited).presenterReadings).toEqual(rowAt(document).presenterReadings);
  });

  it("change word h after the split, then type it back", () => {
    const document = retype(whole(), "e f", "e. F");
    const edited = retype(document, "h", "x");
    expect(rowAt(edited).presenterReadings).toEqual(rowAt(document).presenterReadings);
    expect(rowAt(retype(edited, "x", "h")).presenterReadings).toEqual(rowAt(document).presenterReadings);
  });

  it("change word b after the two-take join", () => {
    const document = retype(twoTakes(), "e. F", "e, f");
    const edited = retype(document, "b", "x");
    expect(rowAt(edited).presenterReadings).toEqual(rowAt(document).presenterReadings);
    expect(saved(rowAt(edited))).toEqual(["a-e: T1 0-4", "f-j: T2 0-4"]);
  });
});

describe("section 3 rules for moved and deleted words", () => {
  it("a moved row, and one sent to Stash and back, keep everything", () => {
    const base = twoTakes();
    const other = rowOf(2, "k l m.");
    const document = docOf(rowAt(base), other);
    const moved = edit(document, { kind: "move_rows", rowIds: [other.id], destination: { sectionId: null, afterRowId: null, beforeRowId: rowAt(base).id } });
    expect(rowAt(moved, 1).presenterReadings).toEqual(rowAt(base).presenterReadings);
    const parked = edit(document, { kind: "stash_rows", rowIds: [rowAt(base).id], bundleId: fresh() });
    const back = edit(parked, { kind: "restore_stash", bundleId: parked.stash![0]!.id, destination: { sectionId: null, afterRowId: null, beforeRowId: other.id } });
    expect(rowAt(back).presenterReadings).toEqual(rowAt(base).presenterReadings);
  });

  it("words partly deleted keep the sentence's items as they were", () => {
    const document = twoTakes();
    for (const gone of ["b c ", "a ", " d e"]) {
      const edited = retype(document, gone, "");
      expect(rowAt(edited).presenterReadings, gone).toEqual(rowAt(document).presenterReadings);
      expect(rowAt(edited).presenterRemoved, gone).toBeUndefined();
    }
  });

  it("a whole deleted sentence moves to presenterRemoved, and typing it again starts with no take", () => {
    const base = whole("a b c d e. F g h i j.");
    const marked = change(base, { kind: "set_pickup", rowId: rowAt(base).id, id: fresh(), words: run(rowAt(base), "f", "h"), note: "louder" });
    const deleted = retype(marked, " F g h i j.", "");
    const row = rowAt(deleted);
    expect(saved(row)).toEqual(["a-e: T1 0-4"]);
    expect(row.presenterPickups).toBeUndefined();
    const removed = row.presenterRemoved![0];
    expect(removed).toMatchObject({ text: "F g h i j.", place: { afterTokenId: word(row, "e"), beforeTokenId: null },
      readings: [{ readingId: T1, words: { from: 5, to: 9 } }], pickups: [{ note: "louder" }] });

    // Typed again in one go, or a piece at a time: new words, so nobody has chosen a take for them (#2023).
    const kept = row.presenterRemoved;
    const pieces = retype(retype(deleted, "e.", "e. F g h"), "g h", "g h i j.");
    for (const typed of [retype(deleted, "e.", "e. F g h i j."), pieces]) {
      expect(rowAt(typed).text).toBe(rowAt(base).text);
      expect(byWord(rowAt(typed))).toEqual(byWord(row));
      expect(rowAt(typed).presenterPickups).toBeUndefined();
      expect(rowAt(typed).presenterRemoved).toEqual(kept);
    }
    // The person chooses the take again.
    const again = change(pieces, use(rowAt(pieces), "f", "j", T1, 5, 9));
    expect(byWord(rowAt(again))).toEqual(byWord(rowAt(base)));
  });

  it("a copy of a sentence starts with no take, whether or not the original is still there", () => {
    const base = twoTakes();
    const beside = retype(base, "j.", "j. F g h i j.");
    expect(saved(rowAt(beside))).toEqual(saved(rowAt(base)));
    expect(byWord(rowAt(beside))).toEqual(byWord(rowAt(base)));
    // A copy pasted into another row, and then the original deleted: the copy is still not the recorded line.
    const document = docOf(rowAt(base), rowOf(2, "k l m."));
    const pasted = retype(document, "m.", "m. F g h i j.", 1);
    expect(hasPresenterChoicesV2(rowAt(pasted, 1))).toBe(false);
    const cut = retype(pasted, " F g h i j.", "");
    expect(hasPresenterChoicesV2(rowAt(cut, 1))).toBe(false);
    expect(rowAt(cut).presenterRemoved).toMatchObject([{ text: "F g h i j.", readings: [{ readingId: T2 }] }]);
    // The other order: deleted first, then pasted elsewhere.
    const moved = retype(retype(document, " F g h i j.", ""), "m.", "m. F g h i j.", 1);
    expect(hasPresenterChoicesV2(rowAt(moved, 1))).toBe(false);
    expect(rowAt(moved).presenterRemoved).toHaveLength(1);
  });

  it("a sentence backspaced away keeps its take, but its last letters never claim another sentence", () => {
    const base = docOf(rowOf(1, "a b. I agree fully."), rowOf(2, "k l."));
    let document = change(base, use(rowAt(base), "i", "fully", T2, 0, 2));
    while (rowAt(document).text !== "a b.") {
      const row = rowAt(document);
      document = edit(document, { kind: "edit_narration_text", rowId: row.id, startOffset: row.text.length - 1, endOffset: row.text.length, insertedText: "", editId: fresh() });
    }
    const kept = rowAt(document).presenterRemoved;
    expect(kept).toMatchObject([{ text: null, readings: [{ readingId: T2, words: { from: 0, to: 2 } }] }]);
    for (const letter of " I think") {
      const row = rowAt(document, 1);
      document = edit(document, { kind: "edit_narration_text", rowId: row.id, startOffset: row.text.length, endOffset: row.text.length, insertedText: letter, editId: fresh() });
    }
    expect(rowAt(document).presenterRemoved).toEqual(kept);
    expect(hasPresenterChoicesV2(rowAt(document, 1))).toBe(false);
  });

  it("an ID that comes back is renamed, so the edit is not refused", () => {
    // A row restored beside the choices kept from its deletion can be deleted again.
    const base = twoTakes();
    const document = docOf(rowOf(2, "k l m."), rowAt(base));
    const once = edit(document, { kind: "delete_rows", rowIds: [rowAt(base).id] });
    once.activeDraft.blocks.push(structuredClone(rowAt(base)));
    expect(rowAt(edit(once, { kind: "delete_rows", rowIds: [rowAt(base).id] })).presenterRemoved).toHaveLength(4);

    // Split, reword one half's note, rejoin, extend it and split at the same word again.
    const start10 = start();
    const pickup = fresh();
    const mark = (current: ScriptDocumentV2, last: string, note: string) => change(current,
      { kind: "set_pickup", rowId: rowAt(current).id, id: pickup, words: run(rowAt(current), "a", last), note });
    const again = mark(rejoin(mark(split(mark(start10, "j", "one"), "f"), "e", "two")), "j", "two");
    expect(narration(split(again, "f")).map((row) => row.presenterPickups!.length)).toEqual([1, 2]);
  });

  it("what is left of a deleted sentence can be given up", () => {
    const document = twoTakes();
    const row = rowAt(document);
    const lost = structuredClone(document);
    rowAt(lost).presenterReadings![0].words.wordMarks = "zzzz".repeat(5);
    const cleared = change(lost, { kind: "clear_reading", rowId: row.id, id: row.presenterReadings![0].id });
    expect(saved(rowAt(cleared))).toEqual(["f-j: T2 0-4"]);
    const deleted = retype(cleared, " F g h i j.", "");
    const done = change(deleted, { kind: "discard_removed", rowId: row.id, id: rowAt(deleted).presenterRemoved![0].id });
    expect(hasPresenterChoicesV2(rowAt(done))).toBe(false);
  });

  it("clearing a row keeps its choices as removed sentences", () => {
    const document = twoTakes();
    const row = rowAt(document);
    const cleared = edit(document, { kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: row.text.length, insertedText: "", editId: fresh() });
    expect(rowAt(cleared).presenterReadings).toBeUndefined();
    expect(rowAt(cleared).presenterRemoved!.map((item) => item.text)).toEqual(["a b c d e.", "F g h i j."]);
    const above = docOf(rowOf(2, "k l m."), rowAt(cleared));
    for (const command of [{ kind: "join_rows", rowId: row.id, direction: "previous", words: null }, { kind: "delete_rows", rowIds: [row.id] }] as RowEditCommandV2[]) {
      const gone = edit(above, command);
      expect(narration(gone)).toHaveLength(1);
      expect(rowAt(gone).presenterRemoved, command.kind).toEqual(rowAt(cleared).presenterRemoved);
    }
    const again = edit(cleared, { kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: 0, insertedText: row.text, editId: fresh() });
    expect(byWord(rowAt(again))).toEqual([]);
    expect(rowAt(again).presenterRemoved).toEqual(rowAt(cleared).presenterRemoved);
  });

  it("deleting a script row hands its choices to the nearest row", () => {
    const base = twoTakes();
    const document = docOf(rowOf(2, "k l m."), rowAt(base), rowOf(3, "n o p."));
    const deleted = edit(document, { kind: "delete_rows", rowIds: [rowAt(base).id] });
    const removed = rowAt(deleted).presenterRemoved!;
    expect(removed.map((item) => [item.text, item.readings[0]!.readingId])).toEqual([["a b c d e.", T1], ["F g h i j.", T2]]);
    expect(removed[0].place).toEqual({ afterTokenId: word(rowAt(deleted), "m"), beforeTokenId: null });
    expect(hasPresenterChoicesV2(rowAt(deleted, 1))).toBe(false);
    // Typed again in another row, it starts with no take there.
    const typed = retype(deleted, "p.", "p. A b c d e.", 1);
    expect(hasPresenterChoicesV2(rowAt(typed, 1))).toBe(false);
    expect(rowAt(typed).presenterRemoved).toEqual(removed);
  });

  it("a copied note or saved row starts with no choices and the original keeps them", () => {
    const base = twoTakes();
    const noteRow = structuredClone(rowAt(base));
    noteRow.plainDirection = true;
    for (const token of noteRow.tokens) token.spoken = false;
    const document: ScriptDocumentV2 = { ...docOf(rowOf(2, "k l m.")), stash: [{ id: fresh(), rows: [noteRow], supportingItems: [] }],
      stashOutline: [{ rowId: noteRow.id, kind: "note", parentRowId: null, sectionId: null }] };
    const placed = edit(document, { kind: "place_stash_rows", rowIds: [noteRow.id], destination: { sectionId: null, afterRowId: null, beforeRowId: rowAt(document).id } });
    expect(hasPresenterChoicesV2(rowAt(placed))).toBe(false);
    expect((placed.stash![0]!.rows[0] as NarrationBlockV2).presenterReadings).toEqual(noteRow.presenterReadings);
    expect(refused(document, { kind: "insert_stash_note_words", noteRowId: noteRow.id, rowId: rowAt(document).id, beforeTokenId: word(rowAt(document), "l") }))
      .toBe("STASH_NOTE_CONTENT_INVALID");

    // Sending the copy back would merge it into its note, so once it has a choice it stays a row.
    const copy = rowAt(placed);
    const chosen = change(placed, use(copy, "a", "e", T2, 0, 4));
    const returned = edit(chosen, { kind: "stash_rows", rowIds: [copy.id], bundleId: fresh() });
    const kept = returned.stash!.flatMap((bundle) => bundle.rows).find((row) => row.id === copy.id) as NarrationBlockV2;
    expect(saved(kept)).toEqual(["a-e: T2 0-4"]);
  });
});

describe("words added and removed around a choice", () => {
  it("a word typed in the middle does not shift the words after it", () => {
    // The count of words is the same again, but their positions are not.
    let document = retype(whole(), "c d", "c x d");
    document = retype(document, " h", "");
    const broken = split(document, "f");
    expect(narration(broken).map(byWord)).toEqual([
      ["a T1 0", "b T1 1", "c T1 2", "d T1 3", "e T1 4"], ["f T1 5", "g T1 6", "i T1 8", "j T1 9"],
    ]);
    expect(narration(broken).map(saved)).toEqual([["a-e: T1 0-4"], ["f-j: T1 5-9"]]);
    expect(saved(rowAt(rejoin(broken)))).toEqual(["a-j: T1 0-9"]);
  });

  it("two words of a row that share a mark are not mistaken for each other", () => {
    // Marks are short, so a long script will have such a pair somewhere.
    const seen = new Map<string, string>();
    let pair: [string, string] | undefined;
    for (let n = 1_000_000; !pair; n += 1) {
      const mark = presenterWordMarkV2(id(n));
      const twin = seen.get(mark);
      if (twin) pair = [twin, id(n)];
      seen.set(mark, id(n));
    }
    const document = start("a b c d e. F g h i j.");
    const row = rowAt(document);
    row.tokens[1]!.id = pair[0];
    row.tokens[5]!.id = pair[1];
    const chosen = change(document, use(row, "f", "j", T2, 0, 4));
    expect(byWord(rowAt(chosen))).toEqual(["f T2 0", "g T2 1", "h T2 2", "i T2 3", "j T2 4"]);
    expect(narration(split(chosen, "f")).map(saved)).toEqual([[], ["f-j: T2 0-4"]]);
    expect(saved(rowAt(change(chosen, use(row, "a", "e", T1, 0, 4))))).toEqual(["f-j: T2 0-4", "a-e: T1 0-4"]);
  });

  it("choosing part of an edited run leaves the right words on the rest", () => {
    const document = retype(whole(), " d", "");
    const chosen = change(document, use(rowAt(document), "f", "j", T2, 0, 4));
    expect(saved(rowAt(chosen))).toEqual(["a-e: T1 0-4", "f-j: T2 0-4"]);
    expect(byWord(rowAt(chosen))).toEqual(["a T1 0", "b T1 1", "c T1 2", "e T1 4", "f T2 0", "g T2 1", "h T2 2", "i T2 3", "j T2 4"]);
  });

  it("choosing the middle leaves both ends, and choosing the first take again makes one item", () => {
    const document = whole();
    const middle = change(document, use(rowAt(document), "d", "f", T2, 0, 2));
    expect(saved(rowAt(middle))).toEqual(["a-c: T1 0-2", "g-j: T1 6-9", "d-f: T2 0-2"]);
    const back = change(middle, use(rowAt(middle), "d", "f", T1, 3, 5));
    expect(saved(rowAt(back))).toEqual(["a-j: T1 0-9"]);
    expect(rowAt(back).presenterReadings![0].id).toBe(rowAt(document).presenterReadings![0].id);
  });

  it("a choice for new words divides the run around them", () => {
    const document = retype(whole(), "e f", "e x y f");
    const chosen = change(document, use(rowAt(document), "x", "y", T2, 0, 1));
    expect(saved(rowAt(chosen))).toEqual(["a-e: T1 0-4", "f-j: T1 5-9", "x-y: T2 0-1"]);
  });

  it("a dash nobody says does not stand in the way", () => {
    // VERA counts a dash standing alone as a word (#1956, last comment).
    const document = start("a b — c d.");
    const row = rowAt(document);
    // The take was matched before the dash was typed: four words for five.
    const chosen = change(document, use(row, "a", "d", T1, 0, 3));
    expect(byWord(rowAt(chosen))).toEqual(["a T1 0", "b T1 1", "c T1 2", "d T1 3"]);
    // Matched with it, its position counts, and the words on each side are still one stretch of speech.
    const matched = change(document, use(row, "a", "d", T1, 0, 4));
    expect(byWord(rowAt(matched)).at(-1)).toBe("d T1 4");
    const dash = row.tokens[2]!.id;
    expect(refused(matched, { kind: "edit_presenter_choices", changes: [{ kind: "set_cut", rowId: row.id, id: fresh(),
      at: { tokenId: word(row, "c"), fromReadingId: T1, toReadingId: T1 }, keptJumpCut: true }] })).toBe("PRESENTER_CUT_STALE");
    // Left behind when its sentence is deleted, it does not keep the sentence alive.
    const two = start("a b. F g —");
    const both = change(two, use(rowAt(two), "f", "g", T2, 0, 1));
    const deleted = retype(both, "F g ", "");
    expect(rowAt(deleted).presenterRemoved).toHaveLength(1);
    expect(dash).toBeTruthy();
  });

  it("needs to be told which word is which when the numbers differ", () => {
    const document = start("a b c d.");
    const row = rowAt(document);
    const short = use(row, "a", "d", T1, 0, 2);
    expect(refused(document, { kind: "edit_presenter_choices", changes: [short] })).toBe("PRESENTER_WORDS_UNMATCHED");
    const told = change(document, { ...short, to: 4, wordIds: [word(row, "a"), word(row, "b"), null, word(row, "c"), word(row, "d")] } as PresenterChoiceChangeV2);
    expect(byWord(rowAt(told))).toEqual(["a T1 0", "b T1 1", "c T1 3", "d T1 4"]);
    expect(refused(document, { kind: "edit_presenter_choices", changes: [{ ...short, wordIds: [word(row, "b"), word(row, "a"), null] } as PresenterChoiceChangeV2] }))
      .toBe("PRESENTER_WORDS_STALE");
  });

  it("the saved run is the one the sentence rules expect", () => {
    const original = start("a b c d e. F g h i j.");
    const words = presenterWords(rowAt(original));
    const document = whole("a b c d e. F g h i j.");
    const outcome = (current: ScriptDocumentV2) => {
      const script = presenterScript(narration(current));
      const uses = narration(current).flatMap((row) => (row.presenterReadings ?? []).map((item) =>
        ({ readingId: item.readingId, words, from: item.words.from, to: item.words.to })));
      return script.sentences.map((sentence) => matchPresenterSentence(script, sentence, uses).kind);
    };
    expect(outcome(document)).toEqual(["matches", "matches"]);
    expect(outcome(retype(document, "h", "x"))).toEqual(["matches", "changed"]);
    expect(outcome(split(document, "f"))).toEqual(["matches", "matches"]);
    expect(outcome(split(document, "d"))).toEqual(["matches", "matches", "matches"]);
  });
});

describe("the command", () => {
  it("holds a list of changes that is one Undo, and Redo repeats it", () => {
    const document = start("a b c d e. F g h i j.");
    const row = rowAt(document);
    const session = createRowEditSessionV2(document);
    const take = id(71_000);
    const result = session.apply({ kind: "edit_presenter_choices", changes: [
      use(row, "a", "e", T1, 0, 4), use(row, "f", "j", T2, 0, 4, "suggestion"),
      { kind: "set_cut", rowId: row.id, id: fresh(), at: { tokenId: word(row, "f"), fromReadingId: T1, toReadingId: T2 }, flag: { note: "", clearedTiming: true } },
      { kind: "set_pickup", rowId: row.id, id: fresh(), words: run(row, "a", "e"), note: "slower" },
      { kind: "set_shortlist", rowId: row.id, takeId: take, shortlisted: true },
    ] });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const chosen = rowAt(session.document);
    expect(chosen).toMatchObject({
      presenterReadings: [{ chosenBy: "editor" }, { chosenBy: "suggestion" }], presenterShortlist: [{ id: take }],
      presenterCuts: [{ flag: { note: "", clearedTiming: true } }], presenterPickups: [{ note: "slower" }],
    });
    // Narration audio is made for a row version; choosing a take must not make it stale.
    expect(chosen.version).toBe(row.version);
    expect(session.undoDepth).toBe(1);
    session.undo();
    expect(rowAt(session.document)).toEqual(row);
    session.redo();
    expect(rowAt(session.document)).toEqual(chosen);
  });

  it("clears everything back to the row's original bytes", () => {
    const document = start("a b c d e. F g h i j.");
    const row = rowAt(document);
    const pickup = fresh();
    const at = { tokenId: word(row, "f"), fromReadingId: T1, toReadingId: T2 };
    const take = fresh();
    const full = change(document, use(row, "a", "e", T1, 0, 4), use(row, "f", "j", T2, 0, 4),
      { kind: "set_cut", rowId: row.id, id: fresh(), at, keptJumpCut: true, flag: { note: "x", clearedTiming: false } },
      { kind: "set_pickup", rowId: row.id, id: pickup, words: run(row, "a", "b"), note: "" },
      { kind: "set_shortlist", rowId: row.id, takeId: take, shortlisted: true });
    const cut = fresh();
    const cleared = change(full,
      { kind: "set_cut", rowId: row.id, id: cut, at, flag: null }, { kind: "set_cut", rowId: row.id, id: cut, at, keptJumpCut: false },
      { kind: "clear_pickup", rowId: row.id, id: pickup }, { kind: "set_shortlist", rowId: row.id, takeId: take, shortlisted: false },
      { kind: "clear_readings", rowId: row.id, words: run(row, "a", "j") });
    expect(JSON.stringify(rowAt(cleared))).toBe(JSON.stringify(row));
  });

  it("replacing a reading or moving the cut clears that cut's flag and no other", () => {
    const text = "a b c d e. F g h i j. K l m.";
    const document = start(text);
    const row = rowAt(document);
    const T3 = id(70_004);
    const flag = { note: "", clearedTiming: false };
    const at = (name: string, fromReadingId: string, toReadingId: string) => ({ tokenId: word(row, name), fromReadingId, toReadingId });
    const flagged = change(document, use(row, "a", "e", T1, 0, 4), use(row, "f", "j", T2, 0, 4), use(row, "k", "m", T1S2, 0, 2),
      { kind: "set_cut", rowId: row.id, id: fresh(), at: at("f", T1, T2), flag }, { kind: "set_cut", rowId: row.id, id: fresh(), at: at("k", T2, T1S2), flag });
    const cutsAt = (current: ScriptDocumentV2) => (rowAt(current).presenterCuts ?? []).map((cut) => bare(row.tokens.find((token) => token.id === cut.at.tokenId)!.value));
    expect(cutsAt(flagged)).toEqual(["f", "k"]);
    expect(cutsAt(change(flagged, use(row, "a", "e", T3, 0, 4)))).toEqual(["k"]);
    expect(cutsAt(change(flagged, use(row, "f", "j", T3, 0, 4)))).toEqual([]);
    // The cut moves two words later.
    expect(cutsAt(change(flagged, use(row, "f", "g", T1, 5, 6)))).toEqual(["k"]);
    // Choosing the same words again changes nothing.
    expect(cutsAt(change(flagged, use(row, "a", "e", T1, 0, 4)))).toEqual(["f", "k"]);
  });

  it("a flag on the first word of a row belongs to the edit between rows", () => {
    const first = rowOf(1, "a b.");
    const second = rowOf(2, "f g.");
    const document = docOf(first, second);
    const chosen = change(document, use(first, "a", "b", T1, 0, 1), use(second, "f", "g", T2, 0, 1), { kind: "set_cut", rowId: second.id, id: fresh(),
      at: { tokenId: word(second, "f"), fromReadingId: T1, toReadingId: T2 }, flag: { note: "", clearedTiming: false } });
    const cut = rowAt(chosen, 1).presenterCuts![0];
    // Moved away it does not apply, but it is not lost; moved back it applies again.
    const moved = edit(chosen, { kind: "move_rows", rowIds: [first.id], destination: { sectionId: null, afterRowId: second.id, beforeRowId: null } });
    expect(rowAt(moved).presenterCuts).toEqual([cut]);
    expect(presenterCutAppliesV2(moved, cut)).toBe(false);
    const back = edit(moved, { kind: "move_rows", rowIds: [first.id], destination: { sectionId: null, afterRowId: null, beforeRowId: second.id } });
    expect(presenterCutAppliesV2(back, cut)).toBe(true);
    // Changing the row above ends it.
    expect(rowAt(change(chosen, use(first, "a", "b", T2, 0, 1)), 1).presenterCuts).toBeUndefined();
  });

  it("trimming an accepted reading asks about the new cut again; a row break does not", () => {
    const document = start();
    const row = rowAt(document);
    const accepted = change(document, { ...use(row, "a", "j", T1, 0, 9), timingAccepted: true } as PresenterChoiceChangeV2);
    expect(narration(split(accepted, "f")).map((item) => item.presenterReadings![0].timingAccepted)).toEqual([true, true]);
    const trimmed = change(accepted, use(row, "f", "j", T2, 0, 4));
    expect(rowAt(trimmed).presenterReadings![0]).not.toHaveProperty("timingAccepted");
    const again = change(trimmed, { kind: "accept_timing", rowId: row.id, id: rowAt(trimmed).presenterReadings![0].id, accepted: true });
    expect(rowAt(again).presenterReadings![0].timingAccepted).toBe(true);
  });

  it("refuses inexact, stale and unsafe changes with nothing saved", () => {
    const document = twoTakes();
    const row = rowAt(document);
    const send = (value: unknown) => refused(document, { kind: "edit_presenter_choices", changes: [value] } as RowEditCommandV2);
    const good = use(row, "a", "e", T2, 0, 4);
    for (const bad of [{ ...good, extra: 1 }, { ...good, from: 5 }, { ...good, chosenBy: "vera" }, { ...good, readingId: "T1" }, { ...good, timingAccepted: false },
      { kind: "set_pickup", rowId: row.id, id: fresh(), words: run(row, "a", "b"), note: "x".repeat(501) }, { kind: "unknown", rowId: row.id }]) {
      expect(send(bad)).toBe("ROW_COMMAND_INVALID");
    }
    expect(refused(document, { kind: "edit_presenter_choices", changes: [] })).toBe("ROW_COMMAND_INVALID");
    expect(send({ ...good, words: { startTokenId: fresh(), endTokenId: word(row, "e") } })).toBe("PRESENTER_WORDS_STALE");
    expect(send({ ...good, id: row.id })).toBe("PRESENTER_CHOICE_ID_DUPLICATE");
    expect(send({ ...good, rowId: fresh() })).toBe("PRESENTER_ROW_INVALID");
    expect(send({ kind: "set_cut", rowId: row.id, id: fresh(), at: { tokenId: word(row, "f"), fromReadingId: T2, toReadingId: T1 }, keptJumpCut: true })).toBe("PRESENTER_CUT_STALE");
    expect(send({ kind: "set_cut", rowId: row.id, id: fresh(), at: { tokenId: word(row, "f"), fromReadingId: T1, toReadingId: T2 }, coverPayloadId: fresh() })).toBe("PRESENTER_COVER_NOT_FOUND");
    expect(refused(document, { kind: "create_row", row: { ...structuredClone(row), id: fresh() }, destination: { sectionId: null, afterRowId: row.id, beforeRowId: null } }))
      .toBe("ROW_COMMAND_INVALID");
  });
});

describe("no row edit drops a choice", () => {
  const full = () => {
    const document = twoTakes();
    const row = rowAt(document);
    return change(document, { kind: "set_pickup", rowId: row.id, id: fresh(), words: run(row, "d", "g"), note: "again" },
      { kind: "set_shortlist", rowId: row.id, takeId: id(71_001), shortlisted: true });
  };

  it("divides a pickup at a row break and puts it back together", () => {
    const document = full();
    const broken = split(document, "f");
    expect(narration(broken).map((row) => row.presenterPickups!.map((item) => [item.note, item.words.wordMarks.length / 4]))).toEqual([[["again", 2]], [["again", 2]]]);
    // A shortlisted take read both halves.
    expect(narration(broken).map((row) => row.presenterShortlist)).toEqual([[{ id: id(71_001) }], [{ id: id(71_001) }]]);
    const joined = rowAt(rejoin(broken));
    expect(joined.presenterPickups).toEqual(rowAt(document).presenterPickups);
    expect(joined.presenterShortlist).toEqual([{ id: id(71_001) }]);
  });

  it("two separate pickups stay two when their rows are joined", () => {
    const document = docOf(rowOf(1, "a b."), rowOf(2, "f g."));
    const marked = change(document, ...[0, 1].map((index): PresenterChoiceChangeV2 => {
      const row = rowAt(document, index);
      return { kind: "set_pickup", rowId: row.id, id: fresh(), words: { startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[1]!.id }, note: "" };
    }));
    expect(rowAt(rejoin(marked)).presenterPickups).toHaveLength(2);
  });

  it("joining selected words moves only their choices, either way", () => {
    const base = full();
    const document = docOf(rowOf(2, "k l m."), rowAt(base), rowOf(3, "n o p."));
    const row = rowAt(document, 1);
    const up = edit(document, { kind: "join_rows", rowId: row.id, direction: "previous", words: run(row, "a", "c") });
    expect(narration(up).map(saved)).toEqual([["a-c: T1 0-2"], ["d-e: T1 3-4", "f-j: T2 0-4"], []]);
    const down = edit(document, { kind: "join_rows", rowId: row.id, direction: "next", words: run(row, "h", "j") });
    expect(narration(down).map(saved)).toEqual([[], ["a-e: T1 0-4", "f-g: T2 0-1"], ["h-j: T2 2-4"]]);
  });

  it("selected words sent to Stash stay a full row and take their choices", () => {
    const document = full();
    const row = rowAt(document);
    const stashed = edit(document, { kind: "stash_selected_words", rowId: row.id, words: run(row, "f", "j"), bundleId: fresh(), stashRowId: fresh() });
    expect(stashed.stashOutline![0]!.kind).toBe("row");
    expect(saved(stashed.stash![0]!.rows[0] as NarrationBlockV2)).toEqual(["f-j: T2 0-4"]);
    expect(saved(rowAt(stashed))).toEqual(["a-e: T1 0-4"]);
  });

  it("a row with choices is not blank: it cannot turn into a picture row", () => {
    const document = full();
    const row = rowAt(document);
    const wall = (current: ScriptDocumentV2): RowEditCommandV2 =>
      ({ kind: "add_visual_to_wordless_row", rowId: rowAt(current).id, payloadId: fresh(), slotId: fresh(), visualType: "wall_of_text" });
    const clear = (current: ScriptDocumentV2): RowEditCommandV2 => ({ kind: "edit_narration_text", rowId: row.id,
      startOffset: 0, endOffset: rowAt(current).text.length, insertedText: "", editId: fresh() });
    const cleared = edit(document, clear(document));
    expect(refused(cleared, wall(cleared))).toBe("WORDLESS_PROMOTION_UNSAFE");
  });

  it("clearing the words of a row with two pictures keeps its choices in the nearest row, and Undo brings them back", () => {
    const base = twoTakes();
    const chosen = rowAt(base);
    const marked = change(base, { kind: "set_pickup", rowId: chosen.id, id: fresh(), words: run(chosen, "a", "e"), note: "slower" },
      { kind: "set_cut", rowId: chosen.id, id: fresh(), at: { tokenId: word(chosen, "f"), fromReadingId: T1, toReadingId: T2 },
        flag: { note: "breath", clearedTiming: false } });
    const target = structuredClone(rowAt(marked));
    const clear = (current: ScriptDocumentV2): RowEditCommandV2 => {
      const row = narration(current).find((item) => item.id === target.id)!;
      return { kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: row.text.length, insertedText: "", editId: fresh() };
    };
    const [first, second] = [still(60_000, "one"), still(60_010, "two")];
    second.relation = { kind: "sequential" };
    second.boundaryBefore = { kind: "spoken_word", anchor: { blockId: target.id, tokenId: word(target, "c"), affinity: "before", quotedWord: "c", anchorVersion: 1 } };
    target.primaryVisualSequence!.slots = [first, second];

    const pictures = docOf(rowOf(2, "k l m."), target);
    expect(validateScriptDocumentV2(pictures).valid).toBe(true);
    const session = createRowEditSessionV2(pictures);
    const result = session.apply(clear(pictures));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(serializeAuthoringDocumentV2(result.document)).toBe(JSON.stringify(result.document));
    expect(result.document.activeDraft.blocks[1]).toMatchObject({ type: "visual_only", id: target.id, additionalVisuals: [{}] });
    const kept = rowAt(result.document).presenterRemoved!;
    expect(kept.map((entry) => entry.text)).toEqual(["a b c d e.", "F g h i j."]);
    expect(kept.flatMap((entry) => entry.readings)).toEqual(target.presenterReadings);
    expect(kept.flatMap((entry) => entry.pickups ?? [])).toEqual(target.presenterPickups);
    expect(kept.flatMap((entry) => entry.cuts ?? [])).toEqual(target.presenterCuts);
    expect(kept[0].place).toEqual({ afterTokenId: word(rowAt(pictures), "m"), beforeTokenId: null });
    expect(session.undo().document.activeDraft).toEqual(pictures.activeDraft);
    expect(session.redo().document.activeDraft).toEqual(result.document.activeDraft);

    // Nowhere to keep them, or a shortlist, which no other row can keep: refused with a reason, nothing changed.
    const alone = docOf(target);
    expect(refused(alone, clear(alone))).toBe("PRESENTER_CHOICES_WOULD_BE_LOST");
    const pickupOnly = structuredClone(alone);
    delete rowAt(pickupOnly).presenterReadings;
    delete rowAt(pickupOnly).presenterCuts;
    expect(rowAt(pickupOnly).presenterPickups).toEqual(target.presenterPickups);
    expect(refused(pickupOnly, clear(pickupOnly))).toBe("PRESENTER_CHOICES_WOULD_BE_LOST");
    const listed = change(pictures, { kind: "set_shortlist", rowId: target.id, takeId: id(71_050), shortlisted: true });
    expect(refused(listed, clear(listed))).toBe("PRESENTER_CHOICES_WOULD_BE_LOST");
  });

  it("a whole-row edit from a page that does not know the choices is refused, in the script and in Stash", () => {
    const document = full();
    const row = rowAt(document);
    const forgetful = structuredClone(row);
    delete forgetful.presenterReadings;
    forgetful.notes = ["new note"];
    expect(refused(document, { kind: "edit_row", rowId: row.id, row: forgetful })).toBe("PRESENTER_CHOICES_WOULD_BE_LOST");
    const keeping = edit(document, { kind: "edit_row", rowId: row.id, row: { ...structuredClone(row), notes: ["new note"] } });
    expect(saved(rowAt(keeping))).toEqual(saved(row));
    const parked = edit(docOf(row, rowOf(2, "k l.")), { kind: "stash_rows", rowIds: [row.id], bundleId: fresh() });
    expect(refused(parked, { kind: "edit_row", rowId: row.id, row: forgetful })).toBe("PRESENTER_CHOICES_WOULD_BE_LOST");
  });

  it("names the row whenever a list goes missing", () => {
    const document = full();
    for (const field of ["presenterReadings", "presenterPickups", "presenterShortlist"] as const) {
      const after = structuredClone(document);
      delete rowAt(after)[field];
      expect(lostPresenterChoicesV2(document, after)?.blockId, field).toBe(rowAt(document).id);
    }
    expect(lostPresenterChoicesV2(document, structuredClone(document))).toBeNull();
  });
});

describe("saved scripts", () => {
  const repo = fileURLToPath(new URL("../../../", import.meta.url));
  const files = (directory: string): string[] => readdirSync(directory, { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? files(`${directory}/${entry.name}`) : entry.name.endsWith(".json") ? [`${directory}/${entry.name}`] : []);
  const documentsIn = (value: unknown): ScriptDocumentV2[] => {
    if (!value || typeof value !== "object") return [];
    if ((value as { schemaVersion?: unknown }).schemaVersion === "script-document/v2") return [value as ScriptDocumentV2];
    return Object.values(value).flatMap(documentsIn);
  };

  it("every script saved before this round-trips byte for byte, and an edit adds no choice list", () => {
    let opened = 0;
    let edited = 0;
    for (const file of files(`${repo}tests/data`)) {
      const text = readFileSync(file, "utf8");
      if (!text.includes("script-document/v2")) continue;
      for (const document of documentsIn(JSON.parse(text))) {
        const json = JSON.stringify(document);
        const result = deserializeAuthoringDocumentV2(json);
        if (!result.ok) continue;
        opened += 1;
        expect(serializeAuthoringDocumentV2(result.document), file).toBe(json);
        const row = document.activeDraft.blocks.find((block) => block.type === "narration" && block.state === "active" && block.tokens.length > 0);
        if (row?.type !== "narration") continue;
        const changed = apply(document, { kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: 0, insertedText: "New ", editId: fresh() });
        if (!changed.ok) continue;
        edited += 1;
        expect(JSON.stringify(changed.document), file).not.toContain("presenterRe");
      }
    }
    expect(opened).toBeGreaterThan(20);
    expect(edited).toBeGreaterThan(5);
  });

  it("the compiler gives the same events whether or not takes are chosen", () => {
    const input = JSON.parse(readFileSync(`${repo}tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json`, "utf8")) as
      { document: ScriptDocumentV2; dependencies: CompilerDependenciesV2 };
    const row = narration(input.document)[0]!;
    const spoken = row.tokens.filter((token) => token.spoken !== false);
    const chosen = change(input.document,
      { kind: "use_reading", rowId: row.id, id: fresh(), words: { startTokenId: spoken[0]!.id, endTokenId: spoken.at(-1)!.id },
        readingId: T1, from: 0, to: spoken.length - 1, chosenBy: "editor" },
      { kind: "set_pickup", rowId: row.id, id: fresh(), words: { startTokenId: spoken[0]!.id, endTokenId: spoken[0]!.id }, note: "again" });
    const plain = compileTimelineV2(input.document, input.dependencies);
    const compiled = compileTimelineV2(chosen, input.dependencies);
    if (!plain.ok || !compiled.ok) throw new Error(JSON.stringify([plain, compiled]).slice(0, 2000));
    expect(compiled.manifest.events.length).toBeGreaterThan(0);
    expect(compiled.manifest.events).toEqual(plain.manifest.events);
    expect(compiled.report.status).toBe(plain.report.status);
  });

  it("a chosen word that is gone is neither an error nor a warning", () => {
    const document = twoTakes();
    const row = rowAt(document);
    const words = row.presenterReadings![0].words;
    const gone = structuredClone(document);
    rowAt(gone).presenterReadings![0].words = { ...words, startTokenId: fresh(), wordMarks: `${presenterWordMarkV2(fresh())}${words.wordMarks.slice(4)}` };
    expect(validateScriptDocumentV2(gone)).toEqual(validateScriptDocumentV2(document));
    const edited = retype(gone, "g", "x");
    expect(rowAt(edited).presenterReadings).toEqual(rowAt(gone).presenterReadings);
    // Nothing left of it: a row break leaves it on its row, and joining takes it along.
    const lost = structuredClone(gone);
    rowAt(lost).presenterReadings![0].words.wordMarks = "zzzz".repeat(5);
    const broken = split(lost, "f");
    expect(rowAt(broken).presenterReadings).toHaveLength(1);
    expect(rowAt(rejoin(broken)).presenterReadings).toHaveLength(2);
  });

  it("refuses unmarked words and repeated IDs", () => {
    const document = twoTakes();
    const spoil = (edit: (items: PresenterReadingChoiceV2[]) => void) => {
      const copy = structuredClone(document);
      edit(rowAt(copy).presenterReadings!);
      const result = deserializeAuthoringDocumentV2(JSON.stringify(copy));
      return result.ok ? "ok" : result.diagnostics[0]!.code;
    };
    expect(spoil((items) => { items[0]!.words.to = 5; })).toBe("PRESENTER_CHOICES_INVALID");
    expect(spoil((items) => { items[1]!.id = items[0]!.id; })).toBe("PRESENTER_CHOICES_INVALID");
    expect(spoil((items) => { items.length = 0; })).toBe("SCHEMA_INVALID");
  });

  it("300 sentences with a take chosen for each stay under the build limit, in one quick command", () => {
    const LIMIT = 524_288; // packages/project-builds/migrations/001_project_builds.sql
    const uuid = () => crypto.randomUUID();
    const vocabulary = "the harbor gate opened at dawn while the ferry crew argued about a bell nobody could explain".split(" ");
    const script = (sentenceWords: number): ScriptDocumentV2 => docOf(...Array.from({ length: 100 }, (_, index): NarrationBlockV2 => {
      const row = rowOf(1, Array.from({ length: 3 }, (_unused, sentence) => Array.from({ length: sentenceWords }, (_word, at) =>
        vocabulary[(index * 7 + sentence * 3 + at) % vocabulary.length]).join(" ") + ".").join(" "));
      const sequence = row.primaryVisualSequence!;
      return { ...row, id: uuid(), orderKey: `row-${uuid()}`, tokens: row.tokens.map((token) => ({ ...token, id: uuid() })),
        primaryVisualSequence: { ...sequence, id: uuid(), slots: sequence.slots.map((slot) => ({ ...slot, id: uuid() })) } };
    }));
    const choose = (document: ScriptDocumentV2, size: number) => narration(document).flatMap((row) => [0, 1, 2].map((sentence): PresenterChoiceChangeV2 => ({
      kind: "use_reading", rowId: row.id, id: uuid(), readingId: uuid(), from: 0, to: size - 1, chosenBy: "suggestion",
      words: { startTokenId: row.tokens[sentence * size]!.id, endTokenId: row.tokens[(sentence + 1) * size - 1]!.id },
    })));
    const bytes = (document: ScriptDocumentV2) => Buffer.byteLength(JSON.stringify(document));

    const long = script(12);
    const began = performance.now();
    const chosen = change(long, ...choose(long, 12));
    expect(performance.now() - began).toBeLessThan(5_000);
    expect(narration(chosen).every((row) => row.presenterReadings?.length === 3)).toBe(true);
    expect(bytes(chosen)).toBeLessThan(LIMIT);

    // Ten-word sentences leave room for a shortlist everywhere, 60 flags and 40 pickups with notes.
    const document = script(10);
    const takes = choose(document, 10);
    const extras = narration(document).flatMap((row, index): PresenterChoiceChangeV2[] => {
      const [left, right] = takes.slice(index * 3, index * 3 + 2) as { readingId: string }[];
      return [
        { kind: "set_shortlist", rowId: row.id, takeId: uuid(), shortlisted: true }, { kind: "set_shortlist", rowId: row.id, takeId: uuid(), shortlisted: true },
        ...(index < 60 ? [{ kind: "set_cut" as const, rowId: row.id, id: uuid(), flag: { note: "check the breath here", clearedTiming: true },
          at: { tokenId: row.tokens[10]!.id, fromReadingId: left!.readingId, toReadingId: right!.readingId } }] : []),
        ...(index < 40 ? [{ kind: "set_pickup" as const, rowId: row.id, id: uuid(), note: "say the name more slowly next time",
          words: { startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[9]!.id } }] : []),
      ];
    });
    expect(bytes(change(document, ...takes, ...extras))).toBeLessThan(LIMIT);
  });
});
