import { validateScriptDocumentV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { expect } from "vitest";

import { duplicateExtrasRows, type ExtrasDuplicateCommand } from "../src/extras-duplicate.js";
import { applyExtrasStorageOperation } from "../src/extras-operations.js";
import { extrasDocumentFor } from "./helpers.js";

export const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
export function allocator() {
  let next = 100000;
  return () => id(next++);
}

export function direction(n: number) {
  return { type: "direction" as const, id: id(n), orderKey: `peer-${n}`,
    text: "Peer direction", buildBehavior: "none" as const, version: 1 };
}

export function valid(document: ScriptDocumentV2) {
  const result = validateScriptDocumentV2(document);
  expect(result.valid, JSON.stringify(result.diagnostics)).toBe(true);
}

export function parkedFixture() {
  const { document, rowId, sectionId } = extrasDocumentFor(id(501));
  const row = document.activeDraft.blocks[1] as NarrationBlockV2;
  const token = row.tokens[0]!;
  const range = { blockId: row.id, startTokenId: token.id, endTokenId: token.id,
    startAffinity: "before" as const, endAffinity: "after" as const, quotedText: token.value, anchorVersion: 1 };
  row.annotations = [{ id: id(601), kind: "performance_note", range: structuredClone(range),
    value: "context", includeInPrompter: false, version: 1 }];
  row.performanceBeats = [{ id: id(602), range: structuredClone(range), version: 1 }];
  const left = direction(701), right = direction(702);
  document.activeDraft.blocks.splice(1, 0, left);
  document.activeDraft.blocks.push(right);
  valid(document);
  const parked = applyExtrasStorageOperation(document, { kind: "stash_rows", rowIds: [rowId], bundleId: id(503) });
  expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
  valid(parked.document);
  const command: ExtrasDuplicateCommand = { kind: "duplicate_stash_rows", rowIds: [rowId],
    destination: { sectionId, afterRowId: left.id, beforeRowId: right.id } };
  return { original: document, before: parked.document, command, left, right };
}

export function duplicateFixture() {
  const fixture = parkedFixture();
  const result = duplicateExtrasRows(fixture.before, fixture.command, allocator());
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  valid(result.document);
  const clone = result.document.activeDraft.blocks[2] as NarrationBlockV2;
  expect(clone.type).toBe("narration");
  return { ...fixture, after: result.document, clone };
}
