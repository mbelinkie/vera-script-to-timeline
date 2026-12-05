import type { DocumentView, ProjectView } from "@vera/project-documents";
export function readProject(projectId: string | null, sessionProof: string,
  request?: typeof fetch): Promise<{ project: ProjectView; head: DocumentView }>;
