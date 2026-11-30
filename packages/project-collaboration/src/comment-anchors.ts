import { Buffer } from "node:buffer";

import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import type { CommentAnchorResolver } from "@vera/project-documents";
import * as Y from "yjs";

import { commentDocument, matchesLiveCommentSelection } from "./comment-selection.js";

interface LiveRow {
  live_sequence: string;
  document_revision: string;
  materialized_sequence: string;
  materialization: string;
  state_base64: string;
}

/** Read the same durable head consumed by collaboration writes, before locking the saved document. */
export const liveCommentAnchorResolver: CommentAnchorResolver = async (db, projectId) => {
  const { rows: [row] } = await db.query<LiveRow>(
    "SELECT live_sequence::text,document_revision::text,materialized_sequence::text,materialization,state_base64 " +
      "FROM stt_live_heads WHERE project_id=$1 FOR SHARE",
    [projectId],
  );
  if (!row) return null;
  const liveSequence = Number(row.live_sequence);
  const documentRevision = Number(row.document_revision);
  let tree: { doc: Y.Doc; document: ScriptDocumentV2 } | undefined;
  return {
    liveSequence, documentRevision,
    materialized: row.materialization === "current" && row.materialized_sequence === row.live_sequence,
    async matches(capture, documentId) {
      if (!capture.liveText || capture.anchor.kind !== "text" || capture.projectId !== projectId ||
          capture.liveSequence === undefined || capture.liveSequence > liveSequence) return false;
      if (!tree) {
        const doc = new Y.Doc();
        Y.applyUpdate(doc, Buffer.from(row.state_base64, "base64"));
        tree = { doc, document: commentDocument(doc) };
      }
      return tree.document.id === documentId && tree.document.projectId === projectId &&
        await matchesLiveCommentSelection(tree.doc, tree.document, capture.anchor, capture.liveText);
    },
  };
};
