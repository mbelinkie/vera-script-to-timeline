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

/** Every place the camera shows: full cards, and the compact "OC resumes" returns (`compact: true`). */
export function cameraAppearances(row) {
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
      appearances.findLast(item => item.framing !== null)?.framing === framing;
    appearances.push({ ...card(slot, framing, start, end), compact });
    start = end;
  }
  return appearances.filter(item => item.framing !== null)
    .map(({ compact, ...item }) => compact ? { ...item, compact } : item);
}

export const fullCameraCards = row => cameraAppearances(row).filter(item => !item.compact);
const alike = (row, card) => cameraAppearances(row).filter(item => !!item.compact === !!card?.compact);

/** Snapshot a displayed camera passage, including its actual spoken boundaries.
 * The full row sequence snapshot also prevents a stale or reused slot from
 * being interpreted as another appearance while the write waits. */
export function captureCameraFraming(doc, rowId, card) {
  const rows = doc?.activeDraft?.blocks?.filter(row => row.id === rowId);
  if (rows?.length !== 1 || !doc.id || !doc.projectId) return null;
  const row = rows[0], sequence = row.primaryVisualSequence;
  if (row.type !== "narration" || !Number.isSafeInteger(row.version) ||
      !sequence?.id || !Number.isSafeInteger(sequence.version)) return null;
  const cards = alike(row, card);
  const current = cards.find(item => item.slotId === card?.slotId &&
    item.startTokenIndex === card.startTokenIndex && item.endTokenIndexExclusive === card.endTokenIndexExclusive &&
    item.framing === card.framing);
  if (!current) return null;
  return Object.freeze({ projectId: doc.projectId, documentId: doc.id, draftId: doc.activeDraft.id ?? null,
    rowId, rowVersion: row.version, sequenceId: sequence.id, sequenceVersion: sequence.version,
    ...current, rowSnapshot: JSON.stringify(row) });
}

export function cameraFramingFor(doc, basis, framing) {
  if (!basis || !["wide", "tight"].includes(framing)) return null;
  const current = captureCameraFraming(doc, basis.rowId, basis);
  if (!current || JSON.stringify(current) !== JSON.stringify(basis)) return null;
  const row = doc.activeDraft.blocks.find(item => item.id === basis.rowId);
  // Slot command includes compact returns. A shared slot with multiple full
  // appearances must instead use the exact spoken range of the picked card.
  const cards = fullCameraCards(row);
  if (!basis.compact && cards.filter(card => card.slotId === basis.slotId).length === 1) {
    return { kind: "set_on_camera_framing", blockId: row.id, slotId: basis.slotId, framing };
  }
  const spoken = row.tokens.filter(token => token.spoken !== false);
  const first = spoken[basis.startTokenIndex], last = spoken[basis.endTokenIndexExclusive - 1];
  return first && last ? { kind: "set_on_camera_framing_range", blockId: row.id,
    startTokenId: first.id, endTokenId: last.id, framing } : null;
}

/** The card drawn from `mounted`, as the script holds it now: typing in the row moves its words without
 * redrawing it. The same slot must still have the same number of full appearances, so the count is safe. */
export function liveCameraCard(mounted, doc, rowId, card) {
  const cards = source => {
    const row = source?.activeDraft?.blocks?.find(item => item.id === rowId);
    return row?.type === "narration" ? alike(row, card).filter(item => item.slotId === card?.slotId) : [];
  };
  const before = cards(mounted), now = cards(doc);
  const at = before.findIndex(item => item.startTokenIndex === card?.startTokenIndex);
  return at < 0 || before.length !== now.length || now[at].framing !== before[at].framing ? null : now[at];
}

/** Change type on On Camera: it fills words no visual covers, so the new visual goes on exactly its words. */
export function cameraTypeFor(doc, basis, visualType, newId) {
  if (!basis || !["web_capture", "onscreen_placeholder", "need_to_find", "visual_undefined"].includes(visualType)) return null;
  const current = captureCameraFraming(doc, basis.rowId, basis);
  if (!current || JSON.stringify(current) !== JSON.stringify(basis)) return null;
  const row = doc.activeDraft.blocks.find(item => item.id === basis.rowId);
  const spoken = row.tokens.filter(token => token.spoken !== false);
  const first = spoken[basis.startTokenIndex], last = spoken[basis.endTokenIndexExclusive - 1];
  return first && last ? { kind: "add_visual_on_selection", blockId: row.id, slotId: newId(), payloadId: newId(),
    startTokenId: first.id, endTokenId: last.id, visualType } : null;
}
