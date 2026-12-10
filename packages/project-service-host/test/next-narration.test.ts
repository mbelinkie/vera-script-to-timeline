import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { projectPrimarySequenceV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { onCameraTokenIds } from "../browser/next/narration-data.js";

const fixture = new URL("../../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url);

function savedFixture() {
  const { document } = JSON.parse(readFileSync(fixture, "utf8")) as { document: ScriptDocumentV2 };
  const row = document.activeDraft.blocks[0];
  if (!row || row.type !== "narration" || !row.primaryVisualSequence) throw new Error("Expected saved narration sequence");
  const [root, child, returned] = row.primaryVisualSequence.slots;
  if (root?.kind !== "content" || child?.kind !== "content" || returned?.kind !== "return" || !returned.inpoint) {
    throw new Error("Expected saved root, cutaway and return");
  }
  return { document, row, root, child, returned };
}

function expectParity(document: ScriptDocumentV2, row: NarrationBlockV2, expected: string[]) {
  const projected = projectPrimarySequenceV2(document).rows.find(item => item.blockId === row.id);
  if (!projected) throw new Error("Expected canonical row projection");
  const ids = projected.tokens.filter(token => token.hostState === "on_camera").map(token => token.tokenId);
  expect(ids).toEqual(expected);
  expect([...onCameraTokenIds(row)]).toEqual(ids);
}

it("matches canonical primary coverage for saved visual root, camera cutaway, and visual return, ignoring overlays", () => {
  const { document, row } = savedFixture();
  expectParity(document, row, [row.tokens[1]!.id]);
});

it("matches canonical coverage for a camera root interrupted by a visual and then returned to camera", () => {
  const { document, row, root, child, returned } = savedFixture();
  [root.payload, child.payload] = [child.payload, root.payload];
  expectParity(document, row, [row.tokens[0]!.id, row.tokens[2]!.id]);
  returned.inpoint = { ...returned.inpoint!, affinity: "after" };
  expectParity(document, row, [row.tokens[0]!.id]);
  returned.inpoint = null;
  expectParity(document, row, [row.tokens[0]!.id]);
});

it("matches canonical sequential boundaries and audible-word-end affinity", () => {
  const { document, row, root, child } = savedFixture();
  [root.payload, child.payload] = [child.payload, root.payload];
  child.relation = { kind: "sequential" };
  child.boundaryBefore = {
    kind: "audible_word_end",
    anchor: { blockId: row.id, tokenId: row.tokens[1]!.id, quotedWord: row.tokens[1]!.value,
      affinity: "after", anchorVersion: 1 },
  };
  row.primaryVisualSequence!.slots = [root, child];
  expectParity(document, row, [row.tokens[0]!.id, row.tokens[1]!.id]);
});
