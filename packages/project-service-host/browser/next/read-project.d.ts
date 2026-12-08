import type { DocumentView, ProjectView } from "@vera/project-documents";
import type { CommentEvidenceView } from "./z22-data.js";
type HeaderContext = {
  mode: "local" | "account";
  role: "producer" | "editor" | "viewer" | null;
  memberCount: number | null;
};
type SavedProject = { project: ProjectView; head: DocumentView };

export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: { includeHeaderContext: true; includeCommentContext: true }):
  Promise<SavedProject & { headerContext: HeaderContext; commentView: CommentEvidenceView | null }>;
export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: { includeHeaderContext: true; includeCommentContext?: boolean }):
  Promise<SavedProject & { headerContext: HeaderContext; commentView?: CommentEvidenceView | null }>;
export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: { includeCommentContext: true; includeHeaderContext?: boolean }):
  Promise<SavedProject & { headerContext?: HeaderContext; commentView: CommentEvidenceView | null }>;
export function readProject(projectId: string | null, sessionProof: string,
  request?: typeof fetch, options?: { includeHeaderContext?: boolean; includeCommentContext?: boolean; includePictureHeaders?: boolean }):
  Promise<SavedProject & { headerContext?: HeaderContext; commentView?: CommentEvidenceView | null;
    pictureHeaders?: Record<string, string> }>;
