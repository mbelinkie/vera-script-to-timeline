type Block = { id: string; type?: string };
type SavedScript = { activeDraft?: { blocks?: readonly Block[] }; stash?: readonly { rows?: readonly Block[] }[]; stashResearchItems?: readonly Block[] };

export function sortingTouchedIds(baseline: SavedScript, operations: readonly unknown[]): {
  moved: Set<string>; edited: Set<string>;
};
export function relocatedIds(baseline: SavedScript, head: SavedScript): Set<string>;
export function sortingConflict(baseline: SavedScript, head: SavedScript, operations: readonly unknown[]):
  { rowIds: string[] } | null;
