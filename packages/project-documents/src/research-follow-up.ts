/**
 * What a "Use current" choice does next, in the same saved revision (#2229): put the
 * item back in the script, or accept the Sorting moves it was waiting in. One revision
 * means one Undo. Only moves of saved material are allowed; none can carry content.
 */
import { createSortingTrialV2, type RowEditCommandV2, type VisualSequenceEditCommandV2, type AuthorizedResearchQuoteV2, type ResearchQuoteReviewChoiceV2 } from "@vera/contracts/authoring-v2";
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
/** Browser carries only the reviewed choice and saved references; resolved text never comes from JSON. */
export interface ResearchFollowUpQuoteOperation {
  kind: "restore_quote";
  itemId: string;
  seed: string;
  review: ResearchQuoteReviewChoiceV2 & { proof: string };
  placement: { kind: "selected_words"; rowId: string; expectedRowVersion: number;
    expectedSequenceVersion: number; startTokenId: string; endTokenId: string };
}
export interface ResolvedFollowUpQuote {
  resolved: AuthorizedResearchQuoteV2;
  ids: string[];
}
export type ResearchFollowUpQuoteResolver = (document: ScriptDocumentV2,
  operation: ResearchFollowUpQuoteOperation) => Promise<ResolvedFollowUpQuote>;

export type ResearchFollowUpOperation =
  | ResearchFollowUpQuoteOperation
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

function quoteOperation(value: unknown): ResearchFollowUpQuoteOperation {
  const data = exact(value, ["kind", "itemId", "placement", "review", "seed"]);
  const placement = exact(data.placement, ["kind", "rowId", "expectedRowVersion", "expectedSequenceVersion",
    "startTokenId", "endTokenId"]);
  if (placement.kind !== "selected_words") throw invalid();
  const kind = (data.review as { kind?: unknown } | null)?.kind;
  const review = exact(data.review, kind === "removed" ? ["kind", "proof"] :
    kind === "current" ? ["kind", "version", "proof"] : ["kind", "version", "choice", "proof"]);
  if (typeof review.proof !== "string" || !/^[0-9a-f]{64}$/u.test(review.proof)) throw invalid();
  const proof = review.proof;
  const decision = kind === "removed" ? { kind, proof } as const :
    kind === "current" && requireRevision(review.version) > 0
      ? { kind, version: review.version as number, proof } as const :
    kind === "changed" && requireRevision(review.version) > 0 &&
      (review.choice === "use_current" || review.choice === "keep_saved")
      ? { kind, version: review.version as number, choice: review.choice, proof } as const : null;
  if (!decision) throw invalid();
  return { kind: "restore_quote", itemId: requireUuid(data.itemId), seed: requireUuid(data.seed),
    review: decision, placement: { kind: "selected_words", rowId: requireUuid(placement.rowId),
      expectedRowVersion: requireRevision(placement.expectedRowVersion),
      expectedSequenceVersion: requireRevision(placement.expectedSequenceVersion),
      startTokenId: requireUuid(placement.startTokenId), endTokenId: requireUuid(placement.endTokenId) } };
}

function operation(value: unknown): ResearchFollowUpOperation {
  if (value !== null && typeof value === "object" && (value as { kind?: unknown }).kind === "restore_quote")
    return quoteOperation(value);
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
  const operations = data.operations.map(operation);
  const quotes = operations.filter(item => item.kind === "restore_quote");
  if (new Set(quotes.map(item => item.itemId)).size !== quotes.length) throw invalid();
  return { choices, operations };
}

/** The moves, by the rules Sorting itself uses. Any refusal leaves nothing saved. */
export function applyResearchFollowUp(document: ScriptDocumentV2, operations: readonly ResearchFollowUpOperation[],
  reviewedQuotes: ReadonlyMap<string, ResolvedFollowUpQuote> = new Map()): ScriptDocumentV2 {
  const refuse = (code: string | undefined): never => {
    throw new ProjectDocumentError("version_conflict", 409, { operationCode: code ?? "SORTING_COMMAND_INVALID" });
  };
  const trial = createSortingTrialV2(document);
  for (const item of operations) {
    let result;
    if (item.kind === "restore_quote") {
      const reviewed = reviewedQuotes.get(item.itemId);
      if (!reviewed) return refuse("QUOTE_REVIEW_REQUIRED");
      const p = item.placement;
      result = trial.applyReviewedQuote({ kind: "reviewed_quote", itemId: item.itemId,
        request: { expectedDocumentRevision: trial.document.rowEditRevision ?? 0, rowId: p.rowId,
          expectedRowVersion: p.expectedRowVersion, expectedSequenceVersion: p.expectedSequenceVersion,
          destination: { kind: "selected_words", startTokenId: p.startTokenId, endTokenId: p.endTokenId } },
        resolved: reviewed.resolved, ids: reviewed.ids });
    } else result = item.kind === "visual" ? trial.applyVisual(item.command, item.expectedSequenceVersion) : trial.apply(item.command);
    if (!result.ok) return refuse(result.diagnostics[0]?.code);
  }
  const accepted = trial.accept(document);
  if (!accepted.ok) return refuse(accepted.diagnostics[0]?.code);
  return accepted.document;
}
