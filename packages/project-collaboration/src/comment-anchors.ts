import { Buffer } from "node:buffer";

import { commentTextRangeV2, type CommentAnchorCaptureV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import type { CommentAnchorResolver } from "@vera/project-documents";
import * as Y from "yjs";

import { captureLiveCommentAnchor, commentDocument, matchesLiveCommentSelection } from "./comment-selection.js";

interface LiveRow {
  live_sequence: string;
  document_revision: string;
  materialized_sequence: string;
  materialization: string;
  state_base64: string;
}
/** Read the same durable head consumed by collaboration writes, before locking the saved document. */
export const liveCommentAnchorResolver: CommentAnchorResolver = async (db, projectId, lock) => {
  const { rows: [row] } = await db.query<LiveRow>(
    "SELECT live_sequence::text,document_revision::text,materialized_sequence::text,materialization,state_base64 " +
      `FROM stt_live_heads WHERE project_id=$1 FOR ${lock === "update" ? "UPDATE" : "SHARE"}`,
    [projectId],
  );
  if (!row) return null;
  const liveSequence = Number(row.live_sequence);
  const documentRevision = Number(row.document_revision);
  let tree: { doc: Y.Doc; document: ScriptDocumentV2 } | undefined;
  function snapshot() {
    if (!tree) {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, Buffer.from(row!.state_base64, "base64"));
      tree = { doc, document: commentDocument(doc) };
    }
    return tree;
  }
  return {
    liveSequence, documentRevision,
    materialized: row.materialization === "current" && row.materialized_sequence === row.live_sequence,
    async capture(anchor, documentId) {
      if (row.materialization !== "current" || row.materialized_sequence !== row.live_sequence) return null;
      const current = snapshot();
      if (current.document.id !== documentId || current.document.projectId !== projectId) return null;
      return await captureLiveCommentAnchor(current.doc, { projectId, documentRevision, liveSequence }, anchor);
    },
    async matchesLockedRange(capture: CommentAnchorCaptureV2, documentId, expectedDocument) {
      const anchor = capture.anchor;
      if (!capture.liveText || anchor.kind !== "text" || capture.projectId !== projectId ||
          capture.liveSequence === undefined || capture.liveSequence > liveSequence) return false;
      const current = snapshot();
      if (current.document.id !== documentId || current.document.projectId !== projectId) return false;
      const liveRow = current.document.activeDraft.blocks.find((block) =>
        block.id === anchor.blockId && block.type === "narration");
      const savedRow = expectedDocument.activeDraft.blocks.find((block) =>
        block.id === anchor.blockId && block.type === "narration");
      if (!liveRow || liveRow.type !== "narration" || !savedRow || savedRow.type !== "narration") return false;
      const liveRange = commentTextRangeV2(liveRow, anchor);
      const savedRange = commentTextRangeV2(savedRow, anchor);
      if (!liveRange || !savedRange || liveRow.text.slice(liveRange.start, liveRange.end) !==
          savedRow.text.slice(savedRange.start, savedRange.end) ||
          JSON.stringify(liveRange.tokens.map(({ id, value }) => ({ id, value }))) !==
          JSON.stringify(savedRange.tokens.map(({ id, value }) => ({ id, value })))) return false;
      return await matchesLiveCommentSelection(current.doc, current.document, anchor, capture.liveText);
    },
    async matches(capture, documentId) {
      if (!capture.liveText || capture.anchor.kind !== "text" || capture.projectId !== projectId ||
          capture.liveSequence === undefined || capture.liveSequence > liveSequence) return false;
      const current = snapshot();
      return current.document.id === documentId && current.document.projectId === projectId &&
        await matchesLiveCommentSelection(current.doc, current.document, capture.anchor, capture.liveText);
    },
  };
};
