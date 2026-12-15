import { applyRowEditV2, type RowEditCommandV2 } from "../../src/authoring-v2-rows.js";
import { createSortingTrialV2 } from "../../src/authoring-v2-sorting.js";
import { applyStashRowEditV2, type StashRowEditCommandV2 } from "../../src/authoring-v2-stash.js";
import { applyCommentOperationV2, createCommentStateV2, type CommentStateV2 } from "../../src/authoring-v2-comments.js";
import { validateScriptDocumentV2 } from "../../src/authoring-v2-validation.js";
import type { NarrationBlockV2, RowGapV2, ScriptDocumentV2 } from "../../src/generated/contracts-v2.js";
import { freshIds, narration, prng, type IdFactory } from "./generate-v2.js";

type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];
export type EditStep = { driver: "row" | "sorting"; command: RowEditCommandV2 } |
  { driver: "saved"; command: StashRowEditCommandV2 };
export type RecordedStep = { id: string; step: EditStep; outcome: string };
export type ReplayResult = { kind: "pass" | "dependency" } | { kind: "failure"; key: string; detail: string };
export type EditState = { document: ScriptDocumentV2; comments: CommentStateV2 };

export function allRows(document: ScriptDocumentV2): Block[] {
  return [...document.activeDraft.blocks, ...(document.stash ?? []).flatMap(bundle => bundle.rows)];
}

// Count owned content, not display projections, return slots, or On Camera
// coverage. Undefined coverage is a synthetic choice and can be regenerated.
export function inventory(rows: readonly Block[]) {
  const tokens: [string, string][] = [];
  const visuals: string[] = [];
  for (const row of rows) {
    if (row.type === "narration") {
      tokens.push(...row.tokens.map((token): [string, string] => [token.id, token.value]));
      for (const slot of row.primaryVisualSequence?.slots ?? []) {
        if (slot.kind === "content" && slot.payload.kind === "visual") visuals.push(slot.payload.payloadId);
      }
      for (const slot of row.unattachedVisuals ?? []) {
        if (slot.payload.kind === "visual") visuals.push(slot.payload.payloadId);
      }
      visuals.push(...row.overlayEvents.map(event => event.payload.payloadId));
      if (row.attachedFootage) {
        visuals.push(row.attachedFootage.clip.payload.payloadId,
          ...(row.attachedFootage.clip.additionalVisuals ?? []).map(item => item.payload.payloadId));
      }
    } else if (row.type === "visual_only") {
      visuals.push(row.payload.payloadId, ...(row.additionalVisuals ?? []).map(item => item.payload.payloadId));
    }
  }
  return { tokens: tokens.sort(([a], [b]) => a.localeCompare(b)), visuals: visuals.sort() };
}
function supporting(document: ScriptDocumentV2) {
  return [...document.activeDraft.supportingItems, ...(document.stash ?? []).flatMap(bundle => bundle.supportingItems)]
    .map(item => [item.id, item.content]).sort(([a], [b]) => a!.localeCompare(b!));
}
class PropertyFailure extends Error {
  constructor(readonly key: string, detail: string) { super(detail); }
}
function equal(key: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new PropertyFailure(key, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
function assertValid(document: ScriptDocumentV2) {
  const validation = validateScriptDocumentV2(document);
  if (!validation.valid) throw new PropertyFailure("validation", JSON.stringify(validation.diagnostics));
  const ids = allRows(document).map(row => row.id);
  equal("unique-row-ids", new Set(ids).size, ids.length);
  const { tokens, visuals } = inventory(allRows(document));
  equal("unique-token-ids", new Set(tokens.map(([id]) => id)).size, tokens.length);
  equal("unique-visual-ids", new Set(visuals).size, visuals.length);
}
export function initialState(document: ScriptDocumentV2): EditState {
  assertValid(document);
  let comments = createCommentStateV2(document);
  const row = document.activeDraft.blocks.find((block): block is NarrationBlockV2 =>
    block.type === "narration" && block.tokens.length > 0);
  if (row) {
    const token = row.tokens[0]!;
    const result = applyCommentOperationV2(comments, comments.revision, {
      kind: "create", id: "initial-comment", actorId: "writer", threadId: "thread", messageId: "message",
      body: "Preserve this comment.", mentionActorIds: [],
      anchor: { kind: "text", blockId: row.id, startTokenId: token.id, endTokenId: token.id },
    });
    if (!result.ok) throw new PropertyFailure("comment-create", result.error);
    comments = result.state;
  }
  return { document, comments };
}
function commentInventory(state: CommentStateV2) {
  return state.threads.map(({ id, messages, resolved }) => ({ id, messages, resolved }));
}
function assertContent(before: ScriptDocumentV2, after: ScriptDocumentV2, step: EditStep) {
  const command = step.driver === "saved" ? null : step.command;
  let expectedRows = allRows(before);
  if (command?.kind === "delete_rows") expectedRows = expectedRows.filter(row => !command.rowIds.includes(row.id));
  if (command?.kind === "create_row") expectedRows = [...expectedRows, command.row];
  const expectedIds = expectedRows.map(row => row.id);
  if (command?.kind === "create_section") expectedIds.push(command.sectionId);
  if (command?.kind === "delete_section_break") expectedIds.splice(expectedIds.indexOf(command.sectionId), 1);
  if (command?.kind === "split_row") expectedIds.push(command.newRowId);
  if (command?.kind === "join_rows" && command.words === null) expectedIds.splice(expectedIds.indexOf(command.rowId), 1);
  if (command?.kind === "stash_selected_words") expectedIds.push(command.stashRowId);
  equal("row-identity-conservation", allRows(after).map(row => row.id).sort(), expectedIds.sort());
  const expected = inventory(expectedRows);
  const actual = inventory(allRows(after));
  equal("visual-conservation", actual.visuals, expected.visuals);
  if (command?.kind === "edit_narration_text") {
    const old = expectedRows.find((row): row is NarrationBlockV2 => row.id === command.rowId && row.type === "narration")!;
    const next = allRows(after).find((row): row is NarrationBlockV2 => row.id === command.rowId && row.type === "narration");
    if (!next) throw new PropertyFailure("text-row-lost", command.rowId);
    const text = old.text.slice(0, command.startOffset) + command.insertedText + old.text.slice(command.endOffset);
    equal("exact-text-splice", next.text, text);
    // Generated replacements are whole words and append operations, never
    // inside a bracket delimiter or adjacent to an unseparated word.
    const removed = new Set(old.tokens.filter(token => token.startOffset < command.endOffset &&
      token.endOffset > command.startOffset).map(token => token.id));
    const survivors = expected.tokens.filter(([id]) => !removed.has(id));
    const live = new Map(actual.tokens);
    equal("untouched-token-identity", survivors.map(([id]) => [id, live.get(id)]), survivors);
    const survivorIds = new Set(survivors.map(([id]) => id));
    const newValues = actual.tokens.filter(([id]) => !survivorIds.has(id)).map(([, value]) => value).sort();
    equal("inserted-token-values", newValues, command.insertedText.trim().split(/\s+/u).filter(Boolean).sort());
  } else {
    equal("token-conservation", actual.tokens, expected.tokens);
  }
  if (command?.kind === "split_row" || command?.kind === "join_rows") {
    const orderedTokens = (document: ScriptDocumentV2) => document.activeDraft.blocks.flatMap(row =>
      row.type === "narration" ? row.tokens.map(token => token.id) : []);
    equal("split-join-word-order", orderedTokens(after), orderedTokens(before));
  }
  if (command?.kind === "move_rows") {
    const original = before.activeDraft.blocks.map(row => row.id);
    const remaining = original.filter(id => !command.rowIds.includes(id));
    const { beforeRowId, afterRowId, sectionId } = command.destination;
    const at = beforeRowId !== null ? remaining.indexOf(beforeRowId)
      : afterRowId !== null ? remaining.indexOf(afterRowId) + 1
        : sectionId !== null ? remaining.indexOf(sectionId) + 1 : 0;
    remaining.splice(at, 0, ...command.rowIds);
    equal("row-move-order", after.activeDraft.blocks.map(row => row.id), remaining);
  }
  // Row deletion can remove row-owned production items; generated deletion
  // only selects rows when no supporting item is present anywhere.
  equal("supporting-content", supporting(after), supporting(before));
}

export function applyStep(state: EditState, step: EditStep, operationId: string, expectedOutcome?: string, recordOutcome?: (outcome: string) => void):
  { state: EditState; outcome: string } | { dependency: true } {
  const before = state.document;
  const snapshot = structuredClone(before);
  const revision = before.rowEditRevision ?? 0;
  const result = step.driver === "saved" ? applyStashRowEditV2(before, revision, step.command)
    : step.driver === "sorting" ? createSortingTrialV2(before).apply(step.command, revision)
      : applyRowEditV2(before, revision, step.command);
  const outcome = result.ok ? "ok" : result.diagnostics.map(item => item.code).sort().join(",");
  recordOutcome?.(outcome);
  if (expectedOutcome !== undefined && outcome !== expectedOutcome) return { dependency: true };
  equal("input-mutated", before, snapshot);
  if (!result.ok) {
    equal("refusal-mutated", result.document, snapshot);
    return { state, outcome };
  }
  equal("revision", result.document.rowEditRevision, revision + 1);
  assertValid(result.document);
  assertContent(before, result.document, step);
  let comments = state.comments;
  if (comments.threads.length) {
    const update = applyCommentOperationV2(comments, comments.revision, {
      kind: "replace_document", id: operationId, actorId: "writer", document: result.document,
    });
    if (!update.ok) throw new PropertyFailure("comment-document-replacement", update.error);
    equal("comment-conservation", commentInventory(update.state), commentInventory(comments));
    comments = update.state;
  }
  return { state: { document: result.document, comments }, outcome };
}

function gap(sectionId: string | null, afterRowId: string | null, beforeRowId: string | null): RowGapV2 {
  return { sectionId, afterRowId, beforeRowId };
}
function gaps(blocks: Block[]): RowGapV2[] {
  let sectionId: string | null = null;
  let last: string | null = null;
  const result: RowGapV2[] = [];
  for (const row of blocks) {
    if (row.type === "section") {
      result.push(gap(sectionId, last, null));
      sectionId = row.id;
      last = null;
    } else {
      result.push(gap(sectionId, last, row.id));
      last = row.id;
    }
  }
  result.push(gap(sectionId, last, null));
  return result;
}

export function chooseStep(document: ScriptDocumentV2, pick: ReturnType<typeof prng>, id: IdFactory): EditStep {
  const blocks = document.activeDraft.blocks;
  const rows = blocks.filter(row => row.type !== "section");
  const narrationRows = rows.filter((row): row is NarrationBlockV2 =>
    row.type === "narration" && row.state === "active" && row.plainDirection !== true);
  const candidates: EditStep[] = [];
  const add = (command: RowEditCommandV2, driver: "row" | "sorting" = "row") => candidates.push({ driver, command });
  const choose = <T>(items: readonly T[]): T | undefined => items.length ? items[pick(items.length)] : undefined;
  const locations = gaps(blocks);
  const destination = choose(locations)!;
  const row = choose(rows);
  const spoken = choose(narrationRows.filter(item => item.tokens.filter(token => token.spoken !== false).length >= 2));
  const textRow = choose(narrationRows.filter(item => item.tokens.length && !/[[\]]/u.test(item.text)));
  add({ kind: "create_row", row: narration(id, "New words café.", `new-${id()}`), destination });
  if (row) {
    const move = choose(locations.filter(item => item.afterRowId !== row.id && item.beforeRowId !== row.id));
    if (move) {
      const command = { kind: "move_rows" as const, rowIds: [row.id], destination: move };
      add(command); add(command, "sorting");
    }
    add({ kind: "stash_rows", rowIds: [row.id], bundleId: id() });
    if (!supporting(document).length) add({ kind: "delete_rows", rowIds: [row.id] });
  }
  if (spoken) {
    const words = spoken.tokens.filter(token => token.spoken !== false);
    const token = words[1 + pick(words.length - 1)]!;
    add({ kind: "split_row", rowId: spoken.id, newRowId: id(), at: { beforeTokenId: token.id } });
    if (words.length > 2) add({ kind: "stash_selected_words", rowId: spoken.id,
      words: { startTokenId: token.id, endTokenId: token.id }, bundleId: id(), stashRowId: id() });
    const index = blocks.findIndex(item => item.id === spoken.id);
    const neighbor = blocks[index - 1];
    if (neighbor?.type === "narration" && neighbor.state === "active") {
      add({ kind: "join_rows", rowId: spoken.id, direction: "previous", destinationRowId: neighbor.id, words: null });
    }
  }
  if (textRow) {
    const token = choose(textRow.tokens)!;
    const append = pick(2) === 0;
    add({ kind: "edit_narration_text", rowId: textRow.id,
      startOffset: append ? textRow.text.length : token.startOffset,
      endOffset: append ? textRow.text.length : token.endOffset,
      insertedText: append ? " new 📝" : "replacement", editId: id() });
    add({ kind: "make_stage_direction", blockId: textRow.id, startOffset: token.startOffset, endOffset: token.endOffset });
  }
  const direction = choose(narrationRows.filter(item => item.tokens.some(token => token.spoken === false)));
  if (direction) {
    const token = direction.tokens.find(item => item.spoken === false)!;
    const start = direction.tokens.indexOf(token);
    let end = start;
    while (direction.tokens[end + 1]?.spoken === false &&
      !direction.text.slice(direction.tokens[end]!.endOffset, direction.tokens[end + 1]!.startOffset).includes("]")) end++;
    add({ kind: "make_spoken", blockId: direction.id, startOffset: token.startOffset, endOffset: direction.tokens[end]!.endOffset });
    const offset = direction.text.indexOf("[");
    if (offset >= 0) add({ kind: "delete_direction_delimiter", blockId: direction.id, offset });
  }
  const interior = choose(locations.filter(item => item.afterRowId && item.beforeRowId));
  if (interior) add({ kind: "create_section", sectionId: id(), title: "New section", destination: interior });
  const sections = blocks.filter(item => item.type === "section");
  const section = choose(sections);
  if (section) {
    add({ kind: "rename_section", sectionId: section.id, title: `Heading ${id()}` });
    add({ kind: "delete_section_break", sectionId: section.id });
    if (sections.length > 1 && sections[0]!.id !== section.id) {
      add({ kind: "move_section", sectionId: section.id, destination: { afterSectionId: null, beforeSectionId: sections[0]!.id } });
    }
  }
  const stashSection = choose(document.stashSections ?? []);
  add({ kind: "create_stash_section", sectionId: id(), title: "Saved ideas" });
  if (stashSection) {
    add({ kind: "rename_stash_section", sectionId: stashSection.id, title: `Saved ${id()}` });
    add({ kind: "delete_stash_section", sectionId: stashSection.id });
  }
  const bundle = choose(document.stash ?? []);
  if (bundle) {
    add({ kind: "restore_stash", bundleId: bundle.id,
      destination: bundle.originalGap ?? destination });
    add({ kind: "restore_stash_rows", rowIds: bundle.rows.map(item => item.id), destination: bundle.originalGap ?? destination });
    const savedRow = choose(bundle.rows);
    if (savedRow) {
      add({ kind: "move_stash_rows", rowIds: [savedRow.id], sectionId: stashSection?.id ?? null });
      if (savedRow.type === "narration" || savedRow.type === "visual_only") add({ kind: "set_stash_completion", rowId: savedRow.id,
        completed: !savedRow.stashChecklist?.completed });
    }
    const saved = choose(bundle.rows.filter((item): item is NarrationBlockV2 => item.type === "narration"));
    if (saved) candidates.push({ driver: "saved", command: { bundleId: bundle.id, rowId: saved.id,
      row: { ...saved, notes: [...saved.notes, "New saved note"], version: saved.version + 1 } } });
  }
  return choose(candidates)!;
}

export function replay(initial: ScriptDocumentV2, trace: readonly RecordedStep[]): ReplayResult {
  try {
    let state = initialState(structuredClone(initial));
    for (const record of trace) {
      try {
        const next = applyStep(state, record.step, record.id, record.outcome === "failure" ? undefined : record.outcome);
        if ("dependency" in next) return { kind: "dependency" };
        state = next.state;
      } catch (error) {
        return failureResult(error, record.id);
      }
    }
    return { kind: "pass" };
  } catch (error) {
    return failureResult(error);
  }
}
function failureResult(error: unknown, stepId = "initial"): ReplayResult & { kind: "failure" } {
  const key = error instanceof PropertyFailure ? error.key : "unexpected-exception";
  return { kind: "failure", key: `${stepId}:${key}`,
    detail: error instanceof Error ? error.message : String(error) };
}

/** Delete concrete steps only if replay reproduces the same invariant failure. */
export function shrink<T>(trace: readonly T[], key: string, run: (candidate: readonly T[]) => ReplayResult): T[] {
  let minimal = [...trace];
  for (let index = 0; index < minimal.length;) {
    const candidate = minimal.filter((_, at) => at !== index);
    const result = run(candidate);
    if (result.kind === "failure" && result.key === key) { minimal = candidate; index = 0; }
    else index++;
  }
  return minimal;
}
export function runEdits(initial: ScriptDocumentV2, seed: number, steps: number): RecordedStep[] {
  const pick = prng(seed ^ 0x1badb002);
  const id = freshIds(1_000_000);
  const trace: RecordedStep[] = [];
  let state = initialState(initial);
  for (let index = 0; index < steps; index++) {
    const step = chooseStep(state.document, pick, id);
    const record = { id: `step-${index}`, step, outcome: "failure" };
    trace.push(record);
    try {
      const next = applyStep(state, step, record.id, undefined, outcome => { record.outcome = outcome; });
      if ("dependency" in next) throw new Error("Unexpected dependency in original run");
      record.outcome = next.outcome;
      state = next.state;
    } catch (error) {
      const failure = failureResult(error, record.id);
      const minimal = shrink(trace, failure.key, candidate => replay(initial, candidate));
      throw new Error(`edit closure seed=${seed}; failure=${failure.key}; ${failure.detail}; steps=${JSON.stringify(minimal)}; reproduce with VERA_PROPERTY_SEED=${seed}`, { cause: error });
    }
  }
  return trace;
}
