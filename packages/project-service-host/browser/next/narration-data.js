// Read-only presentation subset of contracts' projectPrimarySequenceV2.
// No payload, timing, overlay or editing state is derived here.
function validToken(row, token) {
  return Number.isSafeInteger(token.startOffset) && Number.isSafeInteger(token.endOffset) &&
    token.startOffset >= 0 && token.endOffset > token.startOffset &&
    token.endOffset <= row.text.length && row.text.slice(token.startOffset, token.endOffset) === token.value;
}

export function spokenBoundary(row, anchor) {
  if (!anchor || anchor.blockId !== row.id || row.plainDirection ||
      !["before", "after"].includes(anchor.affinity)) return null;
  const matches = row.tokens.filter(token => token.id === anchor.tokenId);
  const token = matches[0];
  if (matches.length !== 1 || token.spoken === false ||
      token.value !== anchor.quotedWord || !validToken(row, token)) return null;
  return row.tokens.filter(token => token.spoken !== false).indexOf(token) +
    (anchor.affinity === "after" ? 1 : 0);
}

function slotStart(row, slot) {
  const boundary = slot.boundaryBefore;
  if (boundary?.kind === "row_start") return 0;
  return ["spoken_word", "audible_word_end"].includes(boundary?.kind)
    ? spokenBoundary(row, boundary.anchor) : null;
}

/** Same root/child interval precedence as the canonical projection. Unknown
 * boundaries, missing returns and undefined visual coverage never imply OC. */
export function onCameraTokenIds(row) {
  const result = new Set();
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection) return result;
  const slots = row.primaryVisualSequence?.slots ?? [];
  const spoken = row.tokens.filter(token => token.spoken !== false);
  const groups = [];
  for (let i = 0; i < slots.length; i++) {
    const root = slots[i];
    if (root.kind !== "content" || !["base", "sequential"].includes(root.relation?.kind)) continue;
    let cursor = i + 1;
    const children = [];
    while (slots[cursor]?.kind === "content" && slots[cursor].relation?.kind === "cutaway" &&
        slots[cursor].relation.parentSlotId === root.id) children.push(slots[cursor++]);
    const returnSlot = children.length && slots[cursor]?.kind === "return" &&
      slots[cursor].parentSlotId === root.id ? slots[cursor++] : undefined;
    const nextRoot = slots[cursor]?.kind === "content" &&
      slots[cursor].relation?.kind !== "cutaway" ? slots[cursor] : undefined;
    groups.push({
      root, start: slotStart(row, root), end: nextRoot ? slotStart(row, nextRoot) : spoken.length,
      children: children.map((child, index) => ({
        slot: child, start: slotStart(row, child),
        end: children[index + 1] ? slotStart(row, children[index + 1]) : spokenBoundary(row, returnSlot?.inpoint),
      })),
    });
  }
  for (const [index, token] of spoken.entries()) {
    if (!validToken(row, token)) continue;
    let group;
    for (const candidate of groups) {
      if (candidate.start === null) { group = undefined; break; }
      if (candidate.start > index) break;
      group = candidate;
    }
    if (!group || group.end === null || index >= group.end) continue;
    // A stale child start is not evidence that the parent is visible.
    if (group.children.some(child => child.start === null)) continue;
    const child = group.children.find(child => index >= child.start &&
      (child.end === null || index < child.end));
    if (child && child.end === null) continue;
    const visible = child ? child.slot : group.root;
    if (visible.payload?.kind === "on_camera") result.add(token.id);
  }
  return result;
}

/** Exact UTF-16 slices, including gaps. Only semantic nonspoken tokens
 * identify directions; literal brackets on spoken words remain literal. */
export function narrationRuns(row, camera = onCameraTokenIds(row)) {
  const text = row.text;
  const tokens = row.tokens ?? [];
  if (row.type === "direction" || row.plainDirection) {
    return [{ kind: "direction", text }];
  }
  const runs = [];
  const directions = [];
  for (let i = 0; i < tokens.length; i++) {
    const first = tokens[i];
    if (first.spoken !== false || !validToken(row, first)) continue;
    let last = first;
    while (tokens[i + 1]?.spoken === false && validToken(row, tokens[i + 1]) &&
        !/[[\]]/u.test(text.slice(last.endOffset, tokens[i + 1].startOffset))) last = tokens[++i];
    const start = first.startOffset - 1, end = last.endOffset + 1;
    if (text[start] === "[" && text[end - 1] === "]" &&
        !/[[\]]/u.test(text.slice(first.startOffset, last.endOffset)) &&
        text[start - 1] !== "[" && text[end] !== "]") directions.push({ start, end });
  }
  const gap = (start, end) => {
    for (const direction of directions) {
      const from = Math.max(start, direction.start), to = Math.min(end, direction.end);
      if (from >= to) continue;
      if (start < from) runs.push({ kind: "narration", text: text.slice(start, from) });
      runs.push({ kind: "direction", text: text.slice(from, to) });
      start = to;
    }
    if (start < end) runs.push({ kind: "narration", text: text.slice(start, end) });
  };
  let cursor = 0;
  for (const token of tokens) {
    if (!validToken(row, token) || token.startOffset < cursor) continue;
    gap(cursor, token.startOffset);
    runs.push({
      kind: token.spoken === false ? "direction" : camera.has(token.id) ? "on-camera" : "narration",
      text: text.slice(token.startOffset, token.endOffset), tokenId: token.id,
    });
    cursor = token.endOffset;
  }
  gap(cursor, text.length);
  return runs;
}

export function savedNarrationRows(document) {
  return document.activeDraft.blocks.filter(row =>
    row.type === "narration" || row.type === "direction");
}
