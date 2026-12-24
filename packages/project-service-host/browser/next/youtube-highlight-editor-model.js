// Pure placement-local proposals. The writer and host own all authorization.
import { drawBox, moveBox, resizeBox } from "./youtube-highlight-box.js";
import { DEFAULT_FADE_SECONDS, proposeStart, proposeEnd, step } from "./youtube-highlight-timing.js";

const sameTrack = (a, b) => a && b && a.transcriptVersionId === b.transcriptVersionId &&
  a.trackId === b.trackId && a.trackVersion === b.trackVersion;
export function anchorAt(base, ordinal) {
  if (!Number.isSafeInteger(ordinal) || ordinal < 0) return null;
  const hold = base?.holds[ordinal];
  if (!hold || !sameTrack(hold.ref, base.track) ||
      base.holds.filter(h => sameTrack(h.ref, base.track) && h.ref.tokenId === hold.ref.tokenId).length !== 1) return null;
  return { ref: { ...hold.ref }, text: hold.text, ordinal };
}
export function anchorIndex(base, anchor) {
  const actual = anchorAt(base, anchor?.ordinal);
  return actual && sameTrack(actual.ref, anchor.ref) && actual.ref.tokenId === anchor.ref.tokenId &&
    actual.text === anchor.text ? actual.ordinal : null;
}
const groupsOf = saved => saved?.enabled ? saved.groups : null;
const findGroup = (saved, id) => groupsOf(saved)?.find(g => g.id === id);
const replace = (saved, group) => saved.groups.map(g => g.id === group.id ? group : g);
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function fresh(saved, ...ids) {
  const used = new Set([...saved.frames.map(f => f.id),
    ...saved.groups.flatMap(g => [g.id, ...g.boxes.map(b => b.id)])].map(id => id.toLowerCase()));
  return ids.every(id => {
    if (typeof id !== "string" || !uuid.test(id) || used.has(id.toLowerCase())) return false;
    used.add(id.toLowerCase());
    return true;
  });
}
const result = (groups, id, boxId) => ({ groups, selection: id ? { kind: "highlight", id, boxId } : null });
const PAGE_WIDTH = 1280, PAGE_HEIGHT = 2880;
const finite = (...values) => values.every(Number.isFinite);
const validRect = (r, width, height) => r && finite(r.x, r.y, r.width, r.height) &&
  r.x >= 0 && r.y >= 0 && r.width > 0 && r.height > 0 &&
  r.x + r.width <= width && r.y + r.height <= height;

// Logical capture units -> saved presentation units, not screen or raster pixels.
export function selectionBoxes(selection, logical, page, shape, margin = 2) {
  if (!selection || typeof selection.text !== "string" || !selection.text.trim() ||
      !["lines", "one"].includes(shape) || !Array.isArray(selection.rectangles) ||
      !selection.rectangles.length || selection.rectangles.length > 200 ||
      !finite(logical?.width, logical?.height, page?.width, page?.height) ||
      logical.width <= 0 || logical.height <= 0 || page.width <= 0 || page.height <= 0) return null;
  const sx = page.width / logical.width, sy = page.height / logical.height;
  if (!finite(sx, sy) || sx <= 0 || sy <= 0 || Math.abs(sx / sy - 1) > 1e-7) return null;
  const boxes = [];
  for (const r of selection.rectangles) {
    if (!validRect(r, logical.width + 1e-7, logical.height + 1e-7)) return null;
    const x = r.x * sx, y = r.y * sy;
    const right = Math.min(page.width, (r.x + r.width) * sx);
    const bottom = Math.min(page.height, (r.y + r.height) * sy);
    const box = { x, y, width: right - x, height: bottom - y };
    if (!validRect(box, page.width, page.height)) return null;
    boxes.push(box);
  }
  if (shape === "lines") return boxes;
  if (!Number.isFinite(margin) || margin < 0) return null;
  const x = Math.max(0, Math.min(...boxes.map(b => b.x)) - margin);
  const y = Math.max(0, Math.min(...boxes.map(b => b.y)) - margin);
  const right = Math.min(page.width, Math.max(...boxes.map(b => b.x + b.width)) + margin);
  const bottom = Math.min(page.height, Math.max(...boxes.map(b => b.y + b.height)) + margin);
  const box = { x, y, width: right - x, height: bottom - y };
  return validRect(box, page.width, page.height) ? [box] : null;
}

// One all-or-nothing proposal; no selected text is saved.
export function selectHighlight(saved, base, target, rects, boxIds, groupId) {
  if (!groupsOf(saved) || !target || !Array.isArray(rects) || !Array.isArray(boxIds) ||
      !rects.length || rects.length > 100 || rects.length !== boxIds.length ||
      saved.groups.reduce((n, g) => n + g.boxes.length, 0) + rects.length > 2000) return null;
  const boxes = [];
  for (let i = 0; i < rects.length; i++) {
    const r = rects[i];
    if (!validRect(r, PAGE_WIDTH, PAGE_HEIGHT)) return null;
    boxes.push({ id: boxIds[i], x: r.x, y: r.y, width: r.width, height: r.height });
  }
  if (target.kind === "existing") {
    const group = findGroup(saved, target.id);
    if (!group || group.boxes.length + boxes.length > 100 || !fresh(saved, ...boxIds)) return null;
    return result(replace(saved, { ...group, boxes: [...group.boxes, ...boxes] }), group.id, boxes[0].id);
  }
  if (target.kind !== "new" || saved.groups.length >= 500 || !fresh(saved, groupId, ...boxIds)) return null;
  const index = anchorIndex(base, target.anchor);
  if (index === null) return null;
  const group = { id: groupId, on: anchorAt(base, index), fadeInSeconds: DEFAULT_FADE_SECONDS,
    fadeOutSeconds: DEFAULT_FADE_SECONDS, boxes };
  return result([...saved.groups, group], groupId, boxes[0].id);
}

// Manual draw keeps its existing terminal and screen-pixel threshold.
export function drawHighlight(saved, base, target, drag, boxId, groupId) {
  const rect = drag.phase === "end" && drawBox(drag);
  return rect ? selectHighlight(saved, base, target, [rect], [boxId], groupId) : null;
}
export function highlightGeometry(saved, groupId, boxId, drag, corner) {
  const box = findGroup(saved, groupId)?.boxes.find(b => b.id === boxId);
  if (!box) return null;
  return corner ? resizeBox({ ...drag, box, corner }) : moveBox({ ...drag, box });
}
export function reviseHighlightBox(saved, groupId, boxId, drag, corner) {
  if (drag.phase !== "end") return null;
  const group = findGroup(saved, groupId);
  const rect = highlightGeometry(saved, groupId, boxId, drag, corner);
  if (!rect) return null;
  return result(replace(saved, { ...group, boxes: group.boxes.map(b => b.id === boxId ? { ...b, ...rect } : b) }), groupId, boxId);
}
export function removeHighlight(saved, groupId, boxId) {
  const group = findGroup(saved, groupId);
  if (!group || (boxId !== undefined && !group.boxes.some(b => b.id === boxId))) return null;
  if (boxId === undefined || group.boxes.length === 1)
    return result(saved.groups.filter(g => g.id !== groupId), null);
  const boxes = group.boxes.filter(b => b.id !== boxId);
  return result(replace(saved, { ...group, boxes }), groupId, boxes[0].id);
}
export function highlightTiming(base, group) {
  const start = anchorIndex(base, group.on);
  const end = group.off ? anchorIndex(base, group.off) : null;
  if (start === null || (group.off && (end === null || end < start))) return null;
  return { start, end, fadeIn: group.fadeInSeconds, fadeOut: group.fadeOutSeconds };
}
export function reviseHighlightTiming(saved, base, groupId, action, boxId) {
  const group = findGroup(saved, groupId);
  const timing = group && highlightTiming(base, group);
  if (!timing) return null;
  const count = base.holds.length;
  const tied = timing.start === timing.end;
  // Old equal-word anchors remain valid. Repair only the explicitly edited edge;
  // duration steps use the same helper without changing either stored anchor.
  let proposal;
  if (action.kind === "start") {
    if (tied) {
      if (!Number.isSafeInteger(action.target) || action.target >= timing.start || timing.start === 0) return null;
      proposal = { ...timing, start: Math.max(0, action.target) };
    } else proposal = proposeStart(timing, count, action.target);
  } else if (action.kind === "end") {
    if (tied) {
      if (action.target === "beyond") proposal = { ...timing, end: null };
      else if (Number.isSafeInteger(action.target) && action.target > timing.start && timing.start < count - 1)
        proposal = { ...timing, end: Math.min(count - 1, action.target) };
      else return null;
    } else proposal = proposeEnd(timing, count, action.target);
  } else if (action.kind === "fade") {
    proposal = step(tied ? { ...timing, end: timing.start + 1 } : timing, action.field, action.direction);
    if (proposal && tied) proposal.end = timing.end;
  }
  if (!proposal) return null;
  const on = anchorAt(base, proposal.start);
  const off = proposal.end === null ? null : anchorAt(base, proposal.end);
  if (!on || (proposal.end !== null && !off)) return null;
  const next = { ...group, on };
  // Edge changes retain both authored durations; a step changes just its field.
  if (action.kind === "fade") {
    if (action.field === "fadeIn") next.fadeInSeconds = proposal.fadeIn;
    else next.fadeOutSeconds = proposal.fadeOut;
  }
  if (off) next.off = off;
  else delete next.off;
  return result(replace(saved, next), groupId, group.boxes.find(b => b.id === boxId)?.id ?? group.boxes[0].id);
}
