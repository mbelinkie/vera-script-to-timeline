/** Table diagnostics that are never safe to save or park, in Draft or in Stash. */
export const TABLE_FATAL_CODES: readonly string[] = [
  "TABLE_TEXT_INVALID", "TABLE_DATA_EMPTY", "TABLE_DATA_RAGGED", "TABLE_LAYOUT_LIMIT_EXCEEDED",
  "TABLE_HIGHLIGHT_ROW_INVALID", "TABLE_COLUMN_WIDTHS_INVALID", "TABLE_HIGHLIGHT_WORD_INVALID",
];
