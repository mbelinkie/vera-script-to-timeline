import {
  applyRowEditV2,
  serializeAuthoringDocumentV2,
  type RowEditCommandV2,
  type RowEditResultV2,
} from "@vera/contracts/authoring-v2";
import type { ResearchClipSnapshotV2, ResearchFrameBindingV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "@vera/contracts/v2";
import { duplicateExtrasRows, type ExtrasDuplicateCommand } from "./extras-duplicate.js";

/** Extras currently uses the existing Stash backing store, NOT the reserved v2 extras field. */
export type ExtrasStorageCommand = Extract<RowEditCommandV2, {
  kind: "stash_rows" | "restore_stash" | "restore_stash_rows" | "place_stash_rows" | "place_stash_group";
}>;

export interface StashClipTrimCommand {
  kind: "trim_stash_clip";
  bundleId: string;
  rowId: string;
  rowVersion: number;
  researchProjectId: string;
  clipId: string;
  clipVersion: number;
  expectedDigest: string;
  startFrame: number;
  endFrame: number;
  binding?: ResearchFrameBindingV2;
}

type ExtrasOperation = ExtrasStorageCommand | ExtrasDuplicateCommand | StashClipTrimCommand;

export function stashClipTrimRow(document: ScriptDocumentV2, command: StashClipTrimCommand): VisualOnlyBlockV2 | undefined {
  const row = document.stash?.find(bundle => bundle.id === command.bundleId)?.rows.find(row => row.id === command.rowId);
  if (row?.type === "visual_only") return row;
}

export function canBindStashClipTrim(row: VisualOnlyBlockV2): boolean {
  return !row.frameBinding && !row.visualOnlyTiming.selectedSourceRange &&
    row.payload.pictureKind === "unresolved_visual" && row.payload.source.kind === "unresolved_visual";
}

export function supportedStashClipTrim(row: VisualOnlyBlockV2): row is VisualOnlyBlockV2 & { researchClip: ResearchClipSnapshotV2 } {
  const pin = row.researchClip;
  return !!pin && "loggedSelection" in pin && /^[A-Za-z0-9_-]{11}$/u.test(pin.video.youtubeVideoId) &&
    pin.loggedSelection.exportEndMs <= 86_400_000 && !row.payload.youtubePresentation &&
    (canBindStashClipTrim(row) || row.payload.pictureKind === "clip" &&
      !!row.frameBinding && !!row.visualOnlyTiming.selectedSourceRange);
}

export function stashClipTrimLocked(document: ScriptDocumentV2, rowId: string): boolean {
  return !!document.stashGroups?.some(group => group.rowIds.includes(rowId));
}

const UUID = /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/iu;

function trimBinding(value: unknown, clipId: unknown, clipVersion: unknown): boolean {
  return exactObject(value, ["clipId", "clipVersion", "mediaReferenceId", "loggedStartFrame", "loggedEndFrame"]) &&
    value.clipId === clipId && value.clipVersion === clipVersion &&
    typeof value.mediaReferenceId === "string" && UUID.test(value.mediaReferenceId) &&
    Number.isSafeInteger(value.loggedStartFrame) && Number(value.loggedStartFrame) >= 0 &&
    Number.isSafeInteger(value.loggedEndFrame) && Number(value.loggedEndFrame) > Number(value.loggedStartFrame);
}

function exactObject(value: unknown, keys: readonly string[], optional: readonly string[] = []): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    if (Object.getPrototypeOf(value) !== Object.prototype) return false;
    const ownKeys = Reflect.ownKeys(value);
    if (ownKeys.length < keys.length || ownKeys.length > keys.length + optional.length) return false;
    if (!keys.every((key) => Object.hasOwn(value, key))) return false;
    return ownKeys.every((key) => typeof key === "string" &&
      (keys.includes(key) || optional.includes(key)) &&
      Object.getOwnPropertyDescriptor(value, key)?.enumerable === true &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, key)!, "value"));
  } catch {
    return false;
  }
}

function uuidOrNull(value: unknown): value is string | null {
  return value === null || typeof value === "string" && UUID.test(value);
}

function rowIds(value: unknown): value is string[] {
  if (!Array.isArray(value)) return false;
  try {
    if (Object.getPrototypeOf(value) !== Array.prototype || value.length === 0 || value.length > 4096 ||
        Reflect.ownKeys(value).length !== value.length + 1) return false;
    const ids: string[] = [];
    for (let index = 0; index < value.length; index++) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (!descriptor?.enumerable || !Object.hasOwn(descriptor, "value") ||
          typeof descriptor.value !== "string" || !UUID.test(descriptor.value)) return false;
      ids.push(descriptor.value);
    }
    return new Set(ids).size === ids.length;
  } catch {
    return false;
  }
}

function gap(value: unknown, stashDestination = false): boolean {
  if (!exactObject(value, ["sectionId", "afterRowId", "beforeRowId"], stashDestination ? ["parentRowId"] : [])) return false;
  if (!uuidOrNull(value.sectionId) || !uuidOrNull(value.afterRowId) || !uuidOrNull(value.beforeRowId)) return false;
  if (value.afterRowId !== null && value.afterRowId === value.beforeRowId) return false;
  return !stashDestination || (Object.hasOwn(value, "parentRowId") && uuidOrNull(value.parentRowId));
}

/** Strict JSON-shape allowlist for supported whole-row and atomic group operations. */
export function parseExtrasStorageCommand(value: unknown): ExtrasStorageCommand | null {
  if (!exactObject(value, ["kind"], ["rowIds", "bundleId", "destination", "includeDescendants", "groupId"])) return null;
  switch (value.kind) {
    case "stash_rows":
      return exactObject(value, ["kind", "rowIds", "bundleId"], ["destination"]) &&
        rowIds(value.rowIds) && typeof value.bundleId === "string" && UUID.test(value.bundleId) &&
        (!Object.hasOwn(value, "destination") || gap(value.destination, true))
        ? value as ExtrasStorageCommand : null;
    case "restore_stash":
      return exactObject(value, ["kind", "bundleId", "destination"]) &&
        typeof value.bundleId === "string" && UUID.test(value.bundleId) && gap(value.destination)
        ? value as ExtrasStorageCommand : null;
    case "restore_stash_rows":
      return exactObject(value, ["kind", "rowIds", "destination"]) &&
        rowIds(value.rowIds) && gap(value.destination)
        ? value as ExtrasStorageCommand : null;
    case "place_stash_rows":
      return exactObject(value, ["kind", "rowIds", "destination"], ["includeDescendants"]) &&
        rowIds(value.rowIds) && gap(value.destination) &&
        (!Object.hasOwn(value, "includeDescendants") || typeof value.includeDescendants === "boolean")
        ? value as ExtrasStorageCommand : null;
    case "place_stash_group":
      return exactObject(value, ["kind", "groupId", "destination"]) &&
        typeof value.groupId === "string" && UUID.test(value.groupId) && gap(value.destination)
        ? value as ExtrasStorageCommand : null;
    default:
      return null;
  }
}

/** Duplicate is a separate exact operation: never cast it as a row-engine command. */
export function parseExtrasOperationCommand(value: unknown): ExtrasOperation | null {
  if (exactObject(value, ["kind", "bundleId", "rowId", "rowVersion", "researchProjectId", "clipId", "clipVersion",
    "expectedDigest", "startFrame", "endFrame"], ["binding"]) && value.kind === "trim_stash_clip" &&
    [value.bundleId, value.rowId, value.researchProjectId, value.clipId].every(id => typeof id === "string" && UUID.test(id)) &&
    [value.rowVersion, value.clipVersion, value.startFrame, value.endFrame].every(n => typeof n === "number" && Number.isSafeInteger(n) && n >= 0) &&
    Number(value.rowVersion) > 0 && Number(value.clipVersion) > 0 && Number(value.endFrame) > Number(value.startFrame) &&
    typeof value.expectedDigest === "string" && /^sha256:[0-9a-f]{64}$/u.test(value.expectedDigest) &&
    (!Object.hasOwn(value, "binding") || trimBinding(value.binding, value.clipId, value.clipVersion))) {
    return value as unknown as StashClipTrimCommand;
  }
  if (exactObject(value, ["kind", "rowIds", "destination"]) &&
      value.kind === "duplicate_stash_rows" && rowIds(value.rowIds) && gap(value.destination)) {
    return value as ExtrasDuplicateCommand;
  }
  if (exactObject(value, ["kind", "rowIds"]) && value.kind === "duplicate_within_stash" && rowIds(value.rowIds)) return value as ExtrasDuplicateCommand;
  return parseExtrasStorageCommand(value);
}

/** History carries only the identity and exact operation of a saved revision. */
export function parseExtrasHistoryCommand(value: unknown): {
  direction: "undo" | "redo"; originalMutationId: string;
  originalOperation: ExtrasOperation;
} | null {
  if (!exactObject(value, ["kind", "direction", "originalMutationId", "originalOperation"]) ||
      value.kind !== "extras_history" || (value.direction !== "undo" && value.direction !== "redo") ||
      typeof value.originalMutationId !== "string" || !UUID.test(value.originalMutationId)) return null;
  const originalOperation = parseExtrasOperationCommand(value.originalOperation);
  return originalOperation ? { direction: value.direction, originalMutationId: value.originalMutationId, originalOperation } : null;
}

/** Pure adapter: the service layer will supply authorization and locked server-head CAS. */
export function applyExtrasStorageOperation(
  document: ScriptDocumentV2, rawCommand: unknown, allocateId?: () => string,
): RowEditResultV2 {
  const refused = (code: string, message: string): RowEditResultV2 => ({
    ok: false, document, diagnostics: [{ code, message, jsonPath: "/stash" }],
  });
  let command: ExtrasOperation | null;
  try {
    command = parseExtrasOperationCommand(rawCommand);
  } catch {
    return refused("EXTRAS_COMMAND_INVALID", "Provide a plain JSON Extras operation without custom object behavior.");
  }
  if (!command) return refused("EXTRAS_COMMAND_INVALID", "Provide a supported whole-row Extras operation with exact identifiers and locations.");
  if (command.kind === "duplicate_stash_rows" || command.kind === "duplicate_within_stash") return duplicateExtrasRows(document, command, allocateId);
  if (command.kind === "trim_stash_clip") {
    const row = stashClipTrimRow(document, command);
    if (!row || row.version !== command.rowVersion || row.researchClip?.clipId !== command.clipId ||
        row.researchClip?.researchProjectId !== command.researchProjectId || row.researchClip?.clipVersion !== command.clipVersion) {
      return refused("ROW_REVISION_STALE", "This saved clip changed. Reopen its player.");
    }
    if (stashClipTrimLocked(document, row.id)) {
      return refused("STASH_GROUP_ATOMIC_REQUIRED", "This clip is locked to its saved group.");
    }
    if (!supportedStashClipTrim(row) || canBindStashClipTrim(row) !== !!command.binding) {
      return refused("STASH_CLIP_TRIM_UNSUPPORTED", "This saved clip does not support trimming.");
    }
    const binding = command.binding;
    const working = binding ? structuredClone(document) : document;
    if (binding) {
      const target = stashClipTrimRow(working, command)!;
      target.frameBinding = binding;
      target.payload.pictureKind = "clip";
      target.payload.source = { kind: "media_reference", mediaReferenceId: binding.mediaReferenceId };
      if (target.visualOnlyTiming.systemPreservedDefaultHold) {
        delete target.visualOnlyTiming.systemPreservedDefaultHold;
        delete target.visualOnlyTiming.durationOverrideMs;
      }
      target.visualOnlyTiming.selectedSourceRange = {
        startFrame: binding.loggedStartFrame, durationFrames: binding.loggedEndFrame - binding.loggedStartFrame,
      };
    }
    const edited = applyRowEditV2(working, working.rowEditRevision ?? 0, { kind: "trim_research_clip", clipRowId: row.id,
      edge: "range", startFrame: command.startFrame, endFrame: command.endFrame });
    return edited.ok ? edited : { ...edited, document };
  }
  try {
    const edited = applyRowEditV2(document, document.rowEditRevision ?? 0, command);
    if (!edited.ok) return edited;
    // Refuse anything that cannot round-trip through the same canonical persistence codec.
    return { ...edited, document: JSON.parse(serializeAuthoringDocumentV2(edited.document)) as ScriptDocumentV2 };
  } catch {
    return refused("EXTRAS_STORAGE_INVALID", "The Extras operation cannot be stored losslessly; review saved references and content.");
  }
}
