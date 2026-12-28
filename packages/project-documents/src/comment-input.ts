import { isCommentTypeV2, validateCommentAnchorCaptureV2, type CommentAnchorCaptureV2, type CommentAnchorV2, type CommentOperationV2 } from "@vera/contracts/authoring-v2";

import { ProjectDocumentInputError, requireObject, requireUuid } from "./model.js";

/** Internal document operations are never client-writable. */
export type PublicCommentOperation = Exclude<CommentOperationV2, { kind: "replace_document" | "undo_document" | "complete_stash_return" | "reattach" }> |
  Omit<Extract<CommentOperationV2, { kind: "reattach" }>, "reattachHistory" | "targetLabel">;

export const MAX_COMMENT_BODY_BYTES = 20_000;
export const MAX_COMMENT_MENTIONS = 25;

const SHAPES = {
  create: ["kind", "threadId", "messageId", "body", "mentionActorIds", "anchor"],
  reply: ["kind", "threadId", "messageId", "body", "mentionActorIds"],
  edit: ["kind", "threadId", "messageId", "body", "mentionActorIds"],
  delete: ["kind", "threadId", "messageId"],
  resolve: ["kind", "threadId"],
  reopen: ["kind", "threadId"],
  reattach: ["kind", "threadId", "anchor"],
  reattach_history: ["kind", "threadId", "originalOperationId", "direction"],
} as const;

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  if (Object.keys(value).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(value, key))) {
    throw new ProjectDocumentInputError("Unsupported comment operation fields.");
  }
}

function trustedAnchor(raw: unknown): CommentAnchorV2 {
  const anchor = requireObject(raw);
  switch (anchor.kind) {
    case "text":
      exactKeys(anchor, ["kind", "blockId", "startTokenId", "endTokenId"]);
      return { kind: "text", blockId: requireUuid(anchor.blockId),
        startTokenId: requireUuid(anchor.startTokenId), endTokenId: requireUuid(anchor.endTokenId) };
    case "card":
      exactKeys(anchor, ["kind", "blockId", "cardId"]);
      return { kind: "card", blockId: requireUuid(anchor.blockId), cardId: requireUuid(anchor.cardId) };
    case "block":
      exactKeys(anchor, ["kind", "blockId"]);
      return { kind: "block", blockId: requireUuid(anchor.blockId) };
    case "between_blocks":
      exactKeys(anchor, ["kind", "afterBlockId", "beforeBlockId"]);
      return { kind: "between_blocks", afterBlockId: requireUuid(anchor.afterBlockId),
        beforeBlockId: requireUuid(anchor.beforeBlockId) };
    default:
      throw new ProjectDocumentInputError("Unsupported comment anchor kind.");
  }
}

function trustedSelection(input: Record<string, unknown>): { anchor: CommentAnchorV2; anchorCapture?: CommentAnchorCaptureV2 } {
  const anchor = trustedAnchor(input.anchor);
  if (!Object.hasOwn(input, "anchorCapture")) return { anchor };
  try {
    const capture = requireObject(input.anchorCapture);
    const checked = validateCommentAnchorCaptureV2({ ...capture, anchor: trustedAnchor(capture.anchor) }, anchor);
    const { documentRevision, liveSequence, liveText } = checked;
    return { anchor, anchorCapture: {
      projectId: requireUuid(checked.projectId), documentRevision, anchor,
      ...(liveSequence !== undefined && { liveSequence }),
      ...(liveText && { liveText: { startRelative: liveText.startRelative, endRelative: liveText.endRelative,
        quote: liveText.quote, characterDigest: liveText.characterDigest } }),
    } };
  } catch {
    throw new ProjectDocumentInputError("Invalid comment anchor capture.");
  }
}

/**
 * Build the internal operation from trusted identity and a server-selected
 * mutation ID. Client-supplied IDs are allowed only for thread/message/anchor.
 * Target existence and same-project active mentions are verified in the
 * authorized SQL transaction, not at this parsing boundary.
 */
export function trustedCommentOperation(
  trustedActorId: string, clientMutationId: string, raw: unknown,
): PublicCommentOperation {
  const actorId = requireUuid(trustedActorId);
  const id = requireUuid(clientMutationId);
  const input = requireObject(raw);
  const kind = input.kind;
  if (typeof kind !== "string" || !Object.hasOwn(SHAPES, kind)) {
    throw new ProjectDocumentInputError("Unsupported comment operation kind.");
  }
  const shape = SHAPES[kind as keyof typeof SHAPES];
  const hasCapture = (kind === "create" || kind === "reattach") && Object.hasOwn(input, "anchorCapture");
  const hasType = kind === "create" && Object.hasOwn(input, "type");
  // Even if a client supplies a display label, only the saved script can supply its value.
  const hasLabel = kind === "reattach" && Object.hasOwn(input, "targetLabel");
  exactKeys(input, [...shape, ...(hasCapture ? ["anchorCapture"] : []), ...(hasType ? ["type"] : []),
    ...(hasLabel ? ["targetLabel"] : [])]);
  const threadId = requireUuid(input.threadId);

  if (kind === "resolve") return { kind, id, actorId, threadId };
  if (kind === "reopen") return { kind, id, actorId, threadId };
  if (kind === "reattach") {
    return { kind, id, actorId, threadId, ...trustedSelection(input) };
  }

  if (kind === "reattach_history") {
    if (input.direction !== "undo" && input.direction !== "redo") throw new ProjectDocumentInputError("Invalid history direction.");
    return { kind, id, actorId, threadId, originalOperationId: requireUuid(input.originalOperationId), direction: input.direction };
  }

  const messageId = requireUuid(input.messageId);
  if (kind === "delete") return { kind, id, actorId, threadId, messageId };
  // PostgreSQL cannot process these characters, so such a comment could never be deleted (#1351).
  if (typeof input.body !== "string" || !input.body.trim() || /[\0\p{Surrogate}]/u.test(input.body) ||
      Buffer.byteLength(input.body, "utf8") > MAX_COMMENT_BODY_BYTES) {
    throw new ProjectDocumentInputError("Invalid comment message body.");
  }
  if (!Array.isArray(input.mentionActorIds) || input.mentionActorIds.length > MAX_COMMENT_MENTIONS) {
    throw new ProjectDocumentInputError("Invalid comment mentions.");
  }
  const mentionActorIds: string[] = [];
  for (const mention of input.mentionActorIds) mentionActorIds.push(requireUuid(mention));
  if (new Set(mentionActorIds).size !== mentionActorIds.length) {
    throw new ProjectDocumentInputError("Duplicate comment mentions.");
  }
  const message = { id, actorId, threadId, messageId, body: input.body, mentionActorIds };
  if (kind === "reply" || kind === "edit") return { ...message, kind };
  if (kind === "create") {
    if (hasType && !isCommentTypeV2(input.type)) throw new ProjectDocumentInputError("Unsupported comment type.");
    // Ordinary is stored untyped, so it is one request with, and saves the same bytes as, a client that sends no type.
    const type = isCommentTypeV2(input.type) && input.type !== "ordinary" ? { type: input.type } : {};
    return { ...message, kind, ...type, ...trustedSelection(input) };
  }
  throw new ProjectDocumentInputError("Unsupported comment operation kind.");
}
