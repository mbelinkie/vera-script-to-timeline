// Shared, DOM-independent row structure and command helpers.
const ROW_TYPES = new Set(["narration", "direction", "note_draft", "visual_only"]);

export function isRow(value) {
  return !!value && typeof value === "object" && ROW_TYPES.has(value.type) && typeof value.id === "string";
}

export function blocksOf(scriptDocument) {
  const blocks = scriptDocument?.activeDraft?.blocks;
  return Array.isArray(blocks) ? blocks : [];
}

function shortText(value, fallback) {
  const text = typeof value === "string" ? value.trim().replace(/\s+/gu, " ") : "";
  if (!text) return fallback;
  return text.length > 96 ? `${text.slice(0, 93)}…` : text;
}

/** Content-based labels are stable across insertion, movement and undo. */
export function rowLabel(block) {
  if (!isRow(block)) return "Empty row";
  if (block.type === "visual_only") return "Visual-only row";
  const fallback = block.type === "direction" ? "Empty direction" :
    block.type === "note_draft" ? "Empty draft note" : "Empty narration";
  return shortText(block.text, fallback);
}

/** Return the active rows grouped by the section heading immediately before them. */
export function rowSections(blocks) {
  const result = [];
  let sectionId = null;
  let rows = [];
  const push = () => {
    result.push({ sectionId, rows });
    rows = [];
  };

  for (const block of Array.isArray(blocks) ? blocks : []) {
    if (block?.type === "section") {
      push();
      sectionId = typeof block.id === "string" ? block.id : null;
    } else if (isRow(block)) {
      rows.push(block);
    }
  }
  push();
  return result;
}

export function rowIndex(blocks) {
  const index = new Map();
  for (const section of rowSections(blocks)) {
    section.rows.forEach((row, position) => index.set(row.id, {
      row,
      rows: section.rows,
      sectionId: section.sectionId,
      position,
    }));
  }
  return index;
}

/** Select an inclusive contiguous range. Ranges cannot cross a section break. */
export function rowRange(blocks, anchorId, focusId) {
  const index = rowIndex(blocks);
  const anchor = index.get(anchorId);
  const focus = index.get(focusId);
  if (!anchor || !focus || anchor.sectionId !== focus.sectionId) return null;
  const from = Math.min(anchor.position, focus.position);
  const to = Math.max(anchor.position, focus.position);
  return anchor.rows.slice(from, to + 1).map((row) => row.id);
}

/** Every exact insertion gap, including before/after a section's rows. */
export function rowGaps(blocks) {
  return rowSections(blocks).flatMap(({ sectionId, rows }) => {
    const gaps = [];
    for (let position = 0; position <= rows.length; position += 1) {
      gaps.push({
        sectionId,
        afterRowId: rows[position - 1]?.id ?? null,
        beforeRowId: rows[position]?.id ?? null,
      });
    }
    return gaps;
  });
}

export function gapKey(gap) {
  return [gap.sectionId ?? "", gap.afterRowId ?? "", gap.beforeRowId ?? ""].join("|");
}

// Mirrors the contract's structural row shape; verified source handles are
// decided only by the compiler, not by the browser.
export function transitionClipRow(row) {
  const clip = payload => payload?.kind === "visual" && payload.pictureKind === "clip";
  if (row.type === "visual_only") return !row.additionalVisuals?.length && clip(row.payload) &&
    ["mute", "full", "quiet"].includes(row.payload.audioPolicy);
  if (row.type !== "narration" || row.state !== "active" || row.plainDirection === true ||
      row.overlayEvents?.length !== 0 || row.primaryVisualSequence?.slots.length !== 1) return false;
  const slot = row.primaryVisualSequence.slots[0];
  return slot.kind === "content" && slot.relation.kind === "base" &&
    slot.boundaryBefore.kind === "row_start" && slot.playoutPolicy === "match_structural_interval" &&
    clip(slot.payload) && slot.payload.audioPolicy === "mute";
}

// Swish can also join a row that is On Camera from start to end (#2557). A row with
// no words yet is On Camera only by default, so its edges offer nothing.
export function onCameraRow(row) {
  const slots = row.primaryVisualSequence?.slots;
  const slot = slots?.length === 1 ? slots[0] : null;
  return row.type === "narration" && row.state === "active" && row.plainDirection !== true &&
    !!row.tokens?.some(token => token.spoken !== false) && row.overlayEvents.every(overlay => overlay.lowerThird) && slot?.kind === "content" && slot.relation.kind === "base" &&
    slot.boundaryBefore.kind === "row_start" && slot.playoutPolicy === "match_structural_interval" &&
    slot.payload.kind === "on_camera" && slot.payload.presenterChoiceId === null;
}

export function deleteRowsCommand(rowIds) {
  return { kind: "delete_rows", rowIds: [...rowIds] };
}

export function moveRowsCommand(rowIds, destination) {
  return { kind: "move_rows", rowIds: [...rowIds], destination: { ...destination } };
}

export function createRowCommand(row, destination) {
  return { kind: "create_row", row, destination: { ...destination } };
}

/**
 * Make the smallest valid authored blank row for the Add row control. The
 * contract keeps an empty narration row's single base picture, so new rows
 * start on the default On Camera passage until words are entered.
 */
export function createBlankNarrationRow({ id, idFactory } = {}) {
  const makeId = typeof idFactory === "function" ? idFactory : () => {
    if (globalThis.crypto && typeof globalThis.crypto.randomUUID === "function") return globalThis.crypto.randomUUID();
    throw new Error("A UUID factory is required to create a blank row in this browser.");
  };
  const rowId = id ?? makeId();
  return {
    type: "narration",
    id: rowId,
    orderKey: `row-${rowId}`,
    text: "",
    tokens: [],
    primaryVisualSequence: {
      id: makeId(),
      slots: [{
        id: makeId(),
        kind: "content",
        relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" },
        payload: { kind: "on_camera", presenterChoiceId: null },
        playoutPolicy: "match_structural_interval",
        version: 1,
      }],
      version: 1,
    },
    overlayEvents: [],
    timingPolicy: "narration_spine",
    state: "active",
    notes: [],
    version: 1,
  };
}
