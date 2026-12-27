export type ClippedSide = "in" | "out" | "both";
export type UnclippedState = { readonly status: "active" | "inactive"; readonly side?: never };
export type TrimState = UnclippedState | { readonly status: "clipped"; readonly side: ClippedSide };
export type TrimKind = "frame" | "transition" | "highlight";
export type TrimIdentity =
  | { readonly kind: "frame" | "highlight"; readonly id: string }
  | { readonly kind: "transition"; readonly id: readonly [string, string] };

/** Exactly one normalized item per frame, ordered transition pair or highlight group.
 * Optional visible duration is deliberately not part of the comparison. */
export type TrimItem = (
  | (Extract<TrimIdentity, { kind: "frame" | "highlight" }> & TrimState)
  | (Extract<TrimIdentity, { kind: "transition" }> & UnclippedState)
) & { readonly visibleSeconds?: number };

export type TrimCategory = "excluded" | "restored" | "shortened";
export type TrimSeverity = "all" | TrimCategory;
export type TrimChange = TrimIdentity & {
  readonly category: TrimCategory;
  readonly before: TrimState;
  readonly after: TrimState;
};
export type TrimCounts = Readonly<Record<TrimCategory, number>>;
export interface TrimNotice {
  readonly severity: TrimSeverity;
  readonly counts: TrimCounts;
  readonly byKind: Readonly<Record<TrimKind, TrimCounts>>;
  readonly changes: readonly TrimChange[];
}
export type TrimComparison =
  | { readonly preview: { readonly status: "disabled" | "unchanged"; readonly warning: false }; readonly notice: null }
  | { readonly preview: { readonly status: "changed"; readonly warning: boolean; readonly impact: TrimNotice }; readonly notice: TrimNotice };

export function classify(before: TrimItem, after: TrimItem): TrimCategory | null;
export function severity(items: readonly TrimItem[], changes: readonly TrimChange[]): TrimSeverity | null;
/** Both enabled snapshots must contain identical sets of unique, valid identities.
 * Disabled comparisons do not inspect the projections. */
export function compareTrim(before: readonly TrimItem[], after: readonly TrimItem[], enabled?: boolean): TrimComparison;
