import { expect } from "vitest";
import { validateScriptDocumentV2 } from "../../src/authoring-v2-validation.js";
import type { NarrationBlockV2, ScriptDocumentV2, ContentSlot } from "../../src/generated/contracts-v2.js";

export const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

/** Small independent fixture: brackets mark semantic directions, offsets are UTF-16. */
export function rowOf(n: number, text: string): NarrationBlockV2 {
  const base = n * 10_000;
  const tokens: NarrationBlockV2["tokens"] = [];
  let direction = false;
  for (const m of text.matchAll(/\[|\]|[^\s[\]]+/gu)) {
    if (m[0] === "[") { direction = true; continue; }
    if (m[0] === "]") { direction = false; continue; }
    tokens.push({
      id: id(base + 100 + tokens.length), value: m[0], startOffset: m.index,
      endOffset: m.index + m[0].length, ...(direction ? { spoken: false } : {}),
    });
  }
  return {
    type: "narration", id: id(base + 1), orderKey: `row-${n}`, text, tokens,
    primaryVisualSequence: {
      id: id(base + 2), version: 1, slots: [{
        id: id(base + 3), kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
        playoutPolicy: "match_structural_interval", version: 1,
      }],
    },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
}

export function docOf(...blocks: ScriptDocumentV2["activeDraft"]["blocks"]): ScriptDocumentV2 {
  return {
    schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Row edit examples",
    activeDraft: { blocks, supportingItems: [] }, ideaOutline: [], extras: [], liveHeadSequence: 0,
    liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
  };
}

export function still(n: number, label: string): ContentSlot {
  return {
    id: id(n), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
    payload: {
      kind: "visual", payloadId: id(n + 1), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: label }, sourceUsage: null,
      audioPolicy: "mute", framingPolicy: "contain",
    },
    playoutPolicy: "match_structural_interval", version: 1,
  };
}

export function assertValid(doc: ScriptDocumentV2) {
  const validation = validateScriptDocumentV2(doc);
  expect(validation.valid, JSON.stringify(validation.diagnostics)).toBe(true);
}

export function assertTokens(row: NarrationBlockV2) {
  for (const token of row.tokens) expect(row.text.slice(token.startOffset, token.endOffset)).toBe(token.value);
  expect(new Set(row.tokens.map(t => t.id)).size).toBe(row.tokens.length);
}

export const ids = (row: NarrationBlockV2) => row.tokens.map(t => t.id);
export const narration = (doc: ScriptDocumentV2) =>
  doc.activeDraft.blocks.filter((b): b is NarrationBlockV2 => b.type === "narration");
