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
  for (const item of document?.stashResearchItems ?? []) result.set(item.id, JSON.stringify(item));
  return result;
}

function sectionMembership(document) {
  let section = null;
  const result = new Map();
  for (const block of draftBlocks(document)) {
    if (block.type === "section") section = block.id;
    else result.set(block.id, section);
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
    if (item.kind === "restore_quote") {
      if (typeof item.itemId === "string") edited.add(item.itemId);
      if (typeof item.placement?.rowId === "string") edited.add(item.placement.rowId);
      continue;
    }
    const command = item.command;
    if (!command || typeof command !== "object") continue;
    if (item.kind === "command" && command.kind === "stash_rows") {
      for (const id of command.rowIds ?? []) { moved.add(id); edited.add(id); }
    } else if (item.kind === "command" && command.kind === "move_rows") {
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

// Length of the longest increasing subsequence ending at each position.
function increasingRanks(values) {
  const tails = [];
  return values.map((value) => {
    let low = 0;
    let high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (tails[middle] < value) low = middle + 1;
      else high = middle;
    }
    tails[low] = value;
    return low + 1;
  });
}

/**
 * All common IDs that could have been relocated in a minimum-move explanation.
 * An adjacent swap has two equally plausible explanations; picking just one
 * would risk overwriting a peer move. Rows only one side has are ignored.
 */
export function relocatedIds(baseline, head) {
  const headIndex = new Map(draftBlocks(head).map((block, index) => [block.id, index]));
  const common = draftBlocks(baseline).map((block) => block.id).filter((id) => headIndex.has(id));
  const positions = common.map((id) => headIndex.get(id));
  const left = increasingRanks(positions);
  const right = increasingRanks(positions.slice().reverse().map((position) => -position)).reverse();
  const length = left.reduce((max, rank) => Math.max(max, rank), 0);
  const counts = new Array(length + 1).fill(0);
  // An ID is eligible for a longest subsequence iff its left and right ranks
  // span the full length. Every longest subsequence uses one ID per rank.
  left.forEach((rank, index) => {
    if (rank + right[index] - 1 === length) counts[rank]++;
  });
  // Only a sole eligible ID at its rank is stationary in every explanation.
  return new Set(common.filter((_id, index) => {
    const rank = left[index];
    return rank + right[index] - 1 !== length || counts[rank] !== 1;
  }));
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
  const beforeDraft = new Set(draftBlocks(baseline).map(block => block.id));
  const afterDraft = new Set(draftBlocks(head).map(block => block.id));
  const beforeSection = sectionMembership(baseline), afterSection = sectionMembership(head);
  // Only a row leaving for Stash remembers the section it left; a plain move names its own destination.
  const stashed = new Set(flatten(operations).flatMap((item) =>
    item.command?.kind === "stash_rows" ? item.command.rowIds ?? [] : []));
  for (const id of moved) {
    if (before.has(id) && (!after.has(id) || relocated.has(id) || beforeDraft.has(id) !== afterDraft.has(id) ||
        stashed.has(id) && beforeSection.get(id) !== afterSection.get(id))) clash.add(id);
  }
  for (const id of edited) {
    if (before.has(id) && (!after.has(id) || before.get(id) !== after.get(id) || beforeDraft.has(id) !== afterDraft.has(id))) clash.add(id);
  }
  if (!clash.size) return null;
  const order = [...draftBlocks(baseline).map((block) => block.id), ...before.keys()];
  return { rowIds: [...clash].sort((a, b) => order.indexOf(a) - order.indexOf(b)) };
}
