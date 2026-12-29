// DF-56: pure selection and move intent for the current trial's sortingView.
// IDs are logical identities, not DOM positions. Only the host may apply a
// command; these helpers never reorder or mutate the document.
const validId = id => typeof id === "string" && id.length > 0;

function rowLocation(sections, id) {
  if (!validId(id)) return null;
  let found = null;
  for (const [sectionIndex, section] of sections.entries()) {
    for (const [index, row] of section.rows.entries()) {
      if (row.id !== id) continue;
      if (found) return null;
      found = { section, sectionIndex, index };
    }
  }
  return found;
}

export function selectionRun(sections, ids) {
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) return null;
  const first = rowLocation(sections, ids[0]);
  if (!first) return null;
  const { section, index: start } = first;
  if (!ids.every((id, i) => {
    const location = rowLocation(sections, id);
    return location?.section === section && location.index === start + i;
  })) return null;
  return { section, start, ids: [...ids] };
}

const selection = (ids, anchorId, boundaryReached = false) => ({ ids, anchorId, boundaryReached });

// r36: adjacent toggles extend, end toggles shrink, interior or distant
// toggles begin a new run. A stale selection cannot be extended.
export function toggleSelection(sections, current, id) {
  const target = rowLocation(sections, id);
  if (!target) return null;
  const run = selectionRun(sections, current?.ids);
  if (!run || run.section !== target.section) return selection([id], id);
  const { ids, start } = run;
  const anchor = ids.includes(current.anchorId) ? current.anchorId : ids[0];
  const index = ids.indexOf(id);
  if (index >= 0) {
    if (ids.length === 1) return selection([], null);
    if (index === 0 || index === ids.length - 1) {
      const remaining = ids.filter(rowId => rowId !== id);
      return selection(remaining, anchor === id ? remaining[0] : anchor);
    }
  } else if (target.index === start - 1) {
    return selection([id, ...ids], anchor);
  } else if (target.index === start + ids.length) {
    return selection([...ids, id], anchor);
  }
  return selection([id], id);
}

// Shift extends from the stable anchor, clamping at a section boundary.
export function extendSelection(sections, anchorId, focusId) {
  const anchor = rowLocation(sections, anchorId);
  const focus = rowLocation(sections, focusId);
  if (!anchor || !focus) return null;
  const boundaryReached = anchor.section !== focus.section;
  const end = !boundaryReached ? focus.index :
    focus.sectionIndex < anchor.sectionIndex ? 0 : anchor.section.rows.length - 1;
  const ids = anchor.section.rows.slice(Math.min(anchor.index, end), Math.max(anchor.index, end) + 1)
    .map(row => row.id);
  return selectionRun(sections, ids) ? selection(ids, anchorId, boundaryReached) : null;
}

export function rowIdsForHandle(sections, ids, rowId) {
  if (!rowLocation(sections, rowId)) return [];
  const run = selectionRun(sections, ids);
  return run?.ids.includes(rowId) ? run.ids : [rowId];
}

// Anchors must be neighbors BEFORE removal. Filtering moved rows first would
// invent gaps the contract rejects, including the no-op gap at their origin.
export function moveRowGaps(sections, ids) {
  const run = selectionRun(sections, ids);
  if (!run) return [];
  const moved = new Set(run.ids);
  return sections.flatMap(section => {
    const gaps = [];
    for (let i = 0; i <= section.rows.length; i++) {
      const afterRowId = section.rows[i - 1]?.id ?? null;
      const beforeRowId = section.rows[i]?.id ?? null;
      if (!moved.has(afterRowId) && !moved.has(beforeRowId)) {
        gaps.push({ sectionId: section.id, afterRowId, beforeRowId });
      }
    }
    return gaps;
  });
}

// Revalidate against the CURRENT view when dispatching a previously offered
// destination. Return a new exact envelope, never caller-owned mutable data.
function exactGap(gaps, candidate, keys) {
  if (!candidate || typeof candidate !== "object" || Array.isArray(candidate) ||
      Object.keys(candidate).length !== keys.length ||
      !keys.every(key => Object.hasOwn(candidate, key))) return null;
  return gaps.find(gap => keys.every(key => gap[key] === candidate[key])) ?? null;
}

export function moveRowsCommand(sections, ids, gap) {
  const destination = exactGap(moveRowGaps(sections, ids), gap, ["sectionId", "afterRowId", "beforeRowId"]);
  return destination ? { kind: "move_rows", rowIds: [...ids], destination } : null;
}

// Outgoing rows are always a complete run, not a loose collection of IDs.
// Capture the pre-removal ordering for a later targeted Put back.
export function stashRunOrigin(sections, ids) {
  const run = selectionRun(sections, ids);
  if (!run) return null;
  return { sectionId: run.section.id, rowIds: [...run.ids],
    before: run.section.rows.slice(0, run.start).map(row => row.id),
    after: run.section.rows.slice(run.start + run.ids.length).map(row => row.id) };
}

// Generic Stash drops append at the current unsectioned root gap. Explicit
// placement prevents the row engine's implicit compact-note/attachment return.
export function stashRowsCommand(sections, ids, bundleId, destination) {
  const run = selectionRun(sections, ids);
  const keys = ["sectionId", "parentRowId", "afterRowId", "beforeRowId"];
  if (!run || !validId(bundleId) || !destination || typeof destination !== "object" ||
      Array.isArray(destination) || Object.keys(destination).length !== keys.length ||
      !keys.every(key => Object.hasOwn(destination, key) &&
        (destination[key] === null || validId(destination[key]))) ||
      destination.sectionId !== null || destination.parentRowId !== null) return null;
  return { kind: "stash_rows", rowIds: [...run.ids], bundleId,
    destination: Object.fromEntries(keys.map(key => [key, destination[key]])) };
}

export function rootStashGap(document) {
  const sectioned = new Set((document.stashSections ?? []).flatMap(section => section.rowIds));
  const roots = document.stashOutline !== undefined
    ? document.stashOutline.filter(entry => entry.sectionId === null && entry.parentRowId === null).map(entry => entry.rowId)
    : (document.stash ?? []).flatMap(bundle => bundle.rows).map(row => row.id).filter(id => !sectioned.has(id));
  return { sectionId: null, parentRowId: null, afterRowId: roots.at(-1) ?? null, beforeRowId: null };
}

// Section moves use the contract's heading-only gaps. The unsectioned prefix
// is not a heading and cannot itself move. Empty named sections can move.
export function moveSectionGaps(sections, sectionId) {
  const headings = sections.map(section => section.id).filter(validId);
  if (!validId(sectionId) || !headings.includes(sectionId) || new Set(headings).size !== headings.length) return [];
  const gaps = [];
  for (let i = 0; i <= headings.length; i++) {
    const afterSectionId = headings[i - 1] ?? null;
    const beforeSectionId = headings[i] ?? null;
    if (afterSectionId !== sectionId && beforeSectionId !== sectionId) {
      gaps.push({ afterSectionId, beforeSectionId });
    }
  }
  return gaps;
}

export function moveSectionCommand(sections, sectionId, gap) {
  const destination = exactGap(moveSectionGaps(sections, sectionId), gap, ["afterSectionId", "beforeSectionId"]);
  return destination ? { kind: "move_section", sectionId, destination } : null;
}
