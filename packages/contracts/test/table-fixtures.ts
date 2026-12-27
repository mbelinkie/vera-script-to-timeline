import type { NarrationBlockV2, ScriptDocumentV2, TableValuesV2 } from "@vera/contracts/v2";

/** The accepted EV24 Table .setting hash (#1040). */
export const TABLE_REVISION = "sha256:1fc770b580cb205824a693dee592d7e044764b25e1d58a407fc8d2eb294cb274";

export const tableIds = {
  document: "00000000-0000-4000-8000-0000000a0001",
  project: "00000000-0000-4000-8000-0000000a0002",
  row: "00000000-0000-4000-8000-0000000a0003",
  sequence: "00000000-0000-4000-8000-0000000a0004",
  slot: "00000000-0000-4000-8000-0000000a0005",
  overlay: "00000000-0000-4000-8000-0000000a0006",
  payload: "00000000-0000-4000-8000-0000000a0007",
  graphic: "00000000-0000-4000-8000-0000000a0008",
  revision: "00000000-0000-4000-8000-0000000a0009",
};
/** Tokens: alpha(0) beta(1) gamma(2) delta(3) epsilon(4). The table covers beta..delta. */
export const tokenId = (index: number): string => `00000000-0000-4000-8000-0000000a01${index.toString().padStart(2, "0")}`;
export const rowText = "alpha beta gamma delta epsilon";
const hash = `sha256:${"a".repeat(64)}`;

export function tableRows(columns: number, bodyRows: number): TableValuesV2["tableData"] {
  const header = Array.from({ length: columns }, (_, column) => `Head ${column + 1}`);
  const body = Array.from({ length: bodyRows }, (_, row) =>
    Array.from({ length: columns }, (_, column) => (column === 1 && row === 1 ? "" : `r${row + 1}c${column + 1}`)));
  return [header, ...body] as TableValuesV2["tableData"];
}

export const singleTable = (): TableValuesV2 => ({
  title: "Voting split", tableData: tableRows(3, 5), layout: "single", highlightRows: [2, 5],
  tableTextSize: 60, shrinkToFit: false,
});
export const twoGroupsTable = (): TableValuesV2 => ({
  title: "Final results", tableData: tableRows(3, 26), layout: "two_groups", highlightRows: [1, 26],
  tableTextSize: 60, shrinkToFit: true, columnWidths: [2, 1, 1],
});

export function wordAnchor(index: number, tokens = rowText.split(" ")) {
  return { blockId: tableIds.row, tokenId: tokenId(index), affinity: "before" as const, quotedWord: tokens[index]!, anchorVersion: 1 };
}

export function tableDocument(values: TableValuesV2 | Record<string, unknown> = singleTable()): ScriptDocumentV2 {
  const words = rowText.split(" ");
  let offset = 0;
  const tokens = words.map((value, index) => {
    const token = { id: tokenId(index), value, startOffset: offset, endOffset: offset + value.length };
    offset += value.length + 1;
    return token;
  });
  const row: NarrationBlockV2 = {
    type: "narration", id: tableIds.row, orderKey: "a0", text: rowText, tokens,
    primaryVisualSequence: { id: tableIds.sequence, version: 1, slots: [{
      id: tableIds.slot, kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
    }] },
    overlayEvents: [{
      id: tableIds.overlay,
      payload: { kind: "visual", payloadId: tableIds.payload, pictureKind: "graphic",
        source: { kind: "graphic_revision", graphicId: tableIds.graphic, revisionId: tableIds.revision },
        sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" },
      timing: { kind: "timed",
        start: { kind: "word", anchor: wordAnchor(1) },
        end: { kind: "audible_word_end", anchor: { ...wordAnchor(3), affinity: "after" } } } as never,
      table: { templateRevision: TABLE_REVISION, values: structuredClone(values) as TableValuesV2 },
      version: 1,
    }],
    timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  } as never;
  return {
    schemaVersion: "script-document/v2", id: tableIds.document, projectId: tableIds.project, title: "Table sample",
    activeDraft: { blocks: [row], supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: hash,
  } as never;
}

export function withValues(change: (values: Record<string, unknown>) => void, base: TableValuesV2 = singleTable()): ScriptDocumentV2 {
  const values = structuredClone(base) as unknown as Record<string, unknown>;
  change(values);
  return tableDocument(values);
}
