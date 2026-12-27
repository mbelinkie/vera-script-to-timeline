import { createHash } from "node:crypto";
import { createSortingProjectionV2, projectSortingDocumentV2, updateSortingProjectionV2 } from "../src/authoring-v2-sorting-projection.js";
import { describe, expect, it } from "vitest";
import {
  applyRowEditV2, createRowEditSessionV2, deserializeAuthoringDocumentV2, projectPrimarySequenceV2, serializeAuthoringDocumentV2, validateScriptDocumentV2,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, NarrationTokenTimingMapV2, ScriptDocumentV2, TableValuesV2 } from "@vera/contracts/v2";
import {
  EV24_TABLE_DEFAULTS, EV24_TABLE_LIMITS, EV24_TABLE_SETTING_HASH, resolveEv24TableLayout,
} from "@vera/contracts/ev24-table";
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
    delete (overlayOf(alone)).table;
    Object.assign(overlayOf(alone), other);
    expect(validateScriptDocumentV2(alone).valid, JSON.stringify(validateScriptDocumentV2(alone).diagnostics)).toBe(true);
    const both = tableDocument();
    Object.assign(overlayOf(both), other);
    expect(validateScriptDocumentV2(both).valid).toBe(false);
  });

  // The base payload schema ties graphic, graphic_revision and mute together, so a single field cannot be
  // changed on its own: these inputs validate without a Table, and only the Table rule refuses them.
  it.each([
    ["a still image", { pictureKind: "image", source: { kind: "media_reference", mediaReferenceId: tableIds.graphic } }],
    ["a clip with its own audio", { pictureKind: "clip", sourceUsage: { sourceInFrame: 0 }, audioPolicy: "quiet",
      source: { kind: "media_reference", mediaReferenceId: tableIds.graphic } }],
  ])("requires a muted graphic revision overlay: refuses %s", (_name, change) => {
    const alone = tableDocument();
    delete overlayOf(alone).table;
    Object.assign(overlayOf(alone).payload as Record<string, unknown>, change);
    expect(validateScriptDocumentV2(alone).valid, JSON.stringify(validateScriptDocumentV2(alone).diagnostics)).toBe(true);
    const doc = tableDocument();
    Object.assign(overlayOf(doc).payload as Record<string, unknown>, change);
    expect(validateScriptDocumentV2(doc).valid).toBe(false);
  });

  it("refuses a table that does not carry the accepted template revision, even one that is a well-formed hash", () => {
    const doc = tableDocument();
    (overlayOf(doc).table as { templateRevision: string }).templateRevision = `sha256:${"0".repeat(64)}`;
    expect(validateScriptDocumentV2(doc).valid).toBe(false);
    expect(deserializeAuthoringDocumentV2(JSON.stringify(doc)).ok).toBe(false);
  });

  it("names the empty header in the schema message and path", () => {
    const found = validateScriptDocumentV2(withValues((v) => { v.tableData = [[], ["a"]]; v.highlightRows = []; })).diagnostics;
    expect(found).toContainEqual(expect.objectContaining({ code: "SCHEMA_INVALID", jsonPath: `${base}/tableData/0`,
      message: expect.stringContaining("fewer than 1 items") as string }));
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
  ])("refuses %s with a plain message and the JSON path", (name, change, code, jsonPath) => {
    const doc = withValues(change);
    const found = diagnosticsOf(doc).find((item) => item.code === code);
    expect(found, JSON.stringify(diagnosticsOf(doc))).toBeDefined();
    expect(found).toMatchObject({ jsonPath, blockId: tableIds.row, entityId: tableIds.overlay });
    const expected: Record<string, string | string[]> = {
      "seven columns in Single": "7 columns", "fourteen body rows in Single": "14 data rows",
      "one column in Two Groups": ["2 to 3 columns", "has 1 column"], "four columns in Two Groups": "4 columns",
      "twenty-seven body rows in Two Groups": "27 data rows", "auto with 14 rows and 4 columns": "14 data rows",
      "auto with 27 rows": "27 data rows", "a ragged rectangle": "Row 4 has 2 cells",
      "a header with no body rows": "no data rows", "a highlighted row that does not exist": "row 6 does not exist",
      "column widths that do not match the columns": "2 column widths for 3 columns",
      "an unpaired surrogate in a cell": "cell 2 of row 3", "an unpaired surrogate in a header": "cell 1 of row 1",
      "an unpaired surrogate in the title": "table title",
    };
    const wanted = expected[name] ?? (name.startsWith("a highlight word") ? ["highlight word", "inside the table's own range"] : []);
    for (const text of Array.isArray(wanted) ? wanted : [wanted]) expect(found!.message).toContain(text);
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

describe("Table highlight word respects which edge bounds the range", () => {
  const edged = (startKind: "word" | "audible_word_end", endKind: "word" | "audible_word_end", index: number) => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(index); });
    const timing = overlayOf(doc).timing as { start: unknown; end: unknown };
    timing.start = { kind: startKind, anchor: { ...wordAnchor(1), affinity: startKind === "word" ? "before" : "after" } };
    timing.end = { kind: endKind, anchor: { ...wordAnchor(3), affinity: endKind === "word" ? "before" : "after" } };
    return diagnosticsOf(doc).some((item) => item.code === "TABLE_HIGHLIGHT_WORD_INVALID");
  };
  it("includes the last word when the range ends at its audible end", () => expect(edged("word", "audible_word_end", 3)).toBe(false));
  it("excludes the last word when the range ends at its onset", () => {
    expect(edged("word", "word", 3)).toBe(true);
    expect(edged("word", "word", 2)).toBe(false);
  });
  it("includes the first word when the range starts at its onset", () => expect(edged("word", "audible_word_end", 1)).toBe(false));
  it("excludes the first word when the range starts after its audible end", () => {
    expect(edged("audible_word_end", "audible_word_end", 1)).toBe(true);
    expect(edged("audible_word_end", "audible_word_end", 2)).toBe(false);
  });
});

describe("Table highlight word range through event edges and parked rows", () => {
  const second = (end: unknown) => ({
    id: "00000000-0000-4000-8000-0000000a0020",
    payload: { kind: "visual", payloadId: "00000000-0000-4000-8000-0000000a0021", pictureKind: "graphic",
      source: { kind: "graphic_revision", graphicId: tableIds.graphic, revisionId: tableIds.revision },
      sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" },
    timing: { kind: "timed", start: { kind: "word", anchor: wordAnchor(0) }, end },
    version: 1,
  });
  const edgeDoc = (index: number) => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(index); });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    // The Table ends where the other overlay starts its end at the onset of delta.
    row.overlayEvents.push(second({ kind: "word", anchor: wordAnchor(3) }) as never);
    (overlayOf(doc).timing as { end: unknown }).end = { kind: "event_edge", eventId: "00000000-0000-4000-8000-0000000a0020", edge: "end" };
    return doc;
  };
  it("resolves an event-edge end to the referenced overlay's edge", () => {
    expect(diagnosticsOf(edgeDoc(2))).toEqual([]);
    for (const outside of [3, 4]) {
      expect(diagnosticsOf(edgeDoc(outside)).map((item) => item.code), `word ${outside}`).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
    }
  });
  // The other overlay derives one edge from its other anchor and its duration, so the Table's edge is not that anchor.
  const derived = (index: number, tableEdge: "start" | "end", target: Record<string, unknown>) => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(index); });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    row.overlayEvents.push({ ...second({}), timing: { kind: "timed", ...target } } as never);
    const timing = overlayOf(doc).timing as Record<string, unknown>;
    timing[tableEdge] = { kind: "event_edge", eventId: "00000000-0000-4000-8000-0000000a0020", edge: tableEdge === "start" ? "end" : "start" };
    return diagnosticsOf(doc).some((item) => item.code === "TABLE_HIGHLIGHT_WORD_INVALID");
  };
  it("does not treat an event edge the target derives from its duration as an open bound", () => {
    // The Table starts at beta and ends where the overlay starts; that overlay ends at delta and lasts 250 ms.
    const ends = (index: number) => {
      const doc = withValues((v) => { v.highlightWord = wordAnchor(index); });
      const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
      row.overlayEvents.push({ ...second({ kind: "word", anchor: wordAnchor(3) }), timing: { kind: "timed", end: { kind: "word", anchor: wordAnchor(3) }, durationMs: 250 } } as never);
      Object.assign(overlayOf(doc).timing as object, { start: { kind: "word", anchor: wordAnchor(1) },
        end: { kind: "event_edge", eventId: "00000000-0000-4000-8000-0000000a0020", edge: "start" } });
      return diagnosticsOf(doc).some((item) => item.code === "TABLE_HIGHLIGHT_WORD_INVALID");
    };
    expect(ends(4)).toBe(true);
    expect(ends(2)).toBe(false);
  });
  it("bounds a Table start that follows a derived end edge from below, and leaves the unbounded side open", () => {
    const wordAt = (i: number) => ({ kind: "word", anchor: wordAnchor(i) });
    // The overlay starts at gamma and lasts 250 ms, so its derived end is at gamma or later: alpha and beta are refused.
    expect(derived(0, "start", { start: wordAt(2), durationMs: 250 })).toBe(true);
    expect(derived(2, "start", { start: wordAt(2), durationMs: 250 })).toBe(false);
  });

  it("resolves a Table start that follows another overlay's start to beta", () => {
    const build = (index: number) => {
      const doc = withValues((v) => { v.highlightWord = wordAnchor(index); });
      const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
      row.overlayEvents.push({ ...second({ kind: "word", anchor: wordAnchor(3) }), timing: { kind: "timed",
        start: { kind: "word", anchor: wordAnchor(1) }, end: { kind: "word", anchor: wordAnchor(3) } } } as never);
      (overlayOf(doc).timing as { start: unknown }).start = { kind: "event_edge", eventId: "00000000-0000-4000-8000-0000000a0020", edge: "start" };
      return doc;
    };
    expect(diagnosticsOf(build(0)).map((item) => item.code), "alpha").toContain("TABLE_HIGHLIGHT_WORD_INVALID");
    expect(diagnosticsOf(build(2)), "gamma").toEqual([]);
  });
  it("resolves a Table lower bound through an explicit start and a duration-derived end", () => {
    const build = (index: number) => {
      const doc = withValues((v) => { v.highlightWord = wordAnchor(index); });
      const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
      const a = second({ kind: "word", anchor: wordAnchor(3) });
      const bId = "00000000-0000-4000-8000-0000000a0022";
      row.overlayEvents.push({
        ...a, id: bId, payload: { ...a.payload, payloadId: "00000000-0000-4000-8000-0000000a0023" },
        timing: { kind: "timed", start: { kind: "word", anchor: wordAnchor(1) }, durationMs: 250 },
      } as never);
      row.overlayEvents.push({
        ...a, timing: { kind: "timed", start: { kind: "event_edge", eventId: bId, edge: "end" },
          end: { kind: "word", anchor: wordAnchor(3) } },
      } as never);
      (overlayOf(doc).timing as { start: unknown }).start = { kind: "event_edge", eventId: a.id, edge: "start" };
      return doc;
    };
    expect(diagnosticsOf(build(2)), "gamma").toEqual([]);
    expect(diagnosticsOf(build(0)), "alpha").toEqual([expect.objectContaining({
      code: "TABLE_HIGHLIGHT_WORD_INVALID", entityId: tableIds.overlay,
      jsonPath: `${base}/highlightWord`,
    })]);
  });

  const uid = (n: number) => `00000000-0000-4000-8000-${(0xb00000000000 + n).toString(16).padStart(12, "0")}`;
  const neighbour = (doc: ScriptDocumentV2, n: number) => {
    const clone = structuredClone(doc.activeDraft.blocks[0]) as unknown as NarrationBlockV2;
    clone.id = uid(n);
    clone.overlayEvents = [];
    const sequence = clone.primaryVisualSequence!;
    clone.primaryVisualSequence = { ...sequence, id: uid(n + 1), slots: [{ ...sequence.slots[0]!, id: uid(n + 2) }] };
    clone.tokens = clone.tokens.map((token, index) => ({ ...token, id: uid(n + 10 + index) }));
    return clone;
  };
  const partialRestore = (direction: "next" | "previous") => {
    const doc = tableDocument();
    const x = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const a = neighbour(doc, 0x100), b = neighbour(doc, 0x200);
    const event = x.overlayEvents[0]!;
    delete event.table;
    const source = direction === "next" ? a : b;
    const target = direction === "next" ? b : a;
    const historicalGap = direction === "next"
      ? { beforeBlockId: a.id, afterBlockId: x.id }
      : { beforeBlockId: x.id, afterBlockId: b.id };
    Object.assign(event.timing, {
      [direction === "next" ? "start" : "end"]: { kind: "between_blocks", ...historicalGap },
    });
    const savedEvent = structuredClone(event);
    doc.activeDraft.blocks = [a, x, b];
    expect(diagnosticsOf(doc)).toEqual([]);
    const parked = applyRowEditV2(doc, 0, {
      kind: "stash_rows", rowIds: direction === "next" ? [a.id, x.id] : [x.id, b.id], bundleId: uid(0x600),
    });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    const restore = applyRowEditV2(parked.document, 1, {
      kind: "place_stash_rows", rowIds: [source.id],
      destination: { sectionId: null, afterRowId: direction === "previous" ? a.id : null,
        beforeRowId: direction === "next" ? b.id : null },
    });
    expect(restore.ok, JSON.stringify(restore.diagnostics)).toBe(true);
    expect(restore.document.activeDraft.blocks.map((row) => row.id)).toEqual([a.id, b.id]);
    expect(restore.document.stash?.[0]?.rows.map((row) => row.id)).toEqual([x.id]);
    const command = { kind: "join_rows" as const, rowId: source.id, direction, destinationRowId: target.id, words: null };
    return { document: restore.document, command, a, b, target, savedEvent };
  };

  it.each(["next", "previous"] as const)("joins %s after a partial Stash restore, preserving the historical parked gap", (direction) => {
    const { document, command, a, b, target, savedEvent } = partialRestore(direction);
    const join = applyRowEditV2(document, 2, command);
    expect(join.ok, JSON.stringify(join.diagnostics)).toBe(true);
    expect(join.document.rowEditRevision).toBe(3);
    expect(join.document.activeDraft.blocks.map((row) => row.id)).toEqual([target.id]);
    expect((join.document.activeDraft.blocks[0] as NarrationBlockV2).tokens.map((token) => token.id))
      .toEqual([...a.tokens, ...b.tokens].map((token) => token.id));
    expect((join.document.stash![0]!.rows[0] as NarrationBlockV2).overlayEvents[0]).toEqual(savedEvent);
    const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(join.document));
    expect(loaded.ok && loaded.document).toEqual(join.document);
  });

  it.each(["next", "previous"] as const)("refuses %s when a parked overlay actually names the joined gap", (direction) => {
    const { document, command, a, b, savedEvent } = partialRestore(direction);
    // A saved ordinary graphic can have unfinished timing; the join must not erase this exact boundary.
    const event = (document.stash![0]!.rows[0] as NarrationBlockV2).overlayEvents[0]!;
    Object.assign(event.timing, {
      [direction === "next" ? "start" : "end"]: { kind: "between_blocks", beforeBlockId: a.id, afterBlockId: b.id },
    });
    expect(diagnosticsOf(document)).toEqual([]);
    const before = structuredClone(document);
    const join = applyRowEditV2(document, 2, command);
    expect(join.ok).toBe(false);
    expect(join.diagnostics).toEqual([expect.objectContaining({
      code: "ROW_REFERENCE_REVIEW_REQUIRED", entityId: savedEvent.id,
      message: "A saved Stash row times an overlay at the gap between these two rows. Restore or delete it before joining them.",
    })]);
    expect(join.document).toBe(document);
    expect(document).toEqual(before);
  });

  it("resolves the gaps next to the row as the row start and end", () => {
    const build = (index: number) => {
      const doc = withValues((v) => { v.highlightWord = wordAnchor(index); });
      const [before, after] = [neighbour(doc, 0x100), neighbour(doc, 0x200)];
      const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
      doc.activeDraft.blocks = [before, row, after];
      row.overlayEvents.push({ ...second({}), timing: { kind: "timed",
        start: { kind: "between_blocks", beforeBlockId: before.id, afterBlockId: row.id },
        end: { kind: "between_blocks", beforeBlockId: row.id, afterBlockId: after.id } } } as never);
      const timing = row.overlayEvents[0]!.timing as unknown as { start: unknown; end: unknown };
      timing.start = { kind: "event_edge", eventId: "00000000-0000-4000-8000-0000000a0020", edge: "start" };
      timing.end = { kind: "event_edge", eventId: "00000000-0000-4000-8000-0000000a0020", edge: "end" };
      return doc;
    };
    expect(diagnosticsOf(build(2))).toEqual([]);
    expect(diagnosticsOf(build(0))).toEqual([]);
    expect(diagnosticsOf(build(4))).toEqual([]);
  });

  // [A, Table, B, C] with the Table's own start and end set to the given gaps.
  const gapped = (index: number, start: [string, string] | number, end: [string, string] | number) => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(index); });
    const [a, b, c] = [neighbour(doc, 0x100), neighbour(doc, 0x200), neighbour(doc, 0x300)];
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    doc.activeDraft.blocks = [a, row, b, c];
    const ids: Record<string, string> = { A: a.id, Table: row.id, B: b.id, C: c.id };
    // A number is the onset of that word of the row; a pair is the gap between those two blocks.
    const gap = (point: [string, string] | number) => typeof point === "number"
      ? { kind: "word", anchor: wordAnchor(point) }
      : { kind: "between_blocks", beforeBlockId: ids[point[0]], afterBlockId: ids[point[1]] };
    Object.assign(row.overlayEvents[0]!.timing, { start: gap(start), end: gap(end) });
    return diagnosticsOf(doc).some((item) => item.code === "TABLE_HIGHLIGHT_WORD_INVALID");
  };
  it("accepts the current gaps right before and after the row", () => {
    expect(gapped(2, ["A", "Table"], ["Table", "B"])).toBe(false);
  });
  it("refuses a gap elsewhere in the draft as an open bound", () => {
    expect(gapped(2, ["B", "C"], ["Table", "B"])).toBe(true);
    expect(gapped(2, ["A", "Table"], ["B", "C"])).toBe(true);
  });
  it("refuses a stale gap that names the row but is no longer a current boundary", () => {
    expect(gapped(2, ["A", "Table"], ["Table", "C"])).toBe(true);
    expect(gapped(2, ["C", "Table"], ["Table", "B"])).toBe(true);
  });
  it("requires each gap to resolve on its own: a gap before the row cannot end it, nor a gap after the row start it", () => {
    // The other bound is a word, so a gap that failed to resolve would leave an open, accepting bound.
    expect(gapped(2, 1, ["A", "Table"])).toBe(true);
    expect(gapped(2, ["Table", "B"], 3)).toBe(true);
    expect(gapped(2, ["A", "Table"], 3)).toBe(false);
    expect(gapped(2, 1, ["Table", "B"])).toBe(false);
  });
  it("refuses the former neighbour gaps of a Table parked alone in the Stash", () => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const [a, b] = [neighbour(doc, 0x100), neighbour(doc, 0x200)];
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    Object.assign(overlayOf(doc).timing as object, {
      start: { kind: "between_blocks", beforeBlockId: a.id, afterBlockId: row.id },
      end: { kind: "between_blocks", beforeBlockId: row.id, afterBlockId: b.id },
    });
    doc.activeDraft.blocks = [a, b];
    doc.stash = [{ id: "00000000-0000-4000-8000-0000000a0030", rows: [row], supportingItems: [] }] as never;
    expect(diagnosticsOf(doc).map((item) => item.code)).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
  });

  it("reopens a document saved through stash_rows with a Table parked alone, using the bundle's original gap", () => {
    // Saved on the earlier rules: the Table starts at the gap after A and ends at delta; gamma is highlighted.
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const [a, b] = [neighbour(doc, 0x100), neighbour(doc, 0x200)];
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    Object.assign(overlayOf(doc).timing as object, {
      start: { kind: "between_blocks", beforeBlockId: a.id, afterBlockId: row.id },
      end: { kind: "word", anchor: wordAnchor(3) },
    });
    doc.activeDraft.blocks = [a, row, b];
    expect(diagnosticsOf(doc)).toEqual([]);
    const result = applyRowEditV2(doc, 0, { kind: "stash_rows", rowIds: [row.id], bundleId: uid(0x600) });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.stash?.[0]?.originalGap).toMatchObject({ afterRowId: a.id, beforeRowId: b.id });
    const saved = serializeAuthoringDocumentV2(result.document);
    const loaded = deserializeAuthoringDocumentV2(saved);
    expect(loaded.ok, JSON.stringify(loaded)).toBe(true);
    // A highlight word outside the original range is still refused after the reopen.
    const outside = structuredClone(result.document);
    const parked = outside.stash![0]!.rows[0] as NarrationBlockV2;
    parked.overlayEvents[0]!.table!.values.highlightWord = wordAnchor(4);
    expect(diagnosticsOf(outside).map((item) => item.code)).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
  });

  // Restore a boundary row through the real Stash commands, leaving the highlighted Table parked.
  const parkAdjacentTable = (side: "prefix" | "suffix", atSectionEnd = false, grouped = false) => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(atSectionEnd ? 4 : 2); });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const p = neighbour(doc, 0x100), a = neighbour(doc, 0x200), b = neighbour(doc, 0x300);
    const c = neighbour(doc, 0x400), extra = neighbour(doc, 0x500);
    const first = { type: "section" as const, id: uid(0x700), orderKey: "a", title: "Act one", version: 1 };
    const next = { ...first, id: uid(0x701), orderKey: "b", title: "Act two" };
    const moving = grouped ? [extra, a] : [a];
    const bundleRows = side === "prefix" ? [...moving, row] : [row, ...moving];
    Object.assign(overlayOf(doc).timing as object, {
      start: side === "prefix" ? { kind: "between_blocks", beforeBlockId: a.id, afterBlockId: row.id }
        : { kind: "word", anchor: wordAnchor(1) },
      end: atSectionEnd && side === "prefix" ? { kind: "between_blocks", beforeBlockId: row.id, afterBlockId: next.id }
        : side === "suffix" ? { kind: "between_blocks", beforeBlockId: row.id, afterBlockId: a.id }
          : { kind: "word", anchor: wordAnchor(3) },
    });
    doc.activeDraft.blocks = atSectionEnd ? [first, p, ...bundleRows, next, b, c] : [p, ...bundleRows, b, c];
    expect(diagnosticsOf(doc)).toEqual([]);
    const result = applyRowEditV2(doc, 0, {
      kind: "stash_rows", rowIds: bundleRows.map((r) => r.id), bundleId: uid(0x600),
    });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const destination = { sectionId: atSectionEnd ? first.id : null, afterRowId: p.id, beforeRowId: atSectionEnd ? null : b.id };
    expect(result.document.stash![0]!.originalGap).toEqual(destination);
    return { doc, row, a, b, c, next, moving, destination, parked: result.document };
  };

  it.each([
    ["restore_stash_rows", "prefix"], ["restore_stash_rows", "suffix"],
    ["place_stash_rows", "prefix"], ["place_stash_rows", "suffix"],
  ] as const)("keeps a highlighted Table valid after %s returns the %s at its old gap", (kind, side) => {
    const { doc, row, a, destination, parked } = parkAdjacentTable(side);
    const snapshot = structuredClone(parked);
    const restored = applyRowEditV2(parked, 1, { kind, rowIds: [a.id], destination });
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    expect(parked).toEqual(snapshot);
    const remaining = restored.document.stash![0]!;
    const newGap = side === "prefix" ? { ...destination, afterRowId: a.id } : { ...destination, beforeRowId: a.id };
    expect(remaining.rows.map((r) => r.id)).toEqual([row.id]);
    expect(remaining.originalGap).toEqual(newGap);
    expect((remaining.rows[0] as NarrationBlockV2).overlayEvents).toEqual(row.overlayEvents);
    expect(diagnosticsOf(restored.document)).toEqual([]);
    const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(restored.document));
    expect(loaded.ok && loaded.document).toEqual(restored.document);
    const blocked = applyRowEditV2(restored.document, 2, { kind: "delete_rows", rowIds: [a.id] });
    expect(blocked.ok).toBe(false);
    expect(blocked.document).toBe(restored.document);
    expect(blocked.diagnostics.map((d) => d.code)).toContain("ROW_REFERENCE_REVIEW_REQUIRED");
    const all = applyRowEditV2(restored.document, 2, {
      kind: "place_stash_rows", rowIds: [row.id], destination: newGap,
    });
    expect(all.ok, JSON.stringify(all.diagnostics)).toBe(true);
    expect(all.document.activeDraft.blocks.map((r) => r.id)).toEqual(doc.activeDraft.blocks.map((r) => r.id));
    expect((all.document.activeDraft.blocks.find((r) => r.id === row.id) as NarrationBlockV2).overlayEvents).toEqual(row.overlayEvents);
    expect(diagnosticsOf(all.document)).toEqual([]);
  });

  it.each(["restore_stash_rows", "place_stash_rows"] as const)("refuses %s of a Table boundary row to a different valid gap", (kind) => {
    const { row, a, b, c, parked } = parkAdjacentTable("prefix");
    const snapshot = structuredClone(parked);
    const misplaced = applyRowEditV2(parked, 1, {
      kind, rowIds: [a.id], destination: { sectionId: null, afterRowId: b.id, beforeRowId: c.id },
    });
    expect(misplaced.ok).toBe(false);
    expect(misplaced.diagnostics).toContainEqual(expect.objectContaining({ code: "TABLE_HIGHLIGHT_WORD_INVALID", blockId: row.id }));
    expect(misplaced.document).toBe(parked);
    expect(parked).toEqual(snapshot);
  });

  it("retains the original section-end heading evidence when restoring the prefix at its old gap", () => {
    const { doc, row, a, next, destination, parked } = parkAdjacentTable("prefix", true);
    const restored = applyRowEditV2(parked, 1, { kind: "place_stash_rows", rowIds: [a.id], destination });
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    const bundle = restored.document.stash![0]!;
    expect(bundle.originalGap).toEqual({ ...destination, afterRowId: a.id });
    expect(bundle.originalFollowingSection).toEqual({ rowId: row.id, sectionId: next.id });
    expect((bundle.rows[0] as NarrationBlockV2).overlayEvents).toEqual(row.overlayEvents);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(restored.document)).ok).toBe(true);
    const all = applyRowEditV2(restored.document, 2, {
      kind: "place_stash_rows", rowIds: [row.id], destination: { ...destination, afterRowId: a.id },
    });
    expect(all.ok, JSON.stringify(all.diagnostics)).toBe(true);
    expect(all.document.activeDraft.blocks.map((r) => r.id)).toEqual(doc.activeDraft.blocks.map((r) => r.id));
    expect(diagnosticsOf(all.document)).toEqual([]);
  });

  it("clears the former tail's heading evidence when returning a suffix at the section end", () => {
    const { doc, row, a, next, destination, parked } = parkAdjacentTable("suffix", true);
    expect(parked.stash![0]!.originalFollowingSection).toEqual({ rowId: a.id, sectionId: next.id });
    const placed = applyRowEditV2(parked, 1, { kind: "place_stash_rows", rowIds: [a.id], destination });
    expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
    const bundle = placed.document.stash![0]!;
    const newGap = { ...destination, beforeRowId: a.id };
    expect(bundle.originalGap).toEqual(newGap);
    expect(bundle.originalFollowingSection).toBeUndefined();
    expect((bundle.rows[0] as NarrationBlockV2).overlayEvents).toEqual(row.overlayEvents);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(placed.document)).ok).toBe(true);
    const all = applyRowEditV2(placed.document, 2, { kind: "place_stash_rows", rowIds: [row.id], destination: newGap });
    expect(all.ok, JSON.stringify(all.diagnostics)).toBe(true);
    expect(all.document.activeDraft.blocks.map((r) => r.id)).toEqual(doc.activeDraft.blocks.map((r) => r.id));
    expect(diagnosticsOf(all.document)).toEqual([]);
  });

  it("does not refresh a Table boundary when the selected prefix is inserted in reversed outline order", () => {
    const { row, moving, destination, parked } = parkAdjacentTable("prefix", false, true);
    const [first, second, table] = parked.stashOutline!;
    const reordered = applyRowEditV2(parked, 1, { kind: "set_stash_outline", entries: [second!, first!, table!] });
    expect(reordered.ok, JSON.stringify(reordered.diagnostics)).toBe(true);
    expect(reordered.document.stash![0]!.rows.map((r) => r.id)).toEqual([...moving.map((r) => r.id), row.id]);
    const snapshot = structuredClone(reordered.document);
    const refused = applyRowEditV2(reordered.document, 2, {
      kind: "place_stash_rows", rowIds: moving.map((r) => r.id), destination,
    });
    expect(refused.ok).toBe(false);
    expect(refused.diagnostics).toContainEqual(expect.objectContaining({ code: "TABLE_HIGHLIGHT_WORD_INVALID", blockId: row.id }));
    expect(refused.document).toBe(reordered.document);
    expect(reordered.document).toEqual(snapshot);
  });

  it("returns a consecutive grouped prefix without invalidating the remaining highlighted Table", () => {
    const { row, a, moving, destination, parked } = parkAdjacentTable("prefix", false, true);
    const groupId = uid(0x800);
    const grouped = applyRowEditV2(parked, 1, { kind: "group_stash_rows", groupId, rowIds: moving.map((r) => r.id) });
    expect(grouped.ok, JSON.stringify(grouped.diagnostics)).toBe(true);
    const placed = applyRowEditV2(grouped.document, 2, { kind: "place_stash_group", groupId, destination });
    expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
    expect(placed.document.activeDraft.blocks.slice(1, 3).map((r) => r.id)).toEqual(moving.map((r) => r.id));
    const bundle = placed.document.stash![0]!;
    expect(bundle.rows.map((r) => r.id)).toEqual([row.id]);
    expect(bundle.originalGap).toEqual({ ...destination, afterRowId: a.id });
    expect((bundle.rows[0] as NarrationBlockV2).overlayEvents).toEqual(row.overlayEvents);
    expect(diagnosticsOf(placed.document)).toEqual([]);
  });

  // Parks a Table alone with stash_rows, then reopens the saved document; the Table keeps its gaps to the former neighbours.
  const parkRoundTrip = (doc: ScriptDocumentV2, row: NarrationBlockV2, highlight: number) => {
    expect(diagnosticsOf(doc)).toEqual([]);
    const result = applyRowEditV2(doc, 0, { kind: "stash_rows", rowIds: [row.id], bundleId: uid(0x600) });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(result.document));
    expect(loaded.ok, JSON.stringify(loaded)).toBe(true);
    const outside = structuredClone(result.document);
    const parked = outside.stash![0]!.rows[0] as NarrationBlockV2;
    parked.overlayEvents[0]!.table!.values.highlightWord = wordAnchor(highlight);
    return { result, refused: diagnosticsOf(outside).map((item) => item.code).includes("TABLE_HIGHLIGHT_WORD_INVALID") };
  };

  it("parks and reopens a Table that starts at the gap right after a section heading", () => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const b = neighbour(doc, 0x200);
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const heading = { type: "section" as const, id: uid(0x700), orderKey: "a", title: "Act one", version: 1 };
    Object.assign(overlayOf(doc).timing as object, {
      start: { kind: "between_blocks", beforeBlockId: heading.id, afterBlockId: row.id }, end: { kind: "word", anchor: wordAnchor(3) },
    });
    doc.activeDraft.blocks = [heading, row, b] as never;
    const { result, refused } = parkRoundTrip(doc, row, 4);
    expect(result.document.stash?.[0]?.originalGap).toMatchObject({ sectionId: heading.id, afterRowId: null, beforeRowId: b.id });
    expect(refused).toBe(true);
  });

  it("parks and reopens a Table that ends at its former following gap, with a word-anchored start", () => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const [a, b] = [neighbour(doc, 0x100), neighbour(doc, 0x200)];
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    Object.assign(overlayOf(doc).timing as object, {
      start: { kind: "word", anchor: wordAnchor(1) }, end: { kind: "between_blocks", beforeBlockId: row.id, afterBlockId: b.id },
    });
    doc.activeDraft.blocks = [a, row, b];
    const { result, refused } = parkRoundTrip(doc, row, 0);
    expect(result.document.stash?.[0]?.originalGap).toMatchObject({ afterRowId: a.id, beforeRowId: b.id });
    expect(refused).toBe(true);
  });

  const sectionEnd = (sectioned: boolean, multiple: boolean) => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(4); });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const a = neighbour(doc, 0x100), b = neighbour(doc, 0x200);
    const first = { type: "section" as const, id: uid(0x700), orderKey: "a", title: "Act one", version: 1 };
    const next = { ...first, id: uid(0x701), orderKey: "b", title: "Act two" };
    Object.assign(overlayOf(doc).timing as object, {
      end: { kind: "between_blocks", beforeBlockId: row.id, afterBlockId: next.id },
    });
    doc.activeDraft.blocks = [...(sectioned ? [first] : []), a, row, next, b];
    const rows = multiple ? [a.id, row.id] : [row.id];
    const destination = { sectionId: sectioned ? first.id : null, afterRowId: multiple ? null : a.id, beforeRowId: null };
    expect(diagnosticsOf(doc)).toEqual([]);
    const parked = applyRowEditV2(doc, 0, { kind: "stash_rows", rowIds: rows, bundleId: uid(0x600) });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    return { doc, row, a, b, next, rows, destination, parked: parked.document };
  };

  it.each([[true, false], [false, false], [true, true], [false, true]])(
    "parks, reopens and restores an exact section-end Table (sectioned=%s, multi-row=%s)",
    (sectioned, multiple) => {
      const { doc, row, next, rows, destination, parked } = sectionEnd(sectioned, multiple);
      expect(parked.stash![0]!.originalGap).toEqual(destination);
      expect(parked.stash![0]!.originalFollowingSection).toEqual({ rowId: row.id, sectionId: next.id });
      const loaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(parked));
      expect(loaded.ok && loaded.document).toEqual(parked);
      if (!loaded.ok) throw new Error("reopen failed");
      const placed = applyRowEditV2(loaded.document, 1, { kind: "place_stash_rows", rowIds: rows, destination });
      expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
      expect(placed.document.activeDraft.blocks.map((block) => block.id)).toEqual(doc.activeDraft.blocks.map((block) => block.id));
      const restored = placed.document.activeDraft.blocks.find((block) => block.id === row.id) as NarrationBlockV2;
      expect(restored.overlayEvents).toEqual(row.overlayEvents);
      expect(diagnosticsOf(placed.document)).toEqual([]);
    },
  );

  it("requires exact historical tail and heading evidence, not live heading order", () => {
    const { row, a, b, next, parked } = sectionEnd(true, true);
    const variants = [
      (bundle: NonNullable<ScriptDocumentV2["stash"]>[number]) => { delete bundle.originalFollowingSection; },
      (bundle: NonNullable<ScriptDocumentV2["stash"]>[number]) => { bundle.originalFollowingSection!.rowId = a.id; },
      (bundle: NonNullable<ScriptDocumentV2["stash"]>[number]) => { bundle.originalFollowingSection!.sectionId = b.id; },
      (bundle: NonNullable<ScriptDocumentV2["stash"]>[number]) => { delete bundle.originalGap; },
      (bundle: NonNullable<ScriptDocumentV2["stash"]>[number]) => { bundle.originalGap!.beforeRowId = b.id; },
    ];
    for (const mutate of variants) {
      const bad = structuredClone(parked);
      mutate(bad.stash![0]!);
      expect(diagnosticsOf(bad)).toContainEqual(expect.objectContaining({
        code: "TABLE_HIGHLIGHT_WORD_INVALID", blockId: row.id, entityId: tableIds.overlay,
        jsonPath: "/stash/0/rows/1/overlayEvents/0/table/values/highlightWord",
      }));
      expect(deserializeAuthoringDocumentV2(JSON.stringify(bad)).ok).toBe(false);
    }
    // A later Draft heading deletion does not rewrite the historical parked end.
    const changed = structuredClone(parked);
    changed.activeDraft.blocks = changed.activeDraft.blocks.filter((block) => block.id !== next.id);
    expect(diagnosticsOf(changed)).toEqual([]);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(changed)).ok).toBe(true);
    const placed = applyRowEditV2(changed, 1, {
      kind: "place_stash_rows", rowIds: [a.id, row.id],
      destination: { sectionId: changed.activeDraft.blocks[0]!.id, afterRowId: null, beforeRowId: b.id },
    });
    expect(placed.ok).toBe(false);
    expect(placed.document).toBe(changed);
  });

  it("does not lend the original tail's heading to an earlier parked row after partial restore", () => {
    const { row, a, next, destination, parked } = sectionEnd(true, true);
    const placed = applyRowEditV2(parked, 1, { kind: "place_stash_rows", rowIds: [row.id], destination });
    expect(placed.ok, JSON.stringify(placed.diagnostics)).toBe(true);
    const remaining = structuredClone(placed.document);
    const bundle = remaining.stash![0]!;
    expect(bundle.rows.map((block) => block.id)).toEqual([a.id]);
    // Simulate an earlier Table attempting to borrow the original tail's boundary.
    const earlier = bundle.rows[0] as NarrationBlockV2;
    const table = structuredClone(row.overlayEvents[0]!);
    const anchor = (index: number) => ({ ...wordAnchor(index), blockId: a.id, tokenId: a.tokens[index]!.id });
    table.table!.values.highlightWord = anchor(4);
    Object.assign(table.timing, { start: { kind: "word", anchor: anchor(1) },
      end: { kind: "between_blocks", beforeBlockId: a.id, afterBlockId: next.id } });
    table.id = uid(0x810);
    table.payload.payloadId = uid(0x811);
    earlier.overlayEvents.push(table);
    expect(diagnosticsOf(remaining)).toContainEqual(expect.objectContaining({ code: "TABLE_HIGHLIGHT_WORD_INVALID", blockId: a.id, entityId: table.id }));
  });

  it("preserves section-end evidence when Sorting-only restores a deleted parked Table", () => {
    const { row, parked } = sectionEnd(true, false);
    const command = { kind: "delete_rows" as const, rowIds: [row.id] };
    const deleted = applyRowEditV2(parked, 1, command);
    expect(deleted.ok, JSON.stringify(deleted.diagnostics)).toBe(true);
    const projection = updateSortingProjectionV2(createSortingProjectionV2(parked), parked, deleted.document, command);
    const restored = projectSortingDocumentV2(projection, deleted.document, "sorting_only");
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    expect(restored.document.stash![0]!.originalFollowingSection).toEqual(parked.stash![0]!.originalFollowingSection);
    expect(diagnosticsOf(restored.document)).toEqual([]);
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(restored.document)).ok).toBe(true);
  });

  it("restores a deleted preceding row without moving a parked section-end Table", () => {
    const { a, row, parked } = sectionEnd(true, true);
    const snapshot = structuredClone(parked);
    const command = { kind: "delete_rows" as const, rowIds: [a.id] };
    const deleted = applyRowEditV2(parked, 1, command);
    expect(deleted.ok, JSON.stringify(deleted.diagnostics)).toBe(true);
    expect(deleted.document.stash![0]!.rows.map((r) => r.id)).toEqual([row.id]);
    const currentSnapshot = structuredClone(deleted.document);
    const state = updateSortingProjectionV2(createSortingProjectionV2(parked), parked, deleted.document, command);
    const restored = projectSortingDocumentV2(state, deleted.document, "sorting_only");
    expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);
    const bundle = restored.document.stash![0]!;
    expect(bundle.rows.map((r) => r.id)).toEqual([a.id, row.id]);
    expect(bundle.originalGap).toEqual(parked.stash![0]!.originalGap);
    expect(bundle.originalFollowingSection).toEqual(parked.stash![0]!.originalFollowingSection);
    expect((bundle.rows[1] as NarrationBlockV2).overlayEvents).toEqual(row.overlayEvents);
    expect(diagnosticsOf(restored.document)).toEqual([]);
    const reopened = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(restored.document));
    expect(reopened.ok).toBe(true);
    if (!reopened.ok) throw new Error(JSON.stringify(reopened.diagnostics));
    expect(reopened.document).toEqual(restored.document);
    expect(parked).toEqual(snapshot);
    expect(deleted.document).toEqual(currentSnapshot);
  });

  it("keeps old ordinary parked Tables readable without heading evidence", () => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const { result } = parkRoundTrip(doc, row, 0);
    expect(result.document.stash![0]!.originalFollowingSection).toBeUndefined();
    expect(deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(result.document)).ok).toBe(true);
  });

  it("keeps a parked Table's gap anchors on the former neighbour when that neighbour is split below", () => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const [a, b] = [neighbour(doc, 0x100), neighbour(doc, 0x200)];
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    Object.assign(overlayOf(doc).timing as object, {
      start: { kind: "between_blocks", beforeBlockId: a.id, afterBlockId: row.id }, end: { kind: "word", anchor: wordAnchor(3) },
    });
    doc.activeDraft.blocks = [a, row, b];
    const parked = applyRowEditV2(doc, 0, { kind: "stash_rows", rowIds: [row.id], bundleId: uid(0x600) });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    const split = applyRowEditV2(parked.document, 1, { kind: "split_row", rowId: a.id, newRowId: uid(0x650), at: { beforeTokenId: a.tokens[2]!.id } });
    expect(split.ok, JSON.stringify(split.diagnostics)).toBe(true);
    expect(split.document.stash?.[0]?.originalGap).toMatchObject({ afterRowId: uid(0x650) });
    expect(diagnosticsOf(split.document)).toEqual([]);
    const timing = (split.document.stash![0]!.rows[0] as NarrationBlockV2).overlayEvents[0]!.timing as unknown as { start: { beforeBlockId: string } };
    expect(timing.start.beforeBlockId).toBe(uid(0x650));
  });

  // The target overlay ends at delta and lasts 250 ms, so its start is derived and sits at or before delta.
  const openBound = (index: number, edge: "start" | "end", target: Record<string, unknown>, table: Record<string, unknown>) => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(index); });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    row.overlayEvents.push({ ...second({}), timing: { kind: "timed", ...target } } as never);
    Object.assign(overlayOf(doc).timing as object, table, {
      [edge === "start" ? "start" : "end"]: { kind: "event_edge", eventId: "00000000-0000-4000-8000-0000000a0020", edge },
    });
    return diagnosticsOf(doc).some((item) => item.code === "TABLE_HIGHLIGHT_WORD_INVALID");
  };
  it("leaves the lower bound open when the Table starts at a start the target derives from its duration", () => {
    const target = { end: { kind: "word", anchor: wordAnchor(3) }, durationMs: 250 };
    // The derived start can be earlier than delta, so gamma stays accepted; the open start does not make epsilon valid.
    expect(openBound(2, "start", target, { end: { kind: "audible_word_end", anchor: { ...wordAnchor(4), affinity: "after" } } })).toBe(false);
  });
  it("leaves the upper bound open when the Table ends at an end the target derives from its duration", () => {
    const target = { start: { kind: "word", anchor: wordAnchor(1) }, durationMs: 250 };
    // The derived end can be later than beta, so gamma stays accepted.
    expect(openBound(2, "end", target, { start: { kind: "word", anchor: wordAnchor(0) } })).toBe(false);
  });

  it("does not take a second visit to the other edge of an overlay for a cycle", () => {
    const id = (n: number) => uid(0x900 + n);
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const overlay = (n: number, timing: unknown) => ({ ...second({}), id: id(n), payload: { ...second({}).payload, payloadId: id(n + 10) }, timing: { kind: "timed", ...(timing as object) } });
    // Table end -> A.start -> B.start (B derives it from B.end) -> A.end = delta; A is visited at both of its edges.
    row.overlayEvents.push(
      overlay(1, { start: { kind: "event_edge", eventId: id(2), edge: "start" }, end: { kind: "word", anchor: wordAnchor(3) } }) as never,
      overlay(2, { end: { kind: "event_edge", eventId: id(1), edge: "end" }, durationMs: 250 }) as never,
    );
    Object.assign(overlayOf(doc).timing as object, { start: { kind: "word", anchor: wordAnchor(1) }, end: { kind: "event_edge", eventId: id(1), edge: "start" } });
    expect(diagnosticsOf(doc)).toEqual([]);
  });

  it("walks a long acyclic event-edge chain without overflowing the stack", () => {
    const doc = edgeDoc(2);
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const links = 6500;
    const chain = Array.from({ length: links }, (_, i) => ({ ...second({}), id: uid(0x1000 + i), payload: { ...second({}).payload, payloadId: uid(0x9000 + i) } }));
    chain.forEach((link, i) => {
      (link.timing as { end: unknown }).end = i === links - 1
        ? { kind: "audible_word_end", anchor: { ...wordAnchor(3), affinity: "after" } }
        : { kind: "event_edge", eventId: chain[i + 1]!.id, edge: "end" };
    });
    row.overlayEvents.push(...chain as never[]);
    (overlayOf(doc).timing as { end: unknown }).end = { kind: "event_edge", eventId: chain[0]!.id, edge: "end" };
    expect(() => validateScriptDocumentV2(doc)).not.toThrow();
    expect(diagnosticsOf(doc).filter((item) => item.code === "TABLE_HIGHLIGHT_WORD_INVALID")).toEqual([]);
  });

  const timingMap = (row: NarrationBlockV2): NarrationTokenTimingMapV2 => ({
    blockId: row.id, blockRevision: row.version, textHash: `sha256:${createHash("sha256").update(row.text).digest("hex")}`,
    tokenizationVersion: "tokenizer/v1", narrationAssetId: uid(0x7000), audioHash: `sha256:${"b".repeat(64)}`,
    timingHash: `sha256:${"c".repeat(64)}`, alignmentVersion: "align/v1", precision: "audible_word_marks",
    tokens: row.tokens.map((token, index) => ({ tokenId: token.id, startOffset: token.startOffset, endOffset: token.endOffset,
      quotedText: token.value, startTime: { numerator: index * 2, denominator: 5 }, audibleEnd: { numerator: (index + 1) * 2, denominator: 5 },
      endBasis: "evidenced_audible_end" as const })) as NarrationTokenTimingMapV2["tokens"],
  });
  it.each([["without", false], ["with", true]])("projects a Table whose start follows 12,000 overlay starts to beta %s narration timing", (_name, timed) => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const links = 12000;
    const chain = Array.from({ length: links }, (_, i) => ({ ...second({}), id: uid(0x10000 + i), payload: { ...second({}).payload, payloadId: uid(0x40000 + i) } }));
    chain.forEach((link, i) => {
      link.timing = { kind: "timed", start: i === links - 1
        ? { kind: "word", anchor: wordAnchor(1) }
        : { kind: "event_edge", eventId: chain[i + 1]!.id, edge: "start" }, end: { kind: "word", anchor: wordAnchor(4) } } as never;
    });
    row.overlayEvents.push(...chain as never[]);
    (overlayOf(doc).timing as { start: unknown }).start = { kind: "event_edge", eventId: chain[0]!.id, edge: "start" };
    expect(diagnosticsOf(doc)).toEqual([]);
    const projected = projectPrimarySequenceV2(doc, timed ? { narrationTimingMaps: [timingMap(row)] } : {});
    const table = projected.rows[0]!.overlays.find((item) => item.overlayEventId === tableIds.overlay);
    // Every chain link starts at the onset of beta, as the Table does; the Table is first among them.
    expect(table?.humanOrdinal).toBe(1);
  });

  it("times a Table whose duration-derived start follows 12,000 overlay ends, to the first ordinal only with narration timing", () => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const links = 12000;
    const chain = Array.from({ length: links }, (_, i) => ({ ...second({}), id: uid(0x20000 + i), payload: { ...second({}).payload, payloadId: uid(0x50000 + i) } }));
    chain.forEach((link, i) => {
      link.timing = { kind: "timed", start: { kind: "word", anchor: wordAnchor(2) }, end: i === links - 1
        ? { kind: "word", anchor: wordAnchor(3) }
        : { kind: "event_edge", eventId: chain[i + 1]!.id, edge: "end" } };
    });
    row.overlayEvents.push(...chain as never[]);
    // The Table ends where the chain ends (delta, 1.2 s) and lasts 900 ms, so it starts at 0.3 s: before every link (gamma, 0.8 s).
    // Word order cannot place that start, so only timing puts the Table first.
    row.overlayEvents[0]!.timing = { kind: "timed", end: { kind: "event_edge", eventId: chain[0]!.id, edge: "end" }, durationMs: 900 } as never;
    expect(diagnosticsOf(doc)).toEqual([]);
    const ordinalOf = (options: Parameters<typeof projectPrimarySequenceV2>[1]) =>
      projectPrimarySequenceV2(doc, options).rows[0]!.overlays.find((item) => item.overlayEventId === tableIds.overlay)?.humanOrdinal;
    expect(ordinalOf({})).toBeNull();
    expect(ordinalOf({ narrationTimingMaps: [timingMap(row)] })).toBe(1);
  });

  it("times a Table that has only an end and a duration to its exact ordinal", () => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    // The Table ends at the onset of delta (1.2 s) and lasts 900 ms, so it starts at 0.3 s, before the overlays at beta (0.4 s) and gamma (0.8 s).
    row.overlayEvents[0]!.timing = { kind: "timed", end: { kind: "word", anchor: wordAnchor(3) }, durationMs: 900 } as never;
    const overlayAt = (n: number, word: number) => ({ ...second({}), id: uid(n), payload: { ...second({}).payload, payloadId: uid(n + 1) },
      timing: { kind: "timed", start: { kind: "word", anchor: wordAnchor(word) }, end: { kind: "word", anchor: wordAnchor(4) } } });
    row.overlayEvents.push(overlayAt(0x800, 2) as never, overlayAt(0x810, 1) as never);
    expect(diagnosticsOf(doc)).toEqual([]);
    const ordinals = (options: Parameters<typeof projectPrimarySequenceV2>[1]) =>
      projectPrimarySequenceV2(doc, options).rows[0]!.overlays.map((item) => [item.overlayEventId, item.humanOrdinal]);
    // Its start needs verified timing: without it the Table has no ordinal, with it the Table comes first.
    expect(ordinals({})).toEqual([[tableIds.overlay, null], [uid(0x800), 2], [uid(0x810), 1]]);
    expect(ordinals({ narrationTimingMaps: [timingMap(row)] })).toEqual([[tableIds.overlay, 1], [uid(0x800), 3], [uid(0x810), 2]]);
  });

  it("refuses a bound whose word became a stage direction, and a parked edit that would leave it stale", () => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const row = doc.activeDraft.blocks[0]!;
    doc.activeDraft.blocks = [];
    doc.stash = [{ id: "00000000-0000-4000-8000-0000000a0030", rows: [row], supportingItems: [] }] as never;
    expect(diagnosticsOf(doc)).toEqual([]);
    const before = serializeAuthoringDocumentV2(doc);
    const result = applyRowEditV2(doc, 0, { kind: "make_stage_direction", blockId: tableIds.row, startOffset: 6, endOffset: 10 });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result.diagnostics)).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
    expect(serializeAuthoringDocumentV2(result.document)).toBe(before);
  });

  it("refuses an event-edge cycle", () => {
    const doc = edgeDoc(2);
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    (row.overlayEvents[1]!.timing as { end: unknown }).end = { kind: "event_edge", eventId: tableIds.overlay, edge: "end" };
    expect(diagnosticsOf(doc).map((item) => item.code)).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
  });

  it("refuses a downstream event-edge cycle that never returns to the Table", () => {
    const doc = edgeDoc(2);
    const row = doc.activeDraft.blocks[0] as NarrationBlockV2;
    const third = { ...second({ kind: "event_edge", eventId: row.overlayEvents[1]!.id, edge: "end" }), id: uid(0x500), payload: { ...second({}).payload, payloadId: uid(0x501) } };
    row.overlayEvents.push(third as never);
    // Table -> A -> B -> A
    (row.overlayEvents[1]!.timing as { end: unknown }).end = { kind: "event_edge", eventId: third.id, edge: "end" };
    expect(diagnosticsOf(doc).map((item) => item.code)).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
    // Projection follows the same edges, untimed and timed, and must also stop.
    for (const options of [{}, { narrationTimingMaps: [timingMap(row)] }]) {
      const cycled = structuredClone(doc);
      const cycledRow = cycled.activeDraft.blocks[0] as NarrationBlockV2;
      for (const event of cycledRow.overlayEvents) (event.timing as { start: unknown }).start = { kind: "event_edge", eventId: event === cycledRow.overlayEvents[1] ? third.id : cycledRow.overlayEvents[1]!.id, edge: "start" };
      const overlays = projectPrimarySequenceV2(cycled, options).rows[0]!.overlays;
      expect(overlays.map((item) => item.humanOrdinal)).toEqual([null, null, null]);
    }
  });

  it("refuses making the highlight word a stage direction", () => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const result = applyRowEditV2(doc, 0, { kind: "make_stage_direction", blockId: tableIds.row, startOffset: 11, endOffset: 16 });
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result.diagnostics)).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
  });

  it("keeps an invalid Table in a parked Stash row an error, not a warning", () => {
    const doc = withValues((v) => { v.highlightWord = { ...wordAnchor(2), quotedWord: "other" }; });
    const row = doc.activeDraft.blocks[0]!;
    doc.activeDraft.blocks = [];
    doc.stash = [{ id: "00000000-0000-4000-8000-0000000a0030", rows: [row], supportingItems: [] }] as never;
    const found = validateScriptDocumentV2(doc).diagnostics.filter((item) => item.code === "TABLE_HIGHLIGHT_WORD_INVALID");
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((item) => item.severity !== "warning")).toBe(true);
  });

  it("refuses a stage direction on a parked Table row's highlight word, so the edit never saves a document that cannot be saved", () => {
    const doc = withValues((v) => { v.highlightWord = wordAnchor(2); });
    const row = doc.activeDraft.blocks[0]!;
    doc.activeDraft.blocks = [];
    doc.stash = [{ id: "00000000-0000-4000-8000-0000000a0030", rows: [row], supportingItems: [] }] as never;
    expect(diagnosticsOf(doc)).toEqual([]);
    const result = applyRowEditV2(doc, 0, { kind: "make_stage_direction", blockId: tableIds.row, startOffset: 11, endOffset: 16 });
    const before = serializeAuthoringDocumentV2(doc);
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result.diagnostics)).toContain("TABLE_HIGHLIGHT_WORD_INVALID");
    expect(serializeAuthoringDocumentV2(result.document)).toBe(before);
  });
});
