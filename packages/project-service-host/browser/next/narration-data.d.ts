import type { DirectionBlock, NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import type { WordBoundaryAnchorV2 } from "@vera/contracts/authoring-v2";
type TextRow = NarrationBlockV2 | DirectionBlock;
export type NarrationRun = { kind: "narration" | "on-camera" | "direction"; text: string; tokenId?: string };
export function spokenBoundary(row: NarrationBlockV2, anchor: WordBoundaryAnchorV2 | null | undefined): number | null;
export function onCameraTokenIds(row: TextRow): Set<string>;
export function narrationRuns(row: TextRow, camera?: ReadonlySet<string>): NarrationRun[];
export function savedNarrationRows(document: ScriptDocumentV2): TextRow[];
