import { describe, expect, it } from "vitest";

import {
  applyRowEditV2, presenterWordChoicesV2, validateScriptDocumentV2, type RowEditCommandV2,
} from "../src/authoring-v2.js";
import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import { docOf, id, narration, rowOf } from "./support/row-direction-examples-v2.js";

/**
 * TL#1965. Random editing against the simplest possible model: a table of the
 * reading word each script word was given. Whatever happens to the rows around
 * it, a surviving word keeps its entry, and a deleted sentence's entries are
 * still saved somewhere in the script.
 */
function random(seed: number) {
  let state = seed;
  return (limit: number): number => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d) + 0x9e3779b9 | 0;
    return ((state ^ (state >>> 13)) >>> 0) % limit;
  };
}
type Rows = readonly ScriptDocumentV2["activeDraft"]["blocks"][number][];
const allRows = (document: ScriptDocumentV2): NarrationBlockV2[] => {
  const rows: Rows = [...document.activeDraft.blocks, ...(document.stash ?? []).flatMap((bundle) => bundle.rows)];
  return rows.filter((row): row is NarrationBlockV2 => row.type === "narration");
};
/** Reading words held anywhere, chosen or removed, as "reading position". */
const held = (document: ScriptDocumentV2): Set<string> => new Set(allRows(document).flatMap((row) =>
  [...row.presenterReadings ?? [], ...(row.presenterRemoved ?? []).flatMap((entry) => entry.readings)].flatMap((item) =>
    Array.from({ length: item.words.to - item.words.from + 1 }, (_, offset) => `${item.readingId} ${item.words.from + offset}`))));

function play(seed: number, steps: number) {
  const pick = random(seed);
  let unique = 500_000 + seed * 10_000;
  const fresh = () => id(unique += 1);
  let document = docOf(rowOf(1, "a1 b1 c1. D1 e1 f1 g1. H1 i1."), rowOf(2, "a2 b2 c2 d2. E2 f2."), rowOf(3, "a3 b3. C3 d3 e3. F3 g3 h3 i3."));
  const model = new Map<string, string>();
  const done: Record<string, number> = {};
  for (let step = 0; step < steps; step += 1) {
    const rows = narration(document);
    const row = rows[pick(rows.length)]!;
    const { tokens } = row;
    const first = tokens.length ? pick(tokens.length) : 0;
    const last = tokens.length ? first + pick(Math.min(6, tokens.length - first)) : 0;
    const at = (token: number, end = false) => end ? tokens[token]!.endOffset : tokens[token]!.startOffset;
    const text = (startOffset: number, endOffset: number, insertedText: string): RowEditCommandV2 =>
      ({ kind: "edit_narration_text", rowId: row.id, startOffset, endOffset, insertedText, editId: fresh() });
    const gap = { sectionId: null, afterRowId: null, beforeRowId: rows.find((item) => item !== row)?.id ?? null };
    const choices: (() => RowEditCommandV2 | null)[] = [
      () => tokens.length ? { kind: "edit_presenter_choices", changes: [{ kind: "use_reading", rowId: row.id, id: fresh(), readingId: fresh(),
        words: { startTokenId: tokens[first]!.id, endTokenId: tokens[last]!.id }, from: step, to: step + last - first, chosenBy: "editor" }] } : null,
      () => pick(4) === 0 && tokens.length ? { kind: "edit_presenter_choices", changes: [{ kind: "clear_readings", rowId: row.id,
        words: { startTokenId: tokens[first]!.id, endTokenId: tokens[last]!.id } }] } : null,
      () => tokens.length ? text(at(first), at(first), `n${step} `) : text(0, 0, `N${step} words.`),
      () => tokens.length ? text(at(first), at(last, true), "") : null,
      () => tokens.length ? text(at(first), at(last, true), `r${step}`) : null,
      () => tokens.length ? text(at(first, true), at(first, true), pick(2) ? "." : ",") : null,
      () => first > 0 ? { kind: "split_row", rowId: row.id, newRowId: fresh(), at: { beforeTokenId: tokens[first]!.id } } : null,
      () => ({ kind: "join_rows", rowId: row.id, direction: pick(2) ? "previous" : "next", words: null }),
      () => first > 0 ? { kind: "join_rows", rowId: row.id, direction: "next", words: { startTokenId: tokens[first]!.id, endTokenId: tokens.at(-1)!.id } } : null,
      () => first > 0 ? { kind: "stash_selected_words", rowId: row.id, words: { startTokenId: tokens[first]!.id, endTokenId: tokens[last]!.id }, bundleId: fresh(), stashRowId: fresh() } : null,
      () => rows.length > 1 ? { kind: "move_rows", rowIds: [row.id], destination: gap } : null,
      () => rows.length > 2 && pick(3) === 0 ? { kind: "delete_rows", rowIds: [row.id] } : null,
      () => document.stash?.length && document.stashOutline?.[0]?.kind === "row"
        ? { kind: "restore_stash_rows", rowIds: [document.stashOutline[0].rowId], destination: { ...gap, beforeRowId: rows[0]?.id ?? null } } : null,
    ];
    const command = choices[pick(choices.length)]!();
    if (!command) continue;
    const result = applyRowEditV2(document, document.rowEditRevision ?? 0, command);
    const where = `seed ${seed}, step ${step}, ${JSON.stringify(command)}`;
    if (!result.ok) {
      // Ordinary limits may refuse an edit. The safety net must never be what refuses it.
      expect(result.diagnostics.map((item) => item.code), where).not.toContain("PRESENTER_CHOICES_WOULD_BE_LOST");
      continue;
    }
    done[command.kind] = (done[command.kind] ?? 0) + 1;
    const before = held(document);
    document = result.document;
    expect(validateScriptDocumentV2(document).diagnostics.filter((item) => item.severity !== "warning"), where).toEqual([]);

    if (command.kind === "edit_presenter_choices") {
      const [change] = command.changes;
      if (change?.kind === "use_reading" || change?.kind === "clear_readings") {
        for (let index = first; index <= last; index += 1) {
          if (change.kind === "use_reading") model.set(tokens[index]!.id, `${change.readingId} ${change.from + index - first}`);
          else model.delete(tokens[index]!.id);
        }
      }
    } else {
      expect([...before].filter((entry) => !held(document).has(entry)), where).toEqual([]);
    }
    for (const current of allRows(document)) {
      const chosen = presenterWordChoicesV2(current);
      for (const token of current.tokens) {
        const word = chosen.get(token.id);
        expect(word && `${word.choice.readingId} ${word.position}`, `${where}, word ${token.value}`).toBe(model.get(token.id));
      }
    }
  }
  return done;
}

describe("take choices under random editing", () => {
  it("every surviving word keeps its reading word, and no deleted one is lost", () => {
    const total: Record<string, number> = {};
    for (let seed = 1; seed <= 40; seed += 1) {
      for (const [kind, count] of Object.entries(play(seed, 60))) total[kind] = (total[kind] ?? 0) + count;
    }
    for (const kind of ["edit_presenter_choices", "edit_narration_text", "split_row", "join_rows", "stash_selected_words", "restore_stash_rows", "move_rows", "delete_rows"]) {
      expect(total[kind], kind).toBeGreaterThan(8);
    }
  }, 60_000);
});
