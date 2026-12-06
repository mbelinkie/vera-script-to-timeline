import type { DocumentView, ProjectView } from "@vera/project-documents";
type HeaderContext = {
  mode: "local" | "account";
  role: "producer" | "editor" | "viewer" | null;
  memberCount: number | null;
};
type SavedProject = { project: ProjectView; head: DocumentView };

export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: { includeHeaderContext: true }):
  Promise<SavedProject & { headerContext: HeaderContext }>;
export function readProject(projectId: string | null, sessionProof: string,
  request?: typeof fetch, options?: { includeHeaderContext?: boolean }):
  Promise<SavedProject & { headerContext?: HeaderContext }>;
