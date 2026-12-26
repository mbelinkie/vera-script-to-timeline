import type { ContentSlot, ScriptDocumentV2 } from "@vera/contracts/v2";
import type { PresenterRecordingEntryV2 } from "@vera/contracts/presenter-recording-status";

type Row = ScriptDocumentV2["activeDraft"]["blocks"][number];
type ReturnCard = {
  slotId: string;
  kind: "on_camera" | "undefined" | "visual";
  compact: boolean;
  framing: "wide" | "tight" | null;
  humanOrdinal: number | null;
  startTokenIndex: number;
  endTokenIndexExclusive: number;
};
type ProjectedRow = { blockId: string; renderable: boolean; cards: ReturnCard[] };
type CompactReturn = Pick<ReturnCard, "slotId" | "kind" | "framing" | "humanOrdinal"> & {
  key: string;
  rowId: string;
  start: number;
  end: number;
  payload: ContentSlot["payload"];
};
type MissingPicture = Pick<PresenterRecordingEntryV2, "startTokenId" | "endTokenId" | "hasTakes" | "cutaway">;
type Revision = { revision: number; digest: string };
type Saved = {
  project: { projectId: string };
  head: Revision & { document: { id: string; activeDraft: { blocks: Row[] } } };
};

export function projectReturnCards(row: Row, blocks?: Row[]): ProjectedRow;
export function compactReturns(row: Row, projectedRow?: ProjectedRow): CompactReturn[];
export function compactReturnsWithRecording(saved: Saved, rowId: string, editState?: (Revision & { save: string }) | null):
  (CompactReturn & { missingPicture?: MissingPicture[] })[];
export function eligibleVisualRow(row: Row): boolean;
