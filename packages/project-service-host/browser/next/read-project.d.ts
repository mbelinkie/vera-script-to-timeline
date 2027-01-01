import type { DocumentView, ProjectView } from "@vera/project-documents";
type AuthoringRole = "producer" | "editor" | "researcher" | "viewer";
type HeaderContext = {
  mode: "local" | "account";
  role: AuthoringRole | null;
  memberCount: number | null;
  accountName?: string;
  accountEmail?: string;
  downtimeEditorPath?: string;
};
type SavedProject = { project: ProjectView; head: DocumentView };

type ReadOptions = { includeHeaderContext?: boolean; includePictureHeaders?: boolean };
type Receipt = SavedProject & { headerContext?: HeaderContext; pictureHeaders?: Record<string, string> };
export type SessionGet = (path: string, options?: { timeoutMs?: number }) => Promise<Response>;
export function readProjectSession(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: ReadOptions & { includeHeaderContext: true }):
  Promise<{ savedProject: Receipt & { headerContext: HeaderContext }; get: SessionGet; actorId: string | null; membershipVersion: number | null; accountAccess: { actorId: string; role: AuthoringRole; membershipVersion: number; admissionGeneration?: string; displayName?: string; roleChangedBy?: string } | null; sharedCatalog?: true; youtubeComments?: true }>;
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
  role: AuthoringRole;
  membershipVersion: number;
  admissionGeneration?: string;
  csrfToken: string;
  displayName?: string;
  roleChangedBy?: string;
};
export function readScriptPresenceAccess(projectId: string, expectedActorId: string,
  request?: typeof fetch, signal?: AbortSignal): Promise<ScriptPresenceAccess | null>;
