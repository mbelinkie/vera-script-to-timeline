// Read-only, browser-safe subset of contracts' primary-sequence projection.
// Saved word coverage, not the presence of a structural return, proves a chip.
import { spokenBoundary } from "./narration-data.js";
import { recordingRead } from "./recording-read.js";
import { cameraPassage } from "./z30-on-camera-data.js";

function slotStart(row, slot) {
  const boundary = slot.boundaryBefore;
  if (boundary?.kind === "row_start") return 0;
  return ["spoken_word", "audible_word_end"].includes(boundary?.kind)
    ? spokenBoundary(row, boundary.anchor) : null;
}

function wordOrder(row, anchor) {
  const offset = spokenBoundary(row, anchor);
  return offset === null ? null : offset - (anchor.affinity === "after" ? 0.5 : 0);
}

// The no-timing canonical ordinal order includes overlays, even though Z35
// does not mount them. Resolve event edges conservatively, including cycles.
function ordinalMap(row, slots, blocks) {
  const events = new Map((row.overlayEvents ?? []).map(event => [event.id, event]));
  function pointOrder(point, event) {
    const seen = new Set();
    while (point?.kind === "event_edge") {
      const key = JSON.stringify([point.eventId, point.edge]);
      if (point.eventId === event.id || seen.has(key)) return null;
      seen.add(key);
      point = events.get(point.eventId)?.timing?.[point.edge];
    }
    if (["word", "audible_word_end"].includes(point?.kind)) return wordOrder(row, point.anchor);
    if (point?.kind === "between_blocks") {
      const index = blocks.findIndex(block => block.id === row.id);
      if (index > 0 && blocks[index - 1].id === point.beforeBlockId && row.id === point.afterBlockId) return 0;
      if (index >= 0 && blocks[index + 1]?.id === point.afterBlockId && row.id === point.beforeBlockId) {
        return row.tokens.filter(token => token.spoken !== false).length;
      }
    }
    return null;
  }
  const ordered = [
    ...slots.filter(slot => slot.kind === "content" && slot.payload.kind !== "on_camera").map(slot => ({
      id: slot.id, kind: 0, start: slot.boundaryBefore.kind === "row_start" ? 0 : wordOrder(row, slot.boundaryBefore.anchor),
    })),
    ...[...events.values()].map(event => ({ id: event.id, kind: 1, start: pointOrder(event.timing?.start, event) })),
  ].filter(item => item.start !== null).sort((a, b) => a.start - b.start || a.kind - b.kind || a.id.localeCompare(b.id));
  return new Map(ordered.map((item, index) => [item.id, index + 1]));
}

export function projectReturnCards(row, blocks = [row]) {
  const empty = { blockId: row.id, renderable: false, cards: [] };
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection) return empty;
  const slots = row.primaryVisualSequence?.slots ?? [];
  const spoken = row.tokens.filter(token => token.spoken !== false);
  if (!slots.length || !spoken.length) return empty;
  const ids = new Set();
  for (const slot of slots) {
    if (typeof slot.id !== "string" || !slot.id || ids.has(slot.id)) return empty;
    ids.add(slot.id);
    if (slot.kind === "content" && (
      !slot.payload || !["on_camera", "visual", "undefined"].includes(slot.payload.kind) ||
      (slot.payload.kind === "on_camera" && slot.payload.framing !== undefined &&
        !["wide", "tight"].includes(slot.payload.framing)) ||
      slot.playoutPolicy !== "match_structural_interval"
    )) return empty;
  }
  // Do not infer coverage from stale text, an unjoined child or an unknown
  // interval. Only a complete, ordered primary sequence proves appearances.
  if (new Set(row.tokens.map(token => token.id)).size !== row.tokens.length ||
      spoken.some(token => spokenBoundary(row, {
        blockId: row.id, tokenId: token.id, affinity: "before", quotedWord: token.value,
      }) === null)) return empty;
  const groups = [];
  for (let cursor = 0; cursor < slots.length;) {
    const root = slots[cursor++];
    if (root.kind !== "content" || root.relation?.kind !== (groups.length ? "sequential" : "base") ||
        (root.boundaryBefore?.kind === "row_start") !== (groups.length === 0)) return empty;
    const start = slotStart(row, root);
    if (start === null || (groups.length === 0 && start !== 0) || start >= spoken.length) return empty;
    const children = [];
    while (slots[cursor]?.kind === "content" && slots[cursor].relation?.kind === "cutaway") {
      const child = slots[cursor++];
      if (child.relation.parentSlotId !== root.id ||
          !["spoken_word", "audible_word_end"].includes(child.boundaryBefore?.kind)) return empty;
      const childStart = slotStart(row, child);
      if (childStart === null || childStart <= (children.at(-1)?.start ?? start)) return empty;
      children.push({ slot: child, start: childStart });
    }
    let returned = null;
    if (children.length) {
      const returnSlot = slots[cursor++];
      if (returnSlot?.kind !== "return" || returnSlot.parentSlotId !== root.id) return empty;
      returned = spokenBoundary(row, returnSlot.inpoint);
      if (returned === null || returned <= children.at(-1).start) return empty;
    }
    groups.push({ root, start, children, returned });
  }
  const coverage = [];
  for (const [index, group] of groups.entries()) {
    const end = groups[index + 1]?.start ?? spoken.length;
    if (end <= group.start || (group.returned !== null && group.returned > end)) return empty;
    for (let i = group.start; i < end; i++) {
      const child = i < group.returned ? group.children.findLast(item => item.start <= i) : undefined;
      coverage.push(child?.slot ?? group.root);
    }
  }
  if (coverage.length !== spoken.length) return empty;
  const ordinals = ordinalMap(row, slots, blocks);
  const cards = [];
  const seen = new Set();
  for (let start = 0; start < coverage.length;) {
    const slot = coverage[start];
    const camera = slot.payload.kind === "on_camera";
    let end = start + 1, framing = null;
    if (camera) ({ end, framing } = cameraPassage(coverage, start));
    else while (end < coverage.length && coverage[end].id === slot.id) end++;
    const before = cards.at(-1);
    const compact = camera ? !!before && before.kind !== "on_camera" && before.endTokenIndexExclusive === start &&
      cards.some(card => card.kind === "on_camera" && card.framing === framing) : seen.has(slot.id);
    cards.push({
      slotId: slot.id, kind: camera ? "on_camera" : slot.payload.kind === "undefined" ? "undefined" : "visual",
      compact, framing, humanOrdinal: ordinals.get(slot.id) ?? null,
      startTokenIndex: start, endTokenIndexExclusive: end,
    });
    seen.add(slot.id);
    start = end;
  }
  return { blockId: row.id, renderable: true, cards };
}

export function compactReturns(row, projectedRow = projectReturnCards(row)) {
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection ||
      projectedRow?.blockId !== row.id || projectedRow.renderable !== true) return [];
  const content = new Map();
  for (const slot of row.primaryVisualSequence?.slots ?? []) {
    if (slot.kind !== "content") continue;
    if (typeof slot.id !== "string" || !slot.id || content.has(slot.id)) throw Error("Invalid visual content identity");
    content.set(slot.id, slot);
  }
  const spoken = row.tokens.filter(token => token.spoken !== false);
  const seen = new Set();
  const result = [];
  for (const card of projectedRow.cards) {
    if (!card.compact) continue;
    const { slotId, startTokenIndex: start, endTokenIndexExclusive: end } = card;
    const slot = content.get(slotId);
    const kind = slot?.payload.kind === "on_camera" ? "on_camera" : slot?.payload.kind === "undefined" ? "undefined" : "visual";
    if (!slot || kind !== card.kind || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) ||
        start < 0 || end <= start || end > spoken.length ||
        (kind === "on_camera" ? !["wide", "tight"].includes(card.framing) : card.framing !== null)) {
      throw Error("Invalid compact visual appearance");
    }
    const key = JSON.stringify([row.id, slotId, start]);
    if (seen.has(key)) throw Error("Duplicate compact visual appearance");
    seen.add(key);
    result.push({ key, rowId: row.id, slotId, start, end, kind, framing: card.framing,
      humanOrdinal: card.humanOrdinal, payload: slot.payload });
  }
  return result;
}

// Read on demand so the same saved head can pick up a refreshed recording
// status. A live editor can also supply its current edit state.
export function compactReturnsWithRecording(saved, rowId, editState) {
  const { head } = saved;
  const blocks = head.document.activeDraft.blocks;
  const row = blocks.find(block => block.id === rowId);
  if (!row) return [];
  const returns = compactReturns(row, projectReturnCards(row, blocks));
  if (!returns.length) return returns;
  const status = recordingRead(saved)?.status;
  if (!status || status.projectId !== saved.project.projectId ||
      status.script.documentId !== head.document.id || status.script.revision !== head.revision ||
      status.script.digest !== head.digest ||
      (editState && (editState.save !== "saved" || editState.revision !== head.revision ||
        editState.digest !== head.digest))) return returns;

  const spoken = row.tokens.filter(token => token.spoken !== false);
  const positions = new Map(spoken.map((token, index) => [token.id, index]));
  const gaps = status.entries.flatMap(entry => {
    if (entry.kind !== "video_missing" || entry.rowId !== row.id) return [];
    const start = positions.get(entry.startTokenId), last = positions.get(entry.endTokenId);
    return start === undefined || last === undefined || last < start ? [] : [{ start, end: last + 1, entry }];
  });
  return returns.map(item => {
    if (item.kind !== "on_camera") return item;
    const missingPicture = gaps.flatMap(gap => {
      const start = Math.max(item.start, gap.start), end = Math.min(item.end, gap.end);
      if (start >= end) return [];
      return [{
        startTokenId: spoken[start].id, endTokenId: spoken[end - 1].id,
        hasTakes: gap.entry.hasTakes, cutaway: gap.entry.cutaway,
      }];
    });
    return missingPicture.length ? { ...item, missingPicture } : item;
  });
}

export function eligibleVisualRow(row) {
  return (row.type === "narration" && row.state === "active" && !row.plainDirection) ||
    (row.type === "visual_only" && row.state !== "excluded");
}
