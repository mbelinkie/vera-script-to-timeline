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
type SavedProject = { project: ProjectView; head: DocumentView; libraryFootage?: LibraryFootage; libraryStatus?: "empty" | "media" | null };
type CommentPanelView = { projectId: string; documentRevision: number; commentRevision: number;
  groups: {key: string; title: string; count: number; items: {id: string; target: string; status: string; snippet: string; meta: string; aria: string}[]}[] };

export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: { includeHeaderContext: true; includeCommentContext: true; includeCommentPanel?: boolean; includeLibraryFootage?: boolean; includeLibraryStatus?: boolean }):
  Promise<SavedProject & { headerContext: HeaderContext; commentView: CommentEvidenceView | null; commentPanelView?: CommentPanelView | null }>;
export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: { includeHeaderContext: true; includeCommentContext?: boolean; includeCommentPanel?: boolean; includeLibraryFootage?: boolean; includeLibraryStatus?: boolean }):
  Promise<SavedProject & { headerContext: HeaderContext; commentView?: CommentEvidenceView | null; commentPanelView?: CommentPanelView | null }>;
export function readProject(projectId: string | null, sessionProof: string,
  request: typeof fetch | undefined, options: { includeCommentContext: true; includeHeaderContext?: boolean; includeCommentPanel?: boolean; includeLibraryFootage?: boolean; includeLibraryStatus?: boolean }):
  Promise<SavedProject & { headerContext?: HeaderContext; commentView: CommentEvidenceView | null; commentPanelView?: CommentPanelView | null }>;
export function readProject(projectId: string | null, sessionProof: string,
  request?: typeof fetch, options?: { includeHeaderContext?: boolean; includeCommentContext?: boolean; includeCommentPanel?: boolean; includeLibraryFootage?: boolean; includeLibraryStatus?: boolean; includePictureHeaders?: boolean }):
  Promise<SavedProject & { headerContext?: HeaderContext; commentView?: CommentEvidenceView | null; commentPanelView?: CommentPanelView | null;
    pictureHeaders?: Record<string, string> }>;
