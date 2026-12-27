import { describe, expect, it } from "vitest";
import { checkTable, parseTablePaste } from "../browser/table-paste.js";
import type { TableLayout, TableLimits, TableRefusal } from "../browser/table-paste.js";

const limits = {
  single: { maxColumns: 6, maxRows: 13 },
  twoGroups: { minColumns: 2, maxColumns: 3, maxRows: 26 },
} as const satisfies TableLimits;

const privateCell = "<b>generated-only-secret-fixture</b>";
const table = (columns: number, bodyRows: number) =>
  Array.from({ length: bodyRows + 1 }, () => Array.from({ length: columns }, () => privateCell));

function expectRefusal(result: { ok: true } | TableRefusal, ...parts: string[]) {
  expect(result.ok).toBe(false);
  if (result.ok) throw new Error("Expected a refusal");
  for (const part of parts) expect(result.message).toContain(part);
  expect(result.message).toMatch(/Nothing was changed\.$/);
  expect(result.message).not.toContain(privateCell);
}

describe("spreadsheet TSV paste", () => {
  it("reads Google Sheets TSV and preserves all text", () => {
    expect(parseTablePaste("Name\tScore\n Zoë 😀 \t=1+2\n東京\t007")).toEqual({
      rows: [["Name", "Score"], [" Zoë 😀 ", "=1+2"], ["東京", "007"]],
    });
  });
  it("handles Excel CRLF and legacy Mac CR, treating CRLF as one separator", () => {
    for (const nl of ["\r\n", "\r", "\n"]) {
      expect(parseTablePaste(["H1\tH2", "a\tb", ""].join(nl))).toEqual({
        rows: [["H1", "H2"], ["a", "b"]],
      });
    }
  });
  it("decodes embedded tab, line breaks and doubled quotes without trimming", () => {
    expect(parseTablePaste('A\tB\r\n" x\ty\r\nz "\t"He said ""hi"""\r\n')).toEqual({
      rows: [["A", "B"], [" x\ty\r\nz ", 'He said "hi"']],
    });
    expect(parseTablePaste('A\tB\n"one\ntwo"\t""')).toEqual({
      rows: [["A", "B"], ["one\ntwo", ""]],
    });
  });
  it("keeps leading, middle, trailing and quoted empty cells", () => {
    expect(parseTablePaste("\tH\t\tH4\t\n\tA\t\tB\t")).toEqual({
      rows: [["", "H", "", "H4", ""], ["", "A", "", "B", ""]],
    });
    expect(parseTablePaste('""\t"x"\t')).toEqual({ rows: [["", "x", ""]] });
  });
  it("ignores just one terminal row delimiter, not an intentional blank row", () => {
    expect(parseTablePaste("a\n")).toEqual({ rows: [["a"]] });
    expect(parseTablePaste("a\n\n")).toEqual({ rows: [["a"], [""]] });
    expect(parseTablePaste('a\n"b\n"')).toEqual({ rows: [["a"], ["b\n"]] });
  });
  it("leaves HTML-looking text literal and reports malformed quotes without leaking content", () => {
    expect(parseTablePaste(privateCell)).toEqual({ rows: [[privateCell]] });
    for (const text of ['H\n"' + privateCell, '"x"tail', 'x"y', '"x""']) {
      const parsed = parseTablePaste(text);
      expect("rows" in parsed).toBe(false);
      if ("rows" in parsed) throw new Error("Expected malformed paste refusal");
      expectRefusal(parsed, "quote");
    }
  });
  it("preserves raggedness for the checker, and empty text has no rows", () => {
    expect(parseTablePaste("A\tB\nonly A")).toEqual({ rows: [["A", "B"], ["only A"]] });
    expect(parseTablePaste("")).toEqual({ rows: [] });
  });
});

describe("table capacity", () => {
  it("accepts exact Single and Two Groups limits counting only body rows", () => {
    expect(checkTable(table(6, 13), "single", limits)).toEqual({ ok: true, layout: "single" });
    expect(checkTable(table(1, 0), "single", limits)).toEqual({ ok: true, layout: "single" });
    expect(checkTable(table(2, 26), "two_groups", limits)).toEqual({ ok: true, layout: "two_groups" });
    expect(checkTable(table(3, 26), "two_groups", limits)).toEqual({ ok: true, layout: "two_groups" });
  });
  it("switches Auto only above the Single body-row threshold", () => {
    expect(checkTable(table(3, 13), "auto", limits)).toEqual({ ok: true, layout: "single" });
    for (const columns of [2, 3]) {
      expect(checkTable(table(columns, 14), "auto", limits)).toEqual({ ok: true, layout: "two_groups" });
    }
    expectRefusal(checkTable(table(1, 14), "auto", limits), "14", "Two Groups", "1 column");
    expectRefusal(checkTable(table(4, 14), "auto", limits), "14", "Two Groups", "4 columns");
  });
  it("never silently switches explicit layouts or overflows capacity", () => {
    const failures: [number, number, TableLayout, string[]][] = [
      [7, 13, "single", ["7 columns", "Single Table", "6"]],
      [2, 14, "single", ["14 body rows", "Single Table", "13"]],
      [1, 1, "two_groups", ["Two Groups", "2 to 3 columns"]],
      [4, 1, "two_groups", ["4 columns", "Two Groups"]],
      [3, 27, "two_groups", ["27 body rows", "Two Groups", "26"]],
      [2, 27, "auto", ["27 body rows", "Two Groups", "26"]],
    ];
    for (const [columns, bodyRows, layout, parts] of failures) {
      expectRefusal(checkTable(table(columns, bodyRows), layout, limits), ...parts);
    }
    expect(checkTable(table(2, 1), "two_groups", limits)).toEqual({ ok: true, layout: "two_groups" });
  });
  it("rejects empty and ragged tables without data disclosure", () => {
    expectRefusal(checkTable([], "auto", limits), "empty");
    expectRefusal(checkTable([[]], "auto", limits), "empty");
    expectRefusal(checkTable([["", ""], ["", ""]], "auto", limits), "empty");
    expectRefusal(checkTable([[privateCell, "B"], ["x"]], "single", limits), "rectangular", "Row 2");
    expectRefusal(checkTable([["a"], ["b", privateCell]], "single", limits), "rectangular", "Row 2");
  });
  it("uses injected limits rather than template literals and leaves frozen rows alone", () => {
    const custom = {
      single: { maxColumns: 2, maxRows: 1 },
      twoGroups: { minColumns: 2, maxColumns: 4, maxRows: 3 },
    } as const satisfies TableLimits;
    const rows = Object.freeze(table(2, 2).map(row => Object.freeze(row)));
    expect(checkTable(rows, "auto", custom)).toEqual({ ok: true, layout: "two_groups" });
    expectRefusal(checkTable(rows, "single", custom), "1");
    expect(checkTable(table(4, 3), "two_groups", custom)).toEqual({ ok: true, layout: "two_groups" });
    expectRefusal(checkTable(table(2, 4), "auto", custom), "4 body rows", "3");
    expect(rows).toEqual(table(2, 2));
  });
});

describe("additional paste boundaries", () => {
  it("preserves every embedded line ending, quote-only cells, and repeated escaped quotes", () => {
    expect(parseTablePaste('"\r\n\r\n\n\r"\t""""\t""""""')).toEqual({
      rows: [["\r\n\r\n\n\r", '"', '""']],
    });
    expect(parseTablePaste('H\n"x"\n"unfinished')).toEqual({
      ok: false,
      message: "This paste has an incomplete or misplaced quote. Check the spreadsheet cells and paste again. Nothing was changed.",
    });
  });

  it("keeps independently allocated rows and explicit blank rows of the right width", () => {
    const text = "H1\tH2\r\n\t\r\n";
    const first = parseTablePaste(text);
    const second = parseTablePaste(text);
    expect(first).toEqual({ rows: [["H1", "H2"], ["", ""]] });
    expect(second).toEqual(first);
    if (!("rows" in first) || !("rows" in second)) throw new Error("Expected rows");
    expect(first.rows).not.toBe(second.rows);
    expect(first.rows[0]).not.toBe(second.rows[0]);
    expect(checkTable(first.rows, "auto", limits)).toEqual({ ok: true, layout: "single" });
  });

  it("passes parsed empty, ragged and whitespace-only data to the checker without coercion", () => {
    for (const text of ["", "\r\n", "\t", '""']) {
      const parsed = parseTablePaste(text);
      if (!("rows" in parsed)) throw new Error("Expected rows");
      expectRefusal(checkTable(parsed.rows, "auto", limits), "empty");
    }
    const whitespace = parseTablePaste(" \t ");
    if (!("rows" in whitespace)) throw new Error("Expected rows");
    expect(whitespace.rows).toEqual([[" ", " "]]);
    expect(checkTable(whitespace.rows, "auto", limits)).toEqual({ ok: true, layout: "single" });
    const ragged = parseTablePaste("\t\n\n");
    if (!("rows" in ragged)) throw new Error("Expected rows");
    expectRefusal(checkTable(ragged.rows, "auto", limits), "rectangular", "Row 2");
  });

  it("checks the remaining Auto boundaries and zero-width rectangles", () => {
    expect(checkTable(table(6, 13), "auto", limits)).toEqual({ ok: true, layout: "single" });
    expect(checkTable(table(3, 26), "auto", limits)).toEqual({ ok: true, layout: "two_groups" });
    expectRefusal(checkTable(table(7, 13), "auto", limits), "7 columns", "Single Table");
    expectRefusal(checkTable([[], [privateCell]], "auto", limits), "rectangular");
  });
});
