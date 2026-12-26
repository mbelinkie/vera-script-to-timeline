import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { describe, expect, it } from "vitest";

import { duplicateExtrasRows, type ExtrasDuplicateCommand } from "../src/extras-duplicate.js";
import { allocator, id, parkedFixture, valid } from "./extras-direct-fixture.js";

function refuse(document: ScriptDocumentV2, command: ExtrasDuplicateCommand, code: string, allocate = allocator()) {
  const bytes = JSON.stringify(document);
  const result = duplicateExtrasRows(document, command, allocate);
  expect(result.ok).toBe(false);
  expect(result.diagnostics.map((item) => item.code)).toEqual([code]);
  expect(result.document).toBe(document);
  expect(JSON.stringify(document)).toBe(bytes);
}

describe("direct Extras duplication", () => {
  it("copies exact owned content and rekeys every internal reference, not external sources", () => {
    const { before, command } = parkedFixture();
    const bytes = JSON.stringify(before);
    const source = before.stash![0]!.rows[0] as NarrationBlockV2;
    const citation = before.stash![0]!.supportingItems[0]!;
    const result = duplicateExtrasRows(before, command, allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const clone = result.document.activeDraft.blocks[2] as NarrationBlockV2;
    const slot = source.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected fixture footage");
    // Independent inventory for this specific fixture, in allocator order.
    const owned = [source.id, ...source.tokens.map((token) => token.id),
      source.annotations![0]!.id, source.performanceBeats![0]!.id,
      source.primaryVisualSequence!.id, slot.id, slot.payload.payloadId, citation.id];
    const expectedRow = structuredClone(source);
    delete expectedRow.stashOrigin;
    const rekey = (value: unknown): unknown => {
      if (typeof value === "string") {
        const index = owned.indexOf(value);
        return index < 0 ? value : id(100000 + index);
      }
      if (Array.isArray(value)) return value.map(rekey);
      if (value !== null && typeof value === "object") return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [key, rekey(child)]));
      return value;
    };
    expect(clone).toEqual(rekey(expectedRow));
    expect(result.document.activeDraft.supportingItems).toEqual([rekey(citation)]);
    expect(result.document.activeDraft.blocks.map((block) => block.id)).toEqual([
      command.destination.sectionId, command.destination.afterRowId, id(100000), command.destination.beforeRowId,
    ]);
    expect(result.document.stash).toEqual(before.stash);
    expect(result.document.stashOutline).toEqual(before.stashOutline);
    expect(result.document.rowEditRevision).toBe(before.rowEditRevision! + 1);
    expect(JSON.stringify(before)).toBe(bytes);
    valid(result.document);
  });

  it("refuses an empty typed selection rather than throwing", () => {
    const { before, command } = parkedFixture();
    refuse(before, { ...command, rowIds: [] }, "ROW_SELECTION_INVALID");
  });

  it("refuses missing or repeated rows, stale gap and exhausted revision without allocating", () => {
    const { before, command } = parkedFixture();
    const never = () => { throw new Error("Unexpected allocation"); };
    refuse(before, { ...command, rowIds: [id(909)] }, "ROW_SELECTION_INVALID", never);
    refuse(before, { ...command, rowIds: [...command.rowIds, ...command.rowIds] }, "ROW_SELECTION_INVALID", never);
    refuse(before, { ...command, destination: { ...command.destination, beforeRowId: null } }, "ROW_DESTINATION_INVALID", never);
    refuse({ ...before, rowEditRevision: Number.MAX_SAFE_INTEGER }, command, "ROW_REVISION_STALE", never);
  });

  it("refuses source, external media, repeated and invalid allocation IDs atomically", () => {
    const { before, command } = parkedFixture();
    const row = before.stash![0]!.rows[0] as NarrationBlockV2;
    const slot = row.primaryVisualSequence!.slots[0]!;
    if (slot.kind !== "content" || slot.payload.kind !== "visual" ||
        slot.payload.source.kind !== "media_reference") throw new Error("Expected fixture footage");
    for (const collision of [row.id, slot.payload.source.mediaReferenceId, id(100000), "invalid"]) {
      refuse(before, command, "EXTRAS_DUPLICATE_ID_COLLISION", () => collision);
    }
    refuse(before, command, "EXTRAS_DUPLICATE_REVIEW_REQUIRED", () => { throw new Error("allocator unavailable"); });
  });
});

describe("duplicate within Stash", () => {
  it("keeps Draft and original bundle intact; inserts a fresh row and rekeyed citation below the original", () => {
    const { before, command } = parkedFixture();
    const original = before.stash![0]!;
    const result = duplicateExtrasRows(before, { kind: "duplicate_within_stash", rowIds: command.rowIds }, allocator());
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.activeDraft).toEqual(before.activeDraft);
    expect(result.document.stash![0]).toEqual(original);
    const copy = result.document.stash![1]!;
    expect(copy.id).not.toBe(original.id);
    expect(copy.rows[0]!.id).toBe(id(100000));
    expect(copy.originalGap).toEqual(original.originalGap);
    expect(copy.supportingItems[0]!.id).not.toBe(original.supportingItems[0]!.id);
    expect(result.document.stashOutline!.map(entry => entry.rowId)).toEqual([original.rows[0]!.id, copy.rows[0]!.id]);
    valid(result.document);
  });
});
