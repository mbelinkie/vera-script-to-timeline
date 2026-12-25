import { randomUUID } from "node:crypto";

import { createRowEditSessionV2, type RowEditCommandV2 } from "@vera/contracts/authoring-v2";
import {
  matchPresenterSentence, presenterScript, presenterWords, type PresenterReadingUse,
} from "@vera/contracts/presenter-sentences";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import { answersFor, expected, sentenceCases } from "../../contracts/test/support/presenter-sentence-cases.js";
import { exampleReadings, recordingsExample } from "../../contracts/test/support/presenter-recordings-example.js";
import { applyRootChange, findDraftRowText, readRoot, seedRoot, type JsonObject } from "../src/tree.js";
import { narrationRow, scriptFor } from "./helpers.js";

/** Live editing changes characters, so a word whose first character goes loses its ID. */
function live(text: string) {
  return liveRow(scriptFor(randomUUID(), [text]), 1);
}

function liveRow(document: ReturnType<typeof scriptFor>, rowIndex: number) {
  const doc = new Y.Doc();
  const ideas = { schemaVersion: "stt-idea-outline/v1", documentId: document.id, items: [] };
  doc.transact(() => { seedRoot(doc, { document, ideas } as unknown as JsonObject); });
  const rowId = document.activeDraft.blocks[rowIndex]!.id;
  const row = () => (readRoot(doc) as unknown as { document: typeof document }).document.activeDraft.blocks[rowIndex] as NarrationBlockV2;
  const words = presenterWords(row());
  let script = presenterScript([row()]);
  return {
    row,
    equivalentWordIds: () => script.equivalentWordIds,
    use: (from = 0, to = words.length - 1): PresenterReadingUse => ({ readingId: "T1", words, from, to }),
    replace(from: string, to: string) {
      const shared = findDraftRowText(doc, rowId)!;
      const start = shared.toJSON().indexOf(from);
      expect(start).toBeGreaterThanOrEqual(0);
      doc.transact(() => { shared.delete(start, from.length); shared.insert(start, to); });
      script = presenterScript([row()], script);
    },
    outcomes(...uses: PresenterReadingUse[]) {
      return script.sentences.map((sentence) => {
        const match = matchPresenterSentence(script, sentence, uses);
        return match.kind === "matches" ? match.pieces.map((piece) => `${piece.from}-${piece.to}`).join(" + ") : match.kind;
      });
    },
  };
}

const LAST = "Foxes guard hills in January.";
const TWO = `Ants build cities every evening. ${LAST}`;

describe("recorded sentences in live editing", () => {
  it("a whole sentence replaced loses every ID and is never guessed back", () => {
    const script = live(TWO);
    const before = new Set(script.row().tokens.map((token) => token.id));
    script.replace(LAST, "Owls sleep late.");
    expect(script.row().tokens.slice(5).some((token) => before.has(token.id))).toBe(false);
    expect(script.outcomes(script.use())).toEqual(["0-4", "not_linked"]);

    // Typed back, it has the same words but no link.
    script.replace("Owls sleep late.", LAST);
    expect(script.outcomes(script.use())).toEqual(["0-4", "not_linked"]);
    script.replace(LAST, `${LAST} ${LAST}`);
    expect(script.outcomes(script.use())).toEqual(["0-4", "not_linked", "not_linked"]);
  });

  it.each(["Ants", "cities", "evening."])("%s replaced and typed back restores the sentence", (word) => {
    const script = live(TWO);
    script.replace(word, "Zebras");
    expect(script.outcomes(script.use())[0]).toBe("changed");
    script.replace("Zebras", word);
    expect(script.outcomes(script.use())).toEqual(["0-4", "5-9"]);
    expect(script.outcomes(script.use(0, 4), script.use(5, 9))).toEqual(["0-4", "5-9"]);
  });

  it("a sentence retyped with a comma joins the next one and stays recorded", () => {
    const [first, second] = ["The lights went out.", "Everyone cheered."];
    const joined = (from: string, to: string) => {
      const script = live(`${first} ${second}`);
      script.replace(from, to);
      return script.outcomes(script.use());
    };
    expect(joined(first, "The lights went out,")).toEqual(["0-5"]);
    expect(joined(`. ${second}`, ", everyone cheered.")).toEqual(["0-5"]);
    // No original word is left, so nothing links it to the recording.
    expect(joined(`${first} ${second}`, "the lights went out, everyone cheered.")).toEqual(["not_linked"]);
    expect(joined(first, "The lights went off,")).toEqual(["changed"]);
  });

  it("a sentence retyped into the next one and then removed leaves the next one recorded", () => {
    const script = live("The lights went out. Everyone cheered.");
    script.replace("The lights went out.", "The lights went out,");
    script.replace("The lights", "Lights");
    expect(script.outcomes(script.use())).toEqual(["changed"]);
    script.replace("Lights went out, ", "");
    expect(script.outcomes(script.use())).toEqual(["4-5"]);
  });

  it("the first word after a split is replaced: only its own sentence changes", () => {
    const script = live("Ants build cities every evening foxes guard hills in January.");
    script.replace(" foxes", ". Foxes");
    expect(script.outcomes(script.use())).toEqual(["0-4", "5-9"]);
    script.replace("Foxes", "Wolves");
    expect(script.outcomes(script.use())).toEqual(["0-4", "changed"]);
    script.replace("Wolves", "Foxes");
    expect(script.outcomes(script.use())).toEqual(["0-4", "5-9"]);
  });

  it("both words beside a split are replaced and typed back", () => {
    const script = live("Ants build cities every evening foxes guard hills in January.");
    script.replace("evening foxes", "night. Wolves");
    expect(script.outcomes(script.use())).toEqual(["changed", "changed"]);
    script.replace("night. Wolves", "evening. Foxes");
    expect(script.outcomes(script.use())).toEqual(["0-4", "5-9"]);
  });

  it("one recorded word cannot cover two typed ones", () => {
    const script = live("They said it was over.");
    script.replace("it", "it. It");
    expect(script.outcomes(script.use())).toEqual(["changed", "changed"]);
    // With a recorded sentence end after the word, it belongs to the first sentence only.
    const ended = live("They said it. Was it over?");
    ended.replace("it.", "it. It");
    expect(ended.outcomes(ended.use())).toEqual(["0-2", "changed"]);
  });

  it("the end of one sentence deleted leaves the next one recorded", () => {
    const script = live(TWO);
    script.replace(" every evening.", ".");
    expect(script.outcomes(script.use())).toEqual(["changed", "5-9"]);
  });

  it("a repeated line typed before the recorded one stays unlinked", () => {
    const script = live(TWO);
    script.replace("Foxes", `${LAST} Foxes`);
    expect(script.outcomes(script.use())).toEqual(["0-4", "not_linked", "5-9"]);
  });

  it("a word deleted from the second half of a split leaves the first half recorded", () => {
    const script = live("Ants build cities every evening foxes guard hills in January.");
    script.replace(" foxes", ". Foxes");
    script.replace(" Foxes", "");
    expect(script.outcomes(script.use())).toEqual(["0-4", "changed"]);
  });
});

describe("one ordinary punctuation edit in live editing keeps the recording", () => {
  it("one join", () => {
    const script = live("Birds fly. Fish swim. Bees buzz.");
    script.replace("fly. Fish", "fly, fish");
    expect(script.outcomes(script.use())).toEqual(["0-3", "4-5"]);
    expect(script.outcomes(script.use(0, 1), script.use(2, 3), script.use(4, 5))).toEqual(["0-1 + 2-3", "4-5"]);
  });

  it("one split", () => {
    const script = live("Birds fly, fish swim. Bees buzz.");
    script.replace("fly, fish", "fly. Fish");
    expect(script.outcomes(script.use())).toEqual(["0-1", "2-3", "4-5"]);
  });

  it("one join, split again by its punctuation alone", () => {
    const script = live("Birds fly. Fish swim. Bees buzz.");
    script.replace("swim.", "swim,");
    expect(script.outcomes(script.use())).toEqual(["0-1", "2-5"]);
    script.replace("swim,", "swim.");
    expect(script.outcomes(script.use())).toEqual(["0-1", "2-3", "4-5"]);
  });
});

// Preserve recording ownership through repeated resegmentation, without ever
// treating missing or different words as recorded.
describe("recording ownership after repeated punctuation edits (#2050)", () => {
  const joinedSplitJoined = () => {
    const script = live("Birds fly. Fish swim. Bees buzz.");
    script.replace("swim.", "swim,");
    script.replace("swim, Bees buzz.", "swim. Bees buzz.");
    script.replace("fly. Fish", "fly, fish");
    return script;
  };
  const LIGHTS = "The lights went out. Everyone cheered.";

  it("only unchanged spoken words can carry ownership through replaced IDs", () => {
    const script = live("Birds fly. Fish swim. Bees buzz.");
    const original = presenterWords(script.row());
    script.replace("fly. Fish", "fly, fish");
    const joined = presenterWords(script.row());
    expect(joined[2]!.wordId).not.toBe(original[2]!.wordId);
    expect(script.equivalentWordIds()?.get(original[2]!.wordId)).toBe(joined[2]!.wordId);
    script.replace("fish", "frogs");
    const changed = presenterWords(script.row());
    expect(changed[2]!.wordId).not.toBe(joined[2]!.wordId);
    expect(script.equivalentWordIds()?.size).toBe(0);
    expect(script.outcomes(script.use())).toEqual(["changed", "4-5"]);
  });

  it("a join, a split and another join keep the first four words", () => {
    const script = joinedSplitJoined();
    expect(script.outcomes(script.use())).toEqual(["0-3", "not_linked"]);
    expect(script.outcomes(script.use(0, 1), script.use(2, 3), script.use(4, 5))).toEqual(["0-1 + 2-3", "not_linked"]);
  });

  it("the middle sentence keeps its own words after the split", () => {
    const script = live("Birds fly. Fish swim. Bees buzz.");
    script.replace("swim.", "swim,");
    script.replace("swim, Bees buzz.", "swim. Bees buzz.");
    expect(script.outcomes(script.use())).toEqual(["0-1", "2-3", "not_linked"]);
  });

  it("a retyped join of one reading saved as two ranges keeps both pieces", () => {
    const script = live(LIGHTS);
    script.replace("The lights went out.", "The lights went out,");
    expect(script.outcomes(script.use(0, 3), script.use(4, 5))).toEqual(["0-3 + 4-5"]);
    expect(script.outcomes(script.use(4, 5), script.use(0, 3))).toEqual(["0-3 + 4-5"]);
    const first = script.use(0, 3);
    expect(script.outcomes({ ...first, words: structuredClone(first.words) }, script.use(4, 5))).toEqual(["0-3 + 4-5"]);
    expect(script.outcomes(script.use(4, 5))).toEqual(["changed"]);
    expect(script.outcomes({ ...script.use(0, 3), readingId: "T2" }, script.use(4, 5))).toEqual(["changed"]);
  });

  it.each([[", ", ", really "], [" fish", " really fish"]])("a pickup between adjacent recording ranges plays in script order (replace %s)", (from, to) => {
    const script = live("Birds fly, fish swim.");
    script.replace(from, to);
    const pickup: PresenterReadingUse = { readingId: "T2", words: presenterWords(script.row()).slice(2, 3), from: 0, to: 0 };
    const first = script.use(0, 1);
    const last = script.use(2, 3);
    expect(script.outcomes(first, last)).toEqual(["changed"]);
    expect(script.outcomes(first, pickup, last)).toEqual(["0-1 + 0-0 + 2-3"]);
    expect(script.outcomes(last, first, pickup)).toEqual(["0-1 + 0-0 + 2-3"]);
    script.replace("really", "rarely");
    expect(script.outcomes(first, pickup, last)).toEqual(["changed"]);
  });

  it("adjacent ranges cannot invent a missing range or a link to a wholly retyped line", () => {
    const script = live("Birds fly. Fish swim. Bees buzz.");
    script.replace("Birds fly. Fish swim.", "Birds fly, fish swim,");
    expect(script.outcomes(script.use(0, 1), script.use(2, 3), script.use(4, 5))).toEqual(["0-1 + 2-3 + 4-5"]);
    expect(script.outcomes(script.use(0, 1), script.use(4, 5))).toEqual(["changed"]);
    script.replace("Birds fly, fish swim, Bees buzz.", "Birds fly, fish swim, bees buzz.");
    expect(script.outcomes(script.use(0, 1), script.use(2, 3), script.use(4, 5))).toEqual(["not_linked"]);
  });

  it.each([
    ["fish swim.", "fish swam."], ["fly, fish", "fly, frogs"], ["Birds fly", "Birds flew"], ["Birds", "Bats"],
    [" swim.", "."], ["fly, fish", "fly,"], ["Birds fly", "Birds"], ["Birds fly", "Fly"], ["fish swim", "fish can swim"],
  ])("safe side: after those three edits, %s made %s never matches", (from, to) => {
    const script = joinedSplitJoined();
    script.replace(from, to);
    for (const uses of [[script.use()], [script.use(0, 1), script.use(2, 3), script.use(4, 5)]]) {
      expect(["changed", "not_linked"]).toContain(script.outcomes(...uses)[0]);
    }
  });

  it.each([
    "The lights went off,", "The lights went,", "Lights went out,", "The lights all went out,", "The lights out went,",
  ])("safe side: two ranges joined by typing %s show changed", (typed) => {
    const script = live(LIGHTS);
    script.replace("The lights went out.", typed);
    expect(script.outcomes(script.use(0, 3), script.use(4, 5))).toEqual(["changed"]);
  });
});

describe("the shared table of edits in live editing", () => {
  it.each(sentenceCases.map((example) => [`${example.group}: ${example.name}`, example] as const))("%s", (_name, example) => {
    const doc = new Y.Doc();
    const seed = scriptFor(randomUUID(), example.rows);
    const ideas = { schemaVersion: "stt-idea-outline/v1", documentId: seed.id, items: [] };
    doc.transact(() => { seedRoot(doc, { document: seed, ideas } as unknown as JsonObject); });
    const current = () => (readRoot(doc) as unknown as { document: ScriptDocumentV2 }).document;
    const rows = () => current().activeDraft.blocks.filter((block) => block.type === "narration");
    const change = (mutate: (document: ScriptDocumentV2) => ScriptDocumentV2) => {
      const before = readRoot(doc);
      const after = { ...before, document: mutate(current()) as unknown as JsonObject };
      doc.transact(() => { applyRootChange(doc, before, after); });
    };
    const command = (edit: RowEditCommandV2) => {
      change((document) => {
        const result = createRowEditSessionV2(document).apply(edit);
        expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
        return result.document;
      });
    };
    const found = answersFor(example, rows, (step) => {
      if (step[0] === "replace") {
        const shared = findDraftRowText(doc, rows()[step[3] ?? 0]!.id)!;
        const start = shared.toJSON().indexOf(step[1]);
        expect(start).toBeGreaterThanOrEqual(0);
        doc.transact(() => { shared.delete(start, step[1].length); shared.insert(start, step[2]); });
        return;
      }
      const row = rows()[step[1]]!;
      if (step[0] === "split_row") {
        command({ kind: "split_row", rowId: row.id, newRowId: randomUUID(), at: { beforeTokenId: row.tokens[step[2]]!.id } });
      } else if (step[0] === "join_row") {
        const destinationRowId = rows()[step[1] - 1]!.id;
        command({ kind: "join_rows", rowId: row.id, direction: "previous", destinationRowId, words: null });
      } else if (step[0] === "delete_row") {
        command({ kind: "delete_rows", rowIds: [row.id] });
      } else {
        change((document) => {
          const { blocks } = document.activeDraft;
          blocks.splice(blocks.findIndex((block) => block.id === row.id) + 1, 0, narrationRow(row.text));
          return document;
        });
      }
    });
    expect(found).toEqual(expected(example, "live"));
  });
});

describe("the shared recordings example in live editing", () => {
  const { script } = recordingsExample;
  const { "09": gate, "10": cost, "11": costs, "12": bell, "13": bellEnd } = exampleReadings(1);

  it("rewording one sentence changes only that one, and typing it back restores it", () => {
    const row = liveRow(script, 0);
    expect(row.outcomes(gate!, cost!)).toEqual(["0-5", "0-4"]);
    row.replace("dollars", "euros");
    expect(row.outcomes(gate!, cost!)).toEqual(["0-5", "changed"]);
    row.replace("euros", "dollars");
    expect(row.outcomes(gate!, cost!)).toEqual(["0-5", "0-4"]);
  });

  it("the words said match, a mix does not", () => {
    const row = liveRow(script, 0);
    row.replace("cost ", "costs ");
    expect(row.outcomes(cost!)[1]).toBe("changed");
    expect(row.outcomes(costs!)[1]).toBe("0-4");
    row.replace("dollars", "euros");
    expect(row.outcomes(exampleReadings(2)["17"]!)[1]).toBe("changed");
  });

  it("sentences joined and split again stay recorded", () => {
    const row = liveRow(script, 0);
    row.replace("dawn. It", "dawn, it");
    expect(row.outcomes(gate!, cost!)).toEqual(["0-5 + 0-4"]);
    row.replace("dawn, it", "dawn. It");
    expect(row.outcomes(gate!, cost!)).toEqual(["0-5", "0-4"]);
  });

  it("a reading of the end covers only the end", () => {
    const row = liveRow(script, 1);
    expect(row.outcomes(bell!)).toEqual(["0-4"]);
    expect(row.outcomes(bellEnd!)).toEqual(["changed"]);
    row.replace("Nobody could ", "");
    expect(row.outcomes(bellEnd!)).toEqual(["2-4"]);
    expect(row.outcomes(bell!)).toEqual(["changed"]);
  });
});
