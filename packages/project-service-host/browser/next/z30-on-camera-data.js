import { spokenBoundary } from "./narration-data.js";

const isCamera = slot => slot?.payload?.kind === "on_camera";
const startOf = (row, slot) => {
  const boundary = slot.boundaryBefore;
  if (boundary?.kind === "row_start") return 0;
  return ["spoken_word", "audible_word_end"].includes(boundary?.kind)
    ? spokenBoundary(row, boundary.anchor) : null;
};

// Narrow read-only subset of projectPrimarySequenceV2: recover the visible
// slot at each spoken word, coalesce contiguous camera passages unless their
// explicit framings differ, and omit compact returns. The canonical projection is the independent seed oracle.
/**
 * Where the camera passage starting at `start` ends, and its framing. A slot
 * with no framing joins its neighbour; two different explicit framings stay
 * apart. This is cameraRuns in authoring-v2-coverage.ts, for the page.
 */
export function cameraPassage(slots, start) {
  let explicit = slots[start].payload.framing, end = start + 1;
  for (; end < slots.length && isCamera(slots[end]); end++) {
    const framing = slots[end].payload.framing;
    if (framing && explicit && framing !== explicit) break;
    explicit ??= framing;
  }
  return { end, framing: explicit ?? "wide" };
}

export function fullCameraCards(row) {
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection) return [];
  const slots = row.primaryVisualSequence?.slots ?? [];
  const spoken = row.tokens.filter(token => token.spoken !== false);
  const ids = new Set();
  for (const slot of slots) {
    if (!slot.id || ids.has(slot.id)) throw new Error("Invalid camera slot identity");
    ids.add(slot.id);
  }
  const card = (slot, framing, start, end) => ({
    slotId: slot.id, framing, startTokenIndex: start, endTokenIndexExclusive: end,
  });
  if (!spoken.length && row.text === "" && slots.length === 1 && isCamera(slots[0])) {
    return [card(slots[0], slots[0].payload.framing ?? "wide", 0, 0)];
  }
  const groups = [];
  for (let i = 0; i < slots.length; i++) {
    const root = slots[i];
    if (root.kind !== "content" || root.relation.kind === "cutaway") continue;
    let cursor = i + 1;
    const children = [];
    while (slots[cursor]?.kind === "content" && slots[cursor].relation.kind === "cutaway" &&
      slots[cursor].relation.parentSlotId === root.id) children.push(slots[cursor++]);
    const resume = children.length && slots[cursor]?.kind === "return" &&
      slots[cursor].parentSlotId === root.id ? slots[cursor++] : null;
    const next = slots[cursor]?.kind === "content" && slots[cursor].relation.kind !== "cutaway" ? slots[cursor] : null;
    groups.push({
      root, start: startOf(row, root), end: next ? startOf(row, next) : spoken.length,
      children: children.map((slot, index) => ({
        slot, start: startOf(row, slot),
        end: children[index + 1] ? startOf(row, children[index + 1]) : spokenBoundary(row, resume?.inpoint),
      })),
    });
  }
  const visible = spoken.map((_, index) => {
    let group;
    for (const candidate of groups) {
      if (candidate.start === null) return null;
      if (candidate.start > index) break;
      group = candidate;
    }
    if (!group || group.end === null || index >= group.end) return null;
    // Do not infer camera coverage across a stale child start.
    if (group.children.some(child => child.start === null)) return null;
    const child = group.children.find(child => index >= child.start &&
      (child.end === null || index < child.end));
    return child ? (child.end === null ? null : child.slot) : group.root;
  });
  const appearances = [];
  for (let start = 0; start < visible.length;) {
    const slot = visible[start];
    if (!slot) { start++; continue; }
    let end = start + 1, framing = null;
    if (isCamera(slot)) ({ end, framing } = cameraPassage(visible, start));
    else while (end < visible.length && visible[end] === slot) end++;
    const before = appearances.at(-1);
    const compact = framing !== null && before?.framing === null && before.endTokenIndexExclusive === start &&
      appearances.some(item => item.framing === framing);
    appearances.push({ ...card(slot, framing, start, end), compact });
    start = end;
  }
  return appearances.filter(item => item.framing !== null && !item.compact)
    .map(({ compact: _compact, ...item }) => item);
}
