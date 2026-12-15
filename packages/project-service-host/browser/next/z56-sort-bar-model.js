// DF-56 slice 2: read-only presentation, with no trial or saved-state mutation.
import { rowCount } from "./z56-sort-model.js";

export function canSort(savedProject) {
  return Boolean(savedProject?.head?.document &&
    ["producer", "editor"].includes(savedProject.headerContext?.role));
}

export function scriptAddress(href) {
  const url = new URL(href);
  url.searchParams.delete("z56-state");
  return url.href;
}

const ids = values => new Set((values ?? []).filter(value => typeof value === "string" && value.length > 0));
const INITIAL_STATUS = "Sorting. Moves, Stash changes and edits stay pending until you accept them.";
export const SORTING_HINT = "Space select · Shift+↑↓ extend · Enter expand · M move · S stash · Esc";

export function sortingBarModel(delta = {}) {
  const changed = ids(delta.changedIds).size;
  const selected = ids(delta.selectedIds).size;
  const canUndo = Number.isSafeInteger(delta.undoDepth) && delta.undoDepth > 0;
  const pending = changed > 0 || delta.hasOtherChanges === true;
  return {
    pending,
    changeLine: changed ? rowCount(changed) + " changed · Not applied until you accept" :
      pending ? "Changes pending · Not applied until you accept" : "No changes yet",
    selectionLine: selected ? rowCount(selected) + " selected" : "No rows selected",
    noSelection: selected === 0,
    noUndo: !canUndo,
    status: typeof delta.status === "string" && delta.status.length ? delta.status : INITIAL_STATUS,
    statusUndo: canUndo && delta.statusUndo === true,
    warn: delta.warn === true,
    hint: SORTING_HINT,
  };
}

// Narrow fixture projection: compare existing saved notes by identity, not checked count.
export function noteCompletionDelta(before, after, statusLabel) {
  const notes = doc => {
    const rows = new Map((doc?.stash ?? []).flatMap(bundle => bundle.rows ?? []).map(row => [row.id, row]));
    return new Map((doc?.stashOutline ?? []).filter(x => x.kind === "note" && rows.has(x.rowId))
      .map(x => [x.rowId, rows.get(x.rowId).stashChecklist?.completed === true]));
  };
  const a = notes(before), b = notes(after);
  const changedIds = [...a].filter(([id, done]) => b.has(id) && b.get(id) !== done).map(([id]) => id);
  return changedIds.length ? { changedIds, undoDepth: 1, status: statusLabel, statusUndo: true } : {};
}
