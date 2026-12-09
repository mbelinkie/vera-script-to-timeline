import type { DocumentView, ProjectView } from "@vera/project-documents";
type HeaderContext = {
  mode: "local" | "account";
  role: "producer" | "editor" | "viewer" | null;
  memberCount: number | null;
};
type LibraryFootageCard = { projectId: string; clipId: string; clipVersion: number; title: string; transcript: string;
  startMs: number | null; endMs: number | null; loggedAt: string | null; scriptCount: number; stashCount: number; mediaUnavailable: true };
type LibraryFootage = { status: "unavailable"; projectId: null; cards: null } |
  { status: "available"; projectId: string; cards: LibraryFootageCard[] };
type SavedProject = { project: ProjectView; head: DocumentView; libraryFootage?: LibraryFootage; libraryStatus?: "empty" | "media" | null };

type ReadOptions = { includeHeaderContext?: boolean; includeLibraryFootage?: boolean; includeLibraryStatus?: boolean; includePictureHeaders?: boolean };
type Receipt = SavedProject & { headerContext?: HeaderContext; pictureHeaders?: Record<string, string> };
export type SessionGet = (path: string) => Promise<Response>;
export function readProjectSession(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: ReadOptions & { includeHeaderContext: true }):
  Promise<{ savedProject: Receipt & { headerContext: HeaderContext }; get: SessionGet }>;
export function readProjectSession(projectId: string | null, sessionProof: string,
  request?: typeof fetch, options?: ReadOptions): Promise<{ savedProject: Receipt; get: SessionGet }>;
export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: ReadOptions & { includeHeaderContext: true }):
  Promise<Receipt & { headerContext: HeaderContext }>;
export function readProject(projectId: string | null, sessionProof: string,
  request?: typeof fetch, options?: ReadOptions): Promise<Receipt>;
