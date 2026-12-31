import { describe, expect, it } from "vitest";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { introOutroItemV2, outroMusicStartV2, validIntroOutroCommandV2, type IntroOutroCommandV2, type OutroV2 } from "../src/authoring-v2-intro-outro.js";
import { applyRowEditV2, serializeAuthoringDocumentV2 } from "../src/authoring-v2-rows.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2.js";
import { docOf, rowOf } from "./support/helper-examples-v2.js";

const version = { id: "made-up-show-1", name: "Made-up Show" };
const rows = () => [rowOf("Cold open words.", 10), rowOf("", 20), rowOf("One two three. Four five six.", 30), rowOf("Seven eight.", 40), rowOf("The end.", 50)];
const [, titles, , , ending] = rows().map(row => row.id) as [string, string, string, string, string];

function edit(document: ScriptDocumentV2, change: IntroOutroCommandV2["edit"]) {
  const result = applyRowEditV2(document, document.rowEditRevision ?? 0, { kind: "edit_intro_outro", edit: change });
  if (!result.ok) throw new Error(JSON.stringify(result.diagnostics));
  return result.document;
}
const refusal = (document: ScriptDocumentV2, change: IntroOutroCommandV2["edit"]) =>
  applyRowEditV2(document, document.rowEditRevision ?? 0, { kind: "edit_intro_outro", edit: change }).diagnostics[0]?.code;
const addIntro = (document: ScriptDocumentV2, rowId = titles) => edit(document, { action: "add_intro", rowId, version });
const words = (document: ScriptDocumentV2) => document.activeDraft.blocks.flatMap(row => row.type === "narration" ? row.tokens : []);
const word = (document: ScriptDocumentV2, value: string) => words(document).find(token => token.value.startsWith(value))!.id;
const addOutro = (document: ScriptDocumentV2, value = "Four") => edit(document, { action: "add_outro", rowId: ending, version, startTokenId: word(document, value) });

describe("the show's Intro and Outro in a script (#2558)", () => {
  it("adds one of each, with an ordinary Swish out of the Intro, and removes all of it", () => {
    const plain = docOf(...rows()), before = serializeAuthoringDocumentV2(plain);
    const both = addOutro(addIntro(plain));
    expect(both.activeDraft).toEqual(plain.activeDraft);
    expect(both.introOutro).toMatchObject([
      { kind: "intro", rowId: titles, version, placement: { size: 100, x: 0, y: 0, rotation: 0, photoBoost: 100 } },
      { kind: "outro", rowId: ending, version, musicStart: { quotedWord: "Four", wordsBefore: 3 } }]);
    expect(both.rowTransitions).toEqual([{ id: expect.any(String) as string, fromRowId: titles, toRowId: rows()[2]!.id, effect: "Swish",
      state: "active", settings: { durationFrames: 16, alignment: "center" } }]);
    expect(validateScriptDocumentV2(both).valid).toBe(true);
    expect(refusal(both, { action: "add_intro", rowId: titles, version })).toBe("INTRO_OUTRO_ALREADY_ADDED");
    expect(refusal(plain, { action: "add_intro", rowId: rows()[0]!.id, version })).toBe("INTRO_OUTRO_ROW_INVALID");
    expect(refusal(plain, { action: "add_outro", rowId: ending, version, startTokenId: word(plain, "The") })).toBe("OUTRO_START_INVALID");
    const none = edit(edit(both, { action: "remove", item: "intro" }), { action: "remove", item: "outro" });
    expect(JSON.parse(serializeAuthoringDocumentV2({ ...none, rowEditRevision: 0 }))).toEqual({ ...JSON.parse(before) as object, rowEditRevision: 0 });
  });

  it("makes the same record whoever adds it, and ignores one whose row is gone", () => {
    const plain = docOf(...rows());
    const mine = addIntro(plain), theirs = edit(plain, { action: "add_intro", rowId: titles, version });
    expect(mine.introOutro![0]!.id).toBe(theirs.introOutro![0]!.id);
    expect(mine.rowTransitions![0]!.id).toBe(theirs.rowTransitions![0]!.id);
    const orphan = structuredClone(mine);
    delete orphan.rowTransitions;
    orphan.activeDraft.blocks = orphan.activeDraft.blocks.filter(row => row.id !== titles);
    expect(validateScriptDocumentV2(orphan).valid).toBe(true);
    expect(introOutroItemV2(orphan, "intro")).toBeUndefined();
  });

  it("keeps the picture's place inside the title's own limits", () => {
    const placement = { size: 115, x: 0, y: 2.5, rotation: -4, photoBoost: 80 };
    expect(introOutroItemV2(edit(addIntro(docOf(...rows())), { action: "place_picture", placement }), "intro")?.placement).toEqual(placement);
    // One setting alone leaves the others as they are.
    const moved = edit(edit(addIntro(docOf(...rows())), { action: "place_picture", placement }), { action: "place_picture", placement: { size: 120 } });
    expect(introOutroItemV2(moved, "intro")?.placement).toEqual({ ...placement, size: 120 });
    expect(validIntroOutroCommandV2({ kind: "edit_intro_outro", edit: { action: "place_picture", placement: {} } })).toBe(false);
    for (const bad of [{ size: 301 }, { x: 46 }, { rotation: 1.5 }, { photoBoost: -1 }, { zoom: 1 }]) {
      expect(validIntroOutroCommandV2({ kind: "edit_intro_outro", edit: { action: "place_picture", placement: { ...placement, ...bad } } })).toBe(false);
    }
  });

  it("stays on its word through edits, and moves to the next word when that one is deleted", () => {
    const document = addOutro(docOf(...rows()));
    const now = (change: (blocks: ScriptDocumentV2["activeDraft"]["blocks"]) => void) => {
      const edited = structuredClone(document);
      change(edited.activeDraft.blocks);
      const outro = introOutroItemV2(edited, "outro") as OutroV2, start = outroMusicStartV2(edited, outro);
      return start && [start.word, start.moved];
    };
    const without = (from: number, to: number) => (blocks: ScriptDocumentV2["activeDraft"]["blocks"]) => {
      const row = blocks[2]!;
      if (row.type === "narration") row.tokens.splice(from, to - from);
    };
    expect(now(() => undefined)).toEqual(["Four", false]);
    expect(now(without(0, 2))).toEqual(["Four", false]);
    expect(now(without(3, 4))).toEqual(["five", true]);
    expect(now(without(2, 4))).toEqual(["five", true]);
    expect(now(without(3, 6))).toEqual(["Seven", true]);
    expect(now(blocks => { blocks.splice(2, 1); })).toEqual(["Seven", true]);
  });
});
