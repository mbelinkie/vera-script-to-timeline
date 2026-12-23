import { applyVisualSequenceEditV2 } from "../../src/authoring-v2-edits.js";
import type { VisualSequenceEditCommandV2 } from "../../src/authoring-v2.js";
import { editMusicCueV2, type MusicCueEditV2 } from "../../src/authoring-v2-music-cues.js";
import { editSpotlightCues, planSpotlightCues, type SpotlightCue, type SpotlightCueEdit, type SpotlightInput } from "../../src/authoring-v2-spotlight-cues.js";
import { applyRowEditV2, type RowEditCommandV2 } from "../../src/authoring-v2-rows.js";
import { createSortingTrialV2 } from "../../src/authoring-v2-sorting.js";
import { applyStashRowEditV2, type StashRowEditCommandV2 } from "../../src/authoring-v2-stash.js";
import { applyCommentOperationV2, createCommentStateV2, type CommentStateV2, type CommentOperationV2 } from "../../src/authoring-v2-comments.js";
import { validateScriptDocumentV2 } from "../../src/authoring-v2-validation.js";
import type { ContentSlot, NarrationBlockV2, RowGapV2, ScriptDocumentV2, VisualOnlyBlockV2 } from "../../src/generated/contracts-v2.js";
import { freshIds, narration, prng, visual, wordAnchor, type IdFactory } from "./generate-v2.js";

type Block = ScriptDocumentV2["activeDraft"]["blocks"][number];
export type EditStep = { driver: "row" | "sorting"; command: RowEditCommandV2 } |
  { driver: "saved"; command: StashRowEditCommandV2 } |
  { driver: "visual"; command: VisualSequenceEditCommandV2; version: number } |
  { driver: "music"; command: MusicCueEditV2 } |
  { driver: "comment"; command: Exclude<CommentOperationV2, { kind: "replace_document" | "undo_document" }> } |
  { driver: "spotlight"; command: SpotlightCueEdit; input: Omit<SpotlightInput, "row">; rowId: string };
export function editFamily(step: EditStep): string {
  if (step.driver === "saved" || step.driver === "sorting" || step.driver === "music") return step.driver;
  return step.driver === "comment" || step.driver === "spotlight"
    ? step.driver + ":" + step.command.kind : step.command.kind;
}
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
  const command = step.driver === "row" || step.driver === "sorting" ? step.command : null;
  const v = step.driver === "visual" ? step.command : null;
  let expectedRows = allRows(before);
  if (command?.kind === "delete_rows") expectedRows = expectedRows.filter(row => !command.rowIds.includes(row.id));
  if (command?.kind === "create_row") expectedRows = [...expectedRows, command.row];
  const expectedIds = expectedRows.map(row => row.id);
  if (command?.kind === "create_section") expectedIds.push(command.sectionId);
  if (command?.kind === "delete_section_break") expectedIds.splice(expectedIds.indexOf(command.sectionId), 1);
  if (command?.kind === "split_row") expectedIds.push(command.newRowId);
  if (command?.kind === "join_rows" && command.words === null) expectedIds.splice(expectedIds.indexOf(command.rowId), 1);
  if (command?.kind === "stash_selected_words") expectedIds.push(command.stashRowId);
  if (command?.kind === "stash_visual") expectedIds.push(command.stashRowId);
  if (command?.kind === "insert_stash_visual") expectedIds.splice(expectedIds.indexOf(command.stashRowId), 1);
  equal("row-identity-conservation", allRows(after).map(row => row.id).sort(), expectedIds.sort());
  const expected = inventory(expectedRows);
  const actual = inventory(allRows(after));
  const remove = (id: string) => {
    const at = expected.visuals.indexOf(id);
    if (at >= 0) expected.visuals.splice(at, 1);
  };
  if (v?.kind === "insert_sequential" || v?.kind === "insert_cutaway") {
    if (v.payload?.kind === "visual") expected.visuals.push(v.payload.payloadId);
  } else if (v?.kind === "add_visual_on_selection" && v.visualType !== "visual_undefined") expected.visuals.push(v.payloadId);
  else if (v?.kind === "promote_supporting_picture") expected.visuals.push(v.supportingItemId);
  else if (v?.kind === "delete_visual" || v?.kind === "delete_slot" || v?.kind === "change_visual_type") {
    const row = allRows(before).find((item): item is NarrationBlockV2 => item.type === "narration" && item.id === v.blockId)!;
    const slot = row.primaryVisualSequence?.slots.find(item => item.id === v.slotId);
    const payload = slot?.kind === "content" ? slot.payload : row.unattachedVisuals?.find(item => item.slotId === v.slotId)?.payload;
    if (payload && payload.kind !== "on_camera") {
      if (v.kind !== "change_visual_type" || v.to.type === "on_camera" || v.to.type === "visual_undefined") remove(payload.payloadId);
      else if (payload.kind === "undefined") expected.visuals.push(payload.payloadId);
    }
  }
  if (command?.kind === "add_visual_to_wordless_row") expected.visuals.push(command.payloadId);
  if (command?.kind === "move_wordless_visual" && command.replacementPayloadId) expected.visuals.push(command.replacementPayloadId);
  equal("visual-conservation", actual.visuals, expected.visuals.sort());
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
  if (command?.kind === "reorder_visual_only") {
    const row = after.activeDraft.blocks.find((item): item is VisualOnlyBlockV2 => item.type === "visual_only" && item.id === command.rowId)!;
    equal("wordless-order", [row, ...(row.additionalVisuals ?? [])].map(item => item.payload.payloadId), command.payloadIds);
  }
  if (command?.kind === "set_wall_of_text_copy") {
    const row = after.activeDraft.blocks.find((item): item is VisualOnlyBlockV2 => item.type === "visual_only" && item.id === command.rowId)!;
    equal("wall-copy", row.payload.source, { kind: "wall_of_text", text: command.text });
  }
  if (command?.kind === "add_row_transition" || command?.kind === "edit_row_transition" || command?.kind === "remove_row_transition") {
    const old = before.rowTransitions ?? [];
    const next = after.rowTransitions ?? [];
    equal("transition-identity", next.map(item => item.id).sort(), [...old.filter(item => item.id !== command.transitionId).map(item => item.id), ...(command.kind === "remove_row_transition" ? [] : [command.transitionId])].sort());
    equal("unaffected-transitions", next.filter(item => item.id !== command.transitionId), old.filter(item => item.id !== command.transitionId));
    if (command.kind === "edit_row_transition") equal("transition-settings", next.find(item => item.id === command.transitionId)?.settings, command.settings);
  }
  // Row deletion can remove row-owned production items; generated deletion
  // only selects rows when no supporting item is present anywhere.
  if (step.driver === "visual") {
    // Independent payload lookup: sequence edits can change slot geometry,
    // never source/trim on unrelated occurrences. The selected retype is
    // checked separately against its new picture kind.
    const payloads = (document: ScriptDocumentV2) => allRows(document).flatMap(row => row.type === "narration" ?
      [...(row.primaryVisualSequence?.slots ?? []).flatMap(slot => slot.kind === "content" && slot.payload.kind === "visual" ? [slot.payload] : []),
        ...(row.unattachedVisuals ?? []).flatMap(slot => slot.payload.kind === "visual" ? [slot.payload] : []),
        ...row.overlayEvents.map(event => event.payload)] : []);
    const selectedRow = v && "blockId" in v ? before.activeDraft.blocks.find((item): item is NarrationBlockV2 => item.type === "narration" && item.id === v.blockId) : undefined;
    const selectedSlot = v && "slotId" in v ? selectedRow?.primaryVisualSequence?.slots.find(slot => slot.id === v.slotId) : undefined;
    const selectedPayload = selectedSlot?.kind === "content" ? selectedSlot.payload :
      v && "slotId" in v ? selectedRow?.unattachedVisuals?.find(slot => slot.slotId === v.slotId)?.payload : undefined;
    const selectedId = selectedPayload && selectedPayload.kind !== "on_camera" ? selectedPayload.payloadId : undefined;
    const next = new Map(payloads(after).map(payload => [payload.payloadId, payload]));
    for (const payload of payloads(before)) {
      if (payload.payloadId === selectedId && (v?.kind === "change_visual_type" || v?.kind === "set_research_still_credit")) continue;
      if (next.has(payload.payloadId)) equal("visual-payload-preservation", next.get(payload.payloadId), payload);
    }
    if (v?.kind === "change_visual_type" && v.to.type === "onscreen_placeholder") {
      equal("retyped-placeholder", next.get(selectedId!)?.source, { kind: "intentional_placeholder", text: v.to.text });
    }
  }
  const expectedSupporting = supporting(before);
  if (v?.kind === "promote_supporting_picture") expectedSupporting.splice(expectedSupporting.findIndex(([id]) => id === v.supportingItemId), 1);
  if (command?.kind === "create_draft_supporting_item") expectedSupporting.push([command.itemId, command.content]);
  if (command?.kind === "dismiss_draft_supporting_item") expectedSupporting.splice(expectedSupporting.findIndex(([id]) => id === command.itemId), 1);
  if (command?.kind === "edit_draft_supporting_item") expectedSupporting.find(([id]) => id === command.itemId)![1] = command.content;
  equal("supporting-content", supporting(after), expectedSupporting.sort(([a], [b]) => a!.localeCompare(b!)));
  if (step.driver === "music" || command?.kind === "create_row_audio_span" || command?.kind === "delete_row_audio_span" || command?.kind === "move_music_cue_endpoint" || command?.kind === "edit_saved_row_audio") {
    const old = before.rowAudioSpans ?? [];
    const next = after.rowAudioSpans ?? [];
    const cueId = step.driver === "music" ? step.command.cueId : command && "cueId" in command ? command.cueId : "";
    const deleting = command?.kind === "delete_row_audio_span" || command?.kind === "edit_saved_row_audio" && command.edit.kind === "delete";
    const creating = command?.kind === "create_row_audio_span";
    equal("cue-identities", next.map(cue => cue.id).sort(), [...old.filter(cue => !deleting || cue.id !== cueId).map(cue => cue.id), ...(creating ? [cueId] : [])].sort());
    equal("unaffected-cues", next.filter(cue => cue.id !== cueId), old.filter(cue => cue.id !== cueId));
    if (creating) equal("trusted-cue-source", next.find(cue => cue.id === cueId)?.source, command.source);
    else if (!deleting) equal("cue-source-conservation", next.find(cue => cue.id === cueId)?.source, old.find(cue => cue.id === cueId)?.source);
  }
}

export function applyStep(state: EditState, step: EditStep, operationId: string, expectedOutcome?: string, recordOutcome?: (outcome: string) => void):
  { state: EditState; outcome: string } | { dependency: true } {
  const before = state.document;
  const snapshot = structuredClone(before);
  const revision = before.rowEditRevision ?? 0;
  if (step.driver === "comment") {
    const snapshot = structuredClone(state.comments);
    const result = applyCommentOperationV2(state.comments, state.comments.revision, step.command);
    const outcome = result.ok ? "ok" : result.error;
    recordOutcome?.(outcome);
    if (expectedOutcome !== undefined && outcome !== expectedOutcome) return { dependency: true };
    equal("comment-input-mutated", state.comments, snapshot);
    if (!result.ok) {
      equal("comment-refusal-mutated", result.state, snapshot);
      return { state, outcome };
    }
    const expected = commentInventory(snapshot);
    const command = step.command;
    if (command.kind === "create") expected.push({ id: command.threadId, messages: [], resolved: false });
    const thread = expected.find(item => item.id === command.threadId)!;
    if (command.kind === "create" || command.kind === "reply") thread.messages.push({ id: command.messageId, actorId: command.actorId, body: command.body, mentionActorIds: command.mentionActorIds });
    if (command.kind === "resolve" || command.kind === "reopen") thread.resolved = command.kind === "resolve";
    equal("comment-operation-content", commentInventory(result.state), expected);
    equal("comment-operation-document", result.state.document, before);
    equal("comment-revision", result.state.revision, snapshot.revision + 1);
    if (command.kind === "reattach" || command.kind === "create") {
      const attachment = result.state.threads.find(item => item.id === command.threadId)!.attachment;
      equal("comment-anchor", attachment.anchor, command.anchor);
      equal("comment-status", attachment.status, "attached");
    }
    return { state: { document: before, comments: result.state }, outcome };
  }
  if (step.driver === "spotlight") {
    const row = before.activeDraft.blocks.find((item): item is NarrationBlockV2 => item.type === "narration" && item.id === step.rowId);
    if (!row) return { dependency: true };
    const input = { ...step.input, row };
    const snapshot = structuredClone(input);
    const result = editSpotlightCues(input, step.command);
    const outcome = result.ok ? "ok" : result.code;
    recordOutcome?.(outcome);
    if (expectedOutcome !== undefined && outcome !== expectedOutcome) return { dependency: true };
    equal("spotlight-input-mutated", input, snapshot);
    if (result.ok) {
      const command = step.command;
      // Distinct groups: deletion cannot introduce dependent no-ops.
      const expected = structuredClone(step.input.cues).map(cue => ({ ...cue, changes: [...cue.changes] }));
      if (command.kind === "attach") expected.push({ id: command.cueId, anchor: command.anchor, changes: command.groupIds.map(groupId => ({ groupId, direction: "on" })) });
      if (command.kind === "add_groups") expected.find(cue => cue.id === command.cueId)!.changes.push(...command.groupIds.map(groupId => ({ groupId, direction: "on" as const })));
      if (command.kind === "move") {
        const at = expected.findIndex(cue => cue.id === command.cueId);
        expected[at] = { ...expected[at]!, anchor: command.anchor };
      }
      const normalize = (cues: readonly SpotlightCue[]) => cues.map(cue => ({ ...cue, changes: [...cue.changes].sort((a, b) => a.groupId.localeCompare(b.groupId)) })).sort((a, b) => a.id.localeCompare(b.id));
      equal("spotlight-cue-content", normalize(result.cues), normalize(expected.filter(cue => command.kind !== "delete" || cue.id !== command.cueId)));
      equal("spotlight-replan", planSpotlightCues({ ...input, cues: result.cues }), result.plan);
    }
    assertValid(before);
    return { state, outcome };
  }
  const result = step.driver === "saved" ? applyStashRowEditV2(before, revision, step.command)
    : step.driver === "sorting" ? createSortingTrialV2(before).apply(step.command, revision)
      : step.driver === "visual" ? applyVisualSequenceEditV2(before, step.version, step.command)
        : step.driver === "music" ? editMusicCueV2(before, revision, step.command)
          : applyRowEditV2(before, revision, step.command, undefined, undefined,
            step.command.kind === "create_row_audio_span" ? [step.command.source] : [], undefined,
            (_document, divider, settings) => ({ ok: true, settings: settings ??
              (divider.fromRowId === undefined ? { durationFrames: 24, alignment: "right" } : { durationFrames: 12, alignment: "center" }) }));
  const outcome = result.ok ? "ok" : result.diagnostics.map(item => item.code).sort().join(",");
  recordOutcome?.(outcome);
  if (expectedOutcome !== undefined && outcome !== expectedOutcome) return { dependency: true };
  equal("input-mutated", before, snapshot);
  if (!result.ok) {
    equal("refusal-mutated", result.document, snapshot);
    return { state, outcome };
  }
  if (step.driver === "visual") {
    const rowId = step.command.kind === "move_payload" ? step.command.sourceBlockId : step.command.blockId;
    const row = result.document.activeDraft.blocks.find(item => item.id === rowId);
    if (row?.type !== "narration" || !row.primaryVisualSequence || row.primaryVisualSequence.version <= step.version)
      throw new PropertyFailure("visual-revision", rowId);
    equal("visual-row-revision", result.document.rowEditRevision, before.rowEditRevision);
  } else equal("revision", result.document.rowEditRevision, revision + 1);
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
  } else comments = createCommentStateV2(result.document);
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

export function chooseStep(document: ScriptDocumentV2, pick: ReturnType<typeof prng>, id: IdFactory, comments?: CommentStateV2): EditStep {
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
  const visualRow = choose(narrationRows.filter(item => item.primaryVisualSequence && item.tokens.filter(token => token.spoken !== false).length >= 3));
  if (visualRow) {
    const sequence = visualRow.primaryVisualSequence!;
    const words = visualRow.tokens.filter(token => token.spoken !== false);
    const first = words[1]!.id, last = words[2]!.id;
    const blockId = visualRow.id;
    const v = (command: VisualSequenceEditCommandV2) => candidates.push({ driver: "visual", command, version: sequence.version });
    const slots = sequence.slots.filter((slot): slot is ContentSlot => slot.kind === "content");
    const placed = choose(slots.filter(slot => slot.payload.kind !== "on_camera"));
    const waiting = choose(visualRow.unattachedVisuals ?? []);
    const selected = placed?.id ?? waiting?.slotId;
    const slot = choose(slots);
    v({ kind: "add_visual_on_selection", blockId, slotId: id(), payloadId: id(), startTokenId: first, endTokenId: last, visualType: pick(2) ? "need_to_find" : "onscreen_placeholder" });
    v({ kind: "insert_sequential", blockId, boundary: wordAnchor(visualRow, 1), slotId: id(), payload: visual(id, pick(7)) });
    if (selected) {
      v({ kind: "delete_visual", blockId, slotId: selected });
      v({ kind: "change_visual_type", blockId, slotId: selected, to: { type: "onscreen_placeholder", text: "New card" } });
      const target = choose(narrationRows.filter(item => item.id !== blockId && item.primaryVisualSequence));
      if (target) v({ kind: "move_visual_to_row", blockId, slotId: selected, destinationBlockId: target.id });
      add({ kind: "stash_visual", rowId: blockId, slotId: selected, bundleId: id(), stashRowId: id(), sectionId: null, parentRowId: null, afterRowId: null });
      const payload = placed?.payload ?? waiting?.payload;
      if (payload?.kind === "visual") add({ kind: "rename_visual_placement", rowId: blockId, payloadId: payload.payloadId, name: "Generated alias" });
    }
    if (waiting) v({ kind: "attach_visual_to_words", blockId, slotId: waiting.slotId, startTokenId: first, endTokenId: last });
    if (placed) {
      v({ kind: "set_visual_range", blockId, slotId: placed.id, startTokenId: first, endTokenId: last });
      v({ kind: "delete_slot", blockId, slotId: placed.id, replacementSlotId: id(), replacementPayloadId: id() });
    }
    if (slot?.payload.kind === "on_camera") v({ kind: "set_on_camera_framing", blockId, slotId: slot.id, framing: slot.payload.framing === "wide" ? "tight" : "wide" });
    v({ kind: "set_on_camera_framing_range", blockId, startTokenId: first, endTokenId: last, framing: pick(2) ? "wide" : "tight", ...(pick(3) ? {} : { framingBy: "vera" }) });
    if (slots.length >= 2) {
      const [a, b] = slots;
      v({ kind: "swap_payloads", blockId, firstSlotId: a!.id, secondSlotId: b!.id });
      v({ kind: "swap_ranges", blockId, firstSlotId: a!.id, secondSlotId: b!.id });
    }
    const boundaryOwner = choose(sequence.slots.filter(item => item.kind === "return" || item.boundaryBefore.kind === "spoken_word"));
    if (boundaryOwner) v({ kind: "move_word_boundary", blockId, boundaryOwnerId: boundaryOwner.id, tokenId: last });
    const parent = sequence.slots.find(item => item.kind === "content" && item.relation.kind === "cutaway");
    if (parent?.kind === "content" && parent.relation.kind === "cutaway") v({ kind: "flatten_cutaway_group", blockId, parentSlotId: parent.relation.parentSlotId });
    const picture = choose(document.activeDraft.supportingItems.filter(item => item.role === "picture"));
    if (picture?.role === "picture") v({ kind: "promote_supporting_picture", blockId, supportingItemId: picture.id,
      destination: { kind: "sequential", boundary: wordAnchor(visualRow, 1), slotId: id() }, audioPolicy: "mute", framingPolicy: "contain", sourceUsage: picture.pictureKind === "clip" ? { sourceInFrame: 0 } : null });
    const point = { kind: "word" as const, anchor: wordAnchor(visualRow, 0) };
    add({ kind: "create_draft_supporting_item", itemId: id(), orderKey: id(), role: "citation", content: "New citation", placement: { kind: "point", anchor: point } });
    const supportingItem = choose(document.activeDraft.supportingItems.filter(item => item.role === "citation" || item.role === "editor_note"));
    if (supportingItem) {
      const target = { itemId: supportingItem.id, expectedItemVersion: supportingItem.version };
      add({ kind: "edit_draft_supporting_item", ...target, content: "Edited citation" });
      add({ kind: "unplace_draft_supporting_item", ...target, reason: "Review location" });
      add({ kind: "reattach_draft_supporting_item", ...target, placement: { kind: "point", anchor: point } });
      add({ kind: "dismiss_draft_supporting_item", ...target });
    }
    const source = { mediaReferenceId: id(), artifactId: id(), artifactVersion: 1, contentHash: "sha256:" + "c".repeat(64) };
    add({ kind: "create_row_audio_span", cueId: id(), rowId: blockId, expectedRowVersion: visualRow.version, source });
    const cue = choose(document.rowAudioSpans ?? []);
    if (cue) {
      add({ kind: "delete_row_audio_span", cueId: cue.id });
      candidates.push({ driver: "music", command: { cueId: cue.id, fadeOutMs: 100 + pick(1000) } });
      const owner = narrationRows.find(item => item.id === cue.startRowId && item.tokens.some(token => token.spoken !== false));
      if (owner) add({ kind: "move_music_cue_endpoint", cueId: cue.id, endpoint: "timelineIn", point: { kind: "word", anchor: wordAnchor(owner, 0) }, expectedRevision: document.rowEditRevision ?? 0 });
    }
    const cueId = id(), group = id(), otherGroup = id();
    const initialCue = { id: cueId, anchor: wordAnchor(visualRow, 0), changes: [{ groupId: group, direction: "on" as const }] };
    const edits: SpotlightCueEdit[] = [
      { kind: "attach", cueId: id(), anchor: wordAnchor(visualRow, 1), groupIds: [otherGroup] },
      { kind: "add_groups", cueId, groupIds: [otherGroup] },
      { kind: "move", cueId, anchor: wordAnchor(visualRow, 2) },
      { kind: "delete", cueId },
    ];
    candidates.push({ driver: "spotlight", rowId: blockId, input: { startTokenIndex: 0, endTokenIndexExclusive: words.length, groupIds: [group, otherGroup], cues: [initialCue], fadeMs: 200 }, command: choose(edits)! });
  }
  const wordless = choose(rows.filter((item): item is VisualOnlyBlockV2 => item.type === "visual_only"));
  if (wordless) {
    const placements = [wordless, ...(wordless.additionalVisuals ?? [])];
    const payload = choose(placements)!.payload;
    add({ kind: "set_visual_only_hold", rowId: wordless.id, payloadId: payload.payloadId, holdSeconds: 2.5 });
    add({ kind: "add_visual_to_wordless_row", rowId: wordless.id, payloadId: id(), slotId: id(), visualType: "onscreen_placeholder" });
    if (placements.length > 1) add({ kind: "reorder_visual_only", rowId: wordless.id, payloadIds: placements.map(item => item.payload.payloadId).reverse() });
    if (payload.pictureKind === "wall_of_text") add({ kind: "set_wall_of_text_copy", rowId: wordless.id, payloadId: payload.payloadId, text: "Exact new copy 📝\n" });
    const other = choose(rows.filter(item => item.type === "visual_only" && item.id !== wordless.id && item.payload.pictureKind !== "wall_of_text"));
    if (other) add({ kind: "move_wordless_visual", sourceRowId: wordless.id, payloadId: payload.payloadId, destinationRowId: other.id,
      ...(placements.length === 1 ? { replacementPayloadId: id() } : {}) });
    if (visualRow && !wordless.clearedNarration) add({ kind: "move_wordless_visual", sourceRowId: wordless.id, payloadId: payload.payloadId,
      destinationRowId: visualRow.id, destinationSlotId: id(), expectedDestinationSequenceVersion: visualRow.primaryVisualSequence!.version,
      ...(placements.length === 1 ? { replacementPayloadId: id() } : {}) });
  }
  if (visualRow) {
    const saved = choose((document.stash ?? []).flatMap(item => item.rows).filter(item => item.type === "visual_only"));
    if (saved) add({ kind: "insert_stash_visual", stashRowId: saved.id, destinationRowId: visualRow.id, destinationSlotId: id() });
  }
  if (comments && row) {
    const op = { id: id(), actorId: "writer" };
    const message = { messageId: id(), body: "New comment 📝", mentionActorIds: [] };
    const anchor = { kind: "block" as const, blockId: row.id };
    candidates.push({ driver: "comment", command: { ...op, ...message, kind: "create", threadId: id(), anchor } });
    const thread = choose(comments.threads);
    if (thread) {
      candidates.push({ driver: "comment", command: { ...op, ...message, kind: "reply", threadId: thread.id } });
      candidates.push({ driver: "comment", command: { ...op, kind: thread.resolved ? "reopen" : "resolve", threadId: thread.id } });
      if (thread.attachment.status === "stale") candidates.push({ driver: "comment", command: { ...op, kind: "reattach", threadId: thread.id, anchor } });
    }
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
    const step = chooseStep(state.document, pick, id, state.comments);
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
