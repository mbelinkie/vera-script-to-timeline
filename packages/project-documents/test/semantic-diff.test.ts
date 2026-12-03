import { randomUUID } from "node:crypto";

import type { NarrationBlockV2, ScriptDocumentV2, SupportingItemV2 } from "@vera/contracts/v2";
import { describe, expect, it } from "vitest";

import { applyExtrasStorageOperation } from "../src/extras-operations.js";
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
  // The row crossed the second heading, so that heading is reported as moved too.
  expect(changes).toHaveLength(6);
  expect(changes.find((change) => change.entityId === secondSection.id)).toMatchObject(
    { surface: "draft_block", kind: "reordered", moved: true, fields: [] });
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
    [{ entityId: destination.id, kind: "reordered", moved: true, fields: [] }],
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

it("reports a single row crossing several neighbors as one move", () => {
  const before = documentFor(randomUUID());
  const [a, b, c, d] = [narration(), narration(), narration(), narration()] as const;
  before.activeDraft.blocks = [a, b, c, d];
  const after = { ...before, activeDraft: { ...before.activeDraft, blocks: [d, a, b, c] } };
  expect(compareStructuredDocuments(before, after)).toMatchObject([
    { entityId: d.id, kind: "reordered", moved: true, fields: [] },
  ]);
});

it("treats an inserted or removed heading as context for rows that stay in order", () => {
  const before = documentFor(randomUUID());
  const [a, b, c] = [narration(), narration(), narration()] as const;
  const section = { type: "section" as const, id: randomUUID(), title: "New section", orderKey: "a", version: 1 };
  before.activeDraft.blocks = [a, b, c];
  const after = { ...before, activeDraft: { ...before.activeDraft, blocks: [a, section, b, c] } };
  expect(compareStructuredDocuments(before, after)).toMatchObject([
    { entityId: section.id, kind: "added", moved: false },
  ]);
  expect(compareStructuredDocuments(after, before)).toMatchObject([
    { entityId: section.id, kind: "removed", moved: false },
  ]);
});

it("follows a Stash round trip by row and supporting item identity", () => {
  const draft = documentFor(randomUUID());
  const row = narration();
  const token = row.tokens[0]!;
  row.annotations = [{
    id: randomUUID(), kind: "performance_note", includeInPrompter: false, value: "Read softly", version: 1,
    range: { blockId: row.id, startTokenId: token.id, endTokenId: token.id,
      startAffinity: "before", endAffinity: "after", quotedText: token.value, anchorVersion: 1 },
  }];
  const citation: SupportingItemV2 = { ...supporting(), placement: { kind: "point", anchor: {
    kind: "word", anchor: { blockId: row.id, tokenId: token.id,
      affinity: "before", quotedWord: token.value, anchorVersion: 1 },
  } } };
  draft.activeDraft.blocks = [row];
  draft.activeDraft.supportingItems = [citation];
  const bundleId = randomUUID();
  const parked = applyExtrasStorageOperation(draft, { kind: "stash_rows", rowIds: [row.id], bundleId });
  expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
  const restored = applyExtrasStorageOperation(parked.document, { kind: "restore_stash", bundleId,
    destination: { sectionId: null, afterRowId: null, beforeRowId: null } });
  expect(restored.ok, JSON.stringify(restored.diagnostics)).toBe(true);

  const compare = (before: ScriptDocumentV2, after: ScriptDocumentV2) => {
    const changes = compareStructuredDocuments(before, after);
    expect(changes.find((change) => change.surface === "document")?.fields ?? []).not.toContain("stash");
    return changes.filter((change) => change.surface !== "document");
  };
  const inStash = { location: { collection: "stash", parentId: bundleId, index: 0 } };
  const inDraft = { location: { collection: "rows", parentId: null, index: 0 } };
  const inSupport = { location: { collection: "supportingItems", parentId: draft.id, index: 0 } };
  expect(compare(draft, parked.document)).toMatchObject([
    { entityId: row.id, kind: "reordered", moved: true, before: inDraft, after: inStash },
    { entityId: citation.id, kind: "reordered", moved: true, before: inSupport, after: inStash },
  ]);
  expect(compare(parked.document, restored.document)).toMatchObject([
    { entityId: row.id, moved: true, before: inStash, after: inDraft },
    { entityId: citation.id, moved: true, before: inStash, after: inSupport },
  ]);

  const edited = structuredClone(parked.document);
  const stashedRow = edited.stash![0]!.rows[0];
  if (stashedRow.type !== "narration") throw new Error("Expected stashed narration.");
  stashedRow.annotations![0]!.value = "Read firmly";
  expect(compareStructuredDocuments(parked.document, edited)).toMatchObject([
    { entityId: row.annotations[0]!.id, surface: "anchor", kind: "modified", moved: false, fields: ["value"],
      before: { location: { parentId: row.id }, value: { value: "Read softly" } },
      after: { location: { parentId: row.id }, value: { value: "Read firmly" } } },
  ]);
});

describe("structured heading and cue comparison", () => {
  const heading = (title: string) =>
    ({ type: "section" as const, id: randomUUID(), title, orderKey: "a", version: 1 });
  const withBlocks = (document: ScriptDocumentV2, blocks: ScriptDocumentV2["activeDraft"]["blocks"]) =>
    ({ ...document, activeDraft: { ...document.activeDraft, blocks } });
  const moves = (before: ScriptDocumentV2, after: ScriptDocumentV2) =>
    compareStructuredDocuments(before, after).filter((change) => change.moved).map((change) => change.entityId);

  it("reports a retained heading dragged across rows", () => {
    const before = documentFor(randomUUID());
    const [a, b, c] = [narration(), narration(), narration()] as const;
    const s = heading("S");
    const start = withBlocks(before, [a, s, b, c]);
    expect(moves(start, withBlocks(before, [a, b, s, c]))).toContain(s.id);
    const front = withBlocks(before, [s, a]);
    expect(moves(front, withBlocks(before, [a, s]))).toContain(s.id);
  });

  it("keeps rows in their section when whole sections swap", () => {
    const before = documentFor(randomUUID());
    const [a, b, c] = [narration(), narration(), narration()] as const;
    const [s1, s2] = [heading("One"), heading("Two")] as const;
    const changes = compareStructuredDocuments(withBlocks(before, [s1, a, s2, b, c]),
      withBlocks(before, [s2, b, c, s1, a]));
    expect(changes.filter(({ surface, moved }) => surface === "draft_block" && moved)
      .map(({ entityId }) => entityId).filter((id) => [a.id, b.id, c.id].some((row) => row === id))).toEqual([]);
    expect(changes.some(({ entityId, moved }) => moved && (entityId === s1.id || entityId === s2.id))).toBe(true);
  });

  it("reports a retimed and a removed audio cue by stable identity", () => {
    const before = documentFor(randomUUID());
    const [a, b] = [narration(), narration()] as const;
    const source = { mediaReferenceId: randomUUID(), artifactId: randomUUID(), artifactVersion: 1,
      contentHash: `sha256:${"a".repeat(64)}` };
    const kept = { id: randomUUID(), startRowId: a.id, endRowId: a.id, source, settings: {} };
    const dropped = { id: randomUUID(), startRowId: a.id, endRowId: b.id, source, settings: {} };
    const start = { ...withBlocks(before, [a, b]), rowAudioSpans: [kept, dropped] };
    const after = { ...start, rowAudioSpans: [{ ...kept, endRowId: b.id }] };
    expect(compareStructuredDocuments(start, after).filter(({ surface }) => surface === "audio_cue"))
      .toMatchObject([
        { entityId: kept.id, kind: "modified", moved: false, fields: ["endRowId"],
          before: { location: { collection: "rowAudioSpans", index: 0 } },
          after: { value: { endRowId: b.id } } },
        { entityId: dropped.id, kind: "removed", moved: false, after: null },
      ].sort((x, y) => (x.entityId < y.entityId ? -1 : 1)));
  });
});
