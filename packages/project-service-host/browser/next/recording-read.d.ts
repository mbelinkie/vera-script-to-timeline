import type { PresenterStatusView } from "@vera/project-documents";

type Request = (path: string) => Promise<Response>;
type Saved = { project: { projectId: string } };
type RecordingRead = {
  readonly status: PresenterStatusView | null;
  readonly failed: boolean;
  readonly wait: number | null;
  readonly count: number | null;
  readonly revision: number | null;
  refresh(request?: Request): Promise<void>;
  subscribe(listener: () => void): () => void;
};

export function keepRecordingRead(saved: Saved, read: RecordingRead): void;
export function recordingRead(saved?: Saved | null): RecordingRead | undefined;
export function startRecordingRead(get: Request, projectId: string): RecordingRead;
