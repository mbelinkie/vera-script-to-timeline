import type { DocumentView, ProjectView } from "@vera/project-documents";
type HeaderContext = {
  mode: "local" | "account";
  role: "producer" | "editor" | "researcher" | "viewer" | null;
  memberCount: number | null;
};
type SavedProject = { project: ProjectView; head: DocumentView };

type ReadOptions = { includeHeaderContext?: boolean; includePictureHeaders?: boolean };
type Receipt = SavedProject & { headerContext?: HeaderContext; pictureHeaders?: Record<string, string> };
export type SessionGet = (path: string, options?: { timeoutMs?: number }) => Promise<Response>;
export function readProjectSession(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: ReadOptions & { includeHeaderContext: true }):
  Promise<{ savedProject: Receipt & { headerContext: HeaderContext }; get: SessionGet; actorId: string | null; membershipVersion: number | null; accountAccess: { actorId: string; role: HeaderContext["role"]; membershipVersion: number; admissionGeneration?: string } | null }>;
export function readProjectSession(projectId: string | null, sessionProof: string,
  request?: typeof fetch, options?: ReadOptions): Promise<{ savedProject: Receipt; get: SessionGet }>;
export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: ReadOptions & { includeHeaderContext: true }):
  Promise<Receipt & { headerContext: HeaderContext }>;
export function readProject(projectId: string | null, sessionProof: string,
  request?: typeof fetch, options?: ReadOptions): Promise<Receipt>;
export type ScriptPresenceAccess = {
  projectId: string;
  actorId: string;
  role: "producer" | "editor" | "researcher" | "viewer";
  membershipVersion: number;
  admissionGeneration?: string;
  csrfToken: string;
};
export function readScriptPresenceAccess(projectId: string, expectedActorId: string,
  request?: typeof fetch, signal?: AbortSignal): Promise<ScriptPresenceAccess | null>;
