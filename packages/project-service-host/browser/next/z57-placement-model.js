// DF-57: presentation and captured intent only. The existing durable Extras
// service owns placement, identity allocation, completion and relationship edits.
import { captureSavedPlacement, originalDraftLocation, documentStashSnapshot } from "../stash-actions.js";
import { rowGaps, rowLabel } from "../row-model.js";
import { z20Blocks } from "./z20-model.js";
import { captureMoveRow, resolveMoveRow } from "./z53-card-drag-model.js";
import { projectZ44, stashedStill, stashName } from "./z44-stash-model.js";

const quote = text => "“" + text + "”";
const entriesOf = projection => projection?.sections.flatMap(section => section.entries) ?? [];
const undoFocus = Object.freeze({ selector: "#next-z11-row2 [data-undo]" });
const completed = entry => ["narration", "visual_only"].includes(entry.row.type) &&
  entry.row.stashChecklist?.completed === true;
// The pin names this occurrence. Copying the row would assign it a new payload ID.
const stashedPinnedPage = row => row.type === "visual_only" && row.payload?.pictureKind === "capture" && Boolean(row.payload.pagePin);

export function placementKind(entry, copy = false) {
  if (!entry || entry.groupId) return null;
  // A stashed Research still only goes back onto a row with words, never in as a row of its own.
  if (copy && (stashedStill(entry.row) || stashedPinnedPage(entry.row))) return null;
  if (copy) return entry.kind === "row" ? "duplicate_stash_rows" : null;
  if (entry.kind === "row" && entry.parentRowId === null && !entry.hasChildren) return "restore_stash_rows";
  return ["row", "note", "clip"].includes(entry.kind) ? "place_stash_rows" : null;
}

export function sourceSection(model, rowId) {
  const bundle = model?.stash?.find(bundle => bundle.rows.some(row => row.id === rowId));
  if (!bundle?.originalGap) return null;
  const location = originalDraftLocation(model, bundle);
  if (location.label === "Original section unavailable") return null;
  return "From " + location.label;
}

// A read-only preview of the existing place/duplicate eligibility and counts.
// Explicitly selected completed notes can still be copied (S03-STASH-020).
// No source rows are edited here, and the service may still refuse the command.
export function preview(entries, entry, kind, include) {
  const branch = new Set([entry.rowId]);
  if (kind === "duplicate_stash_rows" || (include && kind === "place_stash_rows")) {
    for (const item of entries) if (branch.has(item.parentRowId)) branch.add(item.rowId);
  }
  const requested = entries.filter(item => branch.has(item.rowId));
  const eligible = kind === "place_stash_rows" ? requested.filter(item =>
    !completed(item) || (item.kind === "note" && item.rowId === entry.rowId)) : requested;
  const moved = kind === "duplicate_stash_rows" ? [] : eligible.filter(item => item.kind !== "note");
  const copies = kind === "place_stash_rows" ? eligible.filter(item => item.kind === "note") : [];
  const movedIds = new Set(moved.map(item => item.rowId));
  const groupIds = new Set(moved.filter(item => item.groupId).map(item => item.groupId));
  const partialGroup = entries.some(item => groupIds.has(item.groupId) && !movedIds.has(item.rowId));
  const count = eligible.length;
  const attachmentCount = copies.filter(item => item.attachment).length;
  let label;
  if (partialGroup) label = "Place all rows of a Stash group together.";
  else if (!count) label = "There is no unfinished material to place.";
  else if (kind === "duplicate_stash_rows") label = "Places " + count +
    (count === 1 ? " new row. The original stays in Stash." : " new rows. The originals stay in Stash.");
  else {
    label = "Places " + count + (count === 1 ? " row" : " rows");
    if (entry.kind === "note") label += " (spoken text" + (entry.attachment ? " + footage" : "") +
      (count > 1 ? ", then the items below" : "") + ")";
    if (copies.length) label += ". Notes are copied and stay in Stash, checked";
    if (moved.length && copies.length) label += "; " + moved.length +
      (moved.length === 1 ? " clip or saved row moves" : " clips or saved rows move") + " out of Stash";
    else if (moved.length) label += ". It moves out of Stash";
    // Notes remain in Stash, so excluding their descendants does not promote them.
    if (entry.hasChildren && !include) label += ". The items below stay in Stash";
    label += ".";
  }
  return Object.freeze({ count, copiedNotes: copies.length, movedClips: moved.filter(item => item.kind === "clip").length,
    movedSavedRows: moved.filter(item => item.kind === "row").length,
    attachedFootageCopies: attachmentCount, skippedCompleted: requested.length - eligible.length,
    allowed: count > 0 && !partialGroup, label });
}

/** Menu derives its identity from the real projection, never from a DOM flag. */
export function stashMenuItems(model, rowId, writable = true) {
  const projection = projectZ44(model), entries = entriesOf(projection);
  const entry = entries.find(item => item.rowId === rowId);
  if (!entry) return [];
  const kind = placementKind(entry);
  const p = kind && preview(entries, entry, kind, true);
  const everyCompleted = p && !p.count;
  const action = (key, label, operation = null, reason = null) => ({ key, label, operation,
    wired: Boolean(writable && operation), ...(!operation && reason ? { reason } : {}) });
  const items = [
    action("delete", "Delete", "delete"),
    action("place", "Place in script…" + (everyCompleted ? " · every item here is completed" : ""),
      p?.allowed || (entry.hasChildren && preview(entries, entry, kind, false).allowed) ? kind : null,
      entry.groupId ? "Place the complete saved group together." : p?.label),
  ];
  if (entry.kind === "note") {
    if (entry.attachment) items.push(action("replace", "Replace footage", "replace"), action("detach", "Detach footage", "detach"));
    else items.push(action("footage", "Add footage", "footage"));
  }
  if (entry.kind === "clip" && (entry.row.researchClip || entry.row.payload?.pictureKind === "clip")) {
    items.push(action("open", "Open in clip player", verifiedStashClip(entry.row) ? "open" : null, "This saved clip has no verified Research version."));
  }
  if (entry.kind === "row") {
    items.push(action("edit", "Edit row", "edit"));
    if (writable && !stashedPinnedPage(entry.row)) {
      items.push(action("copy", "Copy into script…", placementKind(entry, true), "Copying an individual group member would break the saved group."));
    }
  }
  if (model.stashSections?.length || entry.sectionId !== null) items.push(action("move", "Move to section…", "move"));
  return items;
}

export const gapKey = gap => JSON.stringify([gap.sectionId, gap.afterRowId, gap.beforeRowId]);

/** Capture one chooser basis. Every option shares that exact source and Draft,
 * including supporting items; filtering and toggles never recapture a head. */
export function createPlacementChooser(model, rowId, copy = false) {
  const entries = entriesOf(projectZ44(model));
  const entry = entries.find(item => item.rowId === rowId);
  const kind = placementKind(entry, copy);
  if (!kind) return null;
  const blocks = model.activeDraft.blocks;
  const byId = new Map(blocks.map(block => [block.id, block]));
  const names = new Map(z20Blocks(model).filter(block => block.kind === "row").map(block => [block.id, block.name]));
  const gaps = rowGaps(blocks);
  const first = captureSavedPlacement(model, kind, [rowId], gaps[0], kind === "place_stash_rows" ? true : undefined);
  if (!first) return null;
  const withChildren = preview(entries, entry, kind, true), withoutChildren = preview(entries, entry, kind, false);
  if (!withChildren.allowed && !withoutChildren.allowed) return null;
  const name = id => names.get(id) ?? rowLabel(byId.get(id));
  const choices = (stashedStill(entry.row) ? [] : gaps).map(gap => {
    const section = gap.sectionId === null ? "Script" : byId.get(gap.sectionId)?.title || "Untitled section";
    const label = gap.afterRowId !== null ? "After " + quote(name(gap.afterRowId)) :
      gap.beforeRowId !== null ? "At the start, before " + quote(name(gap.beforeRowId)) : "Empty section";
    return Object.freeze({ key: gapKey(gap), section, sectionId: gap.sectionId, label,
      searchable: [section, label, byId.get(gap.beforeRowId)?.text, byId.get(gap.afterRowId)?.text].filter(Boolean).join(" "),
      intent: Object.freeze({ ...first, destination: Object.freeze({ ...gap }) }) });
  });
  // Existing gap choices keep their order and default. A single visual can
  // additionally be placed in the visual column of an exact narrated row.
  if (!copy) for (const row of blocks) {
    const intent = captureStashInsert(model, rowId, row.id);
    if (!intent) continue;
    const gap = gaps.find(gap => gap.beforeRowId === row.id);
    const sectionId = gap?.sectionId ?? null;
    const section = sectionId === null ? "Script" : byId.get(sectionId)?.title || "Untitled section";
    const label = "In " + quote(name(row.id)) + " · attach to words later";
    choices.push(Object.freeze({ key: JSON.stringify(["visual", row.id]), section, sectionId, label,
      searchable: [section, label, row.text].join(" "),
      previewLabel: "Moves this visual out of Stash. Attach it to words in the chosen row.", intent }));
  }
  return Object.freeze({ rowId, kind, source: stashName(entry, 140), provenance: sourceSection(model, rowId),
    includeEnabled: kind === "place_stash_rows" && entry.hasChildren,
    movesSource: kind !== "duplicate_stash_rows" && entry.kind !== "note",
    withChildren, withoutChildren, choices: Object.freeze(choices) });
}

export function filterChoices(choices, query, selectedKey) {
  const q = String(query ?? "").trim().toLowerCase();
  const visible = choices.filter(choice => !q || choice.searchable.toLowerCase().includes(q));
  return { visible, selectedKey: visible.some(choice => choice.key === selectedKey) ? selectedKey : visible[0]?.key ?? null };
}

/** Only a currently visible gap may be confirmed. Preserve snapshot field order
 * and values so the existing writer can resolve it against the queued head. */
export function placementIntent(chooser, query, selectedKey, include = true) {
  if (!chooser || !selectedKey) return null;
  const { visible } = filterChoices(chooser.choices, query, selectedKey);
  const choice = visible.find(item => item.key === selectedKey);
  if (!choice || !(include ? chooser.withChildren : chooser.withoutChildren).allowed) return null;
  if (choice.intent.kind === "stash_insert_intent") return choice.intent;
  return chooser.kind === "place_stash_rows" ?
    Object.freeze({ ...choice.intent, includeDescendants: chooser.includeEnabled ? Boolean(include) : true }) : choice.intent;
}

/** The original trigger exists again after Undo. Moving retains the row ID;
 * copies receive server-owned IDs, so use the stable Undo control until the
 * controller can locate the verified inserted row. */
export function placementFocus(chooser) {
  return { undoFocus: { selector: '[data-more=' + JSON.stringify(chooser.rowId) + ']' },
    after: chooser.movesSource ? {
      selector: '[data-rowmenu=' + JSON.stringify(chooser.rowId) + ']',
    } : undoFocus };
}

// All modal choices are derived from one exact Stash snapshot. A group is
// handled as a complete ordered set of authored rows, never one member.
export function verifiedStashClip(row) {
  const pin = row?.researchClip;
  const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/iu;
  return !!pin && [pin.researchProjectId, pin.clipId].every(id => typeof id === "string" && id.length === 36 && uuid.test(id)) &&
    Number.isSafeInteger(pin.clipVersion) && pin.clipVersion >= 1;
}
// A preview is a saved occurrence, not a title or a provider's current clip.
export function stashPreviewEntryRow(entry, kind) {
  const row = kind === "clip" && entry?.kind === "clip" ? entry.row :
    kind === "attachment" && entry?.kind === "note" ? entry.attachment?.row : null;
  return verifiedStashClip(row) ? row : null;
}

// Include the saved pin and range in the rendered intent: even a same-ID
// replacement or re-trim must not silently play a different saved occurrence.
export function stashPreviewIdentity(row) {
  if (!verifiedStashClip(row)) return null;
  const pin = row.researchClip, logged = pin.loggedSelection;
  const binding = row.frameBinding, selected = row.visualOnlyTiming?.selectedSourceRange;
  return JSON.stringify([row.id, row.version, pin.researchProjectId, pin.clipId, pin.clipVersion,
    logged?.exportStartMs, logged?.exportEndMs, binding?.clipId, binding?.clipVersion,
    binding?.mediaReferenceId, binding?.loggedStartFrame, binding?.loggedEndFrame,
    selected?.startFrame, selected?.durationFrames]);
}

export function stashPreviewRow(model, ownerId, kind, expectedClipRowId, expectedIdentity) {
  const entry = entriesOf(projectZ44(model)).find(item => item.rowId === ownerId);
  const row = stashPreviewEntryRow(entry, kind);
  if (!row || (expectedClipRowId !== undefined && row.id !== expectedClipRowId) ||
      (expectedIdentity !== undefined && stashPreviewIdentity(row) !== expectedIdentity)) return null;
  return row;
}
export function stashActionBasis(model, rowId) {
  if (!model) return null;
  model = structuredClone(model);
  const entries = entriesOf(projectZ44(model));
  const entry = entries.find(item => item.rowId === rowId);
  if (!entry) return null;
  const group = model.stashGroups?.find(item => item.id === entry.groupId);
  const members = (group?.rowIds ?? [rowId]).map(id => entries.find(item => item.rowId === id)?.row);
  if (members.some(row => !row)) return null;
  return { model, entry, members, groupId: group?.id ?? null,
    snapshot: documentStashSnapshot(model),
    sections: [{ id: null, title: "Top of Stash" }, ...(model.stashSections ?? [])]
      .filter(section => section.id !== entry.sectionId),
    clips: entries.filter(item => item.kind === "clip" && item.row.type === "visual_only" && !item.groupId && !item.hasChildren &&
      !model.stash.find(bundle => bundle.rows.some(row => row.id === item.rowId))?.supportingItems?.length &&
      !(model.rowReferences ?? []).some(ref => ref.rowId === item.rowId) &&
      !(model.rowTransitions ?? []).some(ref => ref.fromRowId === item.rowId || ref.toRowId === item.rowId) &&
      !(model.rowAudioSpans ?? []).some(ref => ref.startRowId === item.rowId || ref.endRowId === item.rowId)),
  };
}
export function stashSectionDestination(basis, sectionId) {
  if (!basis?.sections.some(section => section.id === sectionId)) return null;
  const entries = entriesOf(projectZ44(basis.model));
  const last = entries.filter(entry => entry.sectionId === sectionId && entry.parentRowId === null).at(-1);
  return { sectionId, parentRowId: null, afterRowId: last?.rowId ?? null };
}

/** A single compatible saved picture can move into a spoken row as a waiting
 * visual. Whole-row destinations remain available for other timing or provenance. */
export function captureStashInsert(model, rowId, destinationRowId) {
  if (!Array.isArray(model?.activeDraft?.blocks)) return null;
  const entry = entriesOf(projectZ44(model)).find(item => item.rowId === rowId);
  const bundle = model.stash?.find(item => item.rows.some(row => row.id === rowId));
  const row = entry?.row, timing = row?.visualOnlyTiming, payload = row?.payload;
  if (!entry || entry.groupId || entry.hasChildren || completed(entry) || !bundle || bundle.supportingItems?.length) return null;
  if (!stashedStill(row) && !movableVisual(row, payload, timing)) return null;
  const destination = captureMoveRow(model, destinationRowId);
  const receiving = destination && resolveMoveRow(model, destination);
  if (receiving?.type !== "narration" || !receiving.tokens.some(token => token.spoken !== false)) return null;
  return Object.freeze({ kind: "stash_insert_intent", rowId, destination, destinationSnapshot: JSON.stringify(receiving), draftId: model.activeDraft.id ?? null,
    stashSnapshot: JSON.stringify([model.stash, model.stashOutline, model.stashGroups, model.stashSections, model.stashResearchItems]) });
}

function movableVisual(row, payload, timing) {
  if (row?.type !== "visual_only" || row.clearedNarration ||
      row.additionalVisuals?.length || !payload?.payloadId || !timing ||
      payload.pictureKind === "wall_of_text" || payload.source?.kind === "wall_of_text" ||
      (payload.audioPolicy === "full" && payload.pictureKind !== "clip") || timing.matchAudioDuration || timing.placementDuration ||
      (timing.durationOverrideMs !== undefined && timing.durationOverrideMs !== 4000 &&
        timing.systemPreservedDefaultHold !== true)) return false;
  const range = timing.selectedSourceRange;
  return payload.pictureKind === "clip" ? !!range && Number.isSafeInteger(range.startFrame) && range.startFrame >= 0 &&
      Number.isSafeInteger(range.durationFrames) && range.durationFrames > 0 && timing.durationOverrideMs === undefined
    : !range;
}

export function stashInsertFor(model, intent, newId) {
  const current = captureStashInsert(model, intent?.rowId, intent?.destination?.rowId);
  if (!current || JSON.stringify(current) !== JSON.stringify(intent)) return null;
  return { kind: "insert_stash_visual", stashRowId: intent.rowId, destinationRowId: intent.destination.rowId,
    destinationSlotId: newId() };
}
