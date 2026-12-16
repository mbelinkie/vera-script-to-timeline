import assert from "node:assert/strict";
import { it } from "vitest";
import { applyRowEditV2, createRowEditSessionV2, serializeAuthoringDocumentV2, type RowEditCommandV2 } from "../src/authoring-v2-rows.js";
import { applyVisualSequenceEditV2 } from "../src/authoring-v2-edits.js";
import { projectPrimarySequenceV2 } from "../src/authoring-v2-projection.js";
import { validateScriptDocumentV2 } from "../src/authoring-v2-validation.js";
import type { VisualSequenceEditCommandV2 } from "../src/authoring-v2.js";
import type { NarrationBlockV2, ScriptDocumentV2 } from "../src/generated/contracts-v2.js";
import { citation, documentOf, freshIds, narration, prng, visual, wordAnchor } from "./support/generate-v2.js";
import { propertySeeds, propertyTimeout } from "./support/property-v2.js";
import { allRows, inventory } from "./support/v2-edit-steps.js";

function valid(doc: ScriptDocumentV2) {
  const result = validateScriptDocumentV2(doc);
  assert.ok(result.valid, JSON.stringify(result.diagnostics));
}
function saved(doc: ScriptDocumentV2): ScriptDocumentV2 {
  return JSON.parse(serializeAuthoringDocumentV2(doc)) as ScriptDocumentV2;
}
function row(doc: ScriptDocumentV2, id: string): NarrationBlockV2 {
  const found = doc.activeDraft.blocks.find(block => block.id === id);
  assert.ok(found?.type === "narration");
  return found;
}
function revisionOnly(doc: ScriptDocumentV2, original: ScriptDocumentV2) {
  const copy = saved(doc);
  if (original.rowEditRevision === undefined) delete copy.rowEditRevision;
  else copy.rowEditRevision = original.rowEditRevision;
  return copy;
}
function act(doc: ScriptDocumentV2, command: RowEditCommandV2) {
  const snapshot = structuredClone(doc);
  const result = applyRowEditV2(doc, doc.rowEditRevision ?? 0, command);
  assert.deepEqual(doc, snapshot);
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  valid(result.document);
  return result.document;
}
function visualAct(doc: ScriptDocumentV2, command: VisualSequenceEditCommandV2) {
  const snapshot = structuredClone(doc);
  assert.ok("blockId" in command);
  const result = applyVisualSequenceEditV2(doc, row(doc, command.blockId).primaryVisualSequence!.version, command);
  assert.deepEqual(doc, snapshot);
  assert.ok(result.ok, JSON.stringify(result.diagnostics));
  valid(result.document);
  return result.document;
}
// Each pair is its own minimal dependent trace: dropping the first action
// leaves the second without its target, so it cannot reproduce the invariant.
function pair(seed: number, label: string, steps: unknown[], run: () => void) {
  try { run(); }
  catch (error) {
    throw new Error(`inverse ${label}: seed=${seed}; steps=${JSON.stringify(steps)}; reproduce with VERA_PROPERTY_SEED=${seed}`, { cause: error });
  }
}
function fixture(seed: number) {
  const id = freshIds();
  const pick = prng(seed);
  const words = ["Café", "alpha", "📝", "delta", "echo", "foxtrot", "golf", "hotel", "india", "juliet"];
  const source = narration(id, words.slice(0, 6 + pick(5)).join(" "), "a", visual(id, seed % 7));
  const at = 1 + pick(2);
  const sequence = source.primaryVisualSequence!;
  sequence.slots.push({ id: id(), kind: "content", relation: { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: wordAnchor(source, at) },
    payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1 });
  const neighbor = narration(id, "Keep neighboring words.", "b", visual(id, (seed + 1) % 7));
  const doc = documentOf(id, [source, neighbor]);
  doc.activeDraft.supportingItems.push(citation(id, source));
  if (seed % 3 === 0) doc.rowEditRevision = seed % 13;
  valid(doc);
  return { doc, source, neighbor, at, id, pick };
}

it("generated exact session split/join and ordinary selected-word join conserve authored content", () => {
  for (const seed of propertySeeds()) {
    const { doc, source, at, id, pick } = fixture(seed);
    const cut = seed % 3 === 0 && at > 1 ? at - 1 : at + pick(source.tokens.length - at);
    const newRowId = id();
    const split: RowEditCommandV2 = { kind: "split_row", rowId: source.id, newRowId, at: { beforeTokenId: source.tokens[cut]!.id } };
    const reverse: RowEditCommandV2 = { kind: "join_rows", rowId: newRowId, direction: "previous", words: null };
    const original = saved(doc);
    pair(seed, "session", [split, reverse], () => {
      const session = createRowEditSessionV2(doc);
      const separated = session.apply(split);
      assert.ok(separated.ok, JSON.stringify(separated.diagnostics));
      valid(separated.document);
      assert.deepEqual(inventory(allRows(separated.document)), inventory(allRows(doc)));
      const joined = session.apply(reverse);
      assert.ok(joined.ok, JSON.stringify(joined.diagnostics));
      valid(joined.document);
      assert.equal(joined.document.rowEditRevision, (doc.rowEditRevision ?? 0) + 2);
      assert.deepEqual(revisionOnly(joined.document, doc), original);
      assert.deepEqual(doc, original);
    });
    const ordinary: RowEditCommandV2 = { ...reverse, words: { startTokenId: source.tokens[cut]!.id, endTokenId: source.tokens.at(-1)!.id } };
    pair(seed, "ordinary", [split, ordinary], () => {
      const separated = act(doc, split);
      const joined = act(separated, ordinary);
      assert.deepEqual(inventory(allRows(joined)), inventory(allRows(doc)));
      const restored = row(joined, source.id);
      assert.equal(restored.text, source.text);
      assert.deepEqual(restored.tokens, source.tokens);
      assert.deepEqual(joined.activeDraft.blocks.map(block => block.id), doc.activeDraft.blocks.map(block => block.id));
      assert.deepEqual(joined.activeDraft.supportingItems, doc.activeDraft.supportingItems);
      assert.deepEqual(restored.primaryVisualSequence!.slots.filter(slot => slot.kind === "content" && slot.payload.kind === "visual").map(slot => slot.kind === "content" && slot.payload),
        source.primaryVisualSequence!.slots.filter(slot => slot.kind === "content" && slot.payload.kind === "visual").map(slot => slot.kind === "content" && slot.payload));
    });
  }
}, propertyTimeout());

it("generated Stash and original-gap restore preserve the entire authored document", () => {
  for (const seed of propertySeeds()) {
    const { doc, source, neighbor, id } = fixture(seed);
    const bundleId = id();
    const stash: RowEditCommandV2 = { kind: "stash_rows", rowIds: [source.id], bundleId };
    const destination = { sectionId: null, afterRowId: null, beforeRowId: neighbor.id };
    const restore: RowEditCommandV2 = { kind: "restore_stash", bundleId, destination };
    pair(seed, "stash", [stash, restore], () => {
      const parked = act(doc, stash);
      const bundle = parked.stash!.find(item => item.id === bundleId)!;
      assert.deepEqual(bundle.originalGap, destination);
      assert.deepEqual(bundle.rows, [source]);
      assert.deepEqual(bundle.supportingItems, doc.activeDraft.supportingItems);
      const returned = act(parked, restore);
      assert.equal(returned.rowEditRevision, (doc.rowEditRevision ?? 0) + 2);
      const normalized = revisionOnly(returned, doc);
      // Restore preserves an explicitly empty Stash array after removing the
      // last bundle. No authored content is represented by that array.
      if (normalized.stash?.length === 0 && doc.stash === undefined) delete normalized.stash;
      assert.deepEqual(normalized, saved(doc));
    });
  }
}, propertyTimeout());

it("generated add/delete over uncovered On Camera restores authored visuals and word coverage", () => {
  for (const seed of propertySeeds()) {
    const { doc, source, at, id, pick } = fixture(seed);
    const start = at + pick(source.tokens.length - at);
    const end = start + pick(source.tokens.length - start);
    const slotId = id(), payloadId = id();
    const add: VisualSequenceEditCommandV2 = { kind: "add_visual_on_selection", blockId: source.id, slotId, payloadId,
      startTokenId: source.tokens[start]!.id, endTokenId: source.tokens[end]!.id, visualType: seed % 2 ? "need_to_find" : "onscreen_placeholder" };
    const remove: VisualSequenceEditCommandV2 = { kind: "delete_visual", blockId: source.id, slotId };
    pair(seed, "visual", [add, remove], () => {
      const added = visualAct(doc, add);
      assert.deepEqual(inventory(allRows(added)).visuals, [...inventory(allRows(doc)).visuals, payloadId].sort());
      const restored = visualAct(added, remove);
      assert.deepEqual(inventory(allRows(restored)), inventory(allRows(doc)));
      const before = source.primaryVisualSequence!, after = row(restored, source.id).primaryVisualSequence!;
      assert.equal(after.id, before.id);
      assert.equal(after.version, before.version + 2);
      const oldVisual = before.slots[0]!, newVisual = after.slots[0]!;
      assert.ok(newVisual.version >= oldVisual.version);
      assert.deepEqual({ ...newVisual, version: oldVisual.version }, oldVisual);
      const coverage = (value: ScriptDocumentV2) => projectPrimarySequenceV2(value).rows.find(item => item.blockId === source.id)!.tokens
        .map(token => [token.tokenId, token.text, token.payloadId, token.hostState]);
      assert.deepEqual(coverage(restored), coverage(doc));
      const normalized = saved(restored);
      const normalizedRow = row(normalized, source.id);
      // Coverage reconstruction may allocate a deterministic On Camera slot
      // and bump slot versions. Verify the complete geometry/payload first,
      // then normalize only those non-authored identities and edit versions.
      assert.equal(after.slots.length, before.slots.length);
      const oldCamera = before.slots[1]!, newCamera = after.slots[1]!;
      assert.ok(oldCamera.kind === "content" && oldCamera.payload.kind === "on_camera");
      assert.ok(newCamera.kind === "content" && newCamera.payload.kind === "on_camera");
      assert.ok(oldCamera.boundaryBefore.kind === "spoken_word" && newCamera.boundaryBefore.kind === "spoken_word");
      assert.ok(newCamera.boundaryBefore.anchor.anchorVersion >= 1);
      assert.deepEqual({ ...newCamera, id: oldCamera.id, version: oldCamera.version,
        boundaryBefore: { ...newCamera.boundaryBefore, anchor: { ...newCamera.boundaryBefore.anchor,
          anchorVersion: oldCamera.boundaryBefore.anchor.anchorVersion } } }, oldCamera);
      assert.ok(newCamera.version >= 1);
      if (newCamera.id !== oldCamera.id) {
        const repeated = visualAct(visualAct(doc, add), remove);
        assert.equal(row(repeated, source.id).primaryVisualSequence!.slots[1]!.id, newCamera.id);
      }
      normalizedRow.primaryVisualSequence = structuredClone(before);
      assert.deepEqual(normalized, saved(doc));
    });
  }
}, propertyTimeout());

it("an intervening edit prevents a session join from restoring the split snapshot", () => {
  const { doc, source, neighbor, id } = fixture(1);
  const newRowId = id();
  const session = createRowEditSessionV2(doc);
  const separated = session.apply({ kind: "split_row", rowId: source.id, newRowId,
    at: { beforeTokenId: source.tokens[3]!.id } });
  assert.ok(separated.ok, JSON.stringify(separated.diagnostics));
  const changed = session.apply({ kind: "edit_narration_text", rowId: neighbor.id,
    startOffset: neighbor.text.length, endOffset: neighbor.text.length, insertedText: " changed", editId: id() });
  assert.ok(changed.ok, JSON.stringify(changed.diagnostics));
  const joined = session.apply({ kind: "join_rows", rowId: newRowId, direction: "previous", words: null });
  assert.ok(joined.ok, JSON.stringify(joined.diagnostics));
  valid(joined.document);
  const seam = source.tokens[3]!.startOffset;
  assert.equal(row(joined.document, source.id).text, source.text.slice(0, seam - 1) + "\n" + source.text.slice(seam));
  assert.deepEqual(row(joined.document, source.id).tokens.map(token => token.id), source.tokens.map(token => token.id));
  assert.deepEqual(row(joined.document, neighbor.id), row(changed.document, neighbor.id));
  assert.deepEqual(inventory(allRows(joined.document)), inventory(allRows(changed.document)));
});

it("deleting the last visual is explicitly not the add/delete inverse", () => {
  const id = freshIds();
  const source = narration(id, "One two three", "a");
  const doc = documentOf(id, [source]);
  const slotId = id(), payloadId = id();
  const added = visualAct(doc, { kind: "add_visual_on_selection", blockId: source.id, slotId, payloadId,
    startTokenId: source.tokens[0]!.id, endTokenId: source.tokens.at(-1)!.id, visualType: "need_to_find" });
  const removed = visualAct(added, { kind: "delete_visual", blockId: source.id, slotId });
  const slot = row(removed, source.id).primaryVisualSequence!.slots[0]!;
  assert.ok(slot.kind === "content" && slot.payload.kind === "undefined");
  assert.notEqual(slot.payload.payloadId, payloadId);
  assert.deepEqual(inventory(allRows(removed)).tokens, inventory(allRows(doc)).tokens);
});
