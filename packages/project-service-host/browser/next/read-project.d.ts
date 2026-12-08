import type { DocumentView, ProjectView } from "@vera/project-documents";
import type { CommentEvidenceView } from "./z22-data.js";
type HeaderContext = {
  mode: "local" | "account";
  role: "producer" | "editor" | "viewer" | null;
  memberCount: number | null;
};
type LibraryFootageCard = { projectId: string; clipId: string; clipVersion: number; title: string; transcript: string;
  startMs: number | null; endMs: number | null; loggedAt: string | null; scriptCount: number; stashCount: number; mediaUnavailable: true };
type LibraryFootage = { status: "unavailable"; projectId: null; cards: null } |
  { status: "available"; projectId: string; cards: LibraryFootageCard[] };
type SavedProject = { project: ProjectView; head: DocumentView; libraryFootage?: LibraryFootage };

export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: { includeHeaderContext: true; includeLibraryFootage?: boolean; includeCommentContext: true }):
  Promise<SavedProject & { headerContext: HeaderContext; commentView: CommentEvidenceView | null }>;
export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: { includeHeaderContext: true; includeLibraryFootage?: boolean; includeCommentContext?: boolean }):
  Promise<SavedProject & { headerContext: HeaderContext; commentView?: CommentEvidenceView | null }>;
export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: { includeCommentContext: true; includeLibraryFootage?: boolean; includeHeaderContext?: boolean }):
  Promise<SavedProject & { headerContext?: HeaderContext; commentView: CommentEvidenceView | null }>;
export function readProject(projectId: string | null, sessionProof: string,
  request?: typeof fetch, options?: { includeHeaderContext?: boolean; includeLibraryFootage?: boolean; includeCommentContext?: boolean }):
  Promise<SavedProject & { headerContext?: HeaderContext; commentView?: CommentEvidenceView | null }>;
