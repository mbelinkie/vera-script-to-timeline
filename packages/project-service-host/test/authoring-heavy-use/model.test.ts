import { expect, it } from "vitest";
import { differences, ScriptModel, seeded, type Intent, type Person } from "./model.js";

it("keeps an independent history for both editors through typing, a move, Stash, restore, delete and Undo", () => {
  const initial = { draft: [{ id: "a", text: "first row" }, { id: "b", text: "second row" }, { id: "c", text: "third row" }], stash: [] };
  const model = new ScriptModel(initial);
  const act = (actor: Person, intent: Intent) => {
    const action = model.changes.length + 1;
    model.apply({ actor, action, ms: action * 10, intent });
  };
  act("owner", { kind: "type", row: "a", edge: "end", text: " mine" });
  act("editor", { kind: "type", row: "a", edge: "start", text: "yours " });
  act("owner", { kind: "undo", row: "a" });
  expect(model.draft[0]?.text).toBe("yours first row");
  act("owner", { kind: "move", row: "c", before: "a" });
  expect(model.draft.map(row => row.id)).toEqual(["c", "a", "b"]);
  act("editor", { kind: "stash", row: "a" });
  expect(model.stash).toEqual([{ id: "a", text: "yours first row" }]);
  act("editor", { kind: "restore", row: "a", before: "b" });
  act("owner", { kind: "delete", row: "a" });
  expect(model.draft.map(row => row.id)).toEqual(["c", "b"]);
  act("owner", { kind: "undo", row: "a" });
  expect(model.draft.map(row => row.text)).toEqual(["third row", "yours first row", "second row"]);
  expect(model.changes[7]).toMatchObject({ actor: "owner", action: 8, ms: 80, intent: { kind: "undo", row: "a" } });
  expect(initial.draft[0]?.text).toBe("first row");
});

it("finds lost and doubled words, unexpected rows, and moves independently", () => {
  const first = { id: "a", text: "tide bell bell" }, second = { id: "b", text: "tide" };
  const diff = differences([first, second], [second, { ...first, text: "tide tide bell" }, { id: "c", text: "extra" }]);
  expect(diff).toEqual({
    mismatches: [{ row: "a", expected: "tide bell bell", actual: "tide tide bell", missing: ["bell"], extra: ["tide"] }],
    extraRows: [{ id: "c", text: "extra" }],
    order: { index: 0, expected: "a", actual: "b" },
  });
});

it("repeats action choices from the printed seed", () => {
  const sequence = (seed: number) => {
    const choose = seeded(seed);
    return Array.from({ length: 30 }, () => choose(300));
  };
  expect(sequence(2494)).toEqual(sequence(2494));
  expect(sequence(2494)).not.toEqual(sequence(2495));
});
