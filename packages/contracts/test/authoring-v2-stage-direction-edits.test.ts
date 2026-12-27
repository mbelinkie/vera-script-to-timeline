import { expect, it } from "vitest";
import {
  applyStageDirectionEditV2, defaultDirectionNarrationRowV2, undoStageDirectionEditV2,
  type StageDirectionEditCommandV2, type StageDirectionEditResultV2, type StageDirectionUndoV2,
} from "../src/authoring-v2-stage-direction-edits.js";
import { inspectStageDirectionsV2 } from "../src/authoring-v2-stage-directions.js";
import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import { assertTokens, assertValid, docOf, id, ids, rowOf } from "./support/row-direction-examples-v2.js";

const select = (row: NarrationBlockV2, startOffset: number, endOffset: number,
  kind: "make_stage_direction" | "make_spoken" = "make_stage_direction"): StageDirectionEditCommandV2 =>
  ({ kind, blockId: row.id, startOffset, endOffset });
const delimiter = (row: NarrationBlockV2, offset: number): StageDirectionEditCommandV2 =>
  ({ kind: "delete_direction_delimiter", blockId: row.id, offset });

function findRow(doc: ScriptDocumentV2, rowId: string): NarrationBlockV2 {
  const row = [...doc.activeDraft.blocks, ...(doc.stash ?? []).flatMap(b => b.rows)].find(b => b.id === rowId);
  if (row?.type !== "narration") throw new Error("Missing fixture narration");
  return row;
}

function success(result: StageDirectionEditResultV2): StageDirectionUndoV2 {
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  expect(result.diagnostics).toEqual([]);
  assertValid(result.document);
  if (!result.undo) throw new Error("Missing Undo snapshot");
  return result.undo;
}

function refuse(doc: ScriptDocumentV2, code: string, call: () => StageDirectionEditResultV2) {
  const before = structuredClone(doc);
  const result = call();
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map(d => d.code)).toContain(code);
  expect(result.document).toBe(doc);
  expect(result.undo).toBeUndefined();
  expect(doc).toEqual(before);
}

function inverse(doc: ScriptDocumentV2, edited: StageDirectionEditResultV2, rowId: string, stashed = false) {
  const record = success(edited);
  const before = findRow(doc, rowId);
  const current = findRow(edited.document, rowId);
  expect(current.version).toBe(before.version + 1);
  expect(record).toEqual({ expectedBlockVersion: current.version, rowSnapshot: before, expectedRowSnapshot: current });
  expect(record.rowSnapshot).not.toBe(before);
  expect(record.expectedRowSnapshot).not.toBe(current);
  expect(edited.document.rowEditRevision).toBe(stashed ? (doc.rowEditRevision ?? 0) + 1 : doc.rowEditRevision);
  const editedSnapshot = structuredClone(edited.document);
  const undone = undoStageDirectionEditV2(edited.document, record);
  const redo = success(undone);
  const expected = structuredClone(doc);
  findRow(expected, rowId).version += 2;
  if (stashed) expected.rowEditRevision = (doc.rowEditRevision ?? 0) + 2;
  expect(undone.document).toEqual(expected);
  expect(edited.document).toEqual(editedSnapshot);
  const redone = undoStageDirectionEditV2(undone.document, redo);
  success(redone);
  findRow(editedSnapshot, rowId).version += 2;
  if (stashed) editedSnapshot.rowEditRevision = (doc.rowEditRevision ?? 0) + 3;
  expect(redone.document).toEqual(editedSnapshot);
}

function literalRow(n: number, text: string) {
  const row = rowOf(n, text);
  row.tokens = [...text.matchAll(/\S+/gu)].map((m, i) => ({
    id: id(n * 10000 + 100 + i), value: m[0], startOffset: m.index, endOffset: m.index + m[0].length,
  }));
  return row;
}

function parked(row: NarrationBlockV2, kind: "note" | "row" = "note") {
  const doc = docOf(rowOf(91, "Other row"));
  doc.stash = [{ id: id(999001), rows: [row], supportingItems: [] }];
  doc.stashOutline = [{ rowId: row.id, kind, sectionId: null, parentRowId: null }];
  doc.rowEditRevision = 7;
  assertValid(doc);
  return doc;
}

it("initializes literal compact notes without altering text, identity, attachments or input", () => {
  const row = literalRow(81, " [nested [😀]] unmatched] \n  ");
  row.tokens[0]!.spoken = true;
  row.notes = ["Keep this note"];
  const before = structuredClone(row);
  const initialized = defaultDirectionNarrationRowV2(row);
  expect(initialized).not.toBeNull();
  expect(initialized).toEqual({ ...before, plainDirection: true, tokens: before.tokens.map(t => ({ ...t, spoken: false })) });
  expect(row).toEqual(before);
  expect(initialized!.tokens).not.toBe(row.tokens);
  assertTokens(initialized!);
  assertValid(docOf(initialized!));
  expect(inspectStageDirectionsV2(initialized!)).toEqual({ runs: [], issues: [] });
  expect(defaultDirectionNarrationRowV2(initialized!)).toEqual(initialized);
  const empty = rowOf(82, "");
  const emptyNote = defaultDirectionNarrationRowV2(empty);
  expect(emptyNote).toEqual({ ...empty, plainDirection: true });
  parked(emptyNote!);
});

it("refuses malformed default rows and contradictory speech intent", () => {
  const row = rowOf(81, "hello");
  const invalid: unknown[] = [
    { ...row, type: "section" }, { ...row, text: null }, { ...row, tokens: null },
    { ...row, plainDirection: false }, { ...row, plainDirection: true },
    { ...row, tokens: [null] }, { ...row, tokens: [42] },
    { ...row, tokens: [{ ...row.tokens[0], spoken: "false" }] },
  ];
  for (const value of invalid) {
    const before = structuredClone(value);
    expect(defaultDirectionNarrationRowV2(value as NarrationBlockV2)).toBeNull();
    expect(value).toEqual(before);
  }
});

it("classifies exact UTF-16 words, refreshes cross-document range quotes, and restores exact active content", () => {
  const row = rowOf(81, "😀 pause now then");
  row.notes = ["editor note"];
  const doc = docOf(row, rowOf(82, "unrelated"));
  doc.rowEditRevision = 9;
  const range = { blockId: row.id, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[3]!.id,
    startAffinity: "before" as const, endAffinity: "after" as const, quotedText: row.text, anchorVersion: 1 };
  doc.activeDraft.supportingItems = [{ id: id(999002), orderKey: "support", version: 1, role: "citation",
    content: "Source", placement: { kind: "range", range } }];
  assertValid(doc);
  const before = structuredClone(doc);
  const edited = applyStageDirectionEditV2(doc, 1, select(row, 3, 12));
  success(edited);
  const changed = findRow(edited.document, row.id);
  expect(changed.text).toBe("😀 [pause now] then");
  expect(changed.tokens.map(t => [t.startOffset, t.endOffset, t.spoken])).toEqual([
    [0, 2, undefined], [4, 9, false], [10, 13, false], [15, 19, undefined],
  ]);
  expect(ids(changed)).toEqual(ids(row));
  assertTokens(changed);
  expect(edited.document.activeDraft.supportingItems).toEqual([{ ...doc.activeDraft.supportingItems[0],
    placement: { kind: "range", range: { ...range, quotedText: changed.text } } }]);
  expect(changed.primaryVisualSequence).toEqual(row.primaryVisualSequence);
  expect(changed.notes).toEqual(row.notes);
  inverse(doc, edited, row.id);
  expect(doc).toEqual(before);
});

it("classifies an explicitly selected pasted pair without adding markers, and Undo restores literal speech", () => {
  const row = rowOf(81, "go [pause now] again");
  row.tokens.forEach(t => { delete t.spoken; });
  const doc = docOf(row);
  assertValid(doc);
  refuse(doc, "STAGE_DIRECTION_PAIR_NOT_FOUND", () => applyStageDirectionEditV2(doc, 1, delimiter(row, 3)));
  const edit = applyStageDirectionEditV2(doc, 1, select(row, 3, 14));
  success(edit);
  const changed = findRow(edit.document, row.id);
  expect(changed.text).toBe(row.text);
  expect(changed.tokens).toEqual(row.tokens.map((t, i) => i === 1 || i === 2 ? { ...t, spoken: false } : t));
  inverse(doc, edit, row.id);
});

it.each(["opening delimiter", "closing delimiter", "content selection", "pair selection"])(
  "unclassifies only the targeted pair via %s", mode => {
    const row = rowOf(81, "go [pause now] [wait] again");
    const doc = docOf(row);
    assertValid(doc);
    const command = mode === "opening delimiter" ? delimiter(row, 3) :
      mode === "closing delimiter" ? delimiter(row, 13) :
      mode === "content selection" ? select(row, 4, 13, "make_spoken") : select(row, 3, 14, "make_spoken");
    const edit = applyStageDirectionEditV2(doc, 1, command);
    success(edit);
    const changed = findRow(edit.document, row.id);
    expect(changed.text).toBe("go pause now [wait] again");
    expect(ids(changed)).toEqual(ids(row));
    expect(changed.tokens.map(t => t.spoken)).toEqual([undefined, undefined, undefined, false, undefined]);
    assertTokens(changed);
    inverse(doc, edit, row.id);
  },
);

it.each(["active origin", "Stash outline"])("converts a plain note both ways through %s and restores exact snapshots", surface => {
  const row = defaultDirectionNarrationRowV2(literalRow(81, " [nested [😀]] unmatched] "))!;
  const stashed = surface === "Stash outline";
  if (!stashed) row.stashOrigin = { kind: "note", sectionId: null, parentRowId: null,
    afterSiblingRowId: null, beforeSiblingRowId: null, returnEligible: true };
  const doc = stashed ? parked(row) : docOf(row);
  assertValid(doc);
  const spoken = applyStageDirectionEditV2(doc, 1, select(row, 0, row.text.length, "make_spoken"));
  success(spoken);
  const next = findRow(spoken.document, row.id);
  expect(next.text).toBe(row.text);
  expect(next.plainDirection).toBeUndefined();
  expect(next.tokens).toEqual(row.tokens.map(token => { const copy = { ...token }; delete copy.spoken; return copy; }));
  if (row.stashOrigin) expect(next.stashOrigin).toEqual({ ...row.stashOrigin, returnEligible: false });
  inverse(doc, spoken, row.id, stashed);
  const plain = applyStageDirectionEditV2(spoken.document, next.version,
    select(next, next.tokens[0]!.startOffset, next.tokens.at(-1)!.endOffset));
  success(plain);
  expect(findRow(plain.document, row.id).text).toBe(row.text);
  expect(findRow(plain.document, row.id).plainDirection).toBe(true);
  expect(findRow(plain.document, row.id).tokens).toEqual(row.tokens);
  inverse(spoken.document, plain, row.id, stashed);
});

it("saved ordinary row edits increment only the saved revision; unrelated active edits survive Undo", () => {
  const row = rowOf(81, "go pause now");
  const doc = parked(row, "row");
  const edit = applyStageDirectionEditV2(doc, 1, select(row, 3, 8));
  inverse(doc, edit, row.id, true);
  const undo = success(edit);
  const later = structuredClone(edit.document);
  const other = later.activeDraft.blocks[0] as NarrationBlockV2;
  other.notes.push("Later active edit");
  other.version += 1;
  later.rowEditRevision! += 1;
  assertValid(later);
  const restored = undoStageDirectionEditV2(later, undo);
  success(restored);
  expect(restored.document.activeDraft).toEqual(later.activeDraft);
  expect(restored.document.rowEditRevision).toBe(later.rowEditRevision! + 1);
  expect(findRow(restored.document, row.id)).toEqual({ ...row, version: 3 });
});

it("rejects malformed commands, missing/non-narration rows, stale/overflow versions and fatal input", () => {
  const row = rowOf(81, "go pause now");
  const section = { type: "section" as const, id: id(999005), orderKey: "section", title: "Break", version: 1 };
  const doc = docOf(section, row);
  const command = select(row, 3, 8);
  assertValid(doc);
  const malformed: unknown[] = [null, [], Object.create(command), { ...command, extra: true },
    { ...command, kind: "unknown" }, { ...command, blockId: "" }, { ...command, startOffset: 1.5 },
    { ...command, endOffset: Infinity }, { ...delimiter(row, 3), offset: NaN },
    Object.defineProperty({ ...command }, "endOffset", { enumerable: false }),
    Object.defineProperty({ ...command }, "blockId", { get() { throw new Error("accessor"); } }),
    new Proxy(command, { ownKeys() { throw new Error("proxy"); } }),
  ];
  for (const value of malformed) refuse(doc, "STAGE_DIRECTION_COMMAND_INVALID", () =>
    applyStageDirectionEditV2(doc, 1, value as StageDirectionEditCommandV2));
  for (const blockId of [section.id, id(999006)]) refuse(doc, "STAGE_DIRECTION_ROW_MISSING", () =>
    applyStageDirectionEditV2(doc, 1, { ...command, blockId }));
  for (const version of [0, 2, NaN, 1.5]) refuse(doc, "STAGE_DIRECTION_VERSION_STALE", () =>
    applyStageDirectionEditV2(doc, version, command));
  const full = structuredClone(doc);
  findRow(full, row.id).version = Number.MAX_SAFE_INTEGER;
  refuse(full, "STAGE_DIRECTION_VERSION_STALE", () => applyStageDirectionEditV2(full, Number.MAX_SAFE_INTEGER, command));
  const invalid = structuredClone(doc);
  findRow(invalid, row.id).plainDirection = true;
  refuse(invalid, "PLAIN_DIRECTION_INTENT_INVALID", () => applyStageDirectionEditV2(invalid, 1, command));
  const broken = { ...doc, schemaVersion: "wrong" } as unknown as ScriptDocumentV2;
  refuse(broken, "SCHEMA_INVALID", () => applyStageDirectionEditV2(broken, 1, command));
});

it("rejects malformed selections, incomplete directions and literal marker deletion atomically", () => {
  const row = rowOf(81, "go [pause now] again");
  const doc = docOf(row);
  assertValid(doc);
  for (const [start, end] of [[-1, 2], [0, 0], [4, 3], [0, 99], [1, 2], [0, 13], [3, 13], [4, 9]]) {
    refuse(doc, "STAGE_DIRECTION_SELECTION_INVALID", () => applyStageDirectionEditV2(doc, 1, select(row, start!, end!)));
  }
  for (const [start, end] of [[4, 9], [0, 2], [4, 19]]) {
    refuse(doc, "STAGE_DIRECTION_SELECTION_INVALID", () => applyStageDirectionEditV2(doc, 1, select(row, start!, end!, "make_spoken")));
  }
  for (const offset of [-1, row.text.length]) refuse(doc, "STAGE_DIRECTION_SELECTION_INVALID", () =>
    applyStageDirectionEditV2(doc, 1, delimiter(row, offset)));
  refuse(doc, "STAGE_DIRECTION_PAIR_NOT_FOUND", () => applyStageDirectionEditV2(doc, 1, delimiter(row, 0)));
  const plain = defaultDirectionNarrationRowV2(literalRow(82, "[literal] note"))!;
  const plainDoc = docOf(plain);
  assertValid(plainDoc);
  for (const cmd of [select(plain, 0, plain.text.length), select(plain, 0, 9, "make_spoken")]) {
    refuse(plainDoc, "STAGE_DIRECTION_SELECTION_INVALID", () => applyStageDirectionEditV2(plainDoc, 1, cmd));
  }
  refuse(plainDoc, "STAGE_DIRECTION_PAIR_NOT_FOUND", () => applyStageDirectionEditV2(plainDoc, 1, delimiter(plain, 0)));
  const empty = defaultDirectionNarrationRowV2(rowOf(83, ""))!;
  const emptyDoc = parked(empty);
  refuse(emptyDoc, "STAGE_DIRECTION_SELECTION_INVALID", () => applyStageDirectionEditV2(emptyDoc, 1, select(empty, 0, 0, "make_spoken")));
  const malformed = rowOf(84, "go [[pause]] now");
  const malformedDoc = docOf(malformed);
  refuse(malformedDoc, "STAGE_DIRECTION_PAIR_INVALID", () =>
    applyStageDirectionEditV2(malformedDoc, 1, select(malformed, 5, 10, "make_spoken")));
});

it("rejects new performance-anchor errors rather than silently changing authored cues", () => {
  const row = rowOf(81, "go pause now");
  row.performanceBeats = [{ id: id(999003), version: 1, range: {
    blockId: row.id, startTokenId: row.tokens[0]!.id, endTokenId: row.tokens[1]!.id,
    startAffinity: "before", endAffinity: "after", quotedText: "go pause", anchorVersion: 1,
  } }];
  const doc = docOf(row);
  assertValid(doc);
  refuse(doc, "STAGE_DIRECTION_REFERENCE_INVALID", () => applyStageDirectionEditV2(doc, 1, select(row, 3, 8)));
});

it("rejects invalid Undo records, missing rows, stale versions and same-version changed snapshots", () => {
  const row = rowOf(81, "go pause now");
  const doc = docOf(row);
  const edit = applyStageDirectionEditV2(doc, 1, select(row, 3, 8));
  const record = success(edit);
  for (const malformed of [null, {}, { ...record, rowSnapshot: null }, { ...record, expectedRowSnapshot: null },
    { ...record, expectedRowSnapshot: { ...record.expectedRowSnapshot, id: id(999004) } }]) {
    refuse(edit.document, "STAGE_DIRECTION_UNDO_INVALID", () => undoStageDirectionEditV2(edit.document, malformed as StageDirectionUndoV2));
  }
  const missing = docOf(rowOf(82, "different"));
  refuse(missing, "STAGE_DIRECTION_ROW_MISSING", () => undoStageDirectionEditV2(missing, record));
  for (const version of [1, 3, NaN]) refuse(edit.document, "STAGE_DIRECTION_VERSION_STALE", () =>
    undoStageDirectionEditV2(edit.document, { ...record, expectedBlockVersion: version }));
  const later = structuredClone(edit.document);
  findRow(later, row.id).notes.push("same-version later edit");
  assertValid(later);
  refuse(later, "STAGE_DIRECTION_UNDO_STALE", () => undoStageDirectionEditV2(later, record));
  const fatal = structuredClone(edit.document);
  findRow(fatal, row.id).plainDirection = true;
  refuse(fatal, "PLAIN_DIRECTION_INTENT_INVALID", () => undoStageDirectionEditV2(fatal, record));
  const full = structuredClone(edit.document);
  const fullRow = findRow(full, row.id);
  fullRow.version = Number.MAX_SAFE_INTEGER;
  refuse(full, "STAGE_DIRECTION_VERSION_STALE", () => undoStageDirectionEditV2(full,
    { ...record, expectedBlockVersion: fullRow.version, expectedRowSnapshot: fullRow }));
  const forged = structuredClone(record);
  forged.rowSnapshot.tokens[0]!.value = "wrong";
  refuse(edit.document, "TOKEN_TEXT_MISMATCH", () => undoStageDirectionEditV2(edit.document, forged));
});

it("refuses saved edit and Undo at revision overflow without changing the bundle", () => {
  const row = rowOf(81, "go pause now");
  const doc = parked(row, "row");
  const edit = applyStageDirectionEditV2(doc, 1, select(row, 3, 8));
  const record = success(edit);
  doc.rowEditRevision = Number.MAX_SAFE_INTEGER;
  refuse(doc, "STAGE_DIRECTION_VERSION_STALE", () => applyStageDirectionEditV2(doc, 1, select(row, 3, 8)));
  edit.document.rowEditRevision = Number.MAX_SAFE_INTEGER;
  refuse(edit.document, "STAGE_DIRECTION_VERSION_STALE", () => undoStageDirectionEditV2(edit.document, record));
});
