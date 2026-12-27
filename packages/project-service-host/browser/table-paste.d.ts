export type TableLayout = "auto" | "single" | "two_groups";
export type ResolvedTableLayout = Exclude<TableLayout, "auto">;
export interface TableLimits {
  readonly single: { readonly maxColumns: number; readonly maxRows: number };
  readonly twoGroups: {
    readonly minColumns: number;
    readonly maxColumns: number;
    readonly maxRows: number;
  };
}
export type TableRefusal = { ok: false; message: string };
export type TablePasteResult = { rows: string[][] } | TableRefusal;
export type TableCheckResult = { ok: true; layout: ResolvedTableLayout } | TableRefusal;
export function parseTablePaste(text: string): TablePasteResult;
export function checkTable(
  rows: readonly (readonly string[])[],
  layout: TableLayout,
  limits: TableLimits,
): TableCheckResult;
