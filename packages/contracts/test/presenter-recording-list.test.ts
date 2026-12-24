import { describe, expect, it } from "vitest";

import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import { presenterEntryQuestionsV2, presenterEntryWordsV2 } from "../src/presenter-recording-list.js";
import type { PresenterRecordingEntryV2, PresenterRecordingStatusV2 } from "../src/presenter-recording-status.js";
import { docOf, id, narration, rowOf } from "./support/row-direction-examples-v2.js";

const rows = (document: ScriptDocumentV2): NarrationBlockV2[] => narration(document);
const token = (document: ScriptDocumentV2, value: string, row = 0) => rows(document)[row]!.tokens.find((one) => one.value.startsWith(value))!.id;
const entry = (document: ScriptDocumentV2, kind: PresenterRecordingEntryV2["kind"], from: string, to: string, row = 0): PresenterRecordingEntryV2 => ({
  kind, sectionId: null, rowId: rows(document)[row]!.id, startTokenId: token(document, from, row), endTokenId: token(document, to, row),
  sentences: 1, picture: "on_camera", hasTakes: true, pickups: [], cutaway: null,
});
const status = (entries: PresenterRecordingEntryV2[], sentence: object = {}): PresenterRecordingStatusV2 => ({
  nothingRecorded: false, entries, sections: [], removed: [], pickupsWithoutWords: [], unreadableRowIds: [],
  sentences: entries.map(({ startTokenId }) => ({ startTokenId, readings: [], changedTokenIds: [], availability: null, text: "", ...sentence })),
}) as unknown as PresenterRecordingStatusV2;

describe("the words of a Recording list entry", () => {
  it("quotes only its own words, without stage directions", () => {
    const document = docOf(rowOf(1, "a b c [looks up] d e. f g."));
    for (const one of rows(document)[0]!.tokens) if (/^\[|\]$/u.test(one.value)) one.spoken = false;
    const words = (from: string, to: string) => presenterEntryWordsV2(document, status([entry(document, "video_missing", from, to)]))[0];
    expect(words("b", "e")).toEqual({ quote: "b c d e.", changed: [], availability: null });
    expect(words("f", "g")!.quote).toBe("f g.");
  });

  it("marks words that changed side by side as one part, without the punctuation round them", () => {
    const document = docOf(rowOf(1, "a “b c, d” e f."));
    const changedTokenIds = ["“b", "c,", "d”", "f."].map((value) => token(document, value));
    const [words] = presenterEntryWordsV2(document, status([entry(document, "changed", "a", "f.")], { changedTokenIds, availability: "offline" }));
    expect(words!.changed.map(([from, to]) => words!.quote.slice(from, to))).toEqual(["b c, d", "f"]);
    expect(words!.availability).toBe("offline");
  });
});

it("marks a changed sign or accent, not only the letters and figures beside it", () => {
  for (const value of ["¥7", "-5", "5°", "C++", "@3", "cafe\u0301"]) {
    const document = docOf(rowOf(1, `a (${value}), b.`));
    const changedTokenIds = [token(document, "(")];
    const [words] = presenterEntryWordsV2(document, status([entry(document, "changed", "a", "b.")], { changedTokenIds }));
    expect(words!.changed.map(([from, to]) => words!.quote.slice(from, to))).toEqual([value]);
  }
});

describe("what History is asked", () => {
  const then = docOf(rowOf(1, "a b c d e. f g h."));
  const recorded = new Map([[id(72_001), { revision: 4, document: then }]]);
  const reworded = (value: string) => {
    const document = structuredClone(then), row = rows(document)[0]!, at = row.tokens[1]!;
    Object.assign(at, { value });
    row.text = row.text.replace(" b ", ` ${value} `);
    return document;
  };

  it("dates a changed sentence by its own words, whatever happens beside it", () => {
    const now = reworded("x");
    const [question] = presenterEntryQuestionsV2(now, status([entry(now, "changed", "a", "e.")],
      { text: "a x c d e.", readings: [{ analysisId: id(72_001) }] }), recorded);
    expect(question!.after).toBe(4);
    expect(question!.asNow(rows(then))).toBe(false);
    expect(question!.asNow(rows(reworded("y")))).toBe(false);
    expect(question!.asNow(rows(now))).toBe(true);
    const beside = structuredClone(now);
    rows(beside)[0]!.tokens.at(-1)!.value = "z.";
    expect(question!.asNow(rows(beside))).toBe(true);
    expect(question!.asNow([])).toBe(false);
  });

  it("is not stopped by a damaged row that is left out of the script", () => {
    const now = docOf(rowOf(1, "a b c d e. f g h."), rowOf(2, "k l m."), rowOf(3, "n o p."));
    const left = rows(now)[2]!;
    left.state = "excluded";
    left.tokens[1]!.spoken = false;
    expect(presenterEntryQuestionsV2(now, status([entry(now, "never_recorded", "k", "m.", 1)]), recorded)).toHaveLength(1);
  });

  it("asks when a passage was added only if no recorded script had any of its words", () => {
    const now = docOf(rowOf(1, "a b c d e. f g h."), rowOf(2, "k l m."));
    const list = status([entry(now, "never_recorded", "a", "h."), entry(now, "never_recorded", "k", "m.", 1)]);
    const questions = presenterEntryQuestionsV2(now, list, recorded);
    expect(questions.map((question) => question.entry.rowId)).toEqual([rows(now)[1]!.id]);
    expect([questions[0]!.asNow(rows(then)), questions[0]!.asNow(rows(now))]).toEqual([false, true]);
    expect(presenterEntryQuestionsV2(now, list, new Map())).toEqual([]);
  });
});
