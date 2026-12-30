/**
 * What a "Use current" choice does next, in the same saved revision (#2229): put the
 * item back in the script, or accept the Sorting moves it was waiting in. One revision
 * means one Undo. Only moves of saved material are allowed; none can carry content.
 */
import { createSortingTrialV2, type RowEditCommandV2, type VisualSequenceEditCommandV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";

import { ProjectDocumentError, ProjectDocumentInputError, requireRevision, requireUuid } from "./model.js";

/** Another changed clip in the same item, reviewed in the same way as the first. */
export interface ResearchFollowUpChoice {
  occurrenceId: string;
  researchProjectId: string;
  clipId: string;
  expectedClipVersion: number;
  expectedLatestVersion: number;
}
export type ResearchFollowUpOperation =
  | { kind: "command"; command: RowEditCommandV2 }
  | { kind: "visual"; command: VisualSequenceEditCommandV2; expectedSequenceVersion: number };
export interface ResearchFollowUp {
  choices: ResearchFollowUpChoice[];
  operations: ResearchFollowUpOperation[];
}

const MAX_CHOICES = 255, MAX_OPERATIONS = 1000;
const invalid = (): ProjectDocumentInputError => new ProjectDocumentInputError("Invalid Research follow-up.");
function exact(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) throw invalid();
  const keys = Object.keys(value);
  if (!required.every((key) => keys.includes(key)) ||
      !keys.every((key) => required.includes(key) || optional.includes(key))) throw invalid();
  return value as Record<string, unknown>;
}
// Row, section and token IDs are saved text, not always UUIDs. The row engine resolves each one.
const id = (value: unknown): string => {
  if (typeof value !== "string" || value.length === 0 || value.length > 200) throw invalid();
  return value;
};
const idOrNull = (value: unknown) => value === null ? null : id(value);
function ids(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 4096) throw invalid();
  const list = value.map(id);
  if (new Set(list).size !== list.length) throw invalid();
  return list;
}
function gap(value: unknown) {
  const data = exact(value, ["sectionId", "afterRowId", "beforeRowId"]);
  return { sectionId: idOrNull(data.sectionId), afterRowId: idOrNull(data.afterRowId), beforeRowId: idOrNull(data.beforeRowId) };
}

function rowCommand(value: unknown): RowEditCommandV2 {
  const kind = value !== null && typeof value === "object" ? (value as { kind?: unknown }).kind : undefined;
  switch (kind) {
    case "move_rows":
    case "restore_stash_rows": {
      const data = exact(value, ["kind", "rowIds", "destination"]);
      return { kind, rowIds: ids(data.rowIds), destination: gap(data.destination) };
    }
    case "move_section": {
      const data = exact(value, ["kind", "sectionId", "destination"]);
      const to = exact(data.destination, ["afterSectionId", "beforeSectionId"]);
      return { kind, sectionId: id(data.sectionId),
        destination: { afterSectionId: idOrNull(to.afterSectionId), beforeSectionId: idOrNull(to.beforeSectionId) } };
    }
    case "place_stash_rows": {
      const data = exact(value, ["kind", "rowIds", "destination"], ["includeDescendants"]);
      if (data.includeDescendants !== undefined && typeof data.includeDescendants !== "boolean") throw invalid();
      return { kind, rowIds: ids(data.rowIds), destination: gap(data.destination),
        ...(data.includeDescendants === undefined ? {} : { includeDescendants: data.includeDescendants }) };
    }
    case "place_stash_group": {
      const data = exact(value, ["kind", "groupId", "destination"]);
      return { kind, groupId: id(data.groupId), destination: gap(data.destination) };
    }
    case "insert_stash_visual": {
      const data = exact(value, ["kind", "stashRowId", "destinationRowId", "destinationSlotId"]);
      return { kind, stashRowId: id(data.stashRowId), destinationRowId: id(data.destinationRowId),
        destinationSlotId: id(data.destinationSlotId) };
    }
    default: throw invalid();
  }
}

/** #2239: the On Camera words inside a visual that Restore puts back. References only, like the rest. */
function cutaways(value: unknown): { startTokenId: string; endTokenId: string }[] {
  if (!Array.isArray(value) || value.length > MAX_OPERATIONS) throw invalid();
  return value.map((item: unknown) => {
    const range = exact(item, ["startTokenId", "endTokenId"]);
    return { startTokenId: id(range.startTokenId), endTokenId: id(range.endTokenId) };
  });
}

function operation(value: unknown): ResearchFollowUpOperation {
  if (value === null || typeof value !== "object" || (value as { kind?: unknown }).kind !== "visual") {
    const data = exact(value, ["kind", "command"]);
    if (data.kind !== "command") throw invalid();
    return { kind: "command", command: rowCommand(data.command) };
  }
  const data = exact(value, ["kind", "command", "expectedSequenceVersion"]);
  const command = exact(data.command, ["kind", "blockId", "slotId", "startTokenId", "endTokenId"], ["restoreCutaways"]);
  if (command.kind !== "attach_visual_to_words") throw invalid();
  return { kind: "visual", expectedSequenceVersion: requireRevision(data.expectedSequenceVersion),
    command: { kind: "attach_visual_to_words", blockId: id(command.blockId), slotId: id(command.slotId),
      startTokenId: id(command.startTokenId), endTokenId: id(command.endTokenId),
      ...(command.restoreCutaways === undefined ? {} : { restoreCutaways: cutaways(command.restoreCutaways) }) } };
}

/** A closed, rebuilt value: nothing the browser added survives. */
export function parseResearchFollowUp(value: unknown): ResearchFollowUp {
  const data = exact(value, ["choices", "operations"]);
  if (!Array.isArray(data.choices) || data.choices.length > MAX_CHOICES ||
      !Array.isArray(data.operations) || data.operations.length === 0 || data.operations.length > MAX_OPERATIONS) throw invalid();
  const choices = data.choices.map((item: unknown) => {
    const choice = exact(item, ["occurrenceId", "researchProjectId", "clipId", "expectedClipVersion", "expectedLatestVersion"]);
    const expectedClipVersion = requireRevision(choice.expectedClipVersion);
    const expectedLatestVersion = requireRevision(choice.expectedLatestVersion);
    if (expectedClipVersion < 1 || expectedLatestVersion <= expectedClipVersion) throw invalid();
    return { occurrenceId: requireUuid(choice.occurrenceId), researchProjectId: requireUuid(choice.researchProjectId),
      clipId: requireUuid(choice.clipId), expectedClipVersion, expectedLatestVersion };
  });
  return { choices, operations: data.operations.map(operation) };
}

/** The moves, by the rules Sorting itself uses. Any refusal leaves nothing saved. */
export function applyResearchFollowUp(document: ScriptDocumentV2, operations: readonly ResearchFollowUpOperation[]): ScriptDocumentV2 {
  const refuse = (code: string | undefined): never => {
    throw new ProjectDocumentError("version_conflict", 409, { operationCode: code ?? "SORTING_COMMAND_INVALID" });
  };
  const trial = createSortingTrialV2(document);
  for (const item of operations) {
    const result = item.kind === "visual" ? trial.applyVisual(item.command, item.expectedSequenceVersion) : trial.apply(item.command);
    if (!result.ok) return refuse(result.diagnostics[0]?.code);
  }
  const accepted = trial.accept(document);
  if (!accepted.ok) return refuse(accepted.diagnostics[0]?.code);
  return accepted.document;
}
