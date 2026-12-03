import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { ScriptDocumentV2, VisualOnlyBlockV2 } from "../src/generated/contracts-v2.js";
import {
  deserializeAuthoringDocumentV2,
  serializeAuthoringDocumentV2,
  validateScriptDocumentV2,
} from "../src/authoring-v2.js";
import { NEW_VISUAL_HOLD_MS, toNarratedPlacementV2 } from "../src/authoring-v2-wordless.js";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

function wall(text: string): VisualOnlyBlockV2 {
  return {
    type: "visual_only", id: id(91001), orderKey: "a", version: 1,
    payload: {
      kind: "visual", payloadId: id(91002), pictureKind: "wall_of_text",
      source: { kind: "wall_of_text", text }, audioPolicy: "mute",
    },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: NEW_VISUAL_HOLD_MS },
  };
}

function fixture(): ScriptDocumentV2 {
  return (JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
  ), "utf8")) as { document: ScriptDocumentV2 }).document;
}

function input(text: string): ScriptDocumentV2 {
  const document = fixture();
  document.activeDraft = { blocks: [wall(text)], supportingItems: [] };
  return document;
}

function expectSchemaRefusal(document: unknown) {
  const result = validateScriptDocumentV2(document);
  expect(result.valid).toBe(false);
  expect(result.diagnostics).toEqual(expect.arrayContaining([
    expect.objectContaining({ code: "SCHEMA_INVALID" }),
  ]));
  expect(deserializeAuthoringDocumentV2(JSON.stringify(document)).ok).toBe(false);
}

describe("Wall of Text schema boundaries", () => {
  it.each([
    "", "  café — 世界 😀\r\n\r\n" + "Long paragraph. ".repeat(300) + "\n",
  ])("round-trips the exact copy (case %#)", (text) => {
    const document = input(text);
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const decoded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(document));
    expect(decoded.ok).toBe(true);
    if (decoded.ok) expect(decoded.document.activeDraft.blocks).toEqual(document.activeDraft.blocks);
  });

  it.each([
    { source: { kind: "intentional_placeholder", text: "other" } },
    { source: { kind: "wall_of_text" } },
    { source: { kind: "wall_of_text", text: "copy", url: "https://example.com" } },
    { pictureKind: "intentional_placeholder", framingPolicy: "contain" },
    { audioPolicy: "quiet" },
    { audioPolicy: "full" },
    { framingPolicy: "contain" },
  ])("rejects incompatible standalone payload (case %#)", (override) => {
    const document = input("copy");
    expect(validateScriptDocumentV2(document).valid).toBe(true);
    const row = wall("copy");
    expectSchemaRefusal({
      ...document,
      activeDraft: { ...document.activeDraft, blocks: [{ ...row, payload: { ...row.payload, ...override } }] },
    });
  });

  it.each(["picture-and-source", "source-only"] as const)(
    "refuses wall on narrated and overlay surfaces (%s)", (variant) => {
      const document = fixture();
      const row = document.activeDraft.blocks[0];
      if (row?.type !== "narration") throw new Error("Expected narration fixture");
      const sequence = row.primaryVisualSequence!;
      const slot = sequence.slots[0]!;
      if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual slot");
      expect(validateScriptDocumentV2(document).valid).toBe(true);
      const payload = {
        ...slot.payload,
        ...(variant === "picture-and-source" ? { pictureKind: "wall_of_text" } : {}),
        source: { kind: "wall_of_text", text: "copy" },
      };
      expectSchemaRefusal({
        ...document,
        activeDraft: { ...document.activeDraft, blocks: [{
          ...row, primaryVisualSequence: { ...sequence, slots: [{ ...slot, payload }] },
        }] },
      });
      const overlay = {
        id: id(91003), version: 1,
        payload: { ...slot.payload, payloadId: id(91004) },
        timing: { kind: "timed", start: { kind: "word", anchor: {
          blockId: row.id, tokenId: row.tokens[0]!.id, affinity: "before",
          quotedWord: row.tokens[0]!.value, anchorVersion: 1,
        } }, durationMs: 20 },
      };
      const withOverlay = (visual: unknown) => ({
        ...document, activeDraft: { ...document.activeDraft, blocks: [{
          ...row, overlayEvents: [{ ...overlay, payload: visual }],
        }] },
      });
      expect(validateScriptDocumentV2(withOverlay(overlay.payload)).valid).toBe(true);
      expectSchemaRefusal(withOverlay({ ...payload, payloadId: id(91004) }));
    },
  );

  it("refuses converting a wall placement to a narrated visual", () => {
    const { payload, visualOnlyTiming } = wall("copy");
    expect(toNarratedPlacementV2({ payload, visualOnlyTiming })).toMatchObject({
      code: "WALL_OF_TEXT_NOT_EXCLUSIVE",
    });
  });
});
