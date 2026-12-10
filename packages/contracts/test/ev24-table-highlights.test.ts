import { describe, expect, it } from "vitest";
import {
  applyRowEditV2, createRowEditSessionV2, deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2,
  validTableHighlightCommandV2, type TableHighlightCommandV2,
} from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { rowText, singleTable, tableDocument, tableIds, tokenId, twoGroupsTable, wordAnchor } from "./table-fixtures.js";

type Edit = TableHighlightCommandV2["edit"];

function occurrence(document: ScriptDocumentV2) {
  const row = document.activeDraft.blocks.find((block) => block.id === tableIds.row);
  if (row?.type !== "narration") throw new Error("Table fixture needs narration");
  const event = row.overlayEvents.find((item) => item.id === tableIds.overlay);
  if (!event?.table) throw new Error("Table fixture needs overlay");
  return { row, event, values: event.table.values };
}

function command(document: ScriptDocumentV2, edit: Edit): TableHighlightCommandV2 {
  const { row, event } = occurrence(document);
  return { kind: "edit_table_highlights", rowId: row.id, overlayId: event.id,
    expectedRowVersion: row.version, expectedOverlayVersion: event.version, edit };
}

function refuse(document: ScriptDocumentV2, candidate: TableHighlightCommandV2, code: string, revision = document.rowEditRevision ?? 0) {
  const before = structuredClone(document);
  const result = applyRowEditV2(document, revision, candidate);
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((item) => item.code)).toContain(code);
  expect(result.document).toBe(document);
  expect(document).toEqual(before);
}

describe("Table highlight backend", () => {
  it("sets, changes, unticks, reticks and clears a word as single undoable edits", () => {
    const initial = tableDocument({ ...singleTable(), highlightRows: [] });
    const session = createRowEditSessionV2(initial);
    const apply = (edit: Edit) => {
      const prior = session.document, depth = session.undoDepth;
      const result = session.apply(command(prior, edit));
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      const next = session.document;
      expect(session.undoDepth).toBe(depth + 1);
      expect(session.revision).toBe((prior.rowEditRevision ?? 0) + 1);
      // Only the target values, overlay version and document edit revision change.
      const expected = structuredClone(prior);
      const expectedOccurrence = occurrence(expected);
      expectedOccurrence.event.version++;
      expectedOccurrence.event.table!.values = occurrence(next).values;
      expected.rowEditRevision = session.revision;
      expect(next).toEqual(expected);
      expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(next))).toEqual({ ok: true, document: next });
      expect(session.undo().ok).toBe(true);
      expect(session.document).toEqual({ ...prior, rowEditRevision: session.revision });
      expect(session.undoDepth).toBe(depth);
      expect(session.redoDepth).toBe(1);
      expect(session.redo().ok).toBe(true);
      expect(session.document).toEqual({ ...next, rowEditRevision: session.revision });
      expect(session.undoDepth).toBe(depth + 1);
      expect(session.redoDepth).toBe(0);
    };
    expect(session.apply(command(session.document, { kind: "set_word", tokenId: tokenId(2) })).ok).toBe(false);
    expect(session.undoDepth).toBe(0);
    apply({ kind: "set_rows", rows: [5, 2] });
    expect(occurrence(session.document).values.highlightRows).toEqual([2, 5]);
    apply({ kind: "set_word", tokenId: tokenId(2) });
    expect(occurrence(session.document).values.highlightWord).toEqual(wordAnchor(2));
    apply({ kind: "set_word", tokenId: tokenId(3) });
    const retained = occurrence(session.document).values.highlightWord;
    expect(retained).toEqual(wordAnchor(3));
    apply({ kind: "set_rows", rows: [] });
    expect(occurrence(session.document).values.highlightRows).toEqual([]);
    expect(occurrence(session.document).values.highlightWord).toEqual(retained);
    const dormant = session.document, depth = session.undoDepth, revision = session.revision;
    for (const edit of [{ kind: "clear_word" }, { kind: "set_word", tokenId: tokenId(1) }] as const) {
      const result = session.apply(command(session.document, edit));
      expect(result.ok).toBe(false);
      expect(result.diagnostics[0]?.code).toBe("TABLE_HIGHLIGHT_ROWS_REQUIRED");
      expect(session.document).toEqual(dormant);
      expect(session.undoDepth).toBe(depth);
      expect(session.revision).toBe(revision);
    }
    apply({ kind: "set_rows", rows: [2] });
    expect(occurrence(session.document).values.highlightWord).toEqual(retained);
    apply({ kind: "clear_word" });
    expect(Object.hasOwn(occurrence(session.document).values, "highlightWord")).toBe(false);
    expect(occurrence(session.document).values.highlightRows).toEqual([2]);
  });

  it("rejects stale revisions and target versions, unknown IDs and a non-Table overlay", () => {
    const doc = tableDocument();
    const valid = command(doc, { kind: "set_word", tokenId: tokenId(2) });
    refuse(doc, valid, "ROW_REVISION_STALE", 1);
    refuse(doc, { ...valid, expectedRowVersion: 99 }, "TABLE_HIGHLIGHT_STALE");
    refuse(doc, { ...valid, expectedOverlayVersion: 99 }, "TABLE_HIGHLIGHT_STALE");
    refuse(doc, { ...valid, rowId: tableIds.project }, "TABLE_HIGHLIGHT_TARGET_INVALID");
    refuse(doc, { ...valid, overlayId: tableIds.project }, "TABLE_HIGHLIGHT_TARGET_INVALID");
    const nonTable = structuredClone(doc);
    delete occurrence(nonTable).event.table;
    refuse(nonTable, valid, "TABLE_HIGHLIGHT_TARGET_INVALID");
    const max = structuredClone(doc);
    occurrence(max).event.version = Number.MAX_SAFE_INTEGER;
    refuse(max, { ...valid, expectedOverlayVersion: Number.MAX_SAFE_INTEGER }, "TABLE_HIGHLIGHT_STALE");
  });

  it("refuses missing, outside-range and no-op words or rows without a history entry", () => {
    const doc = tableDocument({ ...singleTable(), highlightWord: wordAnchor(2), highlightRows: [5, 2] });
    for (const id of [tokenId(0), tokenId(4), tokenId(99)]) {
      refuse(doc, command(doc, { kind: "set_word", tokenId: id }), "TABLE_HIGHLIGHT_WORD_INVALID");
    }
    refuse(doc, command(doc, { kind: "set_word", tokenId: tokenId(2) }), "ROW_EDIT_NO_CHANGE");
    refuse(doc, command(doc, { kind: "set_rows", rows: [2, 5] }), "ROW_EDIT_NO_CHANGE");
    const noWord = tableDocument();
    refuse(noWord, command(noWord, { kind: "clear_word" }), "ROW_EDIT_NO_CHANGE");
    const session = createRowEditSessionV2(doc);
    expect(session.apply(command(doc, { kind: "set_rows", rows: [2, 5] })).ok).toBe(false);
    expect(session.undoDepth).toBe(0);
    expect(session.redoDepth).toBe(0);
    expect(session.revision).toBe(0);
  });

  it("preserves sibling overlays and refuses a Table parked in Stash", () => {
    const doc = tableDocument();
    const { row, event } = occurrence(doc);
    const sibling = {
      ...structuredClone(event),
      id: "00000000-0000-4000-8000-0000000a0020",
      payload: { ...event.payload, payloadId: "00000000-0000-4000-8000-0000000a0021" },
    };
    delete sibling.table;
    row.overlayEvents.push(sibling);
    const result = applyRowEditV2(doc, 0, command(doc, { kind: "set_word", tokenId: tokenId(2) }));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(occurrence(result.document).row.overlayEvents[1]).toEqual(sibling);
    const parked = applyRowEditV2(doc, 0, {
      kind: "stash_rows", rowIds: [row.id], bundleId: "00000000-0000-4000-8000-0000000a0030",
    });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    refuse(parked.document, command(doc, { kind: "set_rows", rows: [1] }), "TABLE_HIGHLIGHT_TARGET_INVALID");
  });

  it("uses global body-row numbering and rejects selections beyond the actual rectangle", () => {
    const doc = tableDocument(twoGroupsTable());
    const result = applyRowEditV2(doc, 0, command(doc, { kind: "set_rows", rows: [26, 14, 1] }));
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(occurrence(result.document).values.highlightRows).toEqual([1, 14, 26]);
    refuse(doc, command(doc, { kind: "set_rows", rows: [27] }), "TABLE_HIGHLIGHT_ROW_INVALID");
    const single = tableDocument();
    refuse(single, command(single, { kind: "set_rows", rows: [6] }), "TABLE_HIGHLIGHT_ROW_INVALID");
  });

  it("rejects non-exact and malformed command payloads rather than coercing them", () => {
    const doc = tableDocument();
    const valid = command(doc, { kind: "set_rows", rows: [1] });
    const invalid: unknown[] = [
      { ...valid, unexpected: true }, { ...valid, expectedRowVersion: 0 },
      { ...valid, expectedOverlayVersion: 1.5 }, { ...valid, expectedOverlayVersion: Number.MAX_SAFE_INTEGER + 1 },
      { ...valid, edit: { kind: "set_rows", rows: [1, 1] } },
      { ...valid, edit: { kind: "set_rows", rows: [0] } },
      { ...valid, edit: { kind: "set_rows", rows: [-1] } },
      { ...valid, edit: { kind: "set_rows", rows: [1.5] } },
      { ...valid, edit: { kind: "set_rows", rows: ["2"] } },
      { ...valid, edit: { kind: "set_rows", rows: [NaN] } },
      { ...valid, edit: { kind: "set_rows", rows: new Array<number>(1) } },
      { ...valid, edit: { kind: "set_word", tokenId: "" } },
      { ...valid, edit: { kind: "set_word", tokenId: tokenId(2), quotedWord: "gamma" } },
      { ...valid, edit: { kind: "clear_word", tokenId: tokenId(2) } },
      { ...valid, edit: { kind: "toggle_row", row: 2 } },
    ];
    expect(validTableHighlightCommandV2(valid)).toBe(true);
    for (const candidate of invalid) {
      expect(validTableHighlightCommandV2(candidate)).toBe(false);
      refuse(doc, candidate as TableHighlightCommandV2, "ROW_COMMAND_INVALID");
    }
  });

  it.each([false, true])("refreshes a rewritten highlight and both range edges, including dormant=%s", (dormant) => {
    const initial = tableDocument({ ...singleTable(), highlightWord: wordAnchor(2), highlightRows: dormant ? [] : [2] });
    const session = createRowEditSessionV2(initial);
    for (const [index, replacement] of [[2, "Gamma,"], [1, "Beta"], [3, "delta!"]] as const) {
      const before = session.document;
      const { row, event } = occurrence(before);
      const token = row.tokens.find((item) => item.id === tokenId(index))!;
      const depth = session.undoDepth;
      const result = session.apply({ kind: "edit_narration_text", rowId: row.id,
        startOffset: token.startOffset, endOffset: token.endOffset, insertedText: replacement,
        editId: "00000000-0000-4000-8000-0000000b0001" });
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      const next = session.document;
      const updated = occurrence(next);
      const expectedAnchor = { ...wordAnchor(index), quotedWord: replacement, anchorVersion: updated.row.version };
      expect(updated.row.tokens.find((item) => item.id === tokenId(index))?.value).toBe(replacement);
      if (index === 2) expect(updated.values.highlightWord).toEqual(expectedAnchor);
      if (index === 1) expect(updated.event.timing.start).toEqual({ kind: "word", anchor: expectedAnchor });
      if (index === 3) expect(updated.event.timing.end).toEqual({ kind: "audible_word_end", anchor: { ...expectedAnchor, affinity: "after" } });
      expect(updated.values.highlightRows).toEqual(dormant ? [] : [2]);
      expect(updated.event.version).toBe(event.version + 1);
      expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(next))).toEqual({ ok: true, document: next });
      expect(session.undoDepth).toBe(depth + 1);
      expect(session.undo().ok).toBe(true);
      expect(session.document).toEqual({ ...before, rowEditRevision: session.revision });
      expect(session.redo().ok).toBe(true);
      expect(session.document).toEqual({ ...next, rowEditRevision: session.revision });
    }
    expect(occurrence(session.document).values.highlightWord?.quotedWord).toBe("Gamma,");
  });

  it("refuses anchor refresh atomically when an overlay version cannot advance", () => {
    const doc = tableDocument({ ...singleTable(), highlightWord: wordAnchor(2) });
    const { row, event } = occurrence(doc);
    event.version = Number.MAX_SAFE_INTEGER;
    const before = structuredClone(doc);
    const token = row.tokens[2]!;
    const session = createRowEditSessionV2(doc);
    const result = session.apply({ kind: "edit_narration_text", rowId: row.id,
      startOffset: token.endOffset, endOffset: token.endOffset, insertedText: ",",
      editId: "00000000-0000-4000-8000-0000000b0001" });
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((item) => item.code)).toContain("TABLE_HIGHLIGHT_STALE");
    expect(session.document).toEqual(before);
    expect(doc).toEqual(before);
    expect(session.undoDepth).toBe(0);
  });

  it("refreshes the surviving word at a referenced Table range edge without retargeting the edge", () => {
    const doc = tableDocument({ ...singleTable(), highlightWord: wordAnchor(2) });
    const { row, event } = occurrence(doc);
    const sibling = { ...structuredClone(event), id: "00000000-0000-4000-8000-0000000a0020",
      payload: { ...event.payload, payloadId: "00000000-0000-4000-8000-0000000a0021" } };
    delete sibling.table;
    row.overlayEvents.push(sibling);
    event.timing.end = { kind: "event_edge", eventId: sibling.id, edge: "end" };
    const token = row.tokens[3]!;
    const result = applyRowEditV2(doc, 0, { kind: "edit_narration_text", rowId: row.id,
      startOffset: token.endOffset, endOffset: token.endOffset, insertedText: "!",
      editId: "00000000-0000-4000-8000-0000000b0001" });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const updated = occurrence(result.document);
    expect(updated.event.timing.end).toEqual(event.timing.end);
    expect(updated.values.highlightWord).toEqual(wordAnchor(2));
    expect(updated.row.overlayEvents[1]!.timing.end).toEqual({ kind: "audible_word_end",
      anchor: { ...wordAnchor(3), affinity: "after", quotedWord: "delta!", anchorVersion: updated.row.version } });
    expect(updated.row.overlayEvents[1]!.version).toBe(sibling.version + 1);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(result.document)).ok).toBe(true);
  });

  it.each([false, true])("preserves token identity through text edits, including dormant=%s", (dormant) => {
    const session = createRowEditSessionV2(tableDocument());
    expect(session.apply(command(session.document, { kind: "set_word", tokenId: tokenId(2) })).ok).toBe(true);
    if (dormant) expect(session.apply(command(session.document, { kind: "set_rows", rows: [] })).ok).toBe(true);
    const editId = "00000000-0000-4000-8000-0000000b0001";
    const textEdit = (startOffset: number, endOffset: number, insertedText: string) =>
      session.apply({ kind: "edit_narration_text", rowId: tableIds.row, startOffset, endOffset, insertedText, editId });
    expect(textEdit(0, 0, "new words ").ok).toBe(true);
    expect(occurrence(session.document).values.highlightWord).toMatchObject({ tokenId: tokenId(2), quotedWord: "gamma" });
    const before = session.document, depth = session.undoDepth;
    const start = "new words ".length + rowText.indexOf("gamma");
    const result = textEdit(start, start + "gamma ".length, "");
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((item) => item.code)).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
    expect(session.document).toEqual(before);
    expect(session.undoDepth).toBe(depth);
    if (dormant) expect(session.apply(command(session.document, { kind: "set_rows", rows: [2] })).ok).toBe(true);
    const { row } = occurrence(session.document);
    expect(session.apply(command(session.document, { kind: "set_word", tokenId: tokenId(1) })).ok).toBe(true);
    expect(occurrence(session.document).values.highlightWord).toEqual({ ...wordAnchor(1), anchorVersion: row.version });
  });
});
