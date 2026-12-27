import type { ContentSlot, NarrationBlockV2, ScriptDocumentV2, WordInpointAnchor } from "@vera/contracts/v2";

export const id = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;

export function rowOf(text = "one two one three", rowId = 10): NarrationBlockV2 {
  const tokens = [...text.matchAll(/[^\s[\]]+/gu)].map((match, i) => ({
    id: id(rowId * 100 + i), value: match[0],
    startOffset: match.index, endOffset: match.index + match[0].length,
  }));
  const slot: ContentSlot = {
    id: id(rowId * 100 + 90), kind: "content", relation: { kind: "base" },
    boundaryBefore: { kind: "row_start" },
    payload: { kind: "on_camera", presenterChoiceId: null },
    playoutPolicy: "match_structural_interval", version: 1,
  };
  return {
    type: "narration", id: id(rowId), orderKey: `a${rowId}`,
    text, tokens, primaryVisualSequence: { id: id(rowId * 100 + 91), version: 1, slots: [slot] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
}
export function docOf(...blocks: ScriptDocumentV2["activeDraft"]["blocks"]): ScriptDocumentV2 {
  return {
    schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Helper examples",
    activeDraft: { blocks, supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
  };
}
export function anchor(row: NarrationBlockV2, i: number): WordInpointAnchor {
  const token = row.tokens[i]!;
  return { blockId: row.id, tokenId: token.id, quotedWord: token.value, affinity: "before", anchorVersion: 1 };
}
export function clipRow(rowId: number): NarrationBlockV2 {
  const row = rowOf("one two", rowId);
  const slot = row.primaryVisualSequence!.slots[0] as ContentSlot;
  slot.payload = {
    kind: "visual", payloadId: id(rowId * 100 + 92), pictureKind: "clip",
    source: { kind: "media_reference", mediaReferenceId: id(rowId * 100 + 93) },
    sourceUsage: { sourceInFrame: 0 }, audioPolicy: "mute", framingPolicy: "contain",
  };
  return row;
}
