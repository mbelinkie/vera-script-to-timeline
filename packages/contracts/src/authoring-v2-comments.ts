import { createHash } from "node:crypto";
import type { NarrationBlockV2, ScriptDocumentV2 } from "./generated/contracts-v2.js";
import { deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2 } from "./authoring-v2-rows.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import { commentQuoteV2 } from "./authoring-v2-stage-directions.js";

export type CommentAnchorV2 =
  | { kind: "text"; blockId: string; startTokenId: string; endTokenId: string }
  | { kind: "card"; blockId: string; cardId: string }
  | { kind: "block"; blockId: string }
  | { kind: "between_blocks"; afterBlockId: string; beforeBlockId: string };
/** Selection evidence from the synchronized document, verified by the comment service. */
export interface CommentAnchorCaptureV2 {
  projectId: string;
  documentRevision: number;
  anchor: CommentAnchorV2;
  liveSequence?: number;
  liveText?: {
    startRelative: string;
    endRelative: string;
    /** Exact selected UTF-16 slice, including any literal delimiters. */
    quote: string;
    /** SHA-256 of the ordered Yjs character identities across the entire range. */
    characterDigest: string;
  };
}

export const MAX_LIVE_COMMENT_TEXT_UNITS = 4096;
/** The same UTF-16 budget as the discussion list's context preview. */
export const MAX_COMMENT_TARGET_LABEL_UNITS = 110;
const relativeEncoding = /^[A-Za-z0-9+/]{2,32}={0,2}$/u;

export interface CommentTextRangeV2 {
  start: number;
  end: number;
  tokens: { id: string; value: string }[];
}

/** Shared by semantic replay and authoritative live selection verification. */
export function commentTextRangeV2(
  block: NarrationBlockV2, anchor: Extract<CommentAnchorV2, { kind: "text" }>,
): CommentTextRangeV2 | null {
  if (block.id !== anchor.blockId) return null;
  const start = block.tokens.findIndex((token) => token.id === anchor.startTokenId);
  const end = block.tokens.findIndex((token) => token.id === anchor.endTokenId);
  if (start < 0 || end < start) return null;
  const tokens = block.tokens.slice(start, end + 1);
  if (tokens.some((token, index) => !Number.isSafeInteger(token.startOffset) ||
    !Number.isSafeInteger(token.endOffset) || token.startOffset < 0 ||
    token.endOffset <= token.startOffset || token.endOffset > block.text.length ||
    block.text.slice(token.startOffset, token.endOffset) !== token.value ||
    index > 0 && token.startOffset < tokens[index - 1]!.endOffset)) return null;
  return { start: tokens[0]!.startOffset, end: tokens.at(-1)!.endOffset,
    tokens: tokens.map(({ id, value }) => ({ id, value })) };
}

export interface CommentVersionV2 { body: string; mentionActorIds: string[] }
export interface CommentMessageV2 {
  id: string; actorId: string; body: string; mentionActorIds: string[];
  /** Every earlier text, oldest first. Absent until the author edits the message. */
  versions?: CommentVersionV2[];
  /** The deleted first message of a thread that still has replies. Its body is empty and it has no versions. */
  deleted?: true;
}
export interface CommentAttachmentV2 {
  anchor: CommentAnchorV2;
  status: "attached" | "stale";
  /** Exact semantic evidence, never a search query for automatic repair. */
  tokens: { id: string; value: string }[];
  quotedText: string | null;
  /** Replay-derived provenance for a single document edit, not an auto-repair hint. */
  orphanedByDocumentOperationId?: string;
  /** An explicit shot replacement can be reversed by restoring this exact occurrence. */
  replacedShotPayloadId?: string;
  /** Internal replay evidence. The service projects current status and omits it from thread views. */
  anchorCapture?: CommentAnchorCaptureV2;
}
/** Fixed when a comment is created. Only production notes are meant for the build; citations refuse replies. */
export const COMMENT_TYPES_V2 = ["ordinary", "citation", "productionNote"] as const;
export type CommentTypeV2 = (typeof COMMENT_TYPES_V2)[number];
export function isCommentTypeV2(value: unknown): value is CommentTypeV2 {
  return COMMENT_TYPES_V2.some((type) => type === value);
}
export interface CommentThreadV2 {
  id: string; type: CommentTypeV2; attachment: CommentAttachmentV2; resolved: boolean; messages: CommentMessageV2[];
}
/** Server-written proof; historical reattachments without it remain readable, not undoable. */
export interface ReattachmentHistoryV2 {
  before: CommentAttachmentV2;
  after: CommentAttachmentV2;
  /** Exact saved card occurrence, not just a source or payload ID. */
  cardEvidence?: string;
}
type Attribution = { id: string; actorId: string };
type Anchored = { anchor: CommentAnchorV2; anchorCapture?: CommentAnchorCaptureV2 };
type MessageInput = { messageId: string; body: string; mentionActorIds: string[] };
export type ReplacedShotV2 = { blockId: string; slotId: string; payloadId: string };
export type CommentOperationV2 = Attribution & (
  /** An omitted type is ordinary, which is how every comment saved before types existed reads. */
  | ({ kind: "create"; threadId: string; type?: CommentTypeV2 } & Anchored & MessageInput)
  | ({ kind: "reply"; threadId: string } & MessageInput)
  /** Only the message's own author, in any thread state. The earlier text is kept as a version. */
  | ({ kind: "edit"; threadId: string } & MessageInput)
  /** Only the message's own author. Its text and earlier versions leave the history with it. */
  | { kind: "delete"; threadId: string; messageId: string }
  | { kind: "resolve"; threadId: string }
  | { kind: "reopen"; threadId: string }
  | ({ kind: "reattach"; threadId: string; reattachHistory?: ReattachmentHistoryV2;
    /** Server-written display context, captured once when the new anchor is saved. */
    targetLabel?: string } & Anchored)
  | { kind: "reattach_history"; threadId: string; originalOperationId: string; direction: "undo" | "redo" }
  | { kind: "replace_document"; document: ScriptDocumentV2; replacedShot?: ReplacedShotV2 }
  | { kind: "undo_document"; document: ScriptDocumentV2; undoOfOperationId: string }
);
type Written = Extract<CommentOperationV2, { kind: "create" | "reply" | "edit" }>;
type Redacted<T> = T extends unknown ? Omit<T, "body" | "mentionActorIds"> & { redacted: true } : never;
/** What is left of a create, reply or edit once its message is deleted: enough to replay, none of its words. */
export type RedactedCommentOperationV2 = Redacted<Written>;
export type CommentRecordV2 = CommentOperationV2 | RedactedCommentOperationV2;
export function redactCommentOperationV2(op: Written): RedactedCommentOperationV2 {
  const kept: Partial<Written> = { ...op };
  delete kept.body;
  delete kept.mentionActorIds;
  return { ...kept, redacted: true } as RedactedCommentOperationV2;
}
export const isRedactedCommentOperationV2 = (op: CommentRecordV2): op is RedactedCommentOperationV2 => "redacted" in op;

type DocumentOperationKind = "replace_document" | "undo_document";
export type CommentThreadOperationV2 = Exclude<CommentRecordV2, { kind: DocumentOperationKind }>;
/**
 * History folded into one starting point. Every comment operation is kept whole, with the
 * revision it made and the digest its receipt named. Only the script copies of older
 * document edits are left out: each one is already an immutable saved script revision.
 * Deleting a comment removes its words from here too, wherever the deletion itself is saved.
 */
export interface CompactedCommentsV2 {
  revision: number;
  threads: CommentThreadV2[];
  operations: { revision: number; digest: string; operation: CommentThreadOperationV2 }[];
}
export interface CommentStateV2 {
  /** The script `history` starts from: the first one, or the one at `compacted.revision`. */
  initialDocument: ScriptDocumentV2;
  compacted?: CompactedCommentsV2;
  document: ScriptDocumentV2;
  revision: number;
  threads: CommentThreadV2[];
  history: CommentRecordV2[];
}
export type CommentResultV2 = { ok: true; state: CommentStateV2 } | { ok: false; state: CommentStateV2; error: string };

const nonempty = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;
function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Expected an object.");
  return value as Record<string, unknown>;
}
function fields(value: Record<string, unknown>, names: string) {
  if (!sameAuthoringJsonV2(Object.keys(value).sort(), names.split(" ").sort())) throw new Error("Unsupported operation fields.");
}
function anchorInput(value: unknown): CommentAnchorV2 {
  const anchor = record(value);
  const names = anchor.kind === "text" ? "kind blockId startTokenId endTokenId"
    : anchor.kind === "card" ? "kind blockId cardId"
      : anchor.kind === "block" ? "kind blockId"
        : anchor.kind === "between_blocks" ? "kind afterBlockId beforeBlockId" : "";
  if (!names) throw new Error("Unsupported anchor kind.");
  fields(anchor, names);
  if (!Object.values(anchor).every(nonempty)) throw new Error("Anchor identities must be nonempty.");
  return anchor as unknown as CommentAnchorV2;
}
/** Checks the closed wire shape. Only the service can verify the selection against a live head. */
export function validateCommentAnchorCaptureV2(value: unknown, anchor: CommentAnchorV2): CommentAnchorCaptureV2 {
  const capture = record(value);
  const live = Object.hasOwn(capture, "liveSequence");
  const text = live && anchor.kind === "text";
  fields(capture, "projectId documentRevision anchor" + (live ? " liveSequence" : "") + (text ? " liveText" : ""));
  if (!nonempty(capture.projectId) || !Number.isSafeInteger(capture.documentRevision) ||
      Number(capture.documentRevision) < 0 || !sameAuthoringJsonV2(anchorInput(capture.anchor), anchor) ||
      live && (!Number.isSafeInteger(capture.liveSequence) || Number(capture.liveSequence) <= 0)) {
    throw new Error("Invalid comment anchor basis.");
  }
  if (text) {
    const evidence = record(capture.liveText);
    fields(evidence, "startRelative endRelative quote characterDigest");
    if (typeof evidence.startRelative !== "string" || !relativeEncoding.test(evidence.startRelative) ||
        typeof evidence.endRelative !== "string" || !relativeEncoding.test(evidence.endRelative) ||
        typeof evidence.quote !== "string" || !evidence.quote || evidence.quote.length > MAX_LIVE_COMMENT_TEXT_UNITS ||
        typeof evidence.characterDigest !== "string" || !/^[a-f0-9]{64}$/u.test(evidence.characterDigest)) {
      throw new Error("Invalid live comment selection evidence.");
    }
  }
  return capture as unknown as CommentAnchorCaptureV2;
}

function operationInput(value: unknown, replay = false): CommentRecordV2 {
  const op = record(value);
  const redacted = Object.hasOwn(op, "redacted");
  // Only a saved history can hold a redacted operation; no caller can submit one.
  if (redacted && (!replay || op.redacted !== true || !["create", "reply", "edit"].includes(op.kind as string))) {
    throw new Error("Unsupported operation fields.");
  }
  const allNames = op.kind === "create" ? "id actorId kind threadId anchor messageId body mentionActorIds"
    : op.kind === "reply" || op.kind === "edit" ? "id actorId kind threadId messageId body mentionActorIds"
      : op.kind === "delete" ? "id actorId kind threadId messageId"
      : op.kind === "resolve" || op.kind === "reopen" ? "id actorId kind threadId"
        : op.kind === "reattach" ? "id actorId kind threadId anchor"
          : op.kind === "reattach_history" ? "id actorId kind threadId originalOperationId direction"
          : op.kind === "replace_document" ? "id actorId kind document"
            : op.kind === "undo_document" ? "id actorId kind document undoOfOperationId" : "";
  const names = redacted ? allNames.replace(" body mentionActorIds", " redacted") : allNames;
  if (!names) throw new Error("Unsupported comment operation.");
  const capture = (op.kind === "create" || op.kind === "reattach") && Object.hasOwn(op, "anchorCapture");
  const typed = op.kind === "create" && Object.hasOwn(op, "type");
  const replacement = op.kind === "replace_document" && Object.hasOwn(op, "replacedShot");
  const history = op.kind === "reattach" && Object.hasOwn(op, "reattachHistory");
  const label = op.kind === "reattach" && Object.hasOwn(op, "targetLabel");
  fields(op, names + (capture ? " anchorCapture" : "") + (typed ? " type" : "") +
    (replacement ? " replacedShot" : "") + (history ? " reattachHistory" : "") + (label ? " targetLabel" : ""));
  if (label && (!nonempty(op.targetLabel) || op.targetLabel.length > MAX_COMMENT_TARGET_LABEL_UNITS)) {
    throw new Error("Invalid reattachment target label.");
  }
  if (replacement) {
    const shot = record(op.replacedShot);
    fields(shot, "blockId slotId payloadId");
    if (![shot.blockId, shot.slotId, shot.payloadId].every(nonempty)) throw new Error("Invalid replaced shot.");
  }
  if (history) {
    const proof = record(op.reattachHistory);
    fields(proof, "before after" + (Object.hasOwn(proof, "cardEvidence") ? " cardEvidence" : ""));
    for (const target of [proof.before, proof.after]) {
      const value = record(target);
      const anchor = anchorInput(value.anchor);
      const replaced = Object.hasOwn(value, "replacedShotPayloadId");
      fields(value, "anchor status tokens quotedText" +
        (Object.hasOwn(value, "anchorCapture") ? " anchorCapture" : "") +
        (Object.hasOwn(value, "orphanedByDocumentOperationId") ? " orphanedByDocumentOperationId" : "") +
        (replaced ? " replacedShotPayloadId" : ""));
      if ((value.status !== "attached" && value.status !== "stale") || !Array.isArray(value.tokens) ||
          value.quotedText !== null && typeof value.quotedText !== "string" ||
          replaced && (value.status !== "stale" || anchor.kind !== "card" || !nonempty(value.replacedShotPayloadId)) ||
          Object.hasOwn(value, "orphanedByDocumentOperationId") && !nonempty(value.orphanedByDocumentOperationId))
        throw new Error("Invalid reattachment history evidence.");
      for (const item of value.tokens) {
        const token = record(item);
        fields(token, "id value");
        if (!nonempty(token.id) || typeof token.value !== "string") throw new Error("Invalid attachment token.");
      }
      if (Object.hasOwn(value, "anchorCapture")) validateCommentAnchorCaptureV2(value.anchorCapture, anchor);
    }
    if (Object.hasOwn(proof, "cardEvidence") && (typeof proof.cardEvidence !== "string" || !/^sha256:[a-f0-9]{64}$/u.test(proof.cardEvidence))) throw new Error("Invalid card evidence.");
  }
  if (op.kind === "reattach_history" && op.direction !== "undo" && op.direction !== "redo") throw new Error("Invalid history direction.");
  if (typed && !isCommentTypeV2(op.type)) throw new Error("Unsupported comment type.");
  for (const key of ["id", "actorId", "threadId", "messageId", "body", "undoOfOperationId", "originalOperationId"]) {
    if (key in op && !nonempty(op[key])) throw new Error(`${key} must be nonempty.`);
  }
  if ("anchor" in op) {
    const anchor = anchorInput(op.anchor);
    if (capture) validateCommentAnchorCaptureV2(op.anchorCapture, anchor);
  }
  if ("mentionActorIds" in op && (!Array.isArray(op.mentionActorIds) || !Array.from(op.mentionActorIds).every(nonempty) || new Set(op.mentionActorIds).size !== op.mentionActorIds.length)) throw new Error("Mentions must be distinct stable actor IDs.");
  return op as unknown as CommentRecordV2;
}

function attachment(document: ScriptDocumentV2, anchor: CommentAnchorV2): CommentAttachmentV2 | null {
  const blocks = document.activeDraft.blocks;
  if (anchor.kind === "between_blocks") {
    const index = blocks.findIndex((block) => block.id === anchor.afterBlockId);
    if (index < 0 || blocks[index + 1]?.id !== anchor.beforeBlockId) return null;
    return { anchor: structuredClone(anchor), status: "attached", tokens: [], quotedText: null };
  }
  const block = blocks.find((block) => block.id === anchor.blockId);
  if (!block) return null;
  if (anchor.kind === "text") {
    if (block.type !== "narration") return null;
    const range = commentTextRangeV2(block, anchor);
    if (!range) return null;
    return { anchor: structuredClone(anchor), status: "attached", tokens: range.tokens,
      quotedText: commentQuoteV2(block, range.start, range.end) };
  }
  if (anchor.kind === "card") {
    const exists = block.type === "narration" ? (
      block.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" && slot.id === anchor.cardId) ||
      block.unattachedVisuals?.some((visual) => visual.slotId === anchor.cardId)
    ) : block.type === "visual_only" && (block.payload.payloadId === anchor.cardId ||
      block.additionalVisuals?.some((visual) => visual.payload.payloadId === anchor.cardId));
    if (!exists) return null;
  }
  return { anchor: structuredClone(anchor), status: "attached", tokens: [], quotedText: null };
}

/** Where an attachment's own target is in another saved version of the script, or null.
 * Words and cards keep their IDs when a split or join moves them to another row. */
export function commentAnchorInDocumentV2(
  document: ScriptDocumentV2, { anchor, tokens }: Pick<CommentAttachmentV2, "anchor" | "tokens">,
): CommentAnchorV2 | null {
  const found = (candidate: CommentAnchorV2) => {
    const target = attachment(document, candidate);
    return target && sameAuthoringJsonV2(target.tokens, tokens) ? target.anchor : null;
  };
  const own = found(anchor);
  if (own || anchor.kind !== "text" && anchor.kind !== "card") return own;
  const moved = document.activeDraft.blocks.flatMap(({ id }) => found({ ...anchor, blockId: id }) ?? []);
  return moved.length === 1 ? moved[0]! : null;
}

function capturedAttachment(document: ScriptDocumentV2, op: Anchored): CommentAttachmentV2 | null {
  if (op.anchorCapture && op.anchorCapture.projectId !== document.projectId) return null;
  const target = attachment(document, op.anchor);
  if (target && op.anchorCapture?.liveText) target.anchorCapture = structuredClone(op.anchorCapture);
  return target;
}

/** Compare the complete occurrence so replacing content in a retained slot is not the same card. */
function cardEvidence(document: ScriptDocumentV2, anchor: CommentAnchorV2): string | undefined {
  if (anchor.kind !== "card") return undefined;
  const rows = document.activeDraft.blocks.filter(row => row.id === anchor.blockId);
  const row = rows[0];
  if (rows.length !== 1 || !row) return undefined;
  const cards = row.type === "narration" ? [
    ...(row.primaryVisualSequence?.slots ?? []).filter(slot => slot.kind === "content" && slot.id === anchor.cardId),
    ...(row.unattachedVisuals ?? []).filter(item => item.slotId === anchor.cardId),
  ] : row.type === "visual_only" ? [
    ...(row.payload.payloadId === anchor.cardId ? [row.payload] : []),
    ...(row.additionalVisuals ?? []).filter(item => item.payload.payloadId === anchor.cardId),
  ] : [];
  if (cards.length !== 1) return undefined;
  const canonical = JSON.stringify(cards[0], (_key, value: unknown) =>
    value && typeof value === "object" && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
      : value);
  return "sha256:" + createHash("sha256").update(canonical).digest("hex");
}

type ReattachOperation = Extract<CommentOperationV2, { kind: "reattach" }>;
type ReattachHistoryOperation = Extract<CommentOperationV2, { kind: "reattach_history" }>;

/** Built from the locked state, never from a public request. */
export function reattachmentProofV2(state: CommentStateV2, op: ReattachOperation): ReattachmentHistoryV2 | undefined {
  const thread = state.threads.find(item => item.id === op.threadId);
  const after = capturedAttachment(state.document, op);
  const card = cardEvidence(state.document, op.anchor);
  if (!thread || thread.resolved || !after || op.anchor.kind === "card" && !card) return undefined;
  return { before: structuredClone(thread.attachment), after, ...(card !== undefined && { cardEvidence: card }) };
}

/** Only the original actor's latest effective attachment action is reversible.
 * Replies and message edits do not alter attachment identity. A deletion or
 * resolution/reopening ends the chain even when its final state looks equal. */
function historyOrigin(operations: readonly CommentRecordV2[], op: ReattachHistoryOperation): ReattachOperation | undefined {
  const original = operations.find(item => item.id === op.originalOperationId);
  if (original?.kind !== "reattach" || !original.reattachHistory ||
      original.actorId !== op.actorId || original.threadId !== op.threadId) return undefined;
  const last = operations.findLast(item => "threadId" in item && item.threadId === op.threadId &&
    ["create", "reattach", "reattach_history", "resolve", "reopen", "delete"].includes(item.kind));
  if (op.direction === "undo" && last === original ||
      last?.kind === "reattach_history" && last.originalOperationId === original.id &&
      last.actorId === op.actorId && last.direction !== op.direction) return original;
  return undefined;
}

/** Shared replay and commit proof. The service additionally verifies CRDT identity and authorization. */
export function reattachmentHistoryProofV2(state: CommentStateV2, op: ReattachHistoryOperation): ReattachmentHistoryV2 | undefined {
  const original = historyOrigin([...(state.compacted?.operations.map(entry => entry.operation) ?? []), ...state.history], op);
  const proof = original?.reattachHistory;
  const thread = state.threads.find(item => item.id === op.threadId);
  if (!original || !proof || !thread || thread.resolved ||
      !sameAuthoringJsonV2(thread.attachment, op.direction === "undo" ? proof.after : proof.before) ||
      !sameAuthoringJsonV2(capturedAttachment(state.document, original), proof.after) ||
      cardEvidence(state.document, original.anchor) !== proof.cardEvidence) return undefined;
  return proof;
}

/** The same word or card anchor in the one other row that now holds its first word or its card. */
function followedAnchor(before: ScriptDocumentV2, document: ScriptDocumentV2, anchor: CommentAnchorV2): CommentAnchorV2 | null {
  if (anchor.kind !== "text" && anchor.kind !== "card") return null;
  if (anchor.kind === "card") {
    const previous = before.activeDraft.blocks.find((block) => block.id === anchor.blockId);
    const current = document.activeDraft.blocks.find((block) => block.id === anchor.blockId);
    // Wordless cards use payload IDs. Follow the same visual in either
    // direction so clearing narration and Undo keep its comment attached.
    const narration = previous?.type === "narration" ? previous : current?.type === "narration" ? current : undefined;
    if (narration && ((previous?.type === "narration" && current?.type === "visual_only") ||
                      (previous?.type === "visual_only" && current?.type === "narration"))) {
      const placements = [
        ...(narration.primaryVisualSequence?.slots ?? []).flatMap((slot) =>
          slot.kind === "content" && slot.payload.kind === "visual" ? [{ slotId: slot.id, payload: slot.payload }] : []),
        ...(narration.unattachedVisuals ?? []),
      ];
      const placement = placements.find((card) => previous.type === "narration"
        ? card.slotId === anchor.cardId : card.payload.payloadId === anchor.cardId);
      if (placement) return { ...anchor, cardId: previous.type === "narration" ? placement.payload.payloadId : placement.slotId };
    }
  }
  const holders = document.activeDraft.blocks.filter((block) => block.type === "narration" && block.id !== anchor.blockId && (
    anchor.kind === "text"
      ? block.tokens.some((token) => token.id === anchor.startTokenId)
      : block.primaryVisualSequence?.slots.some((slot) => slot.kind === "content" && slot.id === anchor.cardId) ||
        block.unattachedVisuals?.some((visual) => visual.slotId === anchor.cardId)));
  return holders.length === 1 ? { ...anchor, blockId: holders[0]!.id } : null;
}

/** Injected attribution only: this module neither authenticates actors nor grants permissions. */
export function createCommentStateV2(document: ScriptDocumentV2): CommentStateV2 {
  const parsed = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(document));
  if (!parsed.ok) throw new Error("Invalid comment document.");
  return { initialDocument: structuredClone(parsed.document), document: parsed.document, revision: 0, threads: [], history: [] };
}

/** Saved history only: a message whose words are already gone, until its own delete is reached. */
type ReplayedMessage = CommentMessageV2 & { awaitingDelete?: true };
const isAwaitingDelete = (message: CommentMessageV2): boolean => (message as ReplayedMessage).awaitingDelete === true;
const awaitingDelete = (id: string, actorId: string): ReplayedMessage => ({ id, actorId, body: "", mentionActorIds: [], awaitingDelete: true });

function addMessage(messages: CommentMessageV2[], op: Extract<CommentRecordV2, { kind: "create" | "reply" }>) {
  messages.push(isRedactedCommentOperationV2(op) ? awaitingDelete(op.messageId, op.actorId)
    : { id: op.messageId, actorId: op.actorId, body: op.body, mentionActorIds: [...op.mentionActorIds] });
}

/** The author's own new text; the earlier one is kept as a version. */
function editMessage(messages: CommentMessageV2[], op: Extract<CommentRecordV2, { kind: "edit" }>) {
  const message = messages.find((message) => message.id === op.messageId);
  if (!message || message.deleted) throw new Error("Missing comment message.");
  if (message.actorId !== op.actorId) throw new Error("Only the author can edit a comment.");
  if (isRedactedCommentOperationV2(op) !== isAwaitingDelete(message)) throw new Error("Deleted comment text is still saved.");
  if (isRedactedCommentOperationV2(op)) return;
  if (message.body === op.body) throw new Error("Comment edit has no change.");
  message.versions = [...message.versions ?? [], { body: message.body, mentionActorIds: message.mentionActorIds }];
  message.body = op.body;
  message.mentionActorIds = [...op.mentionActorIds];
}

/** A sequential local transaction; refusal returns the original state, including its history. */
export function applyCommentOperationV2(state: CommentStateV2, expectedRevision: number, input: CommentOperationV2): CommentResultV2 {
  return applyRecord(state, expectedRevision, input, false);
}

function hasOperation(state: CommentStateV2, matches: (op: CommentRecordV2) => boolean): boolean {
  return state.history.some(matches) || !!state.compacted?.operations.some(({ operation }) => matches(operation));
}

type MessageThread = Omit<CommentThreadV2, "attachment">;
function removeMessage(threads: MessageThread[], thread: MessageThread, op: Extract<CommentRecordV2, { kind: "delete" }>, replay: boolean): void {
  const message = thread.messages.find((message) => message.id === op.messageId);
  if (!message || message.deleted) throw new Error("Missing comment message.");
  if (message.actorId !== op.actorId) throw new Error("Only the author can delete a comment.");
  // A saved history whose delete kept the words is not one this code wrote.
  if (replay && !isAwaitingDelete(message)) throw new Error("Deleted comment text is still saved.");
  // With nothing left but a deleted first message, the whole thread goes.
  if (!thread.messages.some((item) => item !== message && !item.deleted)) threads.splice(threads.indexOf(thread), 1);
  else if (thread.messages[0] === message) {
    thread.messages[0] = { id: message.id, actorId: message.actorId, body: "", mentionActorIds: [], deleted: true };
  } else thread.messages.splice(thread.messages.indexOf(message), 1);
}

function redactMessage<T extends CommentRecordV2>(op: T, messageId: string): T | RedactedCommentOperationV2 {
  return (op.kind === "create" || op.kind === "reply" || op.kind === "edit") && op.messageId === messageId &&
    !isRedactedCommentOperationV2(op) ? redactCommentOperationV2(op) : op;
}

/** Folded history holds the words twice: in its operations and in the threads they made. */
function redactCompacted(compacted: CompactedCommentsV2, messageId: string): CompactedCommentsV2 {
  const operations = compacted.operations.map((entry) => {
    const operation = redactMessage(entry.operation, messageId);
    return operation === entry.operation ? entry : { ...entry, operation };
  });
  if (operations.every((entry, index) => entry === compacted.operations[index])) return compacted;
  return { ...compacted, operations, threads: compacted.threads.map((thread) => ({ ...thread,
    messages: thread.messages.map((message) => message.id === messageId ? awaitingDelete(message.id, message.actorId) : message) })) };
}

function applyRecord(state: CommentStateV2, expectedRevision: number, input: CommentRecordV2, replay: boolean): CommentResultV2 {
  try {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== state.revision || expectedRevision === Number.MAX_SAFE_INTEGER) throw new Error("Stale comment revision.");
    const op = operationInput(input, replay);
    if (hasOperation(state, (prior) => prior.id === op.id)) throw new Error("Duplicate operation ID.");
    const next = { ...state, document: structuredClone(state.document), threads: structuredClone(state.threads), history: [...state.history] };
    if (op.kind === "replace_document" || op.kind === "undo_document") {
      const document = createCommentStateV2(op.document).document;
      if (document.id !== state.document.id || document.projectId !== state.document.projectId) throw new Error("Document identity changed.");
      if (sameAuthoringJsonV2(document, state.document)) throw new Error("Document edit has no change.");
      if (op.kind === "undo_document") {
        // A comment op cannot attest to a row session's Undo. Require the most recent
        // document edit, its exact preimage and the row session's next revision instead.
        const lastIndex = state.history.findLastIndex((item) => item.kind === "replace_document" || item.kind === "undo_document");
        const last = state.history[lastIndex];
        if (!last || last.kind !== "replace_document" || last.id !== op.undoOfOperationId ||
          !sameAuthoringJsonV2(last.document, state.document)) throw new Error("Undo does not match the latest document edit.");
        const preceding = state.history.slice(0, lastIndex).findLast((item) => item.kind === "replace_document" || item.kind === "undo_document");
        const priorDocument = preceding && (preceding.kind === "replace_document" || preceding.kind === "undo_document")
          ? preceding.document : state.initialDocument;
        const preimage = structuredClone(priorDocument);
        const restored = structuredClone(document);
        delete preimage.rowEditRevision;
        delete restored.rowEditRevision;
        const beforeRevision = state.document.rowEditRevision;
        const undoRevision = document.rowEditRevision;
        if (!sameAuthoringJsonV2(preimage, restored) ||
          typeof beforeRevision !== "number" || !Number.isSafeInteger(beforeRevision) ||
          typeof undoRevision !== "number" || !Number.isSafeInteger(undoRevision) ||
          undoRevision !== beforeRevision + 1) throw new Error("Undo document is not the verified pre-edit image.");
      }
      next.document = document;
      const newRows = new Map(document.activeDraft.blocks.map(row => [row.id, row]));
      const replacedShot = op.kind === "replace_document" ? op.replacedShot : undefined;
      for (const thread of next.threads) {
        // Live text identity is evaluated against the authoritative CRDT, not the saved snapshots.
        if (thread.attachment.anchorCapture) continue;
        if (thread.attachment.status === "stale") {
          const { anchor, replacedShotPayloadId } = thread.attachment;
          if (anchor.kind === "card" && replacedShotPayloadId) {
            const row = newRows.get(anchor.blockId);
            const shot = row?.type === "narration" && row.primaryVisualSequence?.slots.find(slot => slot.id === anchor.cardId);
            if (shot && shot.kind === "content" && shot.payload.kind === "visual" &&
                shot.payload.researchClip && shot.payload.payloadId === replacedShotPayloadId) {
              const restored = attachment(document, anchor);
              if (restored) thread.attachment = restored;
            }
          }
          if (op.kind === "undo_document" && thread.attachment.orphanedByDocumentOperationId === op.undoOfOperationId) {
            const restored = attachment(document, thread.attachment.anchor);
            if (restored && sameAuthoringJsonV2(restored.tokens, thread.attachment.tokens) &&
              restored.quotedText === thread.attachment.quotedText) thread.attachment = restored;
          }
          // A later document operation cannot revive an older orphan by coincidence.
          delete thread.attachment.orphanedByDocumentOperationId;
          continue;
        }
        let current = attachment(document, thread.attachment.anchor);
        if (!current) {
          // A split or join moves words and visuals to another row with their IDs; the comment follows them.
          const followed = followedAnchor(state.document, document, thread.attachment.anchor);
          const moved = followed ? attachment(document, followed) : null;
          if (moved && sameAuthoringJsonV2(moved.tokens, thread.attachment.tokens) && moved.quotedText === thread.attachment.quotedText) {
            thread.attachment.anchor = moved.anchor;
            current = moved;
          }
        }
        const anchor = thread.attachment.anchor;
        const previousBlock = anchor.kind === "text" ? state.document.activeDraft.blocks.find((block) => block.id === anchor.blockId) : undefined;
        const nextBlock = anchor.kind === "text" ? document.activeDraft.blocks.find((block) => block.id === anchor.blockId) : undefined;
        const classificationOnly = previousBlock?.type === "narration" && nextBlock?.type === "narration" &&
          previousBlock.text === nextBlock.text && sameAuthoringJsonV2(
            previousBlock.tokens.map((token) => ({ ...token, spoken: null })),
            nextBlock.tokens.map((token) => ({ ...token, spoken: null })),
          );
        if (!current || !sameAuthoringJsonV2(current.tokens, thread.attachment.tokens) ||
          current.quotedText !== thread.attachment.quotedText && !classificationOnly) {
          thread.attachment.status = "stale";
          if (op.kind === "replace_document") thread.attachment.orphanedByDocumentOperationId = op.id;
          if (anchor.kind === "card" && replacedShot?.blockId === anchor.blockId && replacedShot.slotId === anchor.cardId) {
            thread.attachment.replacedShotPayloadId = replacedShot.payloadId;
          }
        }
        else thread.attachment.quotedText = current.quotedText;
      }
    } else {
      let thread = next.threads.find((thread) => thread.id === op.threadId);
      if (op.kind === "create") {
        // A deleted thread or message never gives its ID back.
        if (hasOperation(state, (prior) => prior.kind === "create" && prior.threadId === op.threadId)) throw new Error("Duplicate thread ID.");
        const target = capturedAttachment(next.document, op);
        if (!target) throw new Error("Missing or ambiguous anchor target.");
        thread = { id: op.threadId, type: op.type ?? "ordinary", attachment: target, resolved: false, messages: [] };
        next.threads.push(thread);
      }
      if (!thread) throw new Error("Missing comment thread.");
      if (op.kind === "reply" && thread.type === "citation") throw new Error("Citation comments do not accept replies.");
      if (op.kind === "create" || op.kind === "reply") {
        if (hasOperation(state, (prior) => (prior.kind === "create" || prior.kind === "reply") && prior.messageId === op.messageId)) throw new Error("Duplicate message ID.");
        addMessage(thread.messages, op);
      } else if (op.kind === "delete") {
        removeMessage(next.threads, thread, op, replay);
        next.history = next.history.map((prior) => redactMessage(prior, op.messageId));
        if (next.compacted) next.compacted = redactCompacted(next.compacted, op.messageId);
      } else if (op.kind === "edit") {
        editMessage(thread.messages, op);
      } else if (op.kind === "resolve" || op.kind === "reopen") {
        const resolved = op.kind === "resolve";
        if (thread.resolved === resolved) throw new Error("Thread already has that resolution state.");
        thread.resolved = resolved;
      } else if (op.kind === "reattach_history") {
        const proof = reattachmentHistoryProofV2(state, op);
        if (!proof) throw new Error("Reattachment history no longer matches this discussion.");
        thread.attachment = structuredClone(op.direction === "undo" ? proof.before : proof.after);
      } else {
        // The service proves staleness of live attachments at commit time.
        if (thread.attachment.status !== "stale" && !(thread.attachment.anchorCapture && op.anchorCapture)) {
          throw new Error("Only stale threads can be reattached.");
        }
        const target = capturedAttachment(next.document, op);
        if (!target) throw new Error("Missing or ambiguous reattachment target.");
        if (op.reattachHistory && !sameAuthoringJsonV2(op.reattachHistory, reattachmentProofV2(state, op))) {
          throw new Error("Reattachment history does not match the saved preimage.");
        }
        thread.attachment = target;
      }
    }
    next.revision++;
    next.history.push(structuredClone(op));
    return { ok: true, state: next };
  } catch (error) {
    return { ok: false, state, error: error instanceof Error ? error.message : "Invalid comment operation." };
  }
}

function isDocumentOperation(op: CommentRecordV2): op is Extract<CommentOperationV2, { kind: DocumentOperationKind }> {
  return op.kind === "replace_document" || op.kind === "undo_document";
}

/** How many operations a state holds, including compacted ones. Deletions, at most one a message, are not counted. */
export function commentOperationCountV2(state: CommentStateV2): number {
  return (state.compacted?.operations.filter(({ operation }) => operation.kind !== "delete").length ?? 0) +
    state.history.filter((op) => op.kind !== "delete").length;
}

/** The saved form is `head`, the operations joined by commas, then `tail`. */
export function commentStatePartsV2(state: CommentStateV2): { head: string; operations: string[]; tail: string } {
  const { compacted, initialDocument } = state;
  const saved = JSON.stringify(compacted
    ? { schemaVersion: "authoring-comments/v2", compacted, initialDocument, operations: [] }
    : { schemaVersion: "authoring-comments/v1", initialDocument, operations: [] });
  return { head: saved.slice(0, -2), operations: state.history.map((op) => JSON.stringify(op)), tail: "]}" };
}

/**
 * Fold older history into a starting point. With `keepLatestEdit`, the latest document edit
 * and all after it stay, so its Undo can still be verified. `digests` names the saved-state
 * digest of each folded comment operation's receipt, by revision.
 */
export function compactCommentStateV2(
  state: CommentStateV2, keepLatestEdit: boolean, digests: ReadonlyMap<number, string>,
): CommentStateV2 {
  // A verified Undo can only be replayed after the edit it undid.
  const count = keepLatestEdit ? state.history.findLastIndex((op) => op.kind === "replace_document") : state.history.length;
  if (count <= 0) return state;
  let base = startingState(state.initialDocument, state.compacted);
  const operations = [...state.compacted?.operations ?? []];
  for (const op of state.history.slice(0, count)) {
    const result = applyRecord(base, base.revision, op, true);
    if (!result.ok) throw new Error(result.error);
    base = result.state;
    if (isDocumentOperation(op)) continue;
    const digest = digests.get(base.revision);
    if (!digest) throw new Error("A folded comment operation needs its receipt digest.");
    operations.push({ revision: base.revision, digest, operation: op });
  }
  return { ...state, initialDocument: base.document, history: state.history.slice(count),
    compacted: { revision: base.revision, threads: base.threads, operations } };
}

function startingState(document: ScriptDocumentV2, compacted: CompactedCommentsV2 | undefined): CommentStateV2 {
  const state = createCommentStateV2(document);
  return compacted ? { ...state, compacted, revision: compacted.revision, threads: structuredClone(compacted.threads) } : state;
}

/** The kept operations must account for every thread, message and resolution. */
function compactedInput(value: unknown): CompactedCommentsV2 {
  const saved = record(value);
  fields(saved, "revision threads operations");
  if (!Number.isSafeInteger(saved.revision) || Number(saved.revision) < 1 ||
    !Array.isArray(saved.threads) || !Array.isArray(saved.operations)) throw new Error("Invalid compacted comments.");
  const threads: MessageThread[] = [];
  const ids = new Set<string>(), threadIds = new Set<string>(), messageIds = new Set<string>();
  let last = 0;
  const priorOperations: CommentRecordV2[] = [];
  for (const item of saved.operations as unknown[]) {
    const entry = record(item);
    fields(entry, "revision digest operation");
    const op = operationInput(entry.operation, true);
    if (isDocumentOperation(op) || !nonempty(entry.digest) || !Number.isSafeInteger(entry.revision) ||
      Number(entry.revision) <= last || Number(entry.revision) > Number(saved.revision) || ids.has(op.id)) throw new Error("Invalid compacted comment operation.");
    last = Number(entry.revision);
    ids.add(op.id);
    let thread = threads.find((candidate) => candidate.id === op.threadId);
    if (op.kind === "create" ? threadIds.has(op.threadId) : !thread) throw new Error("Invalid compacted comment thread.");
    if (op.kind === "create") {
      threadIds.add(op.threadId);
      threads.push(thread = { id: op.threadId, type: op.type ?? "ordinary", resolved: false, messages: [] });
    }
    if (op.kind === "create" || op.kind === "reply") {
      if (messageIds.has(op.messageId)) throw new Error("Invalid compacted comment message.");
      messageIds.add(op.messageId);
      addMessage(thread!.messages, op);
    } else if (op.kind === "edit") editMessage(thread!.messages, op);
    else if (op.kind === "delete") removeMessage(threads, thread!, op, true);
    else if (op.kind === "reattach_history") {
      if (thread!.resolved || !historyOrigin(priorOperations, op)) throw new Error("Invalid compacted reattachment history.");
    } else if (op.kind !== "reattach") thread!.resolved = op.kind === "resolve";
    priorOperations.push(op);
  }
  const kept = (saved.threads as unknown[]).map((item) => {
    const { attachment: target, ...thread } = record(item);
    const { anchor, status, tokens, quotedText } = record(target);
    anchorInput(anchor);
    if (status !== "attached" && status !== "stale" || !Array.isArray(tokens) ||
      quotedText !== null && typeof quotedText !== "string") throw new Error("Invalid compacted comment attachment.");
    return thread;
  });
  if (!sameAuthoringJsonV2(kept, threads)) throw new Error("Compacted comments do not match their operations.");
  return saved as unknown as CompactedCommentsV2;
}

/** Local value round trip via validated replay, not durable service storage. */
export function serializeCommentStateV2(state: CommentStateV2): string {
  const { head, operations, tail } = commentStatePartsV2(state);
  const json = head + operations.join(",") + tail;
  const replayed = deserializeCommentStateV2(json);
  if (!sameAuthoringJsonV2(state, replayed)) throw new Error("Comment state does not match its operation history.");
  return json;
}
export function deserializeCommentStateV2(json: string): CommentStateV2 {
  const saved = record(JSON.parse(json) as unknown);
  const folded = saved.schemaVersion === "authoring-comments/v2";
  fields(saved, "schemaVersion initialDocument operations" + (folded ? " compacted" : ""));
  if (!folded && saved.schemaVersion !== "authoring-comments/v1" || !Array.isArray(saved.operations)) throw new Error("Unsupported comment save format.");
  const document = deserializeAuthoringDocumentV2(JSON.stringify(saved.initialDocument));
  if (!document.ok) throw new Error("Invalid saved comment document.");
  let state = startingState(document.document, folded ? compactedInput(saved.compacted) : undefined);
  for (const operation of saved.operations) {
    const result = applyRecord(state, state.revision, operationInput(operation, true), true);
    if (!result.ok) throw new Error(result.error);
    state = result.state;
  }
  if (state.threads.some((thread) => thread.messages.some(isAwaitingDelete))) {
    throw new Error("Redacted comment has no deletion.");
  }
  return state;
}
