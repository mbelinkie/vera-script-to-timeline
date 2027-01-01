import type { CheckpointSummary, CheckpointView, DocumentRevisionView, DocumentComparisonView } from "@vera/project-documents";

interface Selection {
  projectId: string;
  checkpoint: CheckpointSummary | CheckpointView;
  savedHead: number | null;
  checkpoints?: readonly (CheckpointSummary | CheckpointView)[];
}
interface Reads {
  getRevision(projectId: string, revision: number): Promise<DocumentRevisionView>;
  compareRevisions(projectId: string, fromRevision: number, toRevision: number): Promise<DocumentComparisonView>;
}
export { loadHistoryComparison } from "./history-comparison-model.js";
export function mountHistoryCompare(options: Selection & Reads & {root: HTMLElement}): {
  ready: Promise<void>;
  select(selection: Selection): Promise<void>;
  destroy(): void;
};
