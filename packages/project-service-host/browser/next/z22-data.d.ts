import type { NarrationBlockV2 } from "@vera/contracts/v2";
import type { ProjectedBracketV2 } from "@vera/contracts/authoring-v2";

export type TextThread = {
  id: string;
  resolved: boolean;
  attachment: {
    status: "attached" | "stale";
    anchor: { kind: "text"; blockId: string; startTokenId: string; endTokenId: string };
    tokens: { id: string; value: string }[];
  };
};
export type CommentEvidenceView = {
  projectId: string;
  documentRevision: number;
  commentRevision: number;
  threads: TextThread[];
};
type Head = { projectId: string; revision: number };
type TextRange = { threadId: string; start: number; end: number; tokenIds: string[] };
export function matchingCommentView(view: unknown, head: Head): CommentEvidenceView | null;
export function textAttachmentRange(row: NarrationBlockV2, thread: unknown): TextRange | null;
export function commentRanges(row: NarrationBlockV2, view: unknown, head: Head): TextRange[];
export function bracketEndpoints(row: NarrationBlockV2): ProjectedBracketV2[];
export function joinedBracketSlots(row: NarrationBlockV2): Set<string>;
