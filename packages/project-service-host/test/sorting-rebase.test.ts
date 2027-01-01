import { describe, expect, it } from "vitest";
import { relocatedIds, sortingConflict, sortingTouchedIds } from "../browser/sorting-rebase.js";

const row = (id: string, text = id) => ({ type: "narration", id, text, version: 1 });
const script = (ids: string[], stash: ReturnType<typeof row>[] = []) => ({
  activeDraft: { blocks: ids.map((id) => id.startsWith("S") ? { type: "section", id, title: id } : row(id)) },
  ...(stash.length ? { stash: [{ id: "bundle", rows: stash }] } : {}),
});
const move = (rowIds: string[], afterRowId: string | null = null, beforeRowId: string | null = null) =>
  ({ kind: "command", command: { kind: "move_rows", rowIds, destination: { sectionId: null, afterRowId, beforeRowId } } });

describe("#829 Sorting trial rebase", () => {
  it("lets a peer change text anywhere without conflicting with a pure move", () => {
    const baseline = script(["a", "b", "c"]);
    const head = { ...baseline, activeDraft: { blocks: [row("a"), row("b", "b with peer words"), row("c", "c with peer words")] } };
    expect(sortingConflict(baseline, head, [move(["b"], null, "a")])).toBeNull();
  });

  it("lets a peer add rows or move other rows", () => {
    const baseline = script(["a", "b", "c", "d"]);
    expect(sortingConflict(baseline, script(["a", "b", "new", "c", "d"]), [move(["b"], null, "a")])).toBeNull();
    expect(sortingConflict(baseline, script(["a", "b", "d", "c"]), [move(["a"], "d", null)])).toBeNull();
  });

  it.each([
    { peer: ["b", "a", "c"], after: "c", before: null },
    { peer: ["a", "c", "b"], after: null, before: "a" },
  ])("#955 flags a row both people relocated in opposite directions: $peer", ({ peer, after, before }) => {
    const baseline = script(["a", "b", "c"]);
    expect(sortingConflict(baseline, script(peer), [move(["b"], after, before)])).toEqual({ rowIds: ["b"] });
  });

  it("#955 considers both participants in an ambiguous swap but not disjoint rows", () => {
    const baseline = script(["a", "b", "c", "d"]);
    expect(relocatedIds(baseline, script(["b", "a", "c", "d"]))).toEqual(new Set(["a", "b"]));
    expect(relocatedIds(baseline, script(["a", "c", "b", "d"]))).toEqual(new Set(["b", "c"]));
    expect(relocatedIds(baseline, script(["b", "a", "d", "c"]))).toEqual(new Set(["a", "b", "c", "d"]));
    expect(sortingConflict(baseline, script(["a", "b", "d", "c"]), [move(["b"], null, "a")])).toBeNull();
  });

  it("flags a moved row the peer deleted, and a moved section the peer relocated", () => {
    const baseline = script(["S1", "a", "S2", "b"]);
    expect(sortingConflict(baseline, script(["S1", "S2", "b"]), [move(["a"])])).toEqual({ rowIds: ["a"] });
    const peer = script(["S2", "b", "S1", "a"]);
    const section = [{ kind: "command", command: { kind: "move_section", sectionId: "S1", destination: {} } }];
    expect(sortingConflict(baseline, peer, section)?.rowIds).toContain("a");
  });

  it("flags a row the trial edits only when the peer changed or removed it", () => {
    const baseline = script(["a", "b"]);
    const edit = [{ kind: "command", command: { kind: "edit_row", rowId: "a", row: row("a", "trial words") } }];
    expect(sortingConflict(baseline, { activeDraft: { blocks: [row("a"), row("b", "peer words")] } }, edit)).toBeNull();
    expect(sortingConflict(baseline, { activeDraft: { blocks: [row("a", "peer words"), row("b")] } }, edit)).toEqual({ rowIds: ["a"] });
    expect(sortingConflict(baseline, script(["b"]), edit)).toEqual({ rowIds: ["a"] });
  });

  it("#955 treats the pinned join destination as edited but leaves adjacency to replay", () => {
    const baseline = script(["a", "b", "c"]);
    const operations = [{ kind: "command", command: {
      kind: "join_rows", rowId: "b", direction: "previous", words: null, destinationRowId: "a",
    } }];
    expect(sortingTouchedIds(baseline, operations).edited).toEqual(new Set(["b", "a"]));
    expect(sortingConflict(baseline, { activeDraft: { blocks: [row("a", "peer words"), row("b"), row("c")] } },
      operations)).toEqual({ rowIds: ["a"] });
    expect(sortingConflict(baseline, script(["a", "new", "b", "c"]), operations)).toBeNull();
  });

  it("reads Stash rows, batches and visual edits, and ignores undo markers", () => {
    const baseline = script(["a"], [row("note", "saved note")]);
    const edit = [{ kind: "batch", operations: [{ kind: "undo" },
      { kind: "command", command: { kind: "set_stash_completion", rowId: "note", completed: true } }] }];
    expect(sortingTouchedIds(baseline, edit).edited).toEqual(new Set(["note"]));
    expect(sortingConflict(baseline, script(["a"], [row("note", "peer note")]), edit)).toEqual({ rowIds: ["note"] });
    expect(sortingConflict(baseline, script(["a"], [row("note", "saved note")]), edit)).toBeNull();
    expect(sortingTouchedIds(baseline, [{ kind: "visual", command: { blockId: "a" } }]).edited).toEqual(new Set(["a"]));
  });

  it("finds a unique long relocation and ignores insertions/deletions", () => {
    expect(relocatedIds(script(["a", "b", "c", "r"]), script(["r", "a", "b", "c"]))).toEqual(new Set(["r"]));
    expect(relocatedIds(script(["a", "b", "c"]), script(["a", "x", "c", "y"]))).toEqual(new Set());
    expect(relocatedIds(script(["a", "b", "c"]), script(["a", "b", "c"]))).toEqual(new Set());
  });

  it("has nothing to check when the trial has no operations", () => {
    expect(sortingConflict(script(["a"]), script([]), [])).toBeNull();
  });
});

describe("#2241 outgoing Sorting sources", () => {
  const stash = (rowIds: string[]) => [{ kind: "command", command: { kind: "stash_rows", rowIds, bundleId: "pending" } }];
  it("treats outgoing rows as both moved and edited, preserving unrelated peer words", () => {
    const baseline = script(["a", "b", "c", "d"]);
    expect(sortingTouchedIds(baseline, stash(["b", "c"]))).toEqual({ moved: new Set(["b", "c"]), edited: new Set(["b", "c"]) });
    expect(sortingConflict(baseline, { activeDraft: { blocks: [row("a", "new"), row("b"), row("c"), row("d")] } }, stash(["b", "c"]))).toBeNull();
    expect(sortingConflict(baseline, { activeDraft: { blocks: [row("a"), row("b", "new"), row("c"), row("d")] } }, stash(["b", "c"]))).toEqual({ rowIds: ["b"] });
    expect(sortingConflict(baseline, script(["b", "a", "c", "d"]), stash(["b", "c"]))).toEqual({ rowIds: ["b"] });
    expect(sortingConflict(baseline, script(["a", "c", "d"], [row("b")]), stash(["b", "c"]))).toEqual({ rowIds: ["b"] });
    expect(sortingConflict(baseline, script(["a", "c", "d"]), stash(["b", "c"]))).toEqual({ rowIds: ["b"] });
  });
  it("detects crossing a section boundary even when a heading, not the row, moved", () => {
    const baseline = script(["S1", "a", "b", "S2", "c", "d"]);
    const head = script(["S1", "S2", "a", "b", "c", "d"]);
    expect(sortingConflict(baseline, head, stash(["b"]))).toEqual({ rowIds: ["b"] });
  });
  it("lets a plain move follow a heading a peer adds or deletes above its row", () => {
    const plain = script(["S1", "a", "b"]), headed = script(["S1", "a", "S2", "b"]);
    for (const [baseline, head] of [[plain, headed], [headed, plain]] as const) {
      expect(sortingConflict(baseline, head, [move(["b"], null, "a")])).toBeNull();
      expect(sortingConflict(baseline, head, [move(["b"], null, "a"), ...stash(["b"])])).toEqual({ rowIds: ["b"] });
      expect(sortingConflict(baseline, head, [move(["b"], null, "a"), ...stash(["a"])])).toBeNull();
    }
  });
});

it("#2240 refuses peer edits to the exact saved quote or target, not other rows", () => {
  const baseline = { ...script(["a", "b"]), stashResearchItems: [{ id: "q", kind: "quote", quote: { displayText: "Saved" } }] };
  const operations = [{ kind: "restore_quote", itemId: "q", placement: { kind: "selected_words", rowId: "a" } }];
  expect(sortingTouchedIds(baseline, operations).edited).toEqual(new Set(["q", "a"]));
  expect(sortingConflict(baseline, { ...baseline, stashResearchItems: [] }, operations)).toEqual({ rowIds: ["q"] });
  expect(sortingConflict(baseline, { ...baseline, activeDraft: { blocks: [row("a", "changed"), row("b")] } }, operations)).toEqual({ rowIds: ["a"] });
  expect(sortingConflict(baseline, { ...baseline, activeDraft: { blocks: [row("a"), row("b", "changed")] } }, operations)).toBeNull();
});
