import type { ScriptDocumentV2 } from "./generated/contracts-v2.js";
import type { VisualSequenceEditCommandV2 } from "./authoring-v2.js";
import { sameAuthoringJsonV2 as sameJson } from "./authoring-v2-json.js";
import { createSortingProjectionV2, updateSortingProjectionV2, projectSortingDocumentV2 } from "./authoring-v2-sorting-projection.js";
import { resolveSortingCommentsV2, type SortingCommentContextV2 } from "./authoring-v2-sorting-comments.js";
import type { CommentStateV2 } from "./authoring-v2-comments.js";
import { isInsertStashNoteWordsCommandV2, isStashSelectedWordsCommandV2 } from "./authoring-v2-stash-words.js";
import {
  applyRowEditV2,
  createRowEditSessionV2,
  deserializeAuthoringDocumentV2,
  isStashGroupCommandV2,
  serializeAuthoringDocumentV2,
  type RowEditCommandV2,
  type RowEditResultV2,
  type StashWordPlacementV2,
} from "./authoring-v2-rows.js";
import { LEGACY_VISUAL_HOLD_MS } from "./authoring-v2-wordless.js";

const MAX_EDITS = 1000;
const MAX_SAVED_CHARACTERS = 5_000_000;
type VisualAction = { kind: "visual"; command: VisualSequenceEditCommandV2; expectedSequenceVersion: number };
type ReviewedQuoteAction = { kind: "reviewed_quote"; itemId: string;
  request: import("./research-quote-placement.js").ResearchQuotePlacementV2;
  resolved: import("./research-quote-placement.js").AuthorizedResearchQuoteV2; ids: string[] };
type Action = RowEditCommandV2 | VisualAction | ReviewedQuoteAction | { kind: "undo" };
function replayIds(ids: string[]) { let index = 0; return () => ids[index++] ?? ""; }
type Phase = "sorting" | "preview" | "accepted" | "discarded";
export type SortingAcceptanceV2 = "all" | "edits_only" | "sorting_only";
export type SortingResultV2 = RowEditResultV2 & { changed: boolean; comments?: CommentStateV2 };

interface Position { container: string; index: number; beforeSections: string[]; sectionId?: string | null }
function positions(document: ScriptDocumentV2): Map<string, Position> {
  const result = new Map<string, Position>();
  let sectionId: string | null = null;
  let beforeSections: string[] = [];
  let index = 0;
  for (const block of document.activeDraft.blocks) {
    if (block.type === "section") {
      sectionId = block.id;
      beforeSections = [...beforeSections, block.id];
      index = 0;
    } else {
      result.set(block.id, { container: `draft:${sectionId ?? ""}`, index: index++, beforeSections, sectionId });
    }
  }
  const stashRows = (document.stash ?? []).flatMap((bundle) => bundle.rows);
  if (document.stashOutline) {
    for (const entry of document.stashOutline) {
      const index = document.stashOutline.filter((item) => item.parentRowId === entry.parentRowId && item.sectionId === entry.sectionId && document.stashOutline!.indexOf(item) < document.stashOutline!.indexOf(entry)).length;
      result.set(entry.rowId, { container: `stash:${entry.sectionId ?? ""}:${entry.parentRowId ?? ""}`, index, beforeSections: [], sectionId: entry.sectionId });
    }
  } else {
    const sectioned = new Set((document.stashSections ?? []).flatMap((section) => section.rowIds));
    stashRows.filter((row) => !sectioned.has(row.id)).forEach((row, index) => result.set(row.id, { container: "stash::", index, beforeSections: [], sectionId: null }));
    for (const section of document.stashSections ?? []) {
      section.rowIds.forEach((rowId, index) => result.set(rowId, { container: `stash:${section.id}:`, index, beforeSections: [], sectionId: section.id }));
    }
  }
  for (const row of [...document.activeDraft.blocks, ...stashRows]) {
    if (row.type === "narration" && row.attachedFootage) {
      result.set(row.attachedFootage.clip.id, { container: `attachment:${row.id}`, index: 0, beforeSections: [], sectionId: null });
    }
  }
  return result;
}

function selectedOutlineRows(document: ScriptDocumentV2, roots: string[]): string[] {
  if (!document.stashOutline) return roots;
  const byId = new Map(document.stashOutline.map((entry) => [entry.rowId, entry]));
  const selectedRoots = new Set(roots);
  const descendant = (rowId: string, root: string): boolean => {
    let parent = byId.get(rowId)?.parentRowId ?? null;
    while (parent !== null) {
      if (parent === root) return true;
      parent = byId.get(parent)?.parentRowId ?? null;
    }
    return false;
  };
  return document.stashOutline.filter((entry) => selectedRoots.has(entry.rowId) || roots.some((root) => descendant(entry.rowId, root))).map((entry) => entry.rowId);
}

function originalRowPositions(baseline: Map<string, Position>, containers: Map<string, string[]>, current: Map<string, Position>): Set<string> {
  const result = new Set<string>();
  for (const [container, ids] of containers) {
    const present = ids.filter((id) => current.get(id)?.container === container);
    const first = present[0];
    if (!first || !sameJson(baseline.get(first)!.beforeSections, current.get(first)!.beforeSections)) continue;
    // Prefix maxima and suffix minima compare relative order once per container.
    const suffixMin: number[] = [];
    let minimum = Infinity;
    for (let index = present.length - 1; index >= 0; index--) {
      suffixMin[index] = minimum;
      minimum = Math.min(minimum, current.get(present[index]!)!.index);
    }
    let maximum = -1;
    present.forEach((id, index) => {
      const position = current.get(id)!.index;
      if (maximum < position && position < suffixMin[index]!) result.add(id);
      maximum = Math.max(maximum, position);
    });
  }
  return result;
}

function commandAllowed(command: unknown): command is RowEditCommandV2 {
  if (!command || typeof command !== "object" || Array.isArray(command)) return false;
  if ("kind" in command && command.kind === "stash_selected_words") return isStashSelectedWordsCommandV2(command);
  if ("kind" in command && command.kind === "insert_stash_note_words") return isInsertStashNoteWordsCommandV2(command);
  if ("kind" in command && ["stash_group_rows", "group_stash_rows", "move_stash_group", "ungroup_stash_group",
    "delete_stash_group", "place_stash_group", "save_stash_group"].includes(String(command.kind))) {
    return isStashGroupCommandV2(command);
  }
  const keys: Record<string, string[]> = {
    move_rows: ["kind", "rowIds", "destination"],
    move_section: ["kind", "sectionId", "destination"],
    stash_rows: ["kind", "rowIds", "bundleId"],
    restore_stash: ["kind", "bundleId", "destination"],
    restore_stash_rows: ["kind", "rowIds", "destination"],
    create_stash_section: ["kind", "sectionId", "title"],
    rename_stash_section: ["kind", "sectionId", "title"],
    delete_stash_section: ["kind", "sectionId"],
    move_stash_rows: ["kind", "rowIds", "sectionId"],
    set_stash_outline: ["kind", "entries"],
    place_stash_rows: ["kind", "rowIds", "destination"],
    set_stash_completion: ["kind", "rowId", "completed"],
    attach_stash_footage: ["kind", "noteRowId", "clipRowId"],
    replace_stash_footage: ["kind", "noteRowId", "clipRowId", "releasedBundleId"],
    detach_stash_footage: ["kind", "noteRowId", "bundleId"],
    cleanup_blank_stash_note: ["kind", "noteRowId", "clipBundleId"],
    trim_research_clip: ["kind", "edge"],
    place_attached_footage: ["kind", "noteRowId", "destination"],
    edit_row: ["kind", "rowId", "row"],
    edit_narration_text: ["kind", "rowId", "startOffset", "endOffset", "insertedText", "editId"],
    create_row: ["kind", "row", "destination"],
    delete_rows: ["kind", "rowIds"],
    create_stash_note: ["kind", "bundleId", "row", "sectionId", "parentRowId", "afterRowId"],
    create_stash_clip: ["kind", "bundleId", "row", "sectionId", "parentRowId", "afterRowId"],
    make_stage_direction: ["kind", "blockId", "startOffset", "endOffset"],
    make_spoken: ["kind", "blockId", "startOffset", "endOffset"],
    delete_direction_delimiter: ["kind", "blockId", "offset"],
    create_section: ["kind", "sectionId", "title", "destination"],
    rename_section: ["kind", "sectionId", "title"],
    delete_section_break: ["kind", "sectionId"],
    stash_visual: ["kind", "rowId", "slotId", "bundleId", "stashRowId", "sectionId", "parentRowId", "afterRowId"],
    rename_visual_placement: ["kind", "rowId", "payloadId", "name"],
    reorder_visual_only: ["kind", "rowId", "payloadIds"],
    set_visual_only_hold: ["kind", "rowId", "payloadId", "holdSeconds"],
    add_visual_to_wordless_row: ["kind", "rowId", "payloadId", "slotId", "visualType"],
    set_wall_of_text_copy: ["kind", "rowId", "payloadId", "text"],
    move_wordless_visual: ["kind", "sourceRowId", "payloadId", "destinationRowId"],
    set_visual_only_audio_match: ["kind", "rowId", "payloadId", "cueId"],
    delete_row_audio_span: ["kind", "cueId"],
    insert_stash_visual: ["kind", "stashRowId", "destinationRowId", "destinationSlotId"],
    split_row: ["kind", "rowId", "newRowId", "at"],
    join_rows: ["kind", "rowId", "direction", "words"],
  };
  const kind = (command as { kind: string }).kind;
  const value = command as Record<string, unknown>;
  const selector = Object.hasOwn(value, "payloadId") ? "payloadId" : "clipRowId";
  const allowed = kind === "trim_research_clip" ? [...keys.trim_research_clip!, selector] : Object.hasOwn(keys, kind) ? keys[kind] : undefined;
  const optional = kind === "create_stash_note" ? ["mode", "atStart"] : kind === "create_stash_clip" ? ["atStart"] :
    kind === "cleanup_blank_stash_note" ? ["clearText"] : kind === "detach_stash_footage" ? ["destination"] :
    kind === "place_stash_rows" ? ["includeDescendants"] : kind === "stash_rows" ? ["destination"] :
    kind === "delete_rows" ? ["stashBranch"] :
    kind === "join_rows" ? ["destinationRowId"] :
    kind === "trim_research_clip" ? (value.edge === "range" ? ["startFrame", "endFrame"] :
      value.edge === "in" || value.edge === "out" ? ["frame"] : []) :
      kind === "move_wordless_visual" ? ["destinationSlotId", "replacementPayloadId", "expectedDestinationSequenceVersion"] : [];
  if (!allowed || !allowed.every((key) => Object.hasOwn(value, key)) || !Object.keys(value).every((key) => allowed.includes(key) || optional.includes(key))) return false;
  if ("row" in value && (!value.row || typeof value.row !== "object" || Array.isArray(value.row))) return false;
  if (kind === "set_stash_completion") return typeof value.rowId === "string" && value.rowId.length > 0 && typeof value.completed === "boolean";
  if (kind === "edit_row") return typeof value.rowId === "string";
  if (kind === "edit_narration_text") return typeof value.rowId === "string" && Number.isSafeInteger(value.startOffset) &&
    (value.startOffset as number) >= 0 && Number.isSafeInteger(value.endOffset) && (value.endOffset as number) >= (value.startOffset as number) &&
    typeof value.insertedText === "string" && typeof value.editId === "string";
  if (kind === "create_section" || kind === "rename_section") return typeof value.sectionId === "string" && typeof value.title === "string";
  if (kind === "delete_section_break") return typeof value.sectionId === "string";
  if (kind === "rename_visual_placement") return typeof value.rowId === "string" && typeof value.payloadId === "string" && typeof value.name === "string";
  if (kind === "reorder_visual_only") return typeof value.rowId === "string" && Array.isArray(value.payloadIds) && value.payloadIds.every((id) => typeof id === "string");
  if (kind === "set_visual_only_hold") return typeof value.rowId === "string" && typeof value.payloadId === "string" && Number.isFinite(value.holdSeconds);
  if (kind === "add_visual_to_wordless_row") return typeof value.rowId === "string" && typeof value.payloadId === "string" && typeof value.slotId === "string";
  if (kind === "set_wall_of_text_copy") return typeof value.rowId === "string" && typeof value.payloadId === "string" && typeof value.text === "string";
  if (kind === "move_wordless_visual") return typeof value.sourceRowId === "string" && typeof value.payloadId === "string" && typeof value.destinationRowId === "string";
  if (kind === "set_visual_only_audio_match") return typeof value.rowId === "string" && typeof value.payloadId === "string" && (value.cueId === null || typeof value.cueId === "string");
  if (kind === "delete_row_audio_span") return typeof value.cueId === "string";
  if (kind === "place_stash_rows" && Object.hasOwn(value, "includeDescendants") && typeof value.includeDescendants !== "boolean") return false;
  if (kind === "attach_stash_footage" || kind === "replace_stash_footage" || kind === "detach_stash_footage" || kind === "cleanup_blank_stash_note" || kind === "place_attached_footage") {
    if (typeof value.noteRowId !== "string" || !value.noteRowId) return false;
    if ((kind === "attach_stash_footage" || kind === "replace_stash_footage") && (typeof value.clipRowId !== "string" || !value.clipRowId)) return false;
    if (kind === "replace_stash_footage" && (typeof value.releasedBundleId !== "string" || !value.releasedBundleId)) return false;
    if (kind === "detach_stash_footage" && (typeof value.bundleId !== "string" || !value.bundleId)) return false;
    if (kind === "cleanup_blank_stash_note" && (typeof value.clipBundleId !== "string" || !value.clipBundleId)) return false;
    if (kind !== "place_attached_footage") return true;
  }
  if (kind === "trim_research_clip") return typeof value[selector] === "string" && !!value[selector] &&
    (["in", "out"].includes(value.edge as string) && Object.hasOwn(value, "frame") && Number.isSafeInteger(value.frame) && (value.frame as number) >= 0 || value.edge === "clear_out" || value.edge === "reset" ||
      value.edge === "range" && Object.hasOwn(value, "startFrame") && Object.hasOwn(value, "endFrame") &&
      Number.isSafeInteger(value.startFrame) && (value.startFrame as number) >= 0 &&
      Number.isSafeInteger(value.endFrame) && (value.endFrame as number) >= 0);
  if (kind === "make_stage_direction" || kind === "make_spoken" || kind === "delete_direction_delimiter") {
    return typeof value.blockId === "string" && (kind === "delete_direction_delimiter" ? Number.isSafeInteger(value.offset) : Number.isSafeInteger(value.startOffset) && Number.isSafeInteger(value.endOffset));
  }
  if (kind === "split_row" || kind === "join_rows") return true; // applyRowEditV2 performs the shared exact command validation.
  if (kind === "stash_visual") return typeof value.rowId === "string" && typeof value.slotId === "string" &&
    typeof value.bundleId === "string" && typeof value.stashRowId === "string" &&
    [value.sectionId, value.parentRowId, value.afterRowId].every((id) => id === null || typeof id === "string");
  if (kind === "insert_stash_visual") return typeof value.stashRowId === "string" &&
    typeof value.destinationRowId === "string" && typeof value.destinationSlotId === "string";
  if (kind === "move_rows" || kind === "stash_rows" || kind === "restore_stash_rows" || kind === "move_stash_rows" || kind === "place_stash_rows" || kind === "delete_rows") {
    if (!Array.isArray(value.rowIds) || !value.rowIds.every((id: unknown) => typeof id === "string")) return false;
  }
  if (kind === "delete_rows") return true;
  if (kind === "create_stash_note" || kind === "create_stash_clip") {
    return typeof value.bundleId === "string" && [value.sectionId, value.parentRowId, value.afterRowId].every((id) => id === null || typeof id === "string") &&
      (!Object.hasOwn(value, "mode") || value.mode === "default_direction" || value.mode === "authored") &&
      (!Object.hasOwn(value, "atStart") || value.atStart === true && value.afterRowId === null);
  }
  if ((kind === "stash_rows" || kind === "restore_stash") && typeof value.bundleId !== "string") return false;
  if (kind === "move_section" && typeof value.sectionId !== "string") return false;
  if (kind === "stash_rows") {
    if (!Object.hasOwn(value, "destination")) return true;
    const destination = value.destination;
    if (!destination || typeof destination !== "object" || Array.isArray(destination)) return false;
    const fields = destination as Record<string, unknown>;
    const keys = ["sectionId", "parentRowId", "afterRowId", "beforeRowId"];
    return Object.keys(fields).length === keys.length && keys.every((key) => Object.hasOwn(fields, key) &&
      (fields[key] === null || typeof fields[key] === "string" && (key !== "parentRowId" || fields[key] !== "")));
  }
  if (kind === "rename_stash_section" || kind === "delete_stash_section") {
    // Sorting's serialized-action gate must be as strict as the row-edit preflight.
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    return typeof value.sectionId === "string" && uuid.test(value.sectionId) &&
      (kind === "delete_stash_section" || typeof value.title === "string" && value.title.trim().length > 0);
  }
  if (kind === "create_stash_section") return typeof value.sectionId === "string" && typeof value.title === "string";
  if (kind === "move_stash_rows") return value.sectionId === null || typeof value.sectionId === "string";
  if (kind === "set_stash_outline") {
    return Array.isArray(value.entries) && value.entries.every((entry: unknown) => {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
      const item = entry as Record<string, unknown>;
      return Object.keys(item).length === 4 && Object.hasOwn(item, "rowId") && Object.hasOwn(item, "kind") &&
        Object.hasOwn(item, "parentRowId") && Object.hasOwn(item, "sectionId") &&
        typeof item.rowId === "string" && ["note", "clip", "row"].includes(item.kind as string) &&
        (item.parentRowId === null || typeof item.parentRowId === "string") && (item.sectionId === null || typeof item.sectionId === "string");
    });
  }
  const gap = value.destination;
  if (!gap || typeof gap !== "object" || Array.isArray(gap)) return false;
  const gapKeys = kind === "move_section" ? ["afterSectionId", "beforeSectionId"] : ["sectionId", "afterRowId", "beforeRowId"];
  return Object.keys(gap).length === gapKeys.length && Object.entries(gap).every(([key, id]) => gapKeys.includes(key) && (id === null || typeof id === "string"));
}

/** Local trial only. The caller owns the canonical document and installs an accepted result once. */
function isStashVisualTransfer(command: RowEditCommandV2): boolean {
  const kind = (command as { kind: string }).kind;
  return kind === "stash_visual" || kind === "insert_stash_visual";
}

export function createSortingTrialV2(initial: ScriptDocumentV2, projectHoldMs = LEGACY_VISUAL_HOLD_MS) {
  const baselineJson = serializeAuthoringDocumentV2(initial);
  const baseline = JSON.parse(baselineJson) as ScriptDocumentV2;
  const originalPositions = positions(baseline);
  const containers = new Map<string, string[]>();
  for (const [id, position] of originalPositions) {
    const ids = containers.get(position.container) ?? [];
    ids.push(id);
    containers.set(position.container, ids);
  }
  const session = createRowEditSessionV2(baseline, projectHoldMs);
  let projection = createSortingProjectionV2(baseline);
  const projectionHistory: typeof projection[] = [];
  const actions: Action[] = [];
  const placementHistory: StashWordPlacementV2[][] = [];
  const markHistory: Set<string>[] = [];
  const activeTransfers: Array<RowEditCommandV2 | ReviewedQuoteAction | null> = [];
  let movedRows = new Set<string>();
  let phase: Phase = "sorting";
  let finalDocument: ScriptDocumentV2 | undefined;
  const failure = (code: string, message: string, document = finalDocument ? structuredClone(finalDocument) : session.document): RowEditResultV2 => ({
    ok: false, document, diagnostics: [{ code, message, jsonPath: "/activeDraft" }],
  });
  const pending = () => phase === "sorting" || phase === "preview";
  const trial = {
    get phase() { return phase; },
    get document() { return finalDocument ? structuredClone(finalDocument) : session.document; },
    get undoDepth() { return pending() ? session.undoDepth : 0; },
    get revision() { return finalDocument ? finalDocument.rowEditRevision ?? 0 : session.revision; },
    get movedRowIds() {
      if (!pending()) return [];
      return [...movedRows];
    },
    preview(): ScriptDocumentV2 {
      if (!pending()) throw new Error("The Sorting trial is closed.");
      phase = "preview";
      return session.document;
    },
    returnToSorting(): boolean {
      if (!pending()) return false;
      phase = "sorting";
      return true;
    },
    apply(command: RowEditCommandV2, expectedRevision = session.revision): RowEditResultV2 {
      if (phase !== "sorting") return failure("SORTING_READ_ONLY", "Return to Sorting before changing trial order.");
      if (!commandAllowed(command)) return failure("SORTING_COMMAND_INVALID", "Provide a supported, complete row authoring or organization command.");
      const createdRowId = command.kind === "stash_selected_words" ? command.stashRowId :
        command.kind === "create_row" || command.kind === "create_stash_note" || command.kind === "create_stash_clip"
          ? command.row.id : null;
      if (createdRowId && (originalPositions.has(createdRowId) ||
        projection.births.some((birth) => birth.rowId === createdRowId))) {
        return failure("SORTING_ROW_ID_REUSED", "Create material with a fresh row identity; use Undo to restore a deleted row.");
      }
      if (actions.filter((action) => action.kind !== "undo").length >= MAX_EDITS) return failure("SORTING_TRIAL_LIMIT", "Finish this bounded trial before adding more operations.");
      const beforeDocument = session.document;
      const before = positions(beforeDocument);
      const group = "groupId" in command ? beforeDocument.stashGroups?.find((candidate) => candidate.id === command.groupId) : undefined;
      const selected = command.kind === "move_rows" || command.kind === "stash_rows" || command.kind === "restore_stash_rows" || command.kind === "move_stash_rows" || command.kind === "stash_group_rows" || command.kind === "group_stash_rows" ? command.rowIds
        : command.kind === "save_stash_group" ? [...new Set([...(group?.rowIds ?? []), ...command.members.map((member) => member.id)])]
        : group ? group.rowIds
        : command.kind === "place_stash_rows" ? command.includeDescendants === false ? command.rowIds : selectedOutlineRows(beforeDocument, command.rowIds)
          : command.kind === "place_attached_footage" ? beforeDocument.stash?.flatMap((bundle) => bundle.rows).flatMap((row) => row.id === command.noteRowId && row.type === "narration" && row.attachedFootage ? [row.attachedFootage.clip.id] : []) ?? []
          : command.kind === "delete_stash_section" ? [...before].filter(([, location]) => location.container.startsWith(`stash:${command.sectionId}:`)).map(([id]) => id)
          : command.kind === "set_stash_outline" ? beforeDocument.stashOutline ? beforeDocument.stashOutline.flatMap((entry) => {
            const next = command.entries.find((item) => item.rowId === entry.rowId);
            return next && (next.kind !== entry.kind || next.parentRowId !== entry.parentRowId || next.sectionId !== entry.sectionId || beforeDocument.stashOutline!.findIndex((item) => item.rowId === entry.rowId) !== command.entries.findIndex((item) => item.rowId === entry.rowId)) ? [entry.rowId] : [];
          }) : command.entries.map((entry) => entry.rowId)
          : command.kind === "restore_stash" ? beforeDocument.stash?.find((bundle) => bundle.id === command.bundleId)?.rows.map((row) => row.id) ?? []
            : command.kind === "move_section" ? [...before].filter(([, location]) => location.sectionId === command.sectionId).map(([id]) => id)
              : [];
      let result: RowEditResultV2;
      try {
        result = session.apply(command, expectedRevision);
      } catch {
        return failure("SORTING_COMMAND_INVALID", "Provide an authoring command containing valid saved JSON values.");
      }
      if (result.ok) {
        projectionHistory.push(projection);
        projection = updateSortingProjectionV2(projection, beforeDocument, result.document, command);
        actions.push(structuredClone(command));
        markHistory.push(movedRows);
        placementHistory.push(result.stashWordPlacements ?? []);
        activeTransfers.push(isStashVisualTransfer(command) ? structuredClone(command) : null);
        const current = positions(result.document);
        const unchanged = originalRowPositions(originalPositions, containers, current);
        // Only deliberately selected rows get marks; rows displaced by them do not.
        movedRows = new Set([...movedRows, ...selected].filter((id) => !unchanged.has(id)));
      }
      return result;
    },
    applyVisual(command: VisualSequenceEditCommandV2, expectedSequenceVersion: number, expectedRevision = session.revision): RowEditResultV2 {
      if (phase !== "sorting") return failure("SORTING_READ_ONLY", "Return to Sorting before changing trial content.");
      const row = "blockId" in command
        ? session.document.activeDraft.blocks.find((block) => block.id === command.blockId)
        : undefined;
      if (!row || row.type !== "narration" || !row.primaryVisualSequence ||
          row.primaryVisualSequence.version !== expectedSequenceVersion) {
        return failure("SEQUENCE_VERSION_STALE", "The visual sequence changed before this Sorting edit.");
      }
      const beforeDocument = session.document;
      let result: RowEditResultV2;
      try {
        const edited = session.applyVisualEdit(command, expectedRevision);
        result = { ...edited, document: edited.document };
      } catch {
        return failure("SORTING_COMMAND_INVALID", "Provide a supported, complete visual edit command.");
      }
      if (result.ok) {
        projectionHistory.push(projection);
        projection = updateSortingProjectionV2(projection, beforeDocument, result.document, command);
        actions.push({ kind: "visual", command: structuredClone(command), expectedSequenceVersion });
        markHistory.push(movedRows);
        placementHistory.push([]);
        activeTransfers.push(null);
      }
      return result;
    },
    /** Trusted host operation, never accepted as an ordinary browser row command. */
    applyReviewedQuote(action: ReviewedQuoteAction): RowEditResultV2 {
      if (phase !== "sorting") return failure("SORTING_READ_ONLY", "Return to Sorting before restoring a quote.");
      if (actions.filter(a => a.kind !== "undo").length >= MAX_EDITS) return failure("SORTING_TRIAL_LIMIT", "Finish this bounded trial.");
      const before = session.document;
      const result = session.applyReviewedQuote(action.itemId, action.request, action.resolved, replayIds(action.ids));
      if (result.ok) {
        projectionHistory.push(projection);
        // Selective projection replays without transfers; all uses the full session.
        actions.push(structuredClone(action));
        markHistory.push(movedRows);
        placementHistory.push([]);
        activeTransfers.push(structuredClone(action));
      }
      return result.ok ? result : { ...result, document: before };
    },
    undo(): RowEditResultV2 {
      if (phase !== "sorting") return failure("SORTING_READ_ONLY", "Return to Sorting before undoing a trial operation.");
      const result = session.undo();
      if (result.ok) { actions.push({ kind: "undo" }); movedRows = markHistory.pop()!; projection = projectionHistory.pop()!; activeTransfers.pop(); placementHistory.pop(); }
      return result;
    },
    accept(canonical: ScriptDocumentV2, outcome: SortingAcceptanceV2 = "all", comments?: SortingCommentContextV2): SortingResultV2 {
      if (!pending()) return { ...failure("SORTING_TRIAL_CLOSED", "This trial has already been accepted or discarded.", canonical), changed: false };
      if (!sameJson(canonical, baseline)) return { ...failure("SORTING_BASELINE_CHANGED", "The saved script or Stash changed. Start a new trial from that document.", canonical), changed: false };
      if (!["all", "edits_only", "sorting_only"].includes(outcome)) return { ...failure("SORTING_OUTCOME_INVALID", "Choose all changes, edits only, or sorting only.", canonical), changed: false };
      if (outcome !== "all" && actions.some((action) => action.kind === "stash_visual" ||
          action.kind === "insert_stash_visual" || action.kind === "reviewed_quote")) {
        const withoutTransfers = createSortingTrialV2(baseline, projectHoldMs);
        const active: boolean[] = [];
        for (const action of actions) {
          let replay: RowEditResultV2 | null = null;
          if (action.kind === "undo") {
            const wasTransfer = active.pop();
            if (wasTransfer === undefined) return { ...failure("SORTING_UNDO_INVALID", "The Sorting history is incomplete.", canonical), changed: false };
            if (!wasTransfer) replay = withoutTransfers.undo();
          } else if (action.kind === "visual") {
            active.push(false);
            replay = withoutTransfers.applyVisual(action.command, action.expectedSequenceVersion);
          } else {
            const transfer = action.kind === "reviewed_quote" || isStashVisualTransfer(action);
            active.push(transfer);
            if (action.kind !== "reviewed_quote" && !transfer) replay = withoutTransfers.apply(action);
          }
          if (replay && !replay.ok) return { ...failure("SORTING_PROJECTION_DEPENDENCY_INVALID",
            "A selective result depends on the Stash visual transfer. Accept all changes or undo the dependent operation.", canonical), changed: false };
        }
        const projected = withoutTransfers.accept(baseline, outcome, comments);
        if (!projected.ok) return { ...projected, document: canonical, changed: false };
        let intended = projected.document;
        if (outcome === "sorting_only") {
          for (const transfer of activeTransfers) {
            if (!transfer) continue;
            const moved = transfer.kind === "reviewed_quote"
              ? createRowEditSessionV2(intended, projectHoldMs).applyReviewedQuote(transfer.itemId,
                { ...transfer.request, expectedDocumentRevision: intended.rowEditRevision ?? 0 }, transfer.resolved, replayIds(transfer.ids))
              : applyRowEditV2(intended, intended.rowEditRevision ?? 0, transfer, projectHoldMs);
            if (!moved.ok) return { ...failure("SORTING_PROJECTION_DEPENDENCY_INVALID",
              "A Stash visual transfer cannot be applied to the selected organization. Accept all changes or undo the transfer.", canonical), changed: false };
            intended = moved.document;
          }
        }
        const content = (document: ScriptDocumentV2) => {
          const copy = { ...document };
          delete copy.rowEditRevision;
          if (copy.stash?.length === 0) delete copy.stash;
          return copy;
        };
        const changed = !sameJson(content(intended), content(baseline));
        if (changed && (baseline.rowEditRevision ?? 0) === Number.MAX_SAFE_INTEGER) {
          return { ...failure("ROW_REVISION_STALE", "The document revision cannot advance.", canonical), changed: false };
        }
        const document = changed ? { ...intended, rowEditRevision: (baseline.rowEditRevision ?? 0) + 1 } : canonical;
        phase = "accepted";
        finalDocument = structuredClone(document);
        return { ok: true, document, diagnostics: [], changed,
          ...(projected.comments ? { comments: projected.comments } : {}),
          ...(projected.stashWordPlacements ? { stashWordPlacements: projected.stashWordPlacements } : {}) };
      }
      const projected = outcome === "all" ? { ok: true, document: session.document, diagnostics: [] } : projectSortingDocumentV2(projection, session.document, outcome);
      if (!projected.ok) return { ...projected, document: canonical, changed: false };
      const intended = projected.document;
      const content = (document: ScriptDocumentV2) => {
        const copy = { ...document };
        delete copy.rowEditRevision;
        if (copy.stash?.length === 0) delete copy.stash;
        return copy;
      };
      const changed = !sameJson(content(intended), content(baseline));
      if (changed && (baseline.rowEditRevision ?? 0) === Number.MAX_SAFE_INTEGER) return { ...failure("ROW_REVISION_STALE", "The document revision cannot advance.", canonical), changed: false };
      const document = changed ? { ...intended, rowEditRevision: (baseline.rowEditRevision ?? 0) + 1 } : canonical;
      const discussion = comments ? resolveSortingCommentsV2(canonical, document, comments) : undefined;
      if (discussion && !discussion.ok) return { ...failure("SORTING_COMMENTS_INVALID", discussion.error, canonical), changed: false };
      phase = "accepted";
      finalDocument = structuredClone(document);
      const activeTokens = new Set(document.activeDraft.blocks.flatMap((row) =>
        row.type === "narration" ? row.tokens.map(({ id }) => id) : []));
      const originalRows = new Set(baseline.activeDraft.blocks.map(({ id }) => id));
      const acceptedRows = new Set(document.activeDraft.blocks.map(({ id }) => id));
      const stashWordPlacements = placementHistory.flat().filter(({ tokenIds, reversibleCopyId }) => reversibleCopyId
        ? originalRows.has(reversibleCopyId) && !acceptedRows.has(reversibleCopyId) && tokenIds.every(id => !activeTokens.has(id))
        : tokenIds.every(id => activeTokens.has(id)));
      return { ok: true, document, diagnostics: [], changed, ...(discussion?.ok ? { comments: discussion.state } : {}),
        ...(stashWordPlacements.length ? { stashWordPlacements } : {}) };
    },
    discard(canonical: ScriptDocumentV2, comments?: SortingCommentContextV2): RowEditResultV2 & { comments?: CommentStateV2 } {
      if (!pending()) return failure("SORTING_TRIAL_CLOSED", "This trial has already been accepted or discarded.", canonical);
      const discussion = comments ? resolveSortingCommentsV2(canonical, canonical, comments) : undefined;
      if (discussion && !discussion.ok) return failure("SORTING_COMMENTS_INVALID", discussion.error, canonical);
      phase = "discarded";
      finalDocument = structuredClone(canonical);
      return { ok: true, document: canonical, diagnostics: [], ...(discussion?.ok ? { comments: discussion.state } : {}) };
    },
    serialize(): string {
      if (!pending()) throw new Error("Only a pending Sorting trial can be saved.");
      const json = JSON.stringify({ format: "sorting-trial/v1", baseline, actions, phase });
      if (json.length > MAX_SAVED_CHARACTERS) throw new Error("The saved Sorting trial exceeds the bounded local size limit.");
      return json;
    },
  };
  return trial;
}

/** Replay complete public operations so local Undo and projection provenance survive reload. */
export function resumeSortingTrialV2(json: string, projectHoldMs = LEGACY_VISUAL_HOLD_MS): ReturnType<typeof createSortingTrialV2> {
  if (json.length > MAX_SAVED_CHARACTERS) throw new Error("The saved Sorting trial exceeds the bounded local size limit.");
  const saved = JSON.parse(json) as { format: string; baseline: ScriptDocumentV2; actions: Action[]; phase: Phase };
  if (!saved || saved.format !== "sorting-trial/v1" || !Array.isArray(saved.actions) || saved.actions.length > MAX_EDITS * 2 || !["sorting", "preview"].includes(saved.phase)) throw new Error("Invalid saved Sorting trial.");
  const loaded = deserializeAuthoringDocumentV2(JSON.stringify(saved.baseline));
  if (!loaded.ok) throw new Error("Invalid Sorting baseline.");
  const trial = createSortingTrialV2(loaded.document, projectHoldMs);
  for (const action of saved.actions) {
    let result: RowEditResultV2;
    if (action?.kind === "undo") {
      if (Object.keys(action).length !== 1) throw new Error("Invalid saved Sorting operation.");
      result = trial.undo();
    } else if (action?.kind === "visual") {
      if (Object.keys(action).length !== 3) throw new Error("Invalid saved Sorting operation.");
      result = trial.applyVisual(action.command, action.expectedSequenceVersion);
    } else if (action?.kind === "reviewed_quote") {
      // Serialized local trial is not an authorization boundary. The protected
      // host re-resolves each public operation, never these trusted fields.
      result = trial.applyReviewedQuote(action);
    } else {
      result = trial.apply(action);
    }
    if (!result.ok) throw new Error(`Invalid saved Sorting operation: ${result.diagnostics.map((item) => item.code).join(", ")}`);
  }
  if (saved.phase === "preview") trial.preview();
  return trial;
}
