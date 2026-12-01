// Decides whether an open Sorting trial can follow a collaborator's saved change.
//
// The trial is a list of operations replayed on the saved head. When a peer
// saves while the trial is open, the operations are replayed on the new head
// (the host does that). That is only faithful when the peer's change is
// unrelated. This module finds the cases where it would silently override
// the peer: both people relocated the same row or section, or the peer
// changed or removed a row the trial edits or moves.

const MOVE_KINDS = new Set(["move_rows", "move_section"]);
const ID_KEYS = ["rowId", "blockId", "noteRowId", "clipRowId", "sourceRowId", "destinationRowId", "stashRowId"];

function flatten(operations) {
  return (Array.isArray(operations) ? operations : []).flatMap((item) =>
    item?.kind === "batch" ? flatten(item.operations) : item ? [item] : []);
}

function draftBlocks(document) {
  return Array.isArray(document?.activeDraft?.blocks) ? document.activeDraft.blocks : [];
}

/** Every row or section as saved content, keyed by ID: the draft plus Stash rows. */
function contentById(document) {
  const result = new Map();
  for (const block of draftBlocks(document)) result.set(block.id, JSON.stringify(block));
  for (const bundle of Array.isArray(document?.stash) ? document.stash : []) {
    for (const row of Array.isArray(bundle?.rows) ? bundle.rows : []) result.set(row.id, JSON.stringify(row));
  }
  return result;
}

function rowsOfSection(document, sectionId) {
  const ids = [];
  let inside = false;
  for (const block of draftBlocks(document)) {
    if (block.type === "section") inside = block.id === sectionId;
    else if (inside) ids.push(block.id);
  }
  return ids;
}

/** The rows and sections the trial relocates, and those it edits or otherwise depends on. */
export function sortingTouchedIds(baseline, operations) {
  const moved = new Set();
  const edited = new Set();
  for (const item of flatten(operations)) {
    if (item.kind === "undo") continue;
    const command = item.command;
    if (!command || typeof command !== "object") continue;
    if (item.kind === "command" && command.kind === "move_rows") {
      for (const id of command.rowIds ?? []) moved.add(id);
    } else if (item.kind === "command" && command.kind === "move_section") {
      moved.add(command.sectionId);
      for (const id of rowsOfSection(baseline, command.sectionId)) moved.add(id);
    } else if (!MOVE_KINDS.has(command.kind)) {
      for (const key of ID_KEYS) if (typeof command[key] === "string") edited.add(command[key]);
      for (const id of Array.isArray(command.rowIds) ? command.rowIds : []) edited.add(id);
      if (typeof command.sectionId === "string") edited.add(command.sectionId);
      if (typeof command.row?.id === "string") edited.add(command.row.id);
    }
  }
  return { moved, edited };
}

/**
 * IDs the peer relocated between two saved heads: those outside the longest run
 * of rows that kept their relative order. Rows only one side has are ignored.
 */
export function relocatedIds(baseline, head) {
  const headIndex = new Map(draftBlocks(head).map((block, index) => [block.id, index]));
  const common = draftBlocks(baseline).map((block) => block.id).filter((id) => headIndex.has(id));
  const tails = [];
  const previous = new Array(common.length).fill(-1);
  common.forEach((id, index) => {
    const position = headIndex.get(id);
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (headIndex.get(common[tails[middle]]) < position) low = middle + 1;
      else high = middle;
    }
    if (low > 0) previous[index] = tails[low - 1];
    tails[low] = index;
  });
  const kept = new Set();
  for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index]) kept.add(common[index]);
  return new Set(common.filter((id) => !kept.has(id)));
}

/**
 * Null when the trial's operations may be replayed on `head`. Otherwise the
 * IDs, in script order, where the peer and the trial both claim the same row.
 */
export function sortingConflict(baseline, head, operations) {
  const { moved, edited } = sortingTouchedIds(baseline, operations);
  if (!moved.size && !edited.size) return null;
  const before = contentById(baseline);
  const after = contentById(head);
  const relocated = relocatedIds(baseline, head);
  const clash = new Set();
  for (const id of moved) {
    if (before.has(id) && (!after.has(id) || relocated.has(id))) clash.add(id);
  }
  for (const id of edited) {
    if (before.has(id) && (!after.has(id) || before.get(id) !== after.get(id))) clash.add(id);
  }
  if (!clash.size) return null;
  const order = [...draftBlocks(baseline).map((block) => block.id), ...before.keys()];
  return { rowIds: [...clash].sort((a, b) => order.indexOf(a) - order.indexOf(b)) };
}
