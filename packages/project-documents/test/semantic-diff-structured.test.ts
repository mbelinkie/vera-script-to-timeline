import { describe, expect, it } from "vitest";
import { applyRowEditV2, type RowEditCommandV2 } from "@vera/contracts/authoring-v2-rows";
import type { ContentSlot, NarrationBlockV2, RowAudioSourceV2, ScriptDocumentV2 } from "@vera/contracts/v2";

import { compareDocumentsStructured, summarizeRevisionChange, type StructuredChange } from "../src/semantic-diff.js";
import { documentFor } from "./helpers.js";

const id = (n: number): `${string}-${string}-${string}-${string}-${string}` =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
function row(n: number): NarrationBlockV2 {
  return {
    type: "narration", id: id(n), orderKey: `row-${n}`, text: "Hello world",
    tokens: [
      { id: id(n + 1000), value: "Hello", startOffset: 0, endOffset: 5 },
      { id: id(n + 2000), value: "world", startOffset: 6, endOffset: 11 },
    ],
    primaryVisualSequence: { id: id(n + 3000), version: 1, slots: [{
      id: id(n + 4000), kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval", version: 1,
    }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
}
const section = (n: number) => ({ type: "section" as const, id: id(n), orderKey: `section-${n}`, title: `Section ${n}`, version: 1 });
const doc = (...blocks: ScriptDocumentV2["activeDraft"]["blocks"]): ScriptDocumentV2 => ({
  ...documentFor(id(9000), id(9001)), activeDraft: { blocks, supportingItems: [] },
});
const gap = (sectionId: string | null, afterRowId: string | null, beforeRowId: string | null) =>
  ({ sectionId, afterRowId, beforeRowId });
const source: RowAudioSourceV2 = { mediaReferenceId: id(9100), artifactId: id(9101), artifactVersion: 1,
  contentHash: "sha256:" + "b".repeat(64) };
function apply(before: ScriptDocumentV2, command: RowEditCommandV2): ScriptDocumentV2 {
  const result = applyRowEditV2(before, before.rowEditRevision ?? 0, command,
    undefined, undefined, [source], undefined, (_document, divider, settings) => ({
      ok: true, settings: settings ?? { durationFrames: 24, alignment: divider.fromRowId ? "center" : "right" },
    }));
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  return result.document;
}
function entity(changes: StructuredChange[], entityId: string) {
  const found = changes.find(change => change.entityId === entityId);
  expect(found).toBeDefined();
  return found!;
}
const compare = compareDocumentsStructured;
function shuffled(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(shuffled);
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).reverse().map(([key, item]) => [key, shuffled(item)]));
  }
  return value;
}
function expectMirror(before: ScriptDocumentV2, after: ScriptDocumentV2) {
  const forward = compare(before, after);
  const backward = compare(after, before);
  expect(backward).toHaveLength(forward.length);
  for (const change of forward) {
    expect(entity(backward, change.entityId)).toEqual({
      ...change, before: change.after, after: change.before,
      kinds: change.kinds.map(kind => kind === "added" ? "removed" : kind === "removed" ? "added" : kind),
    });
  }
}

describe("structured History comparison", () => {
  it("returns no changes for itself and ignores only collaboration and entity bookkeeping", () => {
    const before = doc(row(1));
    const after = structuredClone(before);
    after.liveHeadSequence++;
    after.liveStateVector = "YQ==";
    after.liveContentHash = "sha256:" + "b".repeat(64);
    after.rowEditRevision = 9;
    after.activeDraft.blocks[0]!.version++;
    after.activeDraft.blocks[0]!.orderKey = "new-key";
    expect(compare(before, before)).toEqual([]);
    expect(compare(before, after)).toEqual([]);
  });

  it("reports a command-produced prose edit without duplicating the visual, preserves input and canonicalizes output", () => {
    const a = row(1);
    const before = doc(a);
    const after = apply(before, { kind: "edit_narration_text", rowId: a.id, startOffset: 6,
      endOffset: 11, insertedText: "reader", editId: id(500) });
    const snapshots = [structuredClone(before), structuredClone(after)];
    const changes = compare(before, after);
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({ surface: "row", entityId: a.id, kinds: ["edited"],
      fields: ["text", "tokens"], before: { content: { text: "Hello world" } },
      after: { content: { text: "Hello reader" } } });
    expect(compare(shuffled(before) as ScriptDocumentV2, shuffled(after) as ScriptDocumentV2)).toEqual(changes);
    expect(JSON.stringify(compare(shuffled(before) as ScriptDocumentV2, shuffled(after) as ScriptDocumentV2)))
      .toBe(JSON.stringify(changes));
    expectMirror(before, after);
    expect([before, after]).toEqual(snapshots);
  });

  it("reports split and join by stable row identity", () => {
    const a = row(1);
    const before = doc(a);
    const split = apply(before, { kind: "split_row", rowId: a.id, newRowId: id(50),
      at: { beforeTokenId: a.tokens[1]!.id } });
    expect(entity(compare(before, split), a.id).kinds).toContain("edited");
    expect(entity(compare(before, split), id(50)).kinds).toEqual(["added"]);
    const joined = apply(split, { kind: "join_rows", rowId: id(50), direction: "previous",
      destinationRowId: a.id, words: null });
    expect(entity(compare(split, joined), id(50)).kinds).toEqual(["removed"]);
    expect(entity(compare(split, joined), a.id).kinds).toContain("edited");
    expectMirror(before, split);
    expectMirror(split, joined);
  });

  it("reports only the heading created between rows by create_section", () => {
    const [a, b, c] = [row(1), row(2), row(3)] as const;
    const [s1, s2] = [section(10), section(11)] as const;
    const before = doc(s1, a, b, c, s2, row(4));
    const after = apply(before, { kind: "create_section", sectionId: id(20),
      title: "New heading", destination: gap(s1.id, a.id, b.id) });
    expect(compare(before, after)).toEqual([{
      surface: "section", entityId: id(20), kinds: ["added"], fields: [], before: null,
      after: { area: "draft", parentId: null, index: 2,
        content: { type: "section", id: id(20), title: "New heading" } },
    }]);
    expectMirror(before, after);
  });

  it("reports only the heading removed by delete_section_break", () => {
    const [s1, s2, s3] = [section(10), section(11), section(12)] as const;
    const before = doc(s1, row(1), s2, row(2), row(3), s3, row(4));
    const after = apply(before, { kind: "delete_section_break", sectionId: s2.id });
    expect(compare(before, after)).toEqual([{
      surface: "section", entityId: s2.id, kinds: ["removed"], fields: [],
      before: { area: "draft", parentId: null, index: 2,
        content: { type: "section", id: s2.id, title: s2.title } }, after: null,
    }]);
    expectMirror(before, after);
  });

  it("keeps headingless root rows in one movement group when a divider is added", () => {
    const [a, b, c] = [row(1), row(2), row(3)] as const;
    const before = doc(a, b, c);
    const split = apply(before, { kind: "create_section", sectionId: id(20),
      title: "New heading", destination: gap(null, a.id, b.id) });
    expect(compare(before, split).map(change => [change.entityId, change.kinds]))
      .toEqual([[id(20), ["added"]]]);
    const edited = apply(split, { kind: "edit_narration_text", rowId: c.id,
      startOffset: 6, endOffset: 11, insertedText: "reader", editId: id(502) });
    const changes = compare(before, edited);
    expect(changes.map(change => [change.entityId, change.kinds]))
      .toEqual([[id(20), ["added"]], [c.id, ["edited"]]]);
    expect(entity(changes, c.id)).toMatchObject({
      before: { parentId: null, index: 2 }, after: { parentId: id(20), index: 3 },
      fields: ["text", "tokens"],
    });
    expectMirror(before, split);
    expectMirror(before, edited);
  });

  it("reports both transient headings, not rows, when replacing a divider", () => {
    const [s1, s2, s3] = [section(10), section(11), section(12)] as const;
    const [a, b, c, d] = [row(1), row(2), row(3), row(4)] as const;
    const before = doc(s1, a, s2, b, c, s3, d);
    const merged = apply(before, { kind: "delete_section_break", sectionId: s2.id });
    const replaced = apply(merged, { kind: "create_section", sectionId: id(20),
      title: "Replacement", destination: gap(s1.id, a.id, b.id) });
    expect(compare(before, replaced).map(change => [change.entityId, change.kinds]))
      .toEqual([[s2.id, ["removed"]], [id(20), ["added"]]]);
    expectMirror(before, replaced);
  });

  it("detects a real reorder plus edit across the effective group after splitting a section", () => {
    const [a, b, c, d] = [row(1), row(2), row(3), row(4)] as const;
    const s1 = section(10);
    const before = doc(s1, a, b, c, d);
    const split = apply(before, { kind: "create_section", sectionId: id(20),
      title: "New heading", destination: gap(s1.id, a.id, b.id) });
    const moved = apply(split, { kind: "move_rows", rowIds: [b.id], destination: gap(id(20), d.id, null) });
    const edited = apply(moved, { kind: "edit_narration_text", rowId: b.id,
      startOffset: 6, endOffset: 11, insertedText: "reader", editId: id(503) });
    const changes = compare(before, edited);
    expect(changes.map(change => [change.entityId, change.kinds]))
      .toEqual([[id(20), ["added"]], [b.id, ["moved", "edited"]]]);
    expect(entity(changes, b.id)).toMatchObject({
      before: { parentId: s1.id, index: 2 }, after: { parentId: id(20), index: 5 },
      fields: ["text", "tokens"],
    });
    expectMirror(before, edited);
  });

  it("reports movement across a retained heading even when flat row order stays the same", () => {
    const [a, b, c, d] = [row(1), row(2), row(3), row(4)] as const;
    const [s1, s2] = [section(10), section(11)] as const;
    const before = doc(s1, a, b, s2, c, d);
    const moved = apply(before, { kind: "move_rows", rowIds: [b.id], destination: gap(s2.id, null, c.id) });
    const changes = compare(before, moved);
    expect(changes.map(change => [change.entityId, change.kinds])).toEqual([[b.id, ["moved"]]]);
    expect(entity(changes, b.id)).toMatchObject({
      before: { parentId: s1.id }, after: { parentId: s2.id },
    });
    expectMirror(before, moved);
  });

  it("reports a real cross-section move into a newly created heading", () => {
    const [a, b, c, d, e] = [row(1), row(2), row(3), row(4), row(5)] as const;
    const [s1, s2] = [section(10), section(11)] as const;
    const before = doc(s1, a, b, c, s2, d, e);
    const split = apply(before, { kind: "create_section", sectionId: id(20),
      title: "New heading", destination: gap(s1.id, a.id, b.id) });
    const moved = apply(split, { kind: "move_rows", rowIds: [d.id], destination: gap(id(20), c.id, null) });
    const changes = compare(before, moved);
    expect(changes.map(change => [change.entityId, change.kinds]))
      .toEqual([[id(20), ["added"]], [d.id, ["moved"]]]);
    expect(entity(changes, d.id)).toMatchObject({
      before: { parentId: s2.id }, after: { parentId: id(20) },
    });
    expectMirror(before, moved);
  });

  it("marks the minimum moved siblings; moving a heading does not move its contained rows", () => {
    const [a, b, c] = [row(1), row(2), row(3)] as const;
    const [s1, s2, s3] = [section(10), section(11), section(12)] as const;
    const before = doc(s1, a, b, c, s2, row(4), s3, row(5));
    const moved = apply(before, { kind: "move_rows", rowIds: [a.id], destination: gap(s1.id, c.id, null) });
    expect(compare(before, moved).map(change => [change.entityId, change.kinds])).toEqual([[a.id, ["moved"]]]);
    const movedSection = apply(before, { kind: "move_section", sectionId: s1.id,
      destination: { afterSectionId: s3.id, beforeSectionId: null } });
    expect(compare(before, movedSection).map(change => [change.entityId, change.kinds])).toEqual([[s1.id, ["moved"]]]);
    const across = apply(before, { kind: "move_rows", rowIds: [a.id], destination: gap(s2.id, id(4), null) });
    expect(entity(compare(before, across), a.id)).toMatchObject({ kinds: ["moved"],
      before: { parentId: s1.id }, after: { parentId: s2.id } });
    const acrossAndEdited = apply(across, { kind: "edit_narration_text", rowId: a.id,
      startOffset: 6, endOffset: 11, insertedText: "reader", editId: id(501) });
    const combined = compare(before, acrossAndEdited);
    expect(combined).toHaveLength(1);
    expect(combined[0]).toMatchObject({ entityId: a.id, kinds: ["moved", "edited"],
      fields: ["text", "tokens"], before: { parentId: s1.id, content: { text: "Hello world" } },
      after: { parentId: s2.id, content: { text: "Hello reader" } } });
    expectMirror(before, acrossAndEdited);
    const swapped = apply(before, { kind: "move_rows", rowIds: [b.id], destination: gap(s1.id, null, a.id) });
    expect(compare(before, swapped)).toHaveLength(1);
    expectMirror(before, swapped);
    expectMirror(before, moved);
    expectMirror(before, movedSection);
  });

  it("summarizes a same-section sort by heading, but root and cross-section moves neutrally", () => {
    const [a, b, c, d] = [row(1), row(2), row(3), row(4)] as const;
    const s1 = { ...section(10), title: "  Opening   Scene  " };
    const s2 = section(11);
    const before = doc(s1, a, b, c, s2, d);
    const sorted = apply(before, { kind: "move_rows", rowIds: [a.id], destination: gap(s1.id, c.id, null) });
    expect(summarizeRevisionChange(before, sorted)).toBe("Sorted rows in Opening Scene");
    const across = apply(before, { kind: "move_rows", rowIds: [a.id], destination: gap(s2.id, d.id, null) });
    expect(summarizeRevisionChange(before, across)).toBe("Reordered rows");
    const root = doc(a, b, c);
    const rootSorted = apply(root, { kind: "move_rows", rowIds: [a.id], destination: gap(null, c.id, null) });
    expect(summarizeRevisionChange(root, rootSorted)).toBe("Reordered rows");
  });

  it("summarizes rows reordered within a retained named Draft section", () => {
    const [a, b, c, d, e, unrelated] = [row(1), row(2), row(3), row(4), row(5), row(6)] as const;
    const harbor = { ...section(10), title: "Harbor Arrival" };
    const next = section(11);
    const before = doc(harbor, a, b, c, d, e, next, unrelated);
    const after = apply(before, { kind: "move_rows", rowIds: [a.id, b.id],
      destination: gap(harbor.id, e.id, null) });
    expect(after.activeDraft.blocks.map(block => block.id)).toEqual([
      harbor.id, c.id, d.id, e.id, a.id, b.id, next.id, unrelated.id,
    ]);
    const changes = compare(before, after);
    expect(changes.map(change => ({
      surface: change.surface, entityId: change.entityId,
      kinds: change.kinds, fields: change.fields,
    }))).toEqual([
      { surface: "row", entityId: a.id, kinds: ["moved"], fields: [] },
      { surface: "row", entityId: b.id, kinds: ["moved"], fields: [] },
    ]);
    expect(changes[0]).toMatchObject({
      before: { area: "draft", parentId: harbor.id, index: 1 },
      after: { area: "draft", parentId: harbor.id, index: 4 },
    });
    expect(changes[1]).toMatchObject({
      before: { area: "draft", parentId: harbor.id, index: 2 },
      after: { area: "draft", parentId: harbor.id, index: 5 },
    });
    expect(changes.some(change => change.entityId === unrelated.id)).toBe(false);
    expect(summarizeRevisionChange(before, after)).toBe("Sorted rows in Harbor Arrival");
  });

  it("says in words what changed about takes", () => {
    const [a, b] = [row(1), row(2)];
    const before = doc(a, b);
    const words = (item: NarrationBlockV2) => ({ startTokenId: item.tokens[0]!.id, endTokenId: item.tokens[1]!.id });
    const use = (item: NarrationBlockV2, n: number) => ({ kind: "use_reading" as const, rowId: item.id, id: id(n), words: words(item),
      readingId: id(n + 1), from: 0, to: 1, chosenBy: "editor" as const });
    const change = (document: ScriptDocumentV2, ...changes: Extract<RowEditCommandV2, { kind: "edit_presenter_choices" }>["changes"]) =>
      apply(document, { kind: "edit_presenter_choices", changes });
    const chosen = change(before, use(a, 59000));
    expect(summarizeRevisionChange(before, chosen)).toBe("Chose takes in “Hello world”");
    expect(compareDocumentsStructured(before, chosen)).toMatchObject([{ surface: "row", entityId: a.id, kinds: ["edited"], fields: ["presenterReadings"] }]);
    expect(summarizeRevisionChange(chosen, before)).toBe("Cleared take choices in “Hello world”");
    expect(summarizeRevisionChange(chosen, change(chosen, use(a, 59010)))).toBe("Chose takes in “Hello world”");
    expect(summarizeRevisionChange(before, change(before, use(a, 59000), use(b, 59010)))).toBe("Chose takes in 2 rows");
    const marked = change(chosen, { kind: "set_pickup", rowId: a.id, id: id(59020), words: words(a), note: "slower" },
      { kind: "set_shortlist", rowId: a.id, takeId: id(59030), shortlisted: true });
    expect(summarizeRevisionChange(chosen, marked)).toBe("Marked for pickup, shortlisted a take in “Hello world”");
    expect(summarizeRevisionChange(chosen, change(chosen, { ...use(a, 59040), readingId: id(59001) }))).toBe("Chose takes in “Hello world”");
    const renamed = structuredClone(chosen);
    (renamed.activeDraft.blocks[0] as NarrationBlockV2).notes = ["note"];
    expect(summarizeRevisionChange(before, renamed)).toBe("Edited 1 row");
  });

  it("says a choice was cleared when parts of it stay on the words around", () => {
    const a = row(1);
    const values = ["One", "two.", "Three", "four.", "Five", "six."];
    a.text = values.join(" ");
    let offset = 0;
    a.tokens = values.map((value, index) => {
      const token = { id: id(61000 + index), value, startOffset: offset, endOffset: offset + value.length };
      offset += value.length + 1;
      return token;
    });
    const words = (first: number, last: number) => ({ startTokenId: a.tokens[first]!.id, endTokenId: a.tokens[last]!.id });
    const use = (n: number, readingId: number, from: number, to: number) => ({ kind: "use_reading" as const, rowId: a.id, id: id(n),
      words: words(from, to), readingId: id(readingId), from, to, chosenBy: "editor" as const });
    const change = (document: ScriptDocumentV2, ...changes: Extract<RowEditCommandV2, { kind: "edit_presenter_choices" }>["changes"]) =>
      apply(document, { kind: "edit_presenter_choices", changes });
    const where = " in “One two. Three four. Five six.”";
    const chosen = change(doc(a), use(61100, 61200, 0, 5));
    const cleared = change(chosen, { kind: "clear_readings", rowId: a.id, words: words(2, 3) });
    expect((cleared.activeDraft.blocks[0] as NarrationBlockV2).presenterReadings).toHaveLength(2);
    expect(summarizeRevisionChange(chosen, cleared)).toBe("Cleared take choices" + where);
    // Choosing it again joins the parts, so fewer items are saved than before.
    const again = change(cleared, use(61101, 61200, 2, 3));
    expect((again.activeDraft.blocks[0] as NarrationBlockV2).presenterReadings).toHaveLength(1);
    expect(summarizeRevisionChange(cleared, again)).toBe("Chose takes" + where);
    expect(summarizeRevisionChange(chosen, change(chosen, use(61102, 61201, 2, 3)))).toBe("Chose takes" + where);
    // A choice whose words are gone from the script can still be cleared.
    const gone = structuredClone(chosen);
    const [item] = (gone.activeDraft.blocks[0] as NarrationBlockV2).presenterReadings!;
    Object.assign(item.words, { startTokenId: id(61300), endTokenId: id(61301), wordMarks: "zzzz".repeat(6) });
    expect(summarizeRevisionChange(gone, change(gone, { kind: "clear_reading", rowId: a.id, id: item.id })))
      .toBe("Cleared take choices" + where);
  });

  describe("take choices, by what the person did", () => {
    const a = row(1);
    const values = ["One", "two.", "Three", "four.", "Five", "six."];
    a.text = values.join(" ");
    let offset = 0;
    a.tokens = values.map((value, index) => {
      const token = { id: id(62000 + index), value, startOffset: offset, endOffset: offset + value.length };
      offset += value.length + 1;
      return token;
    });
    type Change = Extract<RowEditCommandV2, { kind: "edit_presenter_choices" }>["changes"][number];
    const use = (n: number, readingId: number, from: number, to: number): Change => ({ kind: "use_reading", rowId: a.id, id: id(n),
      words: { startTokenId: a.tokens[from]!.id, endTokenId: a.tokens[to]!.id }, readingId: id(readingId), from, to, chosenBy: "editor" });
    const clearWords = (from: number, to: number): Change => ({ kind: "clear_readings", rowId: a.id,
      words: { startTokenId: a.tokens[from]!.id, endTokenId: a.tokens[to]!.id } });
    const clearItem = (n: number): Change => ({ kind: "clear_reading", rowId: a.id, id: id(n) });
    const change = (document: ScriptDocumentV2, ...changes: Change[]) => apply(document, { kind: "edit_presenter_choices", changes });
    const none = doc(a);
    const first = change(none, use(62100, 62200, 0, 5));
    const second = change(none, use(62101, 62201, 0, 5));
    // A live merge keeps both people's choices for the same words; the last one applies.
    const merged = structuredClone(first);
    const readings = (document: ScriptDocumentV2) => (document.activeDraft.blocks[0] as NarrationBlockV2).presenterReadings!;
    readings(merged).push(...structuredClone(readings(second)));

    it.each<[string, ScriptDocumentV2, Change[], string]>([
      ["choose", none, [use(62102, 62200, 0, 5)], "Chose takes"],
      ["replace", first, [use(62102, 62201, 0, 5)], "Chose takes"],
      ["full clear", first, [clearWords(0, 5)], "Cleared take choices"],
      ["partial clear that leaves two parts, one with a new ID", first, [clearWords(2, 3)], "Cleared take choices"],
      ["clear the merged choice in use, so the other applies", merged, [clearItem(62101)], "Cleared take choices"],
      ["clear the merged choice not in use", merged, [clearItem(62100)], "Cleared take choices"],
      ["clear part of both merged choices", merged, [clearWords(2, 3)], "Cleared take choices"],
      ["choose the merged take that was not in use", merged, [use(62102, 62200, 0, 5)], "Chose takes"],
      ["a new choice and a clear together", first, [clearWords(0, 3), use(62102, 62201, 4, 5)], "Chose takes"],
      ["clear one merged choice and choose for other words", merged, [clearItem(62101), use(62102, 62202, 4, 5)], "Chose takes"],
    ])("%s", (_name, before, changes, said) => {
      expect(summarizeRevisionChange(before, change(before, ...changes))).toBe(said + " in “One two. Three four. Five six.”");
    });
  });

  it("keeps joined graphemes whole at the existing summary excerpt bound", () => {
    const family = "👨‍👩‍👧‍👦";
    for (const [text, excerpt] of [
      ["Meet the family " + family + " today", "Meet the family " + family + " today"],
      ["x".repeat(56) + family + " today", "x".repeat(56) + "…"],
      ["x".repeat(52) + family + " today", "x".repeat(52) + family + "…"],
      ["x".repeat(61), "x".repeat(59) + "…"],
    ] as const) {
      const before = doc({ ...row(1), text });
      const after = doc({ ...row(1), text: text + " changed" });
      expect(summarizeRevisionChange(before, after)).toBe("Edited “" + excerpt + "”");
    }
  });

  it("does not misclassify a stash move as removal/addition, and distinguishes deletion", () => {
    const a = row(1), b = row(2);
    const before = doc(a, b);
    const saved = apply(before, { kind: "stash_rows", rowIds: [a.id], bundleId: id(70) });
    const stashedChange = entity(compare(before, saved), a.id);
    expect(stashedChange.kinds).toContain("moved");
    expect(stashedChange).toMatchObject({
      before: { area: "draft", parentId: null }, after: { area: "stash", parentId: null } });
    const restored = apply(saved, { kind: "restore_stash", bundleId: id(70), destination: gap(null, null, b.id) });
    const restoredChange = entity(compare(saved, restored), a.id);
    expect(restoredChange.kinds).toContain("moved");
    expect(restoredChange).toMatchObject({
      before: { area: "stash" }, after: { area: "draft" } });
    expectMirror(before, saved);
    expectMirror(saved, restored);
    const deleted = apply(before, { kind: "delete_rows", rowIds: [a.id] });
    expect(compare(before, deleted).map(change => [change.entityId, change.kinds])).toEqual([
      [a.id, ["removed"]], [a.primaryVisualSequence!.slots[0]!.id, ["removed"]],
    ]);
  });

  it("owns visual and overlay edits at the child entity, and notes/citations separately", () => {
    const a = row(1);
    const payload = { kind: "visual" as const, payloadId: id(700), pictureKind: "image" as const,
      source: { kind: "media_reference" as const, mediaReferenceId: id(701) },
      sourceUsage: null, audioPolicy: "mute" as const };
    const anchor = (index: number) => ({ blockId: a.id, tokenId: a.tokens[index]!.id,
      affinity: "before" as const, quotedWord: a.tokens[index]!.value, anchorVersion: 1 });
    a.overlayEvents = [{ id: id(702), payload, version: 1, timing: { kind: "timed",
      start: { kind: "word", anchor: anchor(0) }, end: { kind: "word", anchor: anchor(1) } } }];
    const before = doc(a);
    const edited = structuredClone(a);
    const slot = edited.primaryVisualSequence!.slots[0] as ContentSlot;
    slot.payload = { kind: "on_camera", presenterChoiceId: null, framing: "tight" };
    edited.overlayEvents[0]!.payload.displayName = "New overlay";
    const after = apply(before, { kind: "edit_row", rowId: a.id, row: edited });
    expect(compare(before, after).map(change => [change.surface, change.entityId, change.fields])).toEqual([
      ["visual", slot.id, ["payload"]], ["overlay", id(702), ["payload"]],
    ]);
    for (const [index, role] of (["editor_note", "citation"] as const).entries()) {
      const itemId = id(710 + index);
      const created = apply(after, { kind: "create_draft_supporting_item", itemId, role, orderKey: "note",
        content: "Evidence", placement: { kind: "unplaced", reason: "Choose anchor" } });
      expect(entity(compare(after, created), itemId)).toMatchObject({ surface: "supporting_item", kinds: ["added"] });
      const changed = apply(created, { kind: "edit_draft_supporting_item", itemId, expectedItemVersion: 1, content: "Updated" });
      expect(entity(compare(created, changed), itemId)).toMatchObject({ kinds: ["edited"], fields: ["content"] });
      expectMirror(created, changed);
    }
  });

  it("compares accepted transition and audio-cue changes", () => {
    const a = row(1), b = row(2);
    const root = a.primaryVisualSequence!.slots[0] as ContentSlot;
    root.payload = { kind: "visual", payloadId: id(800), pictureKind: "clip",
      source: { kind: "media_reference", mediaReferenceId: id(801) }, sourceUsage: { sourceInFrame: 12 }, audioPolicy: "mute" };
    const before = doc(a, b);
    const transition = apply(before, { kind: "add_row_transition", transitionId: id(802),
      toRowId: a.id, expectedToVersion: a.version });
    expect(entity(compare(before, transition), id(802))).toMatchObject({ surface: "transition", kinds: ["added"] });
    const cue = apply(transition, { kind: "create_row_audio_span", cueId: id(803), rowId: b.id,
      expectedRowVersion: transition.activeDraft.blocks[1]!.version, source });
    expect(entity(compare(transition, cue), id(803))).toMatchObject({ surface: "audio_cue", kinds: ["added"] });
    const removed = apply(cue, { kind: "delete_row_audio_span", cueId: id(803) });
    expect(entity(compare(cue, removed), id(803)).kinds).toEqual(["removed"]);
    expectMirror(before, cue);
  });

  it("assigns every document field to an entity or the explicit ignore list", () => {
    // A contract field added later must be classified here AND in the implementation.
    const ownership = {
      schemaVersion: "document", id: "identity", projectId: "identity", title: "document",
      scriptSettings: "document", activeDraft: "children", stash: "children", stashSections: "children",
      stashOutline: "document", stashGroups: "document", stashResearchItems: "children",
      introOutro: "document", rowTransitions: "children", rowAudioSpans: "children", rowReferences: "children",
      ideaOutline: "ignored", extras: "ignored", liveHeadSequence: "ignored", liveStateVector: "ignored",
      liveContentHash: "ignored", rowEditRevision: "ignored",
    } satisfies Record<keyof ScriptDocumentV2, string>;
    expect(Object.keys(ownership)).toHaveLength(21);
    const before = doc(row(1));
    const after: ScriptDocumentV2 = { ...before, title: "New", scriptSettings: { transitionMenu: [] },
      introOutro: [{ id: id(93), kind: "intro", rowId: id(1), version: { id: "made-up-show-1", name: "Made-up Show" },
        placement: { size: 100, x: 0, y: 0, rotation: 0, photoBoost: 100 } }],
      stashSections: [{ id: id(90), title: "Saved", rowIds: [] }],
      rowReferences: [{ id: id(91), rowId: id(1), kind: "reference", anchor: {} }],
      stashResearchItems: [{ id: id(92), sectionId: id(90), noteRowId: null,
        kind: "audio", role: "music", source }] };
    expect(compare(before, after).map(change => [change.surface, change.fields])).toEqual([
      ["document", ["introOutro", "scriptSettings", "title"]], ["section", []], ["reference", []], ["stash_item", []],
    ]);
  });

  describe("placement inside Stash", () => {
    const rowChange = (changes: StructuredChange[], entityId: string) =>
      entity(changes.filter(change => change.surface === "row"), entityId);
    function stashed(): { before: ScriptDocumentV2; ids: [string, string, string] } {
      const [a, b, c] = [row(1), row(2), row(3)] as const;
      let current = apply(doc(a, b, c, row(4)), { kind: "stash_rows", rowIds: [a.id], bundleId: id(70) });
      current = apply(current, { kind: "stash_rows", rowIds: [b.id], bundleId: id(71) });
      current = apply(current, { kind: "stash_rows", rowIds: [c.id], bundleId: id(72) });
      return { before: current, ids: [a.id, b.id, c.id] };
    }

    it("reports a minimum row move for separately stashed unsectioned rows", () => {
      const a = row(1), b = row(2);
      const first = apply(doc(a, b, row(3)), { kind: "stash_rows", rowIds: [a.id], bundleId: id(70) });
      const before = apply(first, { kind: "stash_rows", rowIds: [b.id], bundleId: id(71) });
      expect(before.stash?.map(bundle => [bundle.id, bundle.rows.map(r => r.id)]))
        .toEqual(expect.arrayContaining([[id(70), [a.id]], [id(71), [b.id]]]));
      const entries = before.stashOutline!;
      expect(entries).toHaveLength(2);
      expect(entries.map(entry => entry.rowId).sort()).toEqual([a.id, b.id].sort());
      expect(entries.every(entry => entry.parentRowId === null && entry.sectionId === null)).toBe(true);
      const after = apply(before, { kind: "set_stash_outline", entries: [entries[1]!, entries[0]!] });
      expect(after.stash).toEqual(before.stash);
      const all = compare(before, after);
      const changes = all.filter(change => change.surface === "row");
      expect(changes).toHaveLength(1);
      const change = changes[0]!;
      const beforeIndex = entries.findIndex(entry => entry.rowId === change.entityId);
      expect(beforeIndex).toBeGreaterThanOrEqual(0);
      expect(change).toMatchObject({
        kinds: ["moved"], fields: [],
        before: { area: "stash", parentId: null, index: beforeIndex },
        after: { area: "stash", parentId: null, index: 1 - beforeIndex },
      });
      expect(change.before?.content).toEqual(change.after?.content);
      expect(all.find(item => item.surface === "document")).toMatchObject({
        kinds: ["edited"], fields: ["stashOutline"],
      });
      expect(all).toHaveLength(2);
      expectMirror(before, after);
      expect(compare(after, after)).toEqual([]);
    });

    it("uses shared root order for legacy Stash without an outline", () => {
      const { before } = stashed();
      const legacy = structuredClone(before);
      delete legacy.stashOutline;
      const ordered = (legacy.stash ?? []).flatMap(bundle => bundle.rows.map(r => ({
        rowId: r.id, kind: "row" as const, parentRowId: null, sectionId: null,
      })));
      expect(ordered).toHaveLength(3);
      const last = ordered.at(-1)!;
      const after: ScriptDocumentV2 = {
        ...legacy, stashOutline: [last, ...ordered.slice(0, -1)],
      };
      const changes = compare(legacy, after).filter(change => change.surface === "row");
      expect(changes).toHaveLength(1);
      expect(changes[0]).toMatchObject({
        entityId: last.rowId, kinds: ["moved"], fields: [],
        before: { area: "stash", parentId: null, index: 2 },
        after: { area: "stash", parentId: null, index: 0 },
      });
      expectMirror(legacy, after);
    });

    it("reports a row moved into a Stash section as a row move with real locations", () => {
      const { before, ids: [a, b] } = stashed();
      const withSection = apply(before, { kind: "create_stash_section", sectionId: id(80), title: "Saved" });
      const after = apply(withSection, { kind: "move_stash_rows", rowIds: [a], sectionId: id(80) });
      const changes = compare(withSection, after);
      expect(rowChange(changes, a)).toMatchObject({ kinds: ["moved"],
        before: { area: "stash", parentId: null }, after: { area: "stash", parentId: id(80), index: 0 } });
      expect(changes.some(change => change.surface === "row" && change.entityId === b)).toBe(false);
      expectMirror(withSection, after);
    });

    it("reports rows reordered in Stash, marking only the minimum", () => {
      const { before, ids: [a, b, c] } = stashed();
      const base = apply(before, { kind: "create_stash_section", sectionId: id(80), title: "Saved" });
      const together = apply(base, { kind: "move_stash_rows", rowIds: [a, b, c], sectionId: id(80) });
      const current = together.stashOutline!;
      expect(current.map(entry => entry.rowId).sort()).toEqual([a, b, c].sort());
      const last = current.at(-1)!;
      const reordered = apply(together, { kind: "set_stash_outline", entries: [last, ...current.slice(0, -1)] });
      const changes = compare(together, reordered).filter(change => change.surface === "row");
      expect(changes.map(change => [change.entityId, change.kinds])).toEqual([[last.rowId, ["moved"]]]);
      expect(changes[0]).toMatchObject({ before: { parentId: id(80), index: 2 }, after: { parentId: id(80), index: 0 } });
      expectMirror(together, reordered);
    });

    it("reports a row nested under a Stash note as a move to that note", () => {
      const { before, ids: [a] } = stashed();
      const note = row(20);
      const withNote = apply(before, { kind: "create_stash_note", bundleId: id(73), row: note,
        sectionId: null, parentRowId: null, afterRowId: null });
      // Canonical outline is a depth-first preorder: the note, then its child.
      const rest = withNote.stashOutline!.filter(entry => entry.rowId !== a);
      const noteAt = rest.findIndex(entry => entry.rowId === note.id);
      const nestedOutline = [...rest.slice(0, noteAt + 1),
        { rowId: a, kind: "row" as const, parentRowId: note.id, sectionId: null }, ...rest.slice(noteAt + 1)];
      const nested = apply(withNote, { kind: "set_stash_outline", entries: nestedOutline });
      expect(rowChange(compare(withNote, nested), a)).toMatchObject({ kinds: ["moved"],
        before: { area: "stash", parentId: null }, after: { area: "stash", parentId: note.id, index: 0 } });
    });

    const research = (n: number, sectionId: string | null, noteRowId: string | null = null) => ({
      id: id(n), sectionId, noteRowId, kind: "audio" as const, role: "music" as const, source });
    const withItems = (...items: ReturnType<typeof research>[]): ScriptDocumentV2 => ({
      ...doc(row(1)), stashSections: [{ id: id(90), title: "A", rowIds: [] }, { id: id(91), title: "B", rowIds: [] }],
      stashResearchItems: items });

    it("reports a Research item moved from Stash section A to B as moved, with real parents", () => {
      const before = withItems(research(100, id(90)));
      const after = withItems(research(100, id(91)));
      const changes = compare(before, after);
      expect(changes).toHaveLength(1);
      expect(changes[0]).toMatchObject({ surface: "stash_item", entityId: id(100), kinds: ["moved", "edited"],
        before: { parentId: id(90), index: 0 }, after: { parentId: id(91), index: 0 } });
      expectMirror(before, after);
    });

    it("does not mark untouched Research items in other sections as moved", () => {
      const before = withItems(research(100, id(90)), research(101, id(91)), research(102, id(90)), research(103, id(91)));
      const after = withItems(research(101, id(91)), research(100, id(91)), research(102, id(90)), research(103, id(91)));
      const changes = compare(before, after);
      expect(changes.map(change => [change.entityId, change.kinds[0]])).toEqual([[id(100), "moved"]]);
      expect(changes[0]).toMatchObject({ before: { parentId: id(90), index: 0 }, after: { parentId: id(91), index: 1 } });
      const nested = withItems(research(100, id(90), id(1)));
      expect(entity(compare(before, nested), id(100)).after).toMatchObject({ parentId: id(1) });
    });
  });
});
