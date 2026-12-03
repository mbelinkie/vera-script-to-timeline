import { describe, expect, it } from "vitest";
import {
  createRowEditSessionV2, deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2, validateScriptDocumentV2,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2, TableValuesV2 } from "@vera/contracts/v2";
import {
  EV24_TABLE_DEFAULTS, EV24_TABLE_LIMITS, EV24_TABLE_SETTING_HASH, resolveEv24TableLayout,
} from "../src/ev24-table.js";
import {
  TABLE_REVISION, rowText, singleTable, tableDocument, tableIds, tableRows, tokenId, twoGroupsTable, withValues, wordAnchor,
} from "./table-fixtures.js";

const base = "/activeDraft/blocks/0/overlayEvents/0/table/values";
const overlayOf = (doc: ScriptDocumentV2) => (doc.activeDraft.blocks[0] as NarrationBlockV2).overlayEvents[0]! as unknown as Record<string, unknown>;
const diagnosticsOf = (doc: unknown) => validateScriptDocumentV2(doc).diagnostics.filter((item) => item.severity !== "warning");

describe("EV24 Table limits module", () => {
  it("pins the accepted template and exports the template limits and defaults", () => {
    expect(EV24_TABLE_SETTING_HASH).toBe(TABLE_REVISION);
    expect(EV24_TABLE_LIMITS).toEqual({
      single: { minColumns: 1, maxColumns: 6, maxBodyRows: 13 },
      two_groups: { minColumns: 2, maxColumns: 3, maxBodyRows: 26 },
    });
    expect(EV24_TABLE_DEFAULTS).toMatchObject({ layout: "auto", highlightRows: [], tableTextSize: 60, shrinkToFit: false });
  });

  it.each([
    ["auto", 3, 13, "single"], ["auto", 3, 14, "two_groups"], ["auto", 2, 26, "two_groups"],
    ["auto", 4, 14, "single"], ["auto", 1, 14, "single"], ["single", 3, 20, "single"], ["two_groups", 3, 2, "two_groups"],
  ] as const)("resolves %s with %i columns and %i body rows to %s", (layout, columns, rows, expected) => {
    expect(resolveEv24TableLayout(layout, columns, rows)).toBe(expected);
  });
});

describe("Table graphic in the script format", () => {
  it.each([["single", singleTable()], ["two groups", twoGroupsTable()]])("accepts a valid %s table and round-trips it byte for byte", (_name, values) => {
    const doc = tableDocument(values);
    expect(diagnosticsOf(doc)).toEqual([]);
    const saved = serializeAuthoringDocumentV2(doc);
    const loaded = deserializeAuthoringDocumentV2(saved);
    expect(loaded.ok, JSON.stringify(loaded)).toBe(true);
    if (loaded.ok) expect(serializeAuthoringDocumentV2(loaded.document)).toBe(saved);
  });

  it("accepts blank cells, auto layout over 13 rows with two columns, and a highlight word inside the range", () => {
    expect(diagnosticsOf(withValues((v) => { v.tableData = tableRows(2, 20); v.layout = "auto"; v.highlightRows = [20]; }))).toEqual([]);
    expect(diagnosticsOf(withValues((v) => { v.highlightWord = wordAnchor(2); }))).toEqual([]);
    expect(diagnosticsOf(withValues((v) => { v.tableData = [["A", ""], ["", ""]]; v.highlightRows = []; }))).toEqual([]);
  });

  it.each([
    ["a quote box", { quoteBox: { researchQuoteId: tableIds.row, displayText: "q", speakerName: "", speakerTitle: "", citationText: "c", italicSpan: null, templateRevision: "r", backgroundPayloadId: tableIds.payload } }],
    ["a lower third", { lowerThird: { templateRevision: TABLE_REVISION, values: { country: "switzerland", year: 2024, topLineOverride: null, bottomLineOverride: null, badgeOverrideAssetId: null } } }],
  ])("refuses a table together with %s", (_name, other) => {
    const alone = tableDocument();
    delete (overlayOf(alone) as Record<string, unknown>).table;
    Object.assign(overlayOf(alone), other);
    expect(validateScriptDocumentV2(alone).valid, JSON.stringify(validateScriptDocumentV2(alone).diagnostics)).toBe(true);
    const both = tableDocument();
    Object.assign(overlayOf(both), other);
    expect(validateScriptDocumentV2(both).valid).toBe(false);
  });

  it("requires the table to sit on a muted graphic revision overlay like the other EV24 graphics", () => {
    const picture = { kind: "visual", payloadId: tableIds.payload, pictureKind: "image",
      source: { kind: "media_reference", mediaReferenceId: tableIds.graphic }, sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" };
    const control = tableDocument();
    delete overlayOf(control).table;
    overlayOf(control).payload = picture;
    expect(validateScriptDocumentV2(control).valid, JSON.stringify(validateScriptDocumentV2(control).diagnostics)).toBe(true);
    const doc = tableDocument();
    overlayOf(doc).payload = picture;
    expect(validateScriptDocumentV2(doc).valid).toBe(false);
  });

  it("rejects unknown fields, stored Box Width and Panel Opacity, and malformed value types", () => {
    for (const change of [
      (v: Record<string, unknown>) => { v.boxWidth = 800; },
      (v: Record<string, unknown>) => { v.panelOpacity = 0.5; },
      (v: Record<string, unknown>) => { v.layout = "triple"; },
      (v: Record<string, unknown>) => { v.tableData = [["a", 1]]; },
      (v: Record<string, unknown>) => { v.tableData = []; },
      (v: Record<string, unknown>) => { v.tableData = [[]]; },
      (v: Record<string, unknown>) => { v.tableData = "a\tb"; },
      (v: Record<string, unknown>) => { v.highlightRows = [0]; },
      (v: Record<string, unknown>) => { v.highlightRows = [1.5]; },
      (v: Record<string, unknown>) => { v.highlightRows = [2, 2]; },
      (v: Record<string, unknown>) => { v.tableTextSize = 0; },
      (v: Record<string, unknown>) => { v.shrinkToFit = "yes"; },
      (v: Record<string, unknown>) => { delete v.title; },
      (v: Record<string, unknown>) => { v.columnWidths = [1, 0, 1]; },
    ]) expect(validateScriptDocumentV2(withValues(change)).valid).toBe(false);
  });

  it.each([
    ["seven columns in Single", (v: Record<string, unknown>) => { v.tableData = tableRows(7, 3); v.highlightRows = []; }, "TABLE_LAYOUT_LIMIT_EXCEEDED", `${base}/tableData`],
    ["fourteen body rows in Single", (v: Record<string, unknown>) => { v.tableData = tableRows(3, 14); v.highlightRows = []; }, "TABLE_LAYOUT_LIMIT_EXCEEDED", `${base}/tableData`],
    ["one column in Two Groups", (v: Record<string, unknown>) => { v.layout = "two_groups"; v.tableData = tableRows(1, 14); v.highlightRows = []; }, "TABLE_LAYOUT_LIMIT_EXCEEDED", `${base}/tableData`],
    ["four columns in Two Groups", (v: Record<string, unknown>) => { v.layout = "two_groups"; v.tableData = tableRows(4, 14); v.highlightRows = []; }, "TABLE_LAYOUT_LIMIT_EXCEEDED", `${base}/tableData`],
    ["twenty-seven body rows in Two Groups", (v: Record<string, unknown>) => { v.layout = "two_groups"; v.tableData = tableRows(3, 27); v.highlightRows = []; }, "TABLE_LAYOUT_LIMIT_EXCEEDED", `${base}/tableData`],
    ["auto with 14 rows and 4 columns", (v: Record<string, unknown>) => { v.layout = "auto"; v.tableData = tableRows(4, 14); v.highlightRows = []; }, "TABLE_LAYOUT_LIMIT_EXCEEDED", `${base}/tableData`],
    ["auto with 27 rows", (v: Record<string, unknown>) => { v.layout = "auto"; v.tableData = tableRows(3, 27); v.highlightRows = []; }, "TABLE_LAYOUT_LIMIT_EXCEEDED", `${base}/tableData`],
    ["a ragged rectangle", (v: Record<string, unknown>) => { (v.tableData as string[][])[3] = ["only", "two"]; }, "TABLE_DATA_RAGGED", `${base}/tableData/3`],
    ["a header with no body rows", (v: Record<string, unknown>) => { v.tableData = [["A", "B"]]; v.highlightRows = []; }, "TABLE_DATA_EMPTY", `${base}/tableData`],
    ["a highlighted row that does not exist", (v: Record<string, unknown>) => { v.highlightRows = [2, 6]; }, "TABLE_HIGHLIGHT_ROW_INVALID", `${base}/highlightRows/1`],
    ["column widths that do not match the columns", (v: Record<string, unknown>) => { v.columnWidths = [1, 1]; }, "TABLE_COLUMN_WIDTHS_INVALID", `${base}/columnWidths`],
    ["an unpaired surrogate in a cell", (v: Record<string, unknown>) => { (v.tableData as string[][])[2]![1] = "bad\ud83c"; }, "TABLE_TEXT_INVALID", `${base}/tableData/2/1`],
    ["an unpaired surrogate in a header", (v: Record<string, unknown>) => { (v.tableData as string[][])[0]![0] = "\udf0d"; }, "TABLE_TEXT_INVALID", `${base}/tableData/0/0`],
    ["an unpaired surrogate in the title", (v: Record<string, unknown>) => { v.title = "x\ud83c"; }, "TABLE_TEXT_INVALID", `${base}/title`],
    ["a highlight word before the range", (v: Record<string, unknown>) => { v.highlightWord = wordAnchor(0); }, "TABLE_HIGHLIGHT_WORD_INVALID", `${base}/highlightWord`],
    ["a highlight word after the range", (v: Record<string, unknown>) => { v.highlightWord = wordAnchor(4); }, "TABLE_HIGHLIGHT_WORD_INVALID", `${base}/highlightWord`],
    ["a highlight word whose token is gone", (v: Record<string, unknown>) => { v.highlightWord = { ...wordAnchor(2), tokenId: tokenId(42) }; }, "TABLE_HIGHLIGHT_WORD_INVALID", `${base}/highlightWord`],
    ["a highlight word whose quoted word differs", (v: Record<string, unknown>) => { v.highlightWord = { ...wordAnchor(2), quotedWord: "other" }; }, "TABLE_HIGHLIGHT_WORD_INVALID", `${base}/highlightWord`],
  ])("refuses %s with a plain message and the JSON path", (_name, change, code, jsonPath) => {
    const doc = withValues(change);
    const found = diagnosticsOf(doc).find((item) => item.code === code);
    expect(found, JSON.stringify(diagnosticsOf(doc))).toBeDefined();
    expect(found).toMatchObject({ jsonPath, blockId: tableIds.row, entityId: tableIds.overlay });
    expect(found!.message.length).toBeGreaterThan(20);
    expect(deserializeAuthoringDocumentV2(JSON.stringify(doc)).ok).toBe(false);
  });

  it("names the numbers that do not fit", () => {
    const found = diagnosticsOf(withValues((v) => { v.tableData = tableRows(7, 3); v.highlightRows = []; }))[0]!;
    expect(found.message).toContain("7 columns");
    expect(found.message).toContain("6");
  });
});

describe("Table highlight word follows text edits like a visual cue", () => {
  const withWord = () => withValues((v) => { v.highlightWord = wordAnchor(2); });
  const edit = (doc: ScriptDocumentV2, startOffset: number, endOffset: number, insertedText: string) => {
    const session = createRowEditSessionV2(doc);
    const result = session.apply({ kind: "edit_narration_text", rowId: tableIds.row, startOffset, endOffset, insertedText,
      editId: "00000000-0000-4000-8000-0000000b0001" });
    return { result, session };
  };
  const tableOf = (doc: ScriptDocumentV2) => (overlayOf(doc).table as { values: TableValuesV2 }).values;

  it("keeps the word anchored by token id when words are added before and after it", () => {
    for (const [start, end, text] of [[0, 0, "new words "], [rowText.length, rowText.length, " tail"], [6, 6, "extra "]] as const) {
      const { result } = edit(withWord(), start, end, text);
      expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
      expect(tableOf(result.document).highlightWord).toMatchObject({ tokenId: tokenId(2), quotedWord: "gamma" });
      expect(diagnosticsOf(result.document)).toEqual([]);
    }
  });

  it("refuses an edit that deletes the highlight word from the range, and Undo is not needed", () => {
    const { result } = edit(withWord(), 11, 17, "");
    expect(result.ok).toBe(false);
    expect(result.diagnostics.map((item) => item.code)).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
  });

  it("refuses deleting the word through the omission path as it does for visual cues", () => {
    const doc = withWord();
    (overlayOf(doc).table as { values: TableValuesV2 }).values.highlightWord = { ...wordAnchor(2), quotedWord: "gamma" };
    const stale = structuredClone(doc);
    (stale.activeDraft.blocks[0] as NarrationBlockV2).tokens.splice(2, 1);
    expect(diagnosticsOf(stale).map((item) => item.code)).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
  });
});
