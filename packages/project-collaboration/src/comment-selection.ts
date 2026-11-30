import {
  MAX_LIVE_COMMENT_TEXT_UNITS, commentTextRangeV2,
  type CommentAnchorCaptureV2, type CommentAnchorV2,
} from "@vera/contracts/authoring-v2-comments";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import * as Y from "yjs";

import { characterKey, findDraftRowText, readRoot } from "./tree.js";

type LiveTextEvidence = NonNullable<CommentAnchorCaptureV2["liveText"]>;
type TextAnchor = Extract<CommentAnchorV2, { kind: "text" }>;
type LiveBasis = { projectId: string; documentRevision: number; liveSequence: number };

export function commentDocument(doc: Y.Doc): ScriptDocumentV2 {
  return readRoot(doc).document as unknown as ScriptDocumentV2;
}

function selection(doc: Y.Doc, document: ScriptDocumentV2, anchor: TextAnchor) {
  const row = document.activeDraft.blocks.find((block): block is NarrationBlockV2 =>
    block.id === anchor.blockId && block.type === "narration");
  const text = findDraftRowText(doc, anchor.blockId);
  if (!row || !text || row.text !== text.toJSON()) return null;
  const range = commentTextRangeV2(row, anchor);
  if (!range || range.end - range.start > MAX_LIVE_COMMENT_TEXT_UNITS) return null;
  return { text, start: range.start, end: range.end, quote: row.text.slice(range.start, range.end) };
}

function relative(text: Y.Text, index: number, assoc: 0 | -1): string {
  return btoa(String.fromCharCode(...Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, index, assoc))));
}

async function characterDigest(text: Y.Text, start: number, end: number): Promise<string | null> {
  const identities: string[] = [];
  for (let index = start; index < end; index += 1) {
    const key = characterKey(text, index);
    if (key === null) return null;
    identities.push(key);
  }
  const hash = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(identities.join(",")));
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** Derive evidence from the acknowledged client tree before sending a create or reattach. */
export async function captureLiveCommentAnchor(
  doc: Y.Doc, basis: LiveBasis, anchor: CommentAnchorV2,
): Promise<CommentAnchorCaptureV2 | null> {
  const document = commentDocument(doc);
  if (document.projectId !== basis.projectId) return null;
  const { projectId, documentRevision, liveSequence } = basis;
  const capture = { projectId, documentRevision, liveSequence, anchor };
  if (anchor.kind !== "text") return capture;
  const selected = selection(doc, document, anchor);
  if (!selected) return null;
  const { text, start, end, quote } = selected;
  const startRelative = relative(text, start, 0);
  const endRelative = relative(text, end, -1);
  const digest = await characterDigest(text, start, end);
  return digest === null ? null : { ...capture, liveText: { startRelative, endRelative, quote, characterDigest: digest } };
}

function matchesRelative(doc: Y.Doc, text: Y.Text, index: number, assoc: 0 | -1, encoded: string): boolean {
  // Canonical encoding also rejects out-of-range, point-at-neighbor and malformed positions.
  if (encoded !== relative(text, index, assoc)) return false;
  const position = Y.decodeRelativePosition(Uint8Array.from(atob(encoded), (byte) => byte.charCodeAt(0)));
  const absolute = Y.createAbsolutePositionFromRelativePosition(position, doc, false);
  return absolute?.type === text && absolute.index === index;
}

/** Verify both ends and the identity of every character, including interior whitespace. */
export async function matchesLiveCommentSelection(
  doc: Y.Doc, document: ScriptDocumentV2, anchor: TextAnchor, evidence: LiveTextEvidence,
): Promise<boolean> {
  const selected = selection(doc, document, anchor);
  if (!selected || selected.quote !== evidence.quote) return false;
  const { text, start, end } = selected;
  return matchesRelative(doc, text, start, 0, evidence.startRelative) &&
    matchesRelative(doc, text, end, -1, evidence.endRelative) &&
    await characterDigest(text, start, end) === evidence.characterDigest;
}
