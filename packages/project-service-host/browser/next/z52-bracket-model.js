// DF-52 (#1159): the range rules for dragging a bracket on /next/. They are the
// app's own rules from the classic editor (browser/range-proposal.js
// moveVisualBracket and proposeVisualRange); /next/ serves only browser/next/,
// so the few lines are carried here. Indices count spoken words, as Z22's
// bracketEndpoints does: a range is [startIndex, endIndexExclusive).

/** The Undo label the classic editor gives a bracket edit. */
export const rangeLabel = "Adjust visual range";

/** The word under the pointer, as the index the dragged edge moves to (r36 moveEndpoint). */
export function bracketTarget(edge, wordIndex) {
  return edge === "start" ? wordIndex : wordIndex + 1;
}

/**
 * Move one edge of `range` to `index`. Neighbours are taken from the saved
 * brackets, never from the moving preview: the start stops at the previous
 * visual's end (#715); the end may shorten the next visual but leaves its last
 * word. A visual always keeps at least one word.
 */
export function moveBracket(range, edge, index, wordCount, brackets) {
  let minStart = 0, maxEnd = wordCount;
  for (const neighbour of brackets) {
    if (neighbour.slotId === range.slotId) continue;
    if (neighbour.endTokenIndexExclusive <= range.startTokenIndex) minStart = Math.max(minStart, neighbour.endTokenIndexExclusive);
    if (neighbour.startTokenIndex >= range.endTokenIndexExclusive) maxEnd = Math.min(maxEnd, neighbour.endTokenIndexExclusive - 1);
  }
  return edge === "start"
    ? { startIndex: Math.max(minStart, Math.min(index, range.endTokenIndexExclusive - 1)), endIndexExclusive: range.endTokenIndexExclusive }
    : { startIndex: range.startTokenIndex, endIndexExclusive: Math.max(range.startTokenIndex + 1, Math.min(maxEnd, index)) };
}

/** The saved command for a dropped range, or null when the range did not change. */
export function rangeCommand(row, bracket, next) {
  if (next.startIndex === bracket.startTokenIndex && next.endIndexExclusive === bracket.endTokenIndexExclusive) return null;
  const spoken = row.tokens.filter(token => token.spoken !== false);
  const start = spoken[next.startIndex], end = spoken[next.endIndexExclusive - 1];
  if (!start || !end) return null;
  return { kind: "set_visual_range", blockId: row.id, slotId: bracket.slotId, startTokenId: start.id, endTokenId: end.id };
}
