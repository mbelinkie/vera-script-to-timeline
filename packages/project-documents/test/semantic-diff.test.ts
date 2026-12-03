import { randomUUID } from "node:crypto";

import type { NarrationBlockV2, SupportingItemV2 } from "@vera/contracts/v2";
import { describe, expect, it } from "vitest";

import { compareDocuments, compareStructuredDocuments } from "../src/semantic-diff.js";
import { documentFor } from "./helpers.js";

function narration(id = randomUUID()): NarrationBlockV2 {
  return {
    type: "narration", id, orderKey: "a0", text: "Hello",
    tokens: [{ id: randomUUID(), value: "Hello", startOffset: 0, endOffset: 5 }],
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{
      id: randomUUID(), kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval", version: 1,
    }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
}

function supporting(id = randomUUID()): SupportingItemV2 {
  return { id, version: 1, orderKey: "a0", role: "citation", content: "Source",
    placement: { kind: "unplaced", reason: "Awaiting authoring" } };
}

describe("deterministic typed semantic comparison", () => {
  it("ignores collaboration head evidence and reserved empty Ideas/Extras", () => {
    const before = documentFor(randomUUID());
    expect(compareDocuments(before, { ...before, liveHeadSequence: 99,
      liveStateVector: "YQ==", liveContentHash: `sha256:${"b".repeat(64)}` })).toEqual([]);
    expect(compareDocuments(before, { ...before, title: "New" })).toEqual([
      { surface: "document", entityId: before.id, kind: "modified", fields: ["title"] },
    ]);
  });

  it("sorts typed document, row and support edits by surface and stable ID", () => {
    const baseline = documentFor(randomUUID());
    const reordered = narration("00000000-0000-4000-8000-000000000001");
    const edited = narration("00000000-0000-4000-8000-000000000002");
    const removed = narration("00000000-0000-4000-8000-000000000004");
    const added = narration("00000000-0000-4000-8000-000000000003");
    const note = supporting();
    const before = { ...baseline, activeDraft: {
      blocks: [removed, edited, reordered], supportingItems: [note],
    } };
    const after = { ...baseline, title: "New title", activeDraft: {
      blocks: [added, { ...edited, text: "Hi", tokens: [{ ...edited.tokens[0]!, value: "Hi", endOffset: 2 }] },
        { ...reordered, orderKey: "z9" }],
      supportingItems: [{ ...note, content: "Revised", placement: { kind: "unplaced" as const, reason: "Unknown" } }],
    } };
    expect(compareDocuments(before, after)).toEqual([
      { surface: "document", entityId: baseline.id, kind: "modified", fields: ["title"] },
      { surface: "draft_block", entityId: reordered.id, kind: "reordered", fields: ["orderKey"] },
      { surface: "draft_block", entityId: edited.id, kind: "modified", fields: ["text", "tokens"] },
      { surface: "draft_block", entityId: added.id, kind: "added", fields: [] },
      { surface: "draft_block", entityId: removed.id, kind: "removed", fields: [] },
      { surface: "supporting_item", entityId: note.id, kind: "modified", fields: ["content", "placement"] },
    ]);
    expect(compareDocuments(after, after)).toEqual([]);
  });

  it("uses canonical object-key comparisons but preserves unresolved typed values", () => {
    const baseline = documentFor(randomUUID());
    const note = supporting();
    const before = { ...baseline, activeDraft: { blocks: [], supportingItems: [
      { ...note, placement: { kind: "unplaced" as const, reason: "Unresolved" } },
    ] } };
    const reorderedKeys = { ...baseline, activeDraft: { blocks: [], supportingItems: [
      { ...note, placement: { reason: "Unresolved", kind: "unplaced" as const } },
    ] } };
    expect(compareDocuments(before, reorderedKeys)).toEqual([]);
    const changed = { ...reorderedKeys, activeDraft: { blocks: [], supportingItems: [
      { ...note, placement: { kind: "unplaced" as const, reason: "Still missing" } },
    ] } };
    expect(compareDocuments(before, changed)).toEqual([
      { surface: "supporting_item", entityId: note.id, kind: "modified", fields: ["placement"] },
    ]);
  });

  it("reports only retained blocks whose relative order changes, in stable ID order", () => {
    const baseline = documentFor(randomUUID());
    const a = { ...narration("00000000-0000-4000-8000-000000000003"), orderKey: "a" };
    const b = { ...narration("00000000-0000-4000-8000-000000000001"), orderKey: "b" };
    const c = { ...narration("00000000-0000-4000-8000-000000000002"), orderKey: "c" };
    const inserted = narration("00000000-0000-4000-8000-000000000004");
    const snapshot = (blocks: NarrationBlockV2[]) => ({
      ...baseline, activeDraft: { blocks, supportingItems: [] },
    });
    const before = snapshot([a, b, c]);
    const swapped = snapshot([b, a, c]);
    const expected = [b, a].map(({ id }) => ({
      surface: "draft_block", entityId: id, kind: "reordered", fields: ["order"],
    }));
    expect(compareDocuments(before, swapped)).toEqual(expected);
    expect(compareDocuments(swapped, before)).toEqual(expected);
    expect(compareDocuments(before, snapshot([a, inserted, b, c]))).toEqual([
      { surface: "draft_block", entityId: inserted.id, kind: "added", fields: [] },
    ]);
    expect(compareDocuments(before, snapshot([a, c]))).toEqual([
      { surface: "draft_block", entityId: b.id, kind: "removed", fields: [] },
    ]);
    expect(compareDocuments(before, snapshot([b, inserted, a]))).toEqual([
      expected[0],
      { surface: "draft_block", entityId: c.id, kind: "removed", fields: [] },
      expected[1],
      { surface: "draft_block", entityId: inserted.id, kind: "added", fields: [] },
    ]);
    expect(compareDocuments(before, snapshot([b, { ...a, orderKey: "z", version: 2 }, c]))).toEqual([
      expected[0],
      { surface: "draft_block", entityId: a.id, kind: "modified", fields: ["order", "orderKey", "version"] },
    ]);
  });

  it("identifies a nested typed visual edit without emitting a generic JSON patch", () => {
    const baseline = documentFor(randomUUID());
    const row = narration();
    const original = { ...baseline, activeDraft: { blocks: [row], supportingItems: [] } };
    const altered = { ...row, primaryVisualSequence: {
      ...row.primaryVisualSequence!, slots: [{
        ...row.primaryVisualSequence!.slots[0]!,
        payload: { kind: "on_camera" as const, presenterChoiceId: randomUUID() },
      }],
    } };
    expect(compareDocuments(original, { ...original, activeDraft: {
      blocks: [altered], supportingItems: [],
    } })).toEqual([
      { surface: "draft_block", entityId: row.id, kind: "modified", fields: ["primaryVisualSequence"] },
    ]);
  });

  it("refuses foreign identity and duplicate semantic row IDs", () => {
    const a = documentFor(randomUUID());
    expect(() => compareDocuments(a, documentFor(randomUUID()))).toThrow();
    expect(() => compareDocuments(a, { ...a, id: randomUUID() })).toThrow();
    const row = narration();
    expect(() => compareDocuments({ ...a, activeDraft: { blocks: [row, row], supportingItems: [] } }, a))
      .toThrow("Duplicate semantic identity");
  });
});

it("preserves stable locations and values across mixed checkpoint edits", () => {
  const before = documentFor(randomUUID());
  const firstSection = { type: "section" as const, id: randomUUID(), title: "First", orderKey: "a", version: 1 };
  const secondSection = { ...firstSection, id: randomUUID(), title: "Second", orderKey: "b" };
  const row = narration();
  const destination = narration();
  const removed = narration();
  const citation = supporting();
  row.overlayEvents.push({
    id: randomUUID(), version: 1,
    payload: { kind: "visual", payloadId: randomUUID(), pictureKind: "clip",
      source: { kind: "media_reference", mediaReferenceId: randomUUID() }, sourceUsage: null, audioPolicy: "mute" },
    timing: { kind: "timed", durationMs: 1000, start: { kind: "word", anchor: {
      blockId: row.id, tokenId: row.tokens[0]!.id, affinity: "before", quotedWord: "Hello", anchorVersion: 1,
    } } },
  });
  before.activeDraft.blocks = [firstSection, row, removed, secondSection, destination];
  before.activeDraft.supportingItems = [citation];

  const after = structuredClone(before);
  const moved = structuredClone(row);
  moved.text = "Changed";
  moved.tokens[0] = { ...moved.tokens[0]!, value: "Changed", endOffset: 7 };
  const [visual] = moved.overlayEvents.splice(0);
  const newSource = { kind: "media_reference" as const, mediaReferenceId: randomUUID() };
  const newTiming = { kind: "timed" as const, durationMs: 1800, start: { kind: "word" as const, anchor: {
    blockId: destination.id, tokenId: destination.tokens[0]!.id,
    affinity: "before" as const, quotedWord: "Hello", anchorVersion: 1,
  } } };
  after.activeDraft.blocks = [firstSection, secondSection, moved, { ...destination, overlayEvents: [
    { ...visual!, payload: { ...visual!.payload, source: newSource }, timing: newTiming },
  ] }];
  after.activeDraft.supportingItems = [];

  const changes = compareStructuredDocuments(before, after);
  expect(changes).toHaveLength(5);
  expect(changes.find((change) => change.entityId === row.id)).toMatchObject({
    surface: "draft_block", kind: "modified", moved: true, fields: ["text", "tokens"],
    before: { location: { parentId: firstSection.id }, value: { text: "Hello" } },
    after: { location: { parentId: secondSection.id }, value: { text: "Changed" } },
  });
  expect(changes.find((change) => change.entityId === visual!.payload.payloadId)).toMatchObject({
    surface: "visual", kind: "modified", moved: true, fields: ["payload", "timing"],
    before: { location: { parentId: row.id }, value: visual },
    after: { location: { parentId: destination.id }, value: { payload: { source: newSource }, timing: newTiming } },
  });
  for (const id of [removed.id, removed.primaryVisualSequence!.slots[0]!.id, citation.id]) {
    expect(changes.find((change) => change.entityId === id)).toMatchObject({
      kind: "removed", moved: false, before: { value: { id } }, after: null,
    });
  }
  expect(compareStructuredDocuments(before, after)).toEqual(changes);
  expect(compareStructuredDocuments(after, after)).toEqual([]);

  const reordered = { ...after, activeDraft: { ...after.activeDraft,
    blocks: [firstSection, secondSection, after.activeDraft.blocks[3]!, moved] } };
  expect(compareStructuredDocuments(after, reordered)).toMatchObject(
    Array.from({ length: 2 }, () => ({ kind: "reordered", moved: true, fields: [] })),
  );
});

it("keeps attached clip properties and tracks a visual moving to another primary slot", () => {
  const before = documentFor(randomUUID());
  const row = narration();
  const sequence = row.primaryVisualSequence!;
  const camera = sequence.slots[0]!;
  if (camera.kind !== "content") throw new Error("Expected a content slot.");
  const payload = { kind: "visual" as const, payloadId: randomUUID(), pictureKind: "clip" as const,
    source: { kind: "media_reference" as const, mediaReferenceId: randomUUID() }, sourceUsage: null,
    audioPolicy: "mute" as const };
  const second = { ...camera, id: randomUUID(), payload };
  sequence.slots.push(second);
  row.attachedFootage = { clip: {
    id: randomUUID(), type: "visual_only", orderKey: "a", version: 1,
    payload: { ...payload, payloadId: randomUUID() }, visualOnlyTiming: { kind: "visual_only" },
    stashChecklist: { completed: false, manualRevision: 0 },
  } };
  before.activeDraft.blocks = [row];

  const revised = structuredClone(row);
  revised.primaryVisualSequence!.slots = [{ ...camera, payload }, { ...second, payload: camera.payload }];
  revised.attachedFootage!.clip.stashChecklist = { completed: true, manualRevision: 1 };
  const after = { ...before, activeDraft: { ...before.activeDraft, blocks: [revised] } };
  const changes = compareStructuredDocuments(before, after);
  expect(changes.find((change) => change.entityId === payload.payloadId)).toMatchObject({
    moved: true, before: { location: { slotId: second.id } }, after: { location: { slotId: camera.id } },
  });
  expect(changes.find((change) => change.entityId === row.id)).toMatchObject({
    fields: ["attachedFootage"],
    before: { value: { attachedFootage: { clip: { stashChecklist: { completed: false } } } } },
    after: { value: { attachedFootage: { clip: { stashChecklist: { completed: true } } } } },
  });
});
