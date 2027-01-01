// EV24 Table identity, limits and defaults. Pure data and checks, so the compiler,
// the validator and the browser can all read the same numbers.
export const EV24_TABLE_SETTING_HASH = "sha256:1fc770b580cb205824a693dee592d7e044764b25e1d58a407fc8d2eb294cb274";

// #1040 verified the protected entrance and exit at 48 and 240 frames.
// Use the shortest demonstrated duration until a shorter clip is qualified in Resolve.
export const EV24_TABLE_MINIMUM_FRAMES = 48;

export type Ev24TableLayout = "auto" | "single" | "two_groups";
export type Ev24TableResolvedLayout = "single" | "two_groups";

/** Template README limits (accepted in #1040). Body rows exclude the header row. */
export interface Ev24TableLimit { minColumns: number; maxColumns: number; maxBodyRows: number }
export const EV24_TABLE_LIMITS: Record<Ev24TableResolvedLayout, Ev24TableLimit> = {
  single: { minColumns: 1, maxColumns: 6, maxBodyRows: 13 },
  two_groups: { minColumns: 2, maxColumns: 3, maxBodyRows: 26 },
};

/** Defaults for a new Table. Box Width and Panel Opacity stay at template defaults and are never stored. */
export const EV24_TABLE_DEFAULTS = {
  layout: "auto",
  highlightRows: [] as number[],
  tableTextSize: 60,
  shrinkToFit: false,
} as const;

export const EV24_TABLE_LAYOUT_LABELS: Record<Ev24TableResolvedLayout, string> = {
  single: "Single Table",
  two_groups: "Two Groups",
};

/** Auto becomes Two Groups above the Single row limit when the column count allows it. */
export function resolveEv24TableLayout(layout: Ev24TableLayout, columns: number, bodyRows: number): Ev24TableResolvedLayout {
  if (layout !== "auto") return layout;
  const { minColumns, maxColumns } = EV24_TABLE_LIMITS.two_groups;
  return bodyRows > EV24_TABLE_LIMITS.single.maxBodyRows && columns >= minColumns && columns <= maxColumns ? "two_groups" : "single";
}

export interface Ev24TableProblem {
  code: "TABLE_DATA_EMPTY" | "TABLE_DATA_RAGGED" | "TABLE_LAYOUT_LIMIT_EXCEEDED" | "TABLE_HIGHLIGHT_ROW_INVALID" | "TABLE_COLUMN_WIDTHS_INVALID";
  /** JSON pointer relative to the table values object. */
  path: string;
  message: string;
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Shape and template-limit checks. Text and highlight-word checks need the document and live in the validator. */
export function ev24TableProblems(values: {
  tableData: readonly (readonly string[])[];
  layout: Ev24TableLayout;
  highlightRows: readonly number[];
  columnWidths?: readonly number[];
}): Ev24TableProblem[] {
  const problems: Ev24TableProblem[] = [];
  const { tableData } = values;
  const columns = tableData[0]?.length ?? 0;
  const bodyRows = Math.max(0, tableData.length - 1);
  tableData.forEach((row, index) => {
    if (index > 0 && row.length !== columns) problems.push({
      code: "TABLE_DATA_RAGGED", path: `/tableData/${index}`,
      message: `Row ${index + 1} has ${plural(row.length, "cell")} but the header has ${plural(columns, "column")}. Every row needs the same number of cells; leave a cell blank if it has no value.`,
    });
  });
  if (bodyRows === 0) {
    problems.push({ code: "TABLE_DATA_EMPTY", path: "/tableData", message: "The table has a header but no data rows. Paste at least one row below the header." });
  }
  const resolved = resolveEv24TableLayout(values.layout, columns, bodyRows);
  const limit = EV24_TABLE_LIMITS[resolved];
  const name = EV24_TABLE_LAYOUT_LABELS[resolved];
  if (columns < limit.minColumns || columns > limit.maxColumns) {
    problems.push({
      code: "TABLE_LAYOUT_LIMIT_EXCEEDED", path: "/tableData",
      message: `${name} takes ${limit.minColumns === limit.maxColumns ? limit.maxColumns : `${limit.minColumns} to ${limit.maxColumns}`} columns, but this table has ${plural(columns, "column")}.`,
    });
  } else if (bodyRows > limit.maxBodyRows) {
    problems.push({
      code: "TABLE_LAYOUT_LIMIT_EXCEEDED", path: "/tableData",
      message: `${name} takes up to ${limit.maxBodyRows} data rows, but this table has ${plural(bodyRows, "data row")}.`,
    });
  }
  values.highlightRows.forEach((row, index) => {
    if (row < 1 || row > bodyRows) problems.push({
      code: "TABLE_HIGHLIGHT_ROW_INVALID", path: `/highlightRows/${index}`,
      message: `Highlighted row ${row} does not exist. The table has ${plural(bodyRows, "data row")}; the header cannot be highlighted.`,
    });
  });
  if (values.columnWidths && values.columnWidths.length !== columns) {
    problems.push({
      code: "TABLE_COLUMN_WIDTHS_INVALID", path: "/columnWidths",
      message: `There are ${plural(values.columnWidths.length, "column width")} for ${plural(columns, "column")}. Give one width per column or clear the widths.`,
    });
  }
  return problems;
}
