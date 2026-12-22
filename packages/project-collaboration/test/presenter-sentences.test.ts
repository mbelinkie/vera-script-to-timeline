import { randomUUID } from "node:crypto";

import {
  matchPresenterSentence, presenterScript, presenterWords, reattachRemovedSentences, type PresenterReadingUse,
} from "@vera/contracts/presenter-sentences";
import type { NarrationBlockV2 } from "@vera/contracts/v2";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import { findDraftRowText, readRoot, seedRoot, type JsonObject } from "../src/tree.js";
import { scriptFor } from "./helpers.js";

/** Live editing changes characters, so a word whose first character goes loses its ID. */
function live(text: string) {
  const document = scriptFor(randomUUID(), [text]);
  const doc = new Y.Doc();
  const ideas = { schemaVersion: "stt-idea-outline/v1", documentId: document.id, items: [] };
  doc.transact(() => { seedRoot(doc, { document, ideas } as unknown as JsonObject); });
  const rowId = document.activeDraft.blocks[1]!.id;
  const row = () => (readRoot(doc) as unknown as { document: typeof document }).document.activeDraft.blocks[1] as NarrationBlockV2;
  const words = presenterWords(row());
  return {
    row,
    use: (from = 0, to = words.length - 1): PresenterReadingUse => ({ readingId: "T1", words, from, to }),
    replace(from: string, to: string) {
      const shared = findDraftRowText(doc, rowId)!;
      const start = shared.toJSON().indexOf(from);
      expect(start).toBeGreaterThanOrEqual(0);
      doc.transact(() => { shared.delete(start, from.length); shared.insert(start, to); });
    },
    outcomes(...uses: PresenterReadingUse[]) {
      const script = presenterScript([row()]);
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

    // Typed back, it has the same words but no link. Only the unique-pair rule may restore it.
    script.replace("Owls sleep late.", LAST);
    expect(script.outcomes(script.use())).toEqual(["0-4", "not_linked"]);
    const unmatched = presenterScript([script.row()]).sentences.slice(1);
    expect(reattachRemovedSentences([{ text: LAST }], unmatched)).toEqual([{ removed: { text: LAST }, sentence: unmatched[0] }]);

    script.replace(LAST, `${LAST} ${LAST}`);
    expect(reattachRemovedSentences([{ text: LAST }], presenterScript([script.row()]).sentences.slice(1))).toEqual([]);
  });

  it.each(["Ants", "cities", "evening."])("%s replaced and typed back restores the sentence", (word) => {
    const script = live(TWO);
    script.replace(word, "Zebras");
    expect(script.outcomes(script.use())[0]).toBe("changed");
    script.replace("Zebras", word);
    expect(script.outcomes(script.use())).toEqual(["0-4", "5-9"]);
    expect(script.outcomes(script.use(0, 4), script.use(5, 9))).toEqual(["0-4", "5-9"]);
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
});
