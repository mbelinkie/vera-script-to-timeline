import { randomUUID } from "node:crypto";

import { captureResearchStashItemV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { expect, it } from "vitest";

import { documentContributionFacts, EvidenceLimitError, type ContributionLocation, type ContributionText } from "../src/contribution-evidence-normalize.js";
import { narrationRow, scriptFor } from "./helpers.js";

it("emits no facts for an unchanged document and preserves both snapshots", () => {
  const before = scriptFor(randomUUID(), ["hello world"]);
  const after = structuredClone(before);
  const snapshot = structuredClone(before);
  expect(documentContributionFacts(before, after)).toEqual([]);
  expect(before).toEqual(snapshot);
  expect(after).toEqual(snapshot);
});

function scriptLocation(index: number, collection = "row", parentId: string | null = null): ContributionLocation {
  return { surface: "script", collection, parentId, sectionId: null, index };
}

function stashLocation(index: number, sectionId: string | null = null, parentId: string | null = null): ContributionLocation {
  return { surface: "stash", collection: "row", parentId, sectionId, index };
}

function rowAt(document: ScriptDocumentV2, index = 1): NarrationBlockV2 {
  const row = document.activeDraft.blocks[index];
  if (row?.type !== "narration") throw new Error("Expected a narration fixture");
  return row;
}

function snapshot(row: NarrationBlockV2): ContributionText {
  return { value: row.text, tokens: row.tokens.map(({ id, startOffset, endOffset }) => ({ id, startOffset, endOffset })) };
}

function entity(before: ContributionLocation | null, after: ContributionLocation | null,
  fields: string[], beforeText: ContributionText | null = null, afterText: ContributionText | null = null,
  beforeContentId: string | null = null, afterContentId: string | null = null) {
  return { kind: "entity", fields, before, after, beforeText, afterText, beforeContentId, afterContentId };
}

it("ignores revision metadata, order-key housekeeping and token rekeying", () => {
  const before = scriptFor(randomUUID(), ["hello world"]);
  const after = structuredClone(before);
  const row = rowAt(after);
  row.version += 1;
  row.orderKey = "new";
  row.tokens.forEach((token) => { token.id = randomUUID(); });
  after.rowEditRevision = 42;
  after.liveHeadSequence = 12;
  after.liveStateVector = "new";
  after.liveContentHash = "sha256:" + "b".repeat(64);
  expect(documentContributionFacts(before, after)).toEqual([]);
});

it.each([
  { operation: "insert", text: "hi 😀 blue world", offsets: [[0, 2], [3, 5], [6, 10], [11, 16]], identities: [0, 1, -1, 2] },
  { operation: "remove", text: "hi world", offsets: [[0, 2], [3, 8]], identities: [0, 2] },
  { operation: "replace", text: "hi 😀 earth", offsets: [[0, 2], [3, 5], [6, 11]], identities: [0, 1, -1] },
  { operation: "move", text: "world hi 😀", offsets: [[0, 5], [6, 8], [9, 11]], identities: [2, 0, 1] },
])("records exact UTF-16 row evidence when words $operation", ({ text, offsets, identities }) => {
  const before = scriptFor(randomUUID(), ["hi 😀 world"]);
  const original = rowAt(before);
  const after = structuredClone(before);
  const changed = rowAt(after);
  const freshId = randomUUID();
  changed.text = text;
  changed.tokens = offsets.map(([startOffset, endOffset], index) => ({
    id: identities[index] === -1 ? freshId : original.tokens[identities[index]!]!.id,
    startOffset: startOffset!, endOffset: endOffset!, value: text.slice(startOffset, endOffset),
  }));
  const exactBefore = { value: "hi 😀 world", tokens: [
    { id: original.tokens[0]!.id, startOffset: 0, endOffset: 2 },
    { id: original.tokens[1]!.id, startOffset: 3, endOffset: 5 },
    { id: original.tokens[2]!.id, startOffset: 6, endOffset: 11 },
  ] };
  expect(documentContributionFacts(before, after)).toEqual([{
    semanticId: original.id, targetKind: "script", changeKind: "modified",
    evidence: entity(scriptLocation(1), scriptLocation(1), ["text"], exactBefore, snapshot(changed)),
  }]);
});

it("adds and removes a row and its card without attributing shifted siblings", () => {
  const before = scriptFor(randomUUID(), ["first", "last"]);
  const after = structuredClone(before);
  const added = narrationRow("middle");
  after.activeDraft.blocks.splice(2, 0, added);
  const slot = added.primaryVisualSequence?.slots[0];
  if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a visual card");
  const rowLocation = scriptLocation(2);
  const cardLocation = scriptLocation(0, "visual", added.id);
  expect(documentContributionFacts(before, after)).toEqual([
    { semanticId: added.id, targetKind: "script", changeKind: "added",
      evidence: entity(null, rowLocation, [], null, snapshot(added)) },
    { semanticId: slot.id, targetKind: "script", changeKind: "added",
      evidence: entity(null, cardLocation, [], null, null, null, slot.payload.payloadId) },
  ]);
  expect(documentContributionFacts(after, before)).toEqual([
    { semanticId: added.id, targetKind: "script", changeKind: "removed",
      evidence: { ...entity(rowLocation, null, [], snapshot(added)), beforePrevious: rowAt(before).id } },
    { semanticId: slot.id, targetKind: "script", changeKind: "removed",
      evidence: { ...entity(cardLocation, null, [], null, null, slot.payload.payloadId), beforeKind: "clip" } },
  ]);
});

it("marks both endpoints of an inversion, in stable semantic-ID order, but not the other peers", () => {
  const before = scriptFor(randomUUID(), ["first", "second", "third"]);
  const first = rowAt(before);
  const second = rowAt(before, 2);
  const after = structuredClone(before);
  [after.activeDraft.blocks[1], after.activeDraft.blocks[2]] =
    [after.activeDraft.blocks[2]!, after.activeDraft.blocks[1]!];
  const expected = [
    { semanticId: first.id, targetKind: "script", changeKind: "reordered",
      evidence: entity(scriptLocation(1), scriptLocation(2), ["order"], snapshot(first), snapshot(first)) },
    { semanticId: second.id, targetKind: "script", changeKind: "reordered",
      evidence: entity(scriptLocation(2), scriptLocation(1), ["order"], snapshot(second), snapshot(second)) },
  ].sort((a, b) => a.semanticId < b.semanticId ? -1 : 1);
  expect(documentContributionFacts(before, after)).toEqual(expected);
  rowAt(after).state = "excluded";
  expect(documentContributionFacts(before, after)).toEqual(expected.map((fact) => fact.semanticId === second.id
    ? { ...fact, changeKind: "modified", evidence: { ...fact.evidence, fields: ["state", "order"] } } : fact));
});

it("retains row and card identities across Script and Stash, and tracks section and parent placement", () => {
  const before = scriptFor(randomUUID(), ["park me", "stay"]);
  const parked = rowAt(before);
  const slot = parked.primaryVisualSequence?.slots[0];
  if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a visual card");
  const after = structuredClone(before);
  const row = rowAt(after);
  after.activeDraft.blocks.splice(1, 1);
  after.stash = [{ id: randomUUID(), rows: [row], supportingItems: [] }];
  const text = snapshot(parked);
  const scriptCard = scriptLocation(0, "visual", row.id);
  const stashCard = { ...stashLocation(0, null, row.id), collection: "visual" };
  expect(documentContributionFacts(before, after)).toEqual([
    { semanticId: row.id, targetKind: "stash", changeKind: "moved",
      evidence: { ...entity(scriptLocation(1), stashLocation(0), [], text, text), beforePrevious: before.activeDraft.blocks[0]!.id } },
    { semanticId: slot.id, targetKind: "stash", changeKind: "moved",
      evidence: entity(scriptCard, stashCard, [], null, null, slot.payload.payloadId, slot.payload.payloadId) },
  ]);
  expect(documentContributionFacts(after, before)).toEqual([
    { semanticId: row.id, targetKind: "script", changeKind: "moved",
      evidence: entity(stashLocation(0), scriptLocation(1), [], text, text) },
    { semanticId: slot.id, targetKind: "script", changeKind: "moved",
      evidence: entity(stashCard, scriptCard, [], null, null, slot.payload.payloadId, slot.payload.payloadId) },
  ]);
  const sectioned = structuredClone(after);
  const sectionId = randomUUID();
  sectioned.stashSections = [{ id: sectionId, title: "Later", rowIds: [row.id] }];
  const sectionLocation = { ...stashLocation(0), collection: "section" };
  expect(documentContributionFacts(after, sectioned)).toEqual([
    { semanticId: row.id, targetKind: "stash", changeKind: "moved",
      evidence: entity(stashLocation(0), stashLocation(0, sectionId), [], text, text) },
    { semanticId: sectionId, targetKind: "stash", changeKind: "added",
      evidence: entity(null, sectionLocation, [], null, { value: "Later", tokens: [] }) },
  ]);
  const parent = narrationRow("parent");
  sectioned.stash![0]!.rows.push(parent);
  sectioned.stashSections[0]!.rowIds.unshift(parent.id);
  const nested = structuredClone(sectioned);
  nested.stashOutline = [
    { rowId: parent.id, kind: "row", parentRowId: null, sectionId },
    { rowId: row.id, kind: "row", parentRowId: parent.id, sectionId },
  ];
  expect(documentContributionFacts(sectioned, nested)).toEqual([{
    semanticId: row.id, targetKind: "stash", changeKind: "moved",
    evidence: entity(stashLocation(1, sectionId), stashLocation(0, sectionId, parent.id), [], text, text),
  }]);
  const grouped = structuredClone(sectioned);
  const groupId = randomUUID();
  grouped.stashGroups = [{ id: groupId, rowIds: [parent.id, row.id] }];
  const groupLocation = { ...stashLocation(0), collection: "group" };
  expect(documentContributionFacts(sectioned, grouped)).toEqual([{
    semanticId: groupId, targetKind: "stash", changeKind: "added",
    evidence: entity(null, groupLocation, []),
  }]);
  const reordered = structuredClone(grouped);
  reordered.stashGroups![0]!.rowIds = [row.id, parent.id];
  expect(documentContributionFacts(grouped, reordered)).toEqual([{
    semanticId: groupId, targetKind: "stash", changeKind: "modified",
    evidence: entity(groupLocation, groupLocation, ["rowIds"]),
  }]);
});

it("exposes card field names and local payload IDs, not linked source values", () => {
  const before = scriptFor(randomUUID(), ["card"]);
  const after = structuredClone(before);
  const row = rowAt(after);
  const slot = row.primaryVisualSequence?.slots[0];
  if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a visual card");
  const oldId = slot.payload.payloadId;
  const newId = randomUUID();
  const sourceId = randomUUID();
  slot.payload.framingPolicy = "cover";
  slot.payload.source = { kind: "media_reference", mediaReferenceId: sourceId };
  const location = scriptLocation(0, "visual", row.id);
  expect(documentContributionFacts(before, after)).toEqual([{
    semanticId: slot.id, targetKind: "script", changeKind: "modified",
    evidence: entity(location, location, ["payload.framingPolicy", "payload.source"], null, null, oldId, oldId),
  }]);
  const replacement = structuredClone(after);
  const replaced = rowAt(replacement).primaryVisualSequence?.slots[0];
  if (replaced?.kind !== "content" || replaced.payload.kind !== "visual") throw new Error("Expected a visual card");
  replaced.payload.payloadId = newId;
  expect(documentContributionFacts(after, replacement)).toEqual([{
    semanticId: slot.id, targetKind: "script", changeKind: "modified",
    evidence: entity(location, location, ["payload.payloadId"], null, null, oldId, newId),
  }]);
});

it("redacts a linked Research occurrence, including its changed snapshot", () => {
  const before = scriptFor(randomUUID(), ["hello"]);
  const occurrenceId = randomUUID();
  const captured = captureResearchStashItemV2(before, 0, {
    id: occurrenceId, kind: "still", sectionId: null, noteRowId: null,
    still: { researchProjectId: randomUUID(), itemId: randomUUID(), itemVersion: 1, sourceId: randomUUID(),
      title: "Private snapshot", provenance: { kind: "url", sourceUrl: "https://research.invalid/private",
        inputSha256: "a".repeat(64) },
      original: { versionId: "original-v1", sha256: "b".repeat(64), byteCount: 4096,
        mimeType: "image/png", width: 640, height: 480 } },
  });
  expect(captured.ok, JSON.stringify(captured.diagnostics)).toBe(true);
  const location = { ...stashLocation(0), collection: "research_item" };
  expect(documentContributionFacts(before, captured.document)).toEqual([{
    semanticId: occurrenceId, targetKind: "stash", changeKind: "added", evidence: entity(null, location, []),
  }]);
  const after = structuredClone(captured.document);
  const occurrence = after.stashResearchItems?.[0];
  if (occurrence?.kind !== "still") throw new Error("Expected a still occurrence");
  occurrence.still.title = "Changed private title";
  expect(documentContributionFacts(captured.document, after)).toEqual([{
    semanticId: occurrenceId, targetKind: "stash", changeKind: "modified",
    evidence: entity(location, location, ["still"]),
  }]);
});

it.each(["id", "projectId"] as const)("rejects a mismatched %s even if the content is identical", (key) => {
  const before = scriptFor(randomUUID(), ["hello"]);
  expect(() => documentContributionFacts(before, { ...before, [key]: randomUUID() }))
    .toThrow("Document identity changed");
});

it.each([
  { name: "empty token ID", patch: { id: "" } },
  { name: "negative offset", patch: { startOffset: -1 } },
  { name: "fractional offset", patch: { startOffset: 0.5 } },
  { name: "zero-length interval", patch: { endOffset: 0 } },
  { name: "reversed interval", patch: { startOffset: 3, endOffset: 2 } },
  { name: "out of bounds", patch: { endOffset: 6 } },
])("rejects malformed text evidence: $name", ({ patch }) => {
  const before = scriptFor(randomUUID(), ["hello"]);
  const after = structuredClone(before);
  Object.assign(rowAt(after).tokens[0]!, patch);
  expect(() => documentContributionFacts(before, after)).toThrow("Invalid contribution text interval");
  expect(() => documentContributionFacts(after, before)).toThrow("Invalid contribution text interval");
});

it("rejects invalid token collections and missing or duplicate entity identities", () => {
  const before = scriptFor(randomUUID(), ["hello", "world"]);
  const invalidTokens = structuredClone(before);
  Object.assign(rowAt(invalidTokens), { tokens: {} });
  expect(() => documentContributionFacts(before, invalidTokens)).toThrow("Invalid contribution tokens");
  const missing = structuredClone(before);
  rowAt(missing).id = "";
  expect(() => documentContributionFacts(before, missing)).toThrow("Invalid contribution entity identity");
  const duplicate = structuredClone(before);
  rowAt(duplicate, 2).id = rowAt(duplicate).id;
  expect(() => documentContributionFacts(before, duplicate)).toThrow("Invalid contribution entity identity");
});

it("refuses missing or duplicate Stash placements and duplicate saved rows", () => {
  const before = scriptFor(randomUUID(), ["hello"]);
  const after = structuredClone(before);
  const row = rowAt(after);
  after.activeDraft.blocks.splice(1, 1);
  after.stash = [{ id: randomUUID(), rows: [row], supportingItems: [] }];
  const entry = { rowId: row.id, kind: "row" as const, sectionId: null, parentRowId: null };
  expect(() => documentContributionFacts(before, { ...after, stashOutline: [{ ...entry, rowId: randomUUID() }] }))
    .toThrow("Invalid saved row location");
  expect(() => documentContributionFacts(before, { ...after, stashOutline: [entry, entry] }))
    .toThrow("Invalid saved row location");
  expect(() => documentContributionFacts(before, { ...after, stash: [...after.stash!, ...after.stash!] }))
    .toThrow("Duplicate saved row identity");
  expect(() => documentContributionFacts(before, { ...after, stashOutline: [{ ...entry,
    sectionId: 3 as unknown as string }] })).toThrow("Invalid contribution location");
});

it("accepts exactly 8192 entities per snapshot (including the document), then throws EvidenceLimitError", () => {
  const before = scriptFor(randomUUID(), []);
  before.activeDraft.blocks = Array.from({ length: 8191 }, (_, index) => ({
    type: "section", id: randomUUID(), title: "Section", orderKey: String(index), version: 1,
  }));
  const after = structuredClone(before);
  expect(documentContributionFacts(before, after)).toEqual([]);
  after.activeDraft.blocks.push({ type: "section", id: randomUUID(), title: "Extra", orderKey: "last", version: 1 });
  expect(() => documentContributionFacts(before, after)).toThrow(EvidenceLimitError);
  expect(() => documentContributionFacts(after, before)).toThrow(EvidenceLimitError);
});
