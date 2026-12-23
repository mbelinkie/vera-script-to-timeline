import { describe, expect, it } from "vitest";

import { createRowEditSessionV2, type RowEditCommandV2 } from "../src/authoring-v2.js";
import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import {
  matchPresenterSentence, presenterScript, presenterWords, reattachRemovedSentences, sameSpokenWords, spokenWords,
  type PresenterReadingUse, type PresenterReadingWord,
} from "../src/presenter-sentences.js";
import { exportPrompter } from "../src/prompter-export.js";
import { docOf, id, narration, rowOf } from "./support/row-direction-examples-v2.js";
import { exampleReadings, recordingsExample } from "./support/presenter-recordings-example.js";

const edit = (document: ScriptDocumentV2, command: RowEditCommandV2): ScriptDocumentV2 => {
  const result = createRowEditSessionV2(document).apply(command);
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return result.document;
};

let edits = 0;
/** Replace one piece of a row's text through the ordinary editing command. */
const retype = (document: ScriptDocumentV2, from: string, to: string, rowIndex = 0): ScriptDocumentV2 => {
  const row = narration(document)[rowIndex]!;
  const startOffset = row.text.indexOf(from);
  expect(startOffset).toBeGreaterThanOrEqual(0);
  edits += 1;
  return edit(document, {
    kind: "edit_narration_text", rowId: row.id, startOffset, endOffset: startOffset + from.length,
    insertedText: to, editId: id(900_000 + edits),
  });
};

const reading = (readingId: string, words: readonly PresenterReadingWord[], from = 0, to = words.length - 1): PresenterReadingUse =>
  ({ readingId, words, from, to });
const wordsOf = (document: ScriptDocumentV2, rowIndex = 0) => presenterWords(narration(document)[rowIndex]!);

const outcomes = (document: ScriptDocumentV2, ...uses: PresenterReadingUse[]): string[] => {
  const script = presenterScript(narration(document));
  return script.sentences.map((sentence) => {
    const match = matchPresenterSentence(script, sentence, uses);
    return match.kind === "matches"
      ? match.pieces.map((piece) => `${piece.readingId} ${piece.from}-${piece.to}`).join(" + ") : match.kind;
  });
};
const texts = (...rows: NarrationBlockV2[]) =>
  presenterScript(rows).sentences.map((sentence) => sentence.words.map((word) => word.text).join(" "));

const TWO = "Ants build cities every evening. Foxes guard hills in January.";
const ONE = "Ants build cities every evening foxes guard hills in January.";

describe("same spoken words", () => {
  // The cases of `test_passage_signature`, with the hyphen rule of recording status r6.3.
  it.each([
    ["Hello, WORLD!", "hello world", true],
    ["(on) Hello world", "(VO) hello world.", true],
    ["A  word", "a word", true],
    ["Café", "Cafe\u0301", true],
    ["we\u2019re", "we're", true],
    ["re\u2011sign", "re-sign", true],
    ["Hello - world", "hello world", true],
    ["in 2020—and", "in 2020, and", true],
    ["2020—2021", "2020 2021", false],
    ["3.5", "35", false],
    ["3.5", "3 5", false],
    [".5", "5", false],
    ["-.5", ".5", false],
    ["- 5", "5", false],
    ["5-", "5", false],
    ["-5", "5", false],
    ["+5", "5", false],
    ["\u22125", "5", false],
    ["1,000", "1000", false],
    ["3\u20135", "3 5", false],
    ["3 - 5", "3 5", false],
    ["3:5", "3 5", false],
    ["5%", "5", false],
    ["$5", "5", false],
    ["1/2", "1 2", false],
    ["a b", "ab", false],
    ["re-sign", "resign", false],
    ["we're", "were", false],
    ["a (different) word", "a word", false],
    ["A & B", "A B", false],
    ["A \u2212 B", "A B", false],
    // A hyphen between letters equals a space; one beside a number does not.
    ["well-known", "well known", true],
    ["mother-in-law", "Mother in law", true],
    ["F-16", "F 16", false],
    ["Mr. Fox", "mr fox", true],
    // Spacing never counts, around symbols and dashes or between a number and its unit.
    ["5%", "5 %", true],
    ["fell 5%, then", "fell 5 % then", true],
    ["$5", "$ 5", true],
    ["5€", "5 €", true],
    ["US$5", "US $ 5", true],
    ["-$5", "- $5", true],
    ["-$5", "$5", false],
    ["20°C", "20 °C", true],
    ["20°C", "20 ° C", true],
    ["20°C", "20 C", false],
    ["R&D", "R & D", true],
    ["R&D", "R D", false],
    ["#5", "# 5", true],
    ["1/2", "1 / 2", true],
    ["+5", "+ 5", true],
    ["-5", "- 5", true],
    ["\u22125", "\u2212 5", true],
    ["3\u20135", "3 \u2013 5", true],
    ["3-5", "3 \u2013 5", true],
    ["3 -5", "3 - 5", true],
    ["$3\u2013$5", "$3 \u2013 $5", true],
    ["$3\u2013$5", "$3 $5", false],
    ["2020\u20142021", "2020 \u2014 2021", true],
    ["F-16", "F - 16", true],
    ["5-", "5 -", true],
    ["10am", "10 am", true],
    ["3.5km", "3.5 km", true],
    // Before a letter a hyphen or dash is not said, whatever stands in front of it.
    ["in 2020\u2013and", "in 2020 \u2013 and", true],
    ["in 2020 - and", "in 2020, and", true],
    ["16-bit", "16 bit", true],
    // Inside a number a space still separates two numbers.
    ["3.5", "3. 5", false],
    ["1,000", "1, 000", false],
  ])("%s / %s: %s", (left, right, same) => {
    expect(sameSpokenWords(left, right)).toBe(same);
    expect(sameSpokenWords(right, left)).toBe(same);
  });

  it("says nothing for punctuation alone", () => {
    expect(spokenWords(" … — ! ")).toEqual([]);
  });
});

describe("sentence ranges", () => {
  it("keeps titles, initials and decimals inside a sentence", () => {
    expect(texts(rowOf(1, "Mr. Fox saw 3.5 million. J. Doe left, e.g. early. Why?"))).toEqual([
      "Mr. Fox saw 3.5 million.", "J. Doe left, e.g. early.", "Why?",
    ]);
  });

  it("ignores stage directions and counts only spoken words", () => {
    const [first, second] = presenterScript([rowOf(1, "One two. [pause here. wait] Three.")]).sentences;
    expect(first).toMatchObject({ startWord: 0, endWordExclusive: 2, spoken: ["one", "two"] });
    expect(second).toMatchObject({ startWord: 2, endWordExclusive: 3, spoken: ["three"] });
  });

  it("keeps meaningful punctuation that a finer tokenizer left between words", () => {
    const row = rowOf(1, "x");
    row.text = "It cost “$3.5” today.";
    row.tokens = [...row.text.matchAll(/[\p{L}\p{N}]+/gu)].map((match, index) => ({
      id: id(700 + index), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
    }));
    const words = presenterWords(row);
    expect(words.map((word) => word.text)).toEqual(["It", "cost", "“$3.", "5”", "today."]);
    const script = presenterScript([row]);
    expect(script.sentences.map((sentence) => sentence.spoken)).toEqual([spokenWords("it cost $3.5 today")]);
    expect(matchPresenterSentence(script, script.sentences[0]!, [reading("T1", words)]).kind).toBe("matches");
  });

  it("agrees with the prompter on every sentence", () => {
    const document = docOf(
      rowOf(1, "Mr. Fox saw 3.5 million. “Really?” they asked. [turn. to camera] Yes!"),
      rowOf(2, "No stop here"), rowOf(3, "Wait... — what? 5 left."),
    );
    const exported = exportPrompter(document, { includeBeatNumbers: false, includeSectionNavigation: false });
    expect(exported.ok, JSON.stringify(exported)).toBe(true);
    if (!exported.ok) return;
    expect(texts(...narration(document))).toEqual(exported.sidecar.beats.map((beat) => beat.expectedText));
  });
});

// Section 3 of the plan, first table: moved, split, merged, deleted.
describe("what an edit does to a recorded sentence", () => {
  const original = docOf(rowOf(1, TWO), rowOf(2, "Another row."));
  const words = wordsOf(original);
  const first = reading("T1", words, 0, 4);
  const second = reading("T2", words, 5, 9);

  it("sentence or row moved: the reading follows", () => {
    const moved = structuredClone(original);
    moved.activeDraft.blocks.reverse();
    expect(outcomes(moved, first, second)).toEqual(["not_linked", "T1 0-4", "T2 5-9"]);

    // The second sentence is cut into its own row, moved up and joined again in front.
    const split = edit(original, {
      kind: "split_row", rowId: narration(original)[0]!.id, newRowId: id(5000), at: { beforeTokenId: words[5]!.wordId },
    });
    [split.activeDraft.blocks[0], split.activeDraft.blocks[1]] = [split.activeDraft.blocks[1]!, split.activeDraft.blocks[0]!];
    const swapped = edit(split, {
      kind: "join_rows", rowId: narration(original)[0]!.id, direction: "previous", destinationRowId: id(5000), words: null,
    });
    expect(narration(swapped)).toHaveLength(2);
    expect(outcomes(swapped, first, second)).toEqual(["T2 5-9", "T1 0-4", "not_linked"]);
    expect(outcomes(swapped, reading("T1", words))).toEqual(["T1 5-9", "T1 0-4", "not_linked"]);
  });

  it("split or joined with the same words: still recorded", () => {
    expect(outcomes(retype(original, "evening. Foxes", "evening, foxes"), first, second)[0]).toBe("T1 0-4 + T2 5-9");
    expect(outcomes(retype(original, "cities every", "cities. Every"), first, second).slice(0, 3))
      .toEqual(["T1 0-2", "T1 3-4", "T2 5-9"]);
  });

  it("words changed or partly deleted: every sentence touched has changed, the others have not", () => {
    expect(outcomes(retype(original, "cities", "towns"), first, second).slice(0, 2)).toEqual(["changed", "T2 5-9"]);
    expect(outcomes(retype(original, " cities", ""), first, second).slice(0, 2)).toEqual(["changed", "T2 5-9"]);
    expect(outcomes(retype(original, "evening. Foxes guard", "evening. Guard"), reading("T1", words)).slice(0, 2))
      .toEqual(["T1 0-4", "changed"]);
    expect(outcomes(retype(original, " every evening.", "."), reading("T1", words)).slice(0, 2))
      .toEqual(["changed", "T1 5-9"]);
    expect(outcomes(retype(original, "every evening. Foxes guard", "guard"), first, second)[0]).toBe("changed");
    // An added word changes the sentence too, at its edge or inside it.
    expect(outcomes(retype(original, "evening.", "evening again."), first, second).slice(0, 2)).toEqual(["changed", "T2 5-9"]);
  });

  it("a word deleted from the second half of a split leaves the first half recorded", () => {
    const unsplit = docOf(rowOf(1, ONE));
    const whole = reading("T1", wordsOf(unsplit));
    const split = retype(unsplit, "evening foxes", "evening. Foxes");
    expect(outcomes(retype(split, " Foxes", ""), whole)).toEqual(["T1 0-4", "changed"]);
    expect(outcomes(retype(split, " Foxes guard", ""), whole)).toEqual(["T1 0-4", "changed"]);
    expect(outcomes(retype(split, " guard", ""), whole)).toEqual(["T1 0-4", "changed"]);
    // From here alone, a word deleted at the end of the first half looks the
    // same. What is left there was still read word for word, so it may count.
    expect(outcomes(retype(split, " evening.", "."), whole)).toEqual(["T1 0-3", "changed"]);
    expect(outcomes(retype(split, " cities", ""), whole)).toEqual(["changed", "T1 5-9"]);
  });

  it("whole sentence deleted: its neighbours are untouched and nothing is linked", () => {
    const three = docOf(rowOf(1, `${TWO} Owls sleep late.`));
    const whole = reading("T1", wordsOf(three));
    const shorter = retype(three, " Foxes guard hills in January.", "");
    expect(outcomes(shorter, whole)).toEqual(["T1 0-4", "T1 10-12"]);
    expect(outcomes(shorter, reading("T2", wordsOf(three), 5, 9))).toEqual(["not_linked", "not_linked"]);
  });

  it("retyped after all IDs were lost: reattached only to a single identical sentence", () => {
    const sentencesOf = (...sentences: string[]) =>
      presenterScript(sentences.map((text, index) => rowOf(20 + index, text))).sentences;
    const removed = { id: "removed-1", text: "Foxes guard hills in January." };
    const only = sentencesOf("Something else.", "foxes guard hills, in January!");
    expect(reattachRemovedSentences([removed], only)).toEqual([{ removed, sentence: only[1] }]);
    expect(reattachRemovedSentences([removed], sentencesOf("Foxes guard hills in January. Foxes guard hills in January."))).toEqual([]);
    expect(reattachRemovedSentences([removed, { ...removed, id: "removed-2" }], only)).toEqual([]);
    expect(reattachRemovedSentences([removed], sentencesOf("Foxes guard hills in June."))).toEqual([]);
    expect(reattachRemovedSentences([{ text: "..." }], sentencesOf("—"))).toEqual([]);
  });

  it("the original deleted after its line was duplicated: the copy is not taken for a retyped line", () => {
    const removed = { text: "Foxes guard hills in January." };
    const beside = docOf(rowOf(1, removed.text), rowOf(3, removed.text));
    const before = new Set(narration(beside).flatMap((row) => row.tokens.map((token) => token.id)));
    const [copy] = presenterScript([rowOf(3, removed.text)]).sentences;
    const [retyped] = presenterScript([rowOf(4, removed.text)]).sentences;
    expect(reattachRemovedSentences([removed], [copy!], before)).toEqual([]);
    expect(reattachRemovedSentences([removed], [retyped!], before)).toEqual([{ removed, sentence: retyped }]);
    // With the copy still there, the retyped line is not the only one either.
    expect(reattachRemovedSentences([removed], [copy!, retyped!], before)).toEqual([]);
  });

  it("row duplicated or line repeated: the copy is never linked", () => {
    const copied = docOf(rowOf(1, TWO), rowOf(3, TWO));
    expect(outcomes(copied, first, second)).toEqual(["T1 0-4", "T2 5-9", "not_linked", "not_linked"]);
    const repeated = retype(original, "Foxes guard", "Ants build cities every evening. Foxes guard");
    expect(outcomes(repeated, first, second).slice(0, 3)).toEqual(["T1 0-4", "not_linked", "T2 5-9"]);
    // Deleting the recorded line leaves the copy unlinked, although it reads the same.
    expect(outcomes(docOf(rowOf(3, TWO)), first, second)).toEqual(["not_linked", "not_linked"]);
  });
});

// Section 3 of the plan, second table. Words 0-4 are a to e, 5-9 are f to j.
describe("worked examples", () => {
  const two = docOf(rowOf(1, TWO));
  const one = docOf(rowOf(1, ONE));
  const twoWords = wordsOf(two);
  const oneWords = wordsOf(one);
  const whole = reading("T1", oneWords);
  const split = retype(one, "evening foxes", "evening. Foxes");

  it("join, two takes: one sentence, two pieces", () => {
    const uses = [reading("T1", twoWords, 0, 4), reading("T2", twoWords, 5, 9)];
    expect(outcomes(two, ...uses)).toEqual(["T1 0-4", "T2 5-9"]);
    expect(outcomes(retype(two, "evening. Foxes", "evening, foxes"), ...uses)).toEqual(["T1 0-4 + T2 5-9"]);
  });

  it("join, one take: consecutive words of the same take", () => {
    const uses = [reading("T1 s1", twoWords.slice(0, 5)), reading("T1 s2", twoWords.slice(5))];
    expect(outcomes(retype(two, "evening. Foxes", "evening, foxes"), ...uses)).toEqual(["T1 s1 0-4 + T1 s2 0-4"]);
  });

  it("split: one reading spans both sentences, each word once", () => {
    expect(outcomes(one, whole)).toEqual(["T1 0-9"]);
    expect(outcomes(split, whole)).toEqual(["T1 0-4", "T1 5-9"]);
  });

  it("then choose Take 2 for the second half", () => {
    expect(outcomes(split, reading("T1", oneWords, 0, 4), reading("T2", oneWords, 5, 9))).toEqual(["T1 0-4", "T2 5-9"]);
  });

  it("row break after e, and rejoining", () => {
    const rowId = narration(one)[0]!.id;
    const broken = edit(one, { kind: "split_row", rowId, newRowId: id(6000), at: { beforeTokenId: oneWords[5]!.wordId } });
    expect(narration(broken)).toHaveLength(2);
    expect(outcomes(broken, whole)).toEqual(["T1 0-4", "T1 5-9"]);
    expect(outcomes(broken, reading("T1", oneWords, 0, 4), reading("T1", oneWords, 5, 9))).toEqual(["T1 0-4", "T1 5-9"]);
    const rejoined = edit(broken, {
      kind: "join_rows", rowId: id(6000), direction: "previous", destinationRowId: rowId, words: null,
    });
    expect(outcomes(rejoined, whole)).toEqual(["T1 0-9"]);
  });

  it("punctuation only: no difference", () => {
    expect(outcomes(retype(split, "evening.", "evening!"), whole)).toEqual(["T1 0-4", "T1 5-9"]);
    expect(outcomes(retype(one, "Ants build", "ANTS  “build”"), whole)).toEqual(["T1 0-9"]);
    // The same words with a stage direction added between them.
    const directed = rowOf(1, ONE.replace("build", "[look up] build"));
    directed.tokens.filter((token) => token.spoken !== false).forEach((token, index) => { token.id = oneWords[index]!.wordId; });
    directed.tokens.filter((token) => token.spoken === false).forEach((token, index) => { token.id = id(7000 + index); });
    expect(outcomes(docOf(directed), whole)).toEqual(["T1 0-9"]);
  });

  it("change word h after the split, then type it back", () => {
    const changed = retype(split, "hills", "valleys");
    expect(outcomes(changed, whole)).toEqual(["T1 0-4", "changed"]);
    expect(outcomes(retype(changed, "valleys", "hills"), whole)).toEqual(["T1 0-4", "T1 5-9"]);
  });

  it("change word b after the two-take join, then type it back", () => {
    const uses = [reading("T1", twoWords, 0, 4), reading("T2", twoWords, 5, 9)];
    const changed = retype(retype(two, "evening. Foxes", "evening, foxes"), "build", "raise");
    expect(outcomes(changed, ...uses)).toEqual(["changed"]);
    expect(outcomes(retype(changed, "raise", "build"), ...uses)).toEqual(["T1 0-4 + T2 5-9"]);
  });
});

describe("matching details", () => {
  it("accepts the script words or the words actually said", () => {
    const document = docOf(rowOf(1, TWO));
    const words: PresenterReadingWord[] = wordsOf(document).map((word) => ({ ...word, said: word.text }));
    words[2]!.said = "large towns";
    words[3]!.said = "";
    const take = reading("T1", words);
    expect(outcomes(document, take)).toEqual(["T1 0-4", "T1 5-9"]);
    const adapted = retype(document, "cities every", "large towns");
    expect(outcomes(adapted, take)).toEqual(["T1 0-4", "T1 5-9"]);
    // Joining it to a sentence that still follows the script keeps both.
    expect(outcomes(retype(adapted, "evening. Foxes", "evening, foxes"), take)).toEqual(["T1 0-9"]);
    expect(outcomes(retype(document, "cities", "villages"), take)).toEqual(["changed", "T1 5-9"]);
  });

  it("never mixes the script's wording with what was said", () => {
    const document = docOf(rowOf(1, "Take the red bus home."));
    const words: PresenterReadingWord[] = wordsOf(document).map((word) => ({ ...word, said: word.text }));
    words[2]!.said = "blue";
    words[3]!.said = "train";
    const take = reading("T1", words);
    const says = (from: string, to: string, ...uses: PresenterReadingUse[]) => outcomes(retype(document, from, to), ...uses);
    expect(outcomes(document, take)).toEqual(["T1 0-4"]);
    expect(says("red bus", "blue train", take)).toEqual(["T1 0-4"]);
    expect(says("red bus", "red train", take)).toEqual(["changed"]);
    expect(says("red bus", "blue bus", take)).toEqual(["changed"]);
    // Nor when one reading is used in two parts, as after a row break and rejoining.
    const parts = [reading("T1", words, 0, 2), reading("T1", words, 3, 4)];
    expect(outcomes(document, ...parts)).toEqual(["T1 0-2 + T1 3-4"]);
    expect(says("red bus", "blue train", ...parts)).toEqual(["T1 0-2 + T1 3-4"]);
    expect(says("red bus", "red train", ...parts)).toEqual(["changed"]);
    // Another take is another reading, with its own wording.
    expect(says("red bus", "red train", parts[0]!, { ...parts[1]!, readingId: "T2" })).toEqual(["T1 0-2 + T2 3-4"]);
  });

  it("does not take an unknown word for one that was said", () => {
    const document = docOf(rowOf(1, "Take the red bus home."));
    const words: PresenterReadingWord[] = wordsOf(document).map((word) => ({ ...word, said: word.text }));
    words[3]!.said = "train";
    delete words[2]!.said;
    expect(outcomes(document, reading("T1", words))).toEqual(["T1 0-4"]);
    expect(outcomes(retype(document, "bus", "train"), reading("T1", words))).toEqual(["changed"]);
  });

  it("each recorded sentence keeps its own wording when they are joined", () => {
    const document = docOf(rowOf(1, TWO));
    const words: PresenterReadingWord[] = wordsOf(document).map((word) => ({ ...word, said: word.text }));
    words[2]!.said = "towns";
    words[7]!.said = "valleys";
    const take = reading("T1", words);
    const adapted = retype(document, "hills", "valleys");
    expect(outcomes(adapted, take)).toEqual(["T1 0-4", "T1 5-9"]);
    expect(outcomes(retype(adapted, "evening. Foxes", "evening, foxes"), take)).toEqual(["T1 0-9"]);
  });

  it("does not count spacing in a recorded sentence", () => {
    for (const [tight, loose] of [["5%", "5 %"], ["$5", "$ 5"], ["20°C", "20 °C"], ["R&D", "R & D"], ["3–5", "3 – 5"], ["10am", "10 am"]] as const) {
      for (const [from, to] of [[tight, loose], [loose, tight]] as const) {
        const document = docOf(rowOf(1, `It fell ${from} today. Then it rose ${from}.`));
        expect(outcomes(retype(document, from, to), reading("T1", wordsOf(document))).map((outcome) => outcome.slice(0, 2)), `${from} to ${to}`)
          .toEqual(["T1", "T1"]);
      }
    }
  });

  it("treats a hyphen between letters as a space in both directions, and numbers strictly", () => {
    const hyphen = docOf(rowOf(1, "A well-known fox ate 3.5 pies."));
    const take = reading("T1", wordsOf(hyphen));
    const spaced = retype(hyphen, "well-known", "well known");
    expect(outcomes(spaced, take)).toEqual(["T1 0-5"]);
    expect(outcomes(retype(spaced, "well known", "well-known"), reading("T1", wordsOf(spaced)))).toEqual(["T1 0-6"]);
    expect(outcomes(retype(hyphen, "3.5", "35"), take)).toEqual(["changed"]);
  });

  it("does not count a dash as a word", () => {
    const document = docOf(rowOf(1, "Ants build — cities grow."));
    const take = reading("T1", wordsOf(document));
    expect(outcomes(retype(document, " —", ""), take)).toEqual(["T1 0-4"]);
    expect(outcomes(retype(document, "build — cities", "build. Cities"), take).map((outcome) => outcome.slice(0, 2)))
      .toEqual(["T1", "T1"]);
  });

  it("does not record words that no reading covers", () => {
    const document = docOf(rowOf(1, ONE));
    expect(outcomes(document, reading("T1", wordsOf(document), 0, 4))).toEqual(["changed"]);
  });

  it("ignores a dash that a row break or a change of take separates from its number", () => {
    const document = docOf(rowOf(1, "The count was — 5 foxes."));
    const words = wordsOf(document);
    const take = reading("T1", words);
    const broken = edit(document, {
      kind: "split_row", rowId: narration(document)[0]!.id, newRowId: id(6100), at: { beforeTokenId: words[4]!.wordId },
    });
    expect(outcomes(document, take)).toEqual(["T1 0-5"]);
    expect(outcomes(broken, take)).toEqual(["T1 0-3", "T1 4-5"]);
    expect(outcomes(document, reading("T1", words.slice(0, 4)), reading("T2", words.slice(4)))).toEqual(["T1 0-3 + T2 0-1"]);
  });

  it("does not ask for a recording of symbols alone", () => {
    expect(outcomes(docOf(rowOf(1, "Great job! 🎉")))).toEqual(["not_linked", "wordless"]);
    expect(spokenWords("🎉")).toEqual([]);
  });

  it("does not let an unrelated next sentence excuse a shortened one", () => {
    const document = docOf(rowOf(1, ONE), rowOf(2, "Something unrelated."));
    const shorter = retype(document, " foxes guard hills in January.", ".");
    expect(outcomes(shorter, reading("T1", wordsOf(document)))).toEqual(["changed", "not_linked"]);
  });

  it("reports a wordless sentence and refuses an impossible range", () => {
    const document = docOf(rowOf(1, "—"));
    expect(outcomes(document)).toEqual(["wordless"]);
    const words = wordsOf(docOf(rowOf(2, "One.")));
    expect(() => outcomes(docOf(rowOf(2, "One.")), reading("T1", words, 0, 1))).toThrow(RangeError);
  });
});

/** Retype words of the shared example, whose words are saved without their punctuation. A changed word gets a new ID. */
const reword = (document: ScriptDocumentV2, from: string, to: string, rowIndex = 0): ScriptDocumentV2 => {
  const edited = structuredClone(document);
  const row = narration(edited)[rowIndex]!;
  expect(row.text).toContain(from);
  row.text = row.text.replace(from, () => to);
  let old = row.tokens;
  row.tokens = [...row.text.matchAll(/[\p{L}\p{N}]+(?:\.\p{N}+)*/gu)].map((match) => {
    const kept = old.findIndex((token) => token.value === match[0]);
    const wordId = kept < 0 ? id(950_000 + (edits += 1)) : old[kept]!.id;
    old = old.slice(kept + 1);
    return { id: wordId, value: match[0], startOffset: match.index, endOffset: match.index + match[0].length };
  });
  return edited;
};

describe("the shared recordings example", () => {
  const { script, rewordedScript } = recordingsExample;
  const first = exampleReadings(1);
  const second = exampleReadings(2);

  it("every full reading matches the script it was analysed against", () => {
    expect(texts(...narration(script))).toEqual([
      "The harbor gate opened at dawn.", "It cost 3.5 million dollars.", "Nobody could explain the bell.", "The ferry left empty.",
    ]);
    expect(outcomes(script, first["09"]!, first["10"]!, first["12"]!, first["14"]!)).toEqual(["09 0-5", "10 0-4", "12 0-4", "14 0-3"]);
    expect(outcomes(script, first["11"]!)).toEqual(["not_linked", "11 0-4", "not_linked", "not_linked"]);
    expect(outcomes(rewordedScript, second["09"]!, second["16"]!, second["12"]!)).toEqual(["09 0-5", "16 0-4", "12 0-4", "not_linked"]);
  });

  it("rewording one sentence changes only that one, and typing it back restores it", () => {
    const uses = [first["09"]!, first["10"]!, first["12"]!, first["14"]!];
    expect(outcomes(rewordedScript, ...uses)).toEqual(["09 0-5", "changed", "12 0-4", "14 0-3"]);
    expect(outcomes(reword(rewordedScript, "euros", "dollars"), ...uses)).toEqual(["09 0-5", "10 0-4", "12 0-4", "14 0-3"]);
    // The later analysis knows "dollars" as the word said.
    expect(outcomes(reword(rewordedScript, "euros", "dollars"), second["16"]!)[1]).toBe("16 0-4");
  });

  it("a script changed to what was said matches, and a mix does not", () => {
    const costs = reword(script, "cost ", "costs ");
    expect(outcomes(costs, first["11"]!)[1]).toBe("11 0-4");
    expect(outcomes(costs, first["10"]!)[1]).toBe("changed");
    // Matched to "It cost 3.5 million euros", said "It costs 3.5 million dollars".
    expect(outcomes(costs, second["17"]!)[1]).toBe("17 0-4");
    expect(outcomes(reword(rewordedScript, "cost ", "costs "), second["17"]!)[1]).toBe("changed");
    expect(outcomes(script, second["17"]!)[1]).toBe("changed");
    expect(outcomes(reword(script, "could explain", "could um explain", 1), first["12"]!)[2]).toBe("12 0-4");
  });

  it("a reading that skipped the start covers only the words it has", () => {
    expect(first["13"]).toMatchObject({ from: 2, to: 4 });
    expect(outcomes(script, first["13"]!)[2]).toBe("changed");
    expect(outcomes(reword(script, "Nobody could ", "", 1), first["13"]!)[2]).toBe("13 2-4");
  });

  it("a removed sentence is reattached only when it is typed again", () => {
    const text = "Nobody could explain the bell.";
    const without = structuredClone(script);
    without.activeDraft.blocks.splice(1, 1, rowOf(9, text));
    const sentences = presenterScript(narration(without)).sentences;
    expect(reattachRemovedSentences([{ text }], sentences)).toEqual([{ removed: { text }, sentence: sentences[2] }]);
  });
});
