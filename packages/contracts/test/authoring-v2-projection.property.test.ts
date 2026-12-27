import assert from "node:assert/strict";
import { it } from "vitest";
import { projectPrimarySequenceV2 } from "../src/authoring-v2-projection.js";
import { applyRowEditV2, type RowEditCommandV2 } from "../src/authoring-v2-rows.js";
import { createSortingProjectionV2, projectSortingDocumentV2, updateSortingProjectionV2 } from "../src/authoring-v2-sorting-projection.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2-validation.js";
import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import { documentOf, freshIds, generateV2, narration, prng, standalone, visual, citation } from "./support/generate-v2.js";
import { propertyCase, propertySeeds, propertyTimeout } from "./support/property-v2.js";
import { allRows, inventory } from "./support/v2-edit-steps.js";

function valid(doc: ScriptDocumentV2) {
  const validation = validateScriptDocumentV2(doc);
  assert.ok(validation.valid, JSON.stringify(validation.diagnostics));
}
function primary(doc: ScriptDocumentV2) {
  valid(doc);
  const snapshot = structuredClone(doc);
  const projection = projectPrimarySequenceV2(doc);
  const active = doc.activeDraft.blocks.filter((block): block is NarrationBlockV2 => block.type === "narration" && block.state === "active");
  assert.deepEqual(projection.rows.map(row => row.blockId), active.map(row => row.id));
  for (const [index, source] of active.entries()) {
    const view = projection.rows[index]!;
    const sequence = source.primaryVisualSequence;
    // A valid active narration row is required to have a sequence.
    assert.ok(sequence);
    assert.equal(view.sequenceId, sequence.id);
    assert.deepEqual(view.tokens.map(token => [token.tokenId, token.text]),
      source.tokens.filter(token => token.spoken !== false).map(token => [token.id, token.value]));
    const slots = sequence.slots.flatMap(slot => slot.kind === "content" ? [[slot.id, slot.payload.kind,
      slot.payload.kind === "on_camera" ? null : slot.payload.payloadId]] : []);
    assert.deepEqual(view.slots.map(slot => [slot.slotId, slot.payloadKind, slot.payloadId]), slots);
    assert.deepEqual(view.returns.map(slot => [slot.returnSlotId, slot.parentSlotId]),
      sequence.slots.flatMap(slot => slot.kind === "return" ? [[slot.id, slot.parentSlotId]] : []));
    assert.deepEqual(view.unattached.map(slot => [slot.slotId, slot.payloadId]),
      (source.unattachedVisuals ?? []).map(slot => [slot.slotId, slot.payload.payloadId]));
    assert.deepEqual(view.overlays.map(event => [event.overlayEventId, event.payloadId, event.timing]),
      source.overlayEvents.map(event => [event.id, event.payload.payloadId, event.timing]));
    const payloads = [...view.slots.flatMap(slot => slot.payloadKind === "visual" ? [slot.payloadId] : []),
      ...view.unattached.map(slot => slot.payloadId), ...view.overlays.map(event => event.payloadId)];
    assert.deepEqual(payloads.sort(), inventory([source]).visuals);
    assert.equal(new Set(payloads).size, payloads.length);
    assert.deepEqual(view.supportingItems.map(item => [item.itemId, item.role, item.placement]),
      doc.activeDraft.supportingItems.map(item => [item.id, item.role, item.placement]));
  }
  assert.deepEqual(doc, snapshot);
}

it("generated primary projection reports every owned occurrence on its documented surface", () => {
  for (const seed of propertySeeds()) {
    const doc = generateV2(seed);
    propertyCase("primary projection", seed, doc.activeDraft.blocks.length, () => primary(doc));
  }
}, propertyTimeout());

it("generated sorting sidecar separates row permutations from authored text changes", () => {
  for (const seed of propertySeeds()) {
    const id = freshIds(), pick = prng(seed);
    const first = narration(id, "Café alpha beta", "a", visual(id, seed % 7));
    const middle = standalone(id, "b", seed % 8);
    const last = narration(id, "Gamma delta 📝", "c", visual(id, (seed + 1) % 7));
    const doc = documentOf(id, [first, middle, last]);
    doc.activeDraft.supportingItems.push(citation(id, last));
    if (seed % 2 === 0) doc.stash = [{ id: id(), rows: [standalone(id, "saved", (seed + 2) % 8)], supportingItems: [] }];
    const moved = pick(2) ? first : middle;
    const move: RowEditCommandV2 = { kind: "move_rows", rowIds: [moved.id], destination: { sectionId: null, afterRowId: last.id, beforeRowId: null } };
    const edit: RowEditCommandV2 = { kind: "edit_narration_text", rowId: last.id,
      startOffset: last.text.length, endOffset: last.text.length, insertedText: ` extra${seed}`, editId: id() };
    try {
      valid(doc);
      const snapshot = structuredClone(doc);
      const act = (input: ScriptDocumentV2, command: RowEditCommandV2) => {
        const before = structuredClone(input);
        const result = applyRowEditV2(input, input.rowEditRevision ?? 0, command);
        assert.ok(result.ok, JSON.stringify(result.diagnostics));
        valid(result.document);
        assert.deepEqual(input, before);
        return result.document;
      };
      const ordered = act(doc, move);
      const edited = act(ordered, edit);
      const state = updateSortingProjectionV2(updateSortingProjectionV2(createSortingProjectionV2(doc), doc, ordered, move), ordered, edited, edit);
      const currentSnapshot = structuredClone(edited);
      const stateSnapshot = structuredClone(state);
      // Newly created token IDs depend on the actual edit revision. The
      // selective result must retain that occurrence, not regenerate it.
      const editedRow = edited.activeDraft.blocks.find(block => block.id === last.id);
      assert.ok(editedRow?.type === "narration");
      assert.equal(editedRow.text, last.text + edit.insertedText);
      assert.deepEqual(editedRow.tokens.slice(0, last.tokens.length), last.tokens);
      assert.equal(editedRow.tokens.length, last.tokens.length + 1);
      assert.equal(editedRow.tokens.at(-1)!.value, `extra${seed}`);
      const editOnly = structuredClone(doc);
      editOnly.activeDraft.blocks = doc.activeDraft.blocks.map(block => block.id === last.id ? editedRow : block);
      const order = doc.activeDraft.blocks.filter(block => block.id !== moved.id).map(block => block.id).concat(moved.id);
      for (const mode of ["edits_only", "sorting_only"] as const) {
        const result = projectSortingDocumentV2(state, edited, mode);
        assert.ok(result.ok, JSON.stringify(result.diagnostics));
        valid(result.document);
        const expected = mode === "edits_only" ? editOnly : ordered;
        assert.deepEqual(result.document.activeDraft.blocks.map(block => block.id),
          mode === "edits_only" ? doc.activeDraft.blocks.map(block => block.id) : order);
        assert.deepEqual(inventory(allRows(result.document)), inventory(allRows(expected)));
        assert.deepEqual(result.document.activeDraft.blocks, expected.activeDraft.blocks);
        assert.deepEqual(result.document.activeDraft.supportingItems, expected.activeDraft.supportingItems);
        assert.deepEqual(result.document.stash, expected.stash);
        primary(result.document);
      }
      assert.deepEqual(state, stateSnapshot);
      assert.deepEqual(doc, snapshot);
      assert.deepEqual(edited, currentSnapshot);
    } catch (error) {
      throw new Error(`sorting projection: seed=${seed}; steps=${JSON.stringify([move, edit])}; reproduce with VERA_PROPERTY_SEED=${seed}`, { cause: error });
    }
  }
}, propertyTimeout());

it("an incomplete active row reports a missing sequence rather than inventing occurrences", () => {
  const id = freshIds();
  const source = narration(id, "Uncovered draft words", "a");
  delete source.primaryVisualSequence;
  const doc = documentOf(id, [source]);
  assert.equal(validateScriptDocumentV2(doc).valid, false);
  const view = projectPrimarySequenceV2(doc).rows[0]!;
  assert.equal(view.sequenceId, null);
  assert.equal(view.renderable, false);
  assert.deepEqual([view.slots, view.unattached, view.overlays], [[], [], []]);
  assert.ok(view.diagnostics.some(item => item.code === "PRIMARY_SEQUENCE_MISSING"));
});
