import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { expect, it } from "vitest";
import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { bracketEndpoints } from "../browser/next/z22-data.js";

const fixture = new URL("../../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url);
function saved() {
  const { document } = JSON.parse(readFileSync(fixture, "utf8")) as { document: ScriptDocumentV2 };
  const row = document.activeDraft.blocks[0];
  if (row?.type !== "narration" || !row.primaryVisualSequence) throw new Error("Expected narration");
  const [root, child, returned] = row.primaryVisualSequence.slots;
  if (root?.kind !== "content" || child?.kind !== "content" || returned?.kind !== "return" || !returned.inpoint) {
    throw new Error("Expected root, cutaway and return");
  }
  return { document, row, root, child, returned };
}
function parity(document: ScriptDocumentV2, row: NarrationBlockV2, renderable: boolean) {
  const projected = projectPrimarySequenceV2(document).rows.find(item => item.blockId === row.id);
  expect(projected?.renderable, JSON.stringify(projected?.diagnostics)).toBe(renderable);
  const actual = bracketEndpoints(row);
  expect(actual).toEqual(renderable ? projected!.brackets : []);
  return actual;
}

it("spans a visual across its camera cutaway and real return, not the overlay", () => {
  const { document, row, root } = saved();
  expect(parity(document, row, true)).toEqual([{
    slotId: root.id, payloadId: root.payload.kind === "on_camera" ? null : root.payload.payloadId,
    startTokenIndex: 0, endTokenIndexExclusive: 3,
    startTokenId: row.tokens[0]!.id, lastTokenId: row.tokens[2]!.id,
  }]);
});

it("projects camera root and visual cutaway; return affinity changes the inclusive end", () => {
  const { document, row, root, child, returned } = saved();
  [root.payload, child.payload] = [child.payload, root.payload];
  expect(parity(document, row, true).map(item => item.slotId)).toEqual([child.id]);
  returned.inpoint = { ...returned.inpoint!, affinity: "after" };
  expect(parity(document, row, true)[0]?.lastTokenId).toBe(row.tokens[2]!.id);
});

it("keeps separate visual occurrences with shared media and skips zero-word appearances", () => {
  const { document, row, root, child, returned } = saved();
  if (root.payload.kind !== "visual") throw new Error("Expected visual");
  child.payload = { ...root.payload, payloadId: randomUUID() };
  expect(parity(document, row, true).map(item => item.slotId)).toEqual([root.id, child.id]);
  child.relation = { kind: "sequential" };
  child.boundaryBefore = { kind: "audible_word_end", anchor: {
    blockId: row.id, tokenId: row.tokens[2]!.id, quotedWord: row.tokens[2]!.value,
    affinity: "after", anchorVersion: 1,
  } };
  row.primaryVisualSequence!.slots = [root, child];
  expect(parity(document, row, true).map(item => item.slotId)).toEqual([root.id]);
  // Missing cutaway return is not an inferred range.
  child.relation = { kind: "cutaway", parentSlotId: root.id };
  child.boundaryBefore = { kind: "spoken_word", anchor: {
    ...returned.inpoint!, affinity: "before", tokenId: row.tokens[1]!.id, quotedWord: row.tokens[1]!.value,
  } };
  parity(document, row, false);
});

it("refuses nonrenderable returns, stale anchors, duplicates and reversed boundaries", () => {
  for (const change of ["missing", "wrong-parent", "stale", "duplicate", "reverse"] as const) {
    const { document, row, root, child, returned } = saved();
    if (change === "missing") returned.inpoint = null;
    if (change === "wrong-parent") returned.parentSlotId = randomUUID();
    if (change === "stale" && child.boundaryBefore.kind === "spoken_word") child.boundaryBefore.anchor.tokenId = randomUUID();
    if (change === "duplicate") child.id = root.id;
    if (change === "reverse") returned.inpoint = { ...returned.inpoint!, tokenId: row.tokens[0]!.id, quotedWord: row.tokens[0]!.value };
    parity(document, row, false);
  }
});

it("includes undefined visual coverage and refuses duplicate payload identity", () => {
  const { document, row, root, child } = saved();
  if (root.payload.kind !== "visual") throw new Error("Expected visual");
  child.payload = { kind: "undefined", payloadId: randomUUID(), description: "Need to find" };
  expect(parity(document, row, true).map(item => item.slotId)).toEqual([root.id, child.id]);
  child.payload.payloadId = root.payload.payloadId;
  parity(document, row, false);
});

it("does not bracket all-camera, excluded, direction or zero-word rows", () => {
  const { document, row, root, child } = saved();
  root.payload = child.payload;
  row.primaryVisualSequence!.slots = [root];
  expect(parity(document, row, true)).toEqual([]);
  row.state = "excluded";
  expect(projectPrimarySequenceV2(document).rows).toEqual([]);
  expect(bracketEndpoints(row)).toEqual([]);
  row.state = "active";
  row.plainDirection = true;
  expect(bracketEndpoints(row)).toEqual([]);
  delete row.plainDirection;
  row.text = "";
  row.tokens = [];
  row.overlayEvents = [];
  expect(parity(document, row, true)).toEqual([]);
});
