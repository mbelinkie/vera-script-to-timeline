import { spokenBoundary } from "./narration-data.js";

const id = value => typeof value === "string" && value.length > 0;
const unique = values => values.every(id) && new Set(values).size === values.length;
function wordOffset(row, boundary) {
  if (boundary?.kind === "row_start") return 0;
  return ["spoken_word", "audible_word_end"].includes(boundary?.kind)
    ? spokenBoundary(row, boundary.anchor) : null;
}
function point(row, value) {
  if (!["word", "audible_word_end"].includes(value?.kind)) return null;
  const offset = spokenBoundary(row, value.anchor);
  if (offset === null) return null;
  const after = value.anchor.affinity === "after";
  return { index: offset - Number(after), offset, order: offset - (after ? 0.5 : 0),
    tokenId: value.anchor.tokenId, affinity: value.anchor.affinity };
}

function validWords(row) {
  if (typeof row.text !== "string" || !Array.isArray(row.tokens) || !unique(row.tokens.map(t => t.id))) return false;
  let previous = 0;
  return row.tokens.every(token => {
    const valid = Number.isSafeInteger(token.startOffset) && Number.isSafeInteger(token.endOffset) &&
      token.startOffset >= previous && token.endOffset > token.startOffset && token.endOffset <= row.text.length &&
      row.text.slice(token.startOffset, token.endOffset) === token.value;
    previous = token.endOffset;
    return valid;
  });
}

// A deliberately narrow presentation projection: exact current word boundaries,
// never media-duration guesses, unattached slots or inferred wordless ranges.
export function connectorRow(row) {
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection || !validWords(row)) return [];
  const words = row.tokens.filter(t => t.spoken !== false);
  const slots = row.primaryVisualSequence?.slots ?? [];
  const events = row.overlayEvents ?? [];
  if (!words.length || !unique([...slots, ...events].map(item => item.id))) return [];
  const content = slots.filter(slot => slot.kind === "content");
  const orders = [];
  for (const slot of content) {
    if (slot.payload?.kind === "on_camera") continue;
    const start = wordOffset(row, slot.boundaryBefore);
    if (start !== null) orders.push({ id: slot.id, kind: "primary",
      order: start - (slot.boundaryBefore.anchor?.affinity === "after" ? 0.5 : 0) });
  }
  // Resolve event-edge chains for ordinal ordering, not as invented word caps.
  const eventMap = new Map(events.map(event => [event.id, event]));
  for (const event of events) {
    let start = event.timing?.start;
    const seen = new Set([event.id]);
    while (start?.kind === "event_edge" && !seen.has(start.eventId)) {
      seen.add(start.eventId);
      start = eventMap.get(start.eventId)?.timing?.[start.edge];
    }
    const anchor = point(row, start);
    if (anchor) orders.push({ id: event.id, kind: "overlay", order: anchor.order });
  }
  orders.sort((a, b) => a.order - b.order || (a.kind === b.kind ? 0 : a.kind === "primary" ? -1 : 1) ||
    a.id.localeCompare(b.id));
  const ordinal = new Map(orders.map((item, i) => [item.id, i + 1]));
  // r36 trBounds: every top-level primary visual after the row's first has an
  // in-row transition point above its card (cutaways and overlays do not).
  const topLevel = content.filter(slot => slot.relation?.kind !== "cutaway");

  const groups = [];
  for (let i = 0; i < slots.length; i++) {
    const root = slots[i];
    if (root.kind !== "content" || !["base", "sequential"].includes(root.relation?.kind)) continue;
    let cursor = i + 1;
    const children = [];
    while (slots[cursor]?.kind === "content" && slots[cursor].relation?.kind === "cutaway" &&
      slots[cursor].relation.parentSlotId === root.id) children.push(slots[cursor++]);
    const returned = children.length && slots[cursor]?.kind === "return" &&
      slots[cursor].parentSlotId === root.id ? slots[cursor++] : null;
    const next = slots[cursor]?.kind === "content" && slots[cursor].relation?.kind !== "cutaway" ? slots[cursor] : null;
    groups.push({ root, start: wordOffset(row, root.boundaryBefore),
      end: next ? wordOffset(row, next.boundaryBefore) : words.length,
      children: children.map((slot, n) => ({ slot, start: wordOffset(row, slot.boundaryBefore),
        end: children[n + 1] ? wordOffset(row, children[n + 1].boundaryBefore) : spokenBoundary(row, returned?.inpoint) })) });
  }
  const coverage = words.map((_, index) => {
    let group;
    for (const candidate of groups) {
      if (candidate.start === null) return null;
      if (candidate.start > index) break;
      group = candidate;
    }
    if (!group || group.end === null || index >= group.end ||
        group.children.some(child => child.start === null)) return null;
    const child = group.children.find(item => index >= item.start && (item.end === null || index < item.end));
    if (child && child.end === null) return null;
    return child?.slot ?? group.root;
  });
  // An aggregate bracket corresponds to one full card; resumed spans retain
  // their exact appearance intervals but do not acquire a second invented card.
  const ranges = new Map();
  for (let start = 0; start < coverage.length;) {
    const slot = coverage[start];
    let end = start + 1;
    while (end < coverage.length && coverage[end] === slot) end++;
    if (slot && slot.payload?.kind !== "on_camera" && id(slot.payload?.payloadId) && ordinal.has(slot.id)) {
      let range = ranges.get(slot.id);
      if (!range) {
        range = { rowId: row.id, occurrenceId: slot.id, payloadId: slot.payload.payloadId,
          kind: slot.payload.pictureKind === "clip" ? "footage" : "primary", ordinal: ordinal.get(slot.id),
          // r36 colours a lane by visual type: a primary graphic takes the graphic (overlay) lane.
          lane: slot.payload.pictureKind === "clip" ? "footage" : slot.payload.pictureKind === "graphic" ? "overlay" : "primary",
          transition: topLevel.indexOf(slot) > 0,
          start, end, startTokenId: words[start].id, lastTokenId: words[end - 1].id, appearances: [] };
        ranges.set(slot.id, range);
      }
      range.end = end;
      range.lastTokenId = words[end - 1].id;
      range.appearances.push({ start, end, startTokenId: words[start].id, lastTokenId: words[end - 1].id });
    }
    start = end;
  }
  const overlays = events.flatMap(event => {
    const start = point(row, event.timing?.start), end = point(row, event.timing?.end);
    if (!start || !end || start.offset >= end.offset || !ordinal.has(event.id) || !id(event.payload?.payloadId)) return [];
    return [{ rowId: row.id, occurrenceId: event.id, payloadId: event.payload.payloadId,
      kind: "overlay", ordinal: ordinal.get(event.id), start: start.index, end: end.index + 1,
      startTokenId: start.tokenId, lastTokenId: end.tokenId, startAffinity: start.affinity, endAffinity: end.affinity,
      transition: false,
      appearances: [] }];
  });
  return [...ranges.values(), ...overlays].sort((a, b) => a.ordinal - b.ordinal);
}

export function savedConnectors(document) {
  const rows = document.activeDraft.blocks;
  if (!unique(rows.map(row => row.id))) throw Error("Invalid or duplicate saved row identity");
  return rows.flatMap(connectorRow);
}
