import { createHash } from "node:crypto";
import type { NarrationBlockV2, ScriptDocumentV2 } from "./generated/contracts-v2.js";
import { deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2, type StashWordPlacementV2 } from "./authoring-v2-rows.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import { commentQuoteV2 } from "./authoring-v2-stage-directions.js";
import { stashChecklistV2, stashNoteContentStampV2 } from "./authoring-v2-stash-checklist.js";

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
  /** The row was deleted while this was attached to it. The same row coming back restores it.
   *  A card also keeps its payload identity (null when it has none), because a slot can get a new visual. */
  removedRowV1?: { raw?: string; cardPayloadId?: string | null };
  /** Replay-only evidence of uninterrupted ownership of the exact text in Stash. */
  parkedStashRangeV1?: { rowId: string; raw: string; sourceTokens?: CommentTextRangeV2["tokens"] };
  /** Exact return proof awaiting capture in the corresponding live save. */
  pendingStashReturnV1?: { kind: "move"; returnOperationId: string; rowId: string; raw: string } | {
    kind: "copy"; returnOperationId: string; noteRowId: string; copyRowId: string; sourceContentStamp: string; raw: string;
    startTokenIndex: number; endTokenIndex: number;
  } | { kind: "placement"; returnOperationId: string; placement: StashWordPlacementV2; raw: string };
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
  | { kind: "complete_stash_return"; threadId: string; anchor: CommentAnchorV2; anchorCapture?: CommentAnchorCaptureV2 }
  | { kind: "replace_document"; document: ScriptDocumentV2; replacedShot?: ReplacedShotV2; stashReturnV1?: true;
      stashNoteReturnsV1?: string[]; liveStashParkThreadsV1?: string[];
      stashWordPlacementsV2?: StashWordPlacementV2[]; reversibleStashCopyIdsV2?: string[];
      /** Server-verified threads that were attached to a row this save deletes. */
      removedRowThreadsV1?: string[] }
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
  const allNames = op.kind === "create" ? "id actorId kind threadId messageId body mentionActorIds anchor"
    : op.kind === "reply" || op.kind === "edit" ? "id actorId kind threadId messageId body mentionActorIds"
      : op.kind === "delete" ? "id actorId kind threadId messageId"
        : op.kind === "resolve" || op.kind === "reopen" ? "id actorId kind threadId"
          : op.kind === "reattach" || op.kind === "complete_stash_return" ? "id actorId kind threadId anchor"
            : op.kind === "reattach_history" ? "id actorId kind threadId originalOperationId direction"
              : op.kind === "replace_document" ? "id actorId kind document"
                : op.kind === "undo_document" ? "id actorId kind document undoOfOperationId" : "";
  const names = redacted ? allNames.replace(" body mentionActorIds", " redacted") : allNames;
  if (!names) throw new Error("Unsupported comment operation.");
  const capture = (op.kind === "create" || op.kind === "reattach" || op.kind === "complete_stash_return") && Object.hasOwn(op, "anchorCapture");
  const typed = op.kind === "create" && Object.hasOwn(op, "type");
  const replacement = op.kind === "replace_document" && Object.hasOwn(op, "replacedShot");
  if (typed && !isCommentTypeV2(op.type)) throw new Error("Unsupported comment type.");
  const stashReturn = op.kind === "replace_document" && Object.hasOwn(op, "stashReturnV1");
  if (stashReturn && op.stashReturnV1 !== true) throw new Error("Invalid Stash return mode.");
  const stashNoteReturns = op.kind === "replace_document" && Object.hasOwn(op, "stashNoteReturnsV1");
  const liveStashParks = op.kind === "replace_document" && Object.hasOwn(op, "liveStashParkThreadsV1");
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  if (stashNoteReturns && (op.stashReturnV1 !== true || !Array.isArray(op.stashNoteReturnsV1) ||
      op.stashNoteReturnsV1.length === 0 || op.stashNoteReturnsV1.length > 5_000 ||
      !op.stashNoteReturnsV1.every((id) => typeof id === "string" && uuid.test(id)) ||
      new Set(op.stashNoteReturnsV1).size !== op.stashNoteReturnsV1.length)) {
    throw new Error("Invalid authorized Stash note return identities.");
  }
  if (liveStashParks && (op.stashReturnV1 !== true || !Array.isArray(op.liveStashParkThreadsV1) ||
      op.liveStashParkThreadsV1.length === 0 || op.liveStashParkThreadsV1.length > 5_000 ||
      !op.liveStashParkThreadsV1.every((id) => nonempty(id) && id.length <= 128) ||
      new Set(op.liveStashParkThreadsV1).size !== op.liveStashParkThreadsV1.length)) {
    throw new Error("Invalid verified live Stash park identities.");
  }
  const placements = op.kind === "replace_document" && Object.hasOwn(op, "stashWordPlacementsV2");
  if (placements) {
    if (op.stashReturnV1 !== true || !Array.isArray(op.stashWordPlacementsV2) ||
        !op.stashWordPlacementsV2.length) throw new Error("Invalid Stash word placements.");
    for (const value of op.stashWordPlacementsV2 as unknown[]) {
      const entry = record(value);
      fields(entry, "noteRowId sourceStamp tokenIds");
      if (!nonempty(entry.noteRowId) || !uuid.test(entry.noteRowId) || !nonempty(entry.sourceStamp) ||
          !Array.isArray(entry.tokenIds) || !entry.tokenIds.length ||
          !entry.tokenIds.every(id => typeof id === "string" && uuid.test(id)) ||
          new Set(entry.tokenIds).size !== entry.tokenIds.length) throw new Error("Invalid Stash word placement.");
    }
  }
  const reversibleCopies = op.kind === "replace_document" && Object.hasOwn(op, "reversibleStashCopyIdsV2");
  if (reversibleCopies && (op.stashReturnV1 !== true || !Array.isArray(op.reversibleStashCopyIdsV2) ||
      !op.reversibleStashCopyIdsV2.length ||
      !op.reversibleStashCopyIdsV2.every(id => typeof id === "string" && uuid.test(id)) ||
      new Set(op.reversibleStashCopyIdsV2).size !== op.reversibleStashCopyIdsV2.length)) throw new Error("Invalid reversible Stash copies.");
  const removedRows = op.kind === "replace_document" && Object.hasOwn(op, "removedRowThreadsV1");
  if (removedRows && (!Array.isArray(op.removedRowThreadsV1) ||
      op.removedRowThreadsV1.length === 0 || op.removedRowThreadsV1.length > 5_000 ||
      !op.removedRowThreadsV1.every((id) => nonempty(id) && id.length <= 128) ||
      new Set(op.removedRowThreadsV1).size !== op.removedRowThreadsV1.length)) {
    throw new Error("Invalid deleted row thread identities.");
  }
  const history = op.kind === "reattach" && Object.hasOwn(op, "reattachHistory");
  const label = op.kind === "reattach" && Object.hasOwn(op, "targetLabel");
  fields(op, names + (capture ? " anchorCapture" : "") + (typed ? " type" : "") +
    (replacement ? " replacedShot" : "") + (history ? " reattachHistory" : "") + (label ? " targetLabel" : "") + (stashReturn ? " stashReturnV1" : "") +
    (stashNoteReturns ? " stashNoteReturnsV1" : "") + (liveStashParks ? " liveStashParkThreadsV1" : "") +
    (placements ? " stashWordPlacementsV2" : "") + (reversibleCopies ? " reversibleStashCopyIdsV2" : "") +
    (removedRows ? " removedRowThreadsV1" : ""));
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

/** Resolve the exact saved card and its full evidence, not a shared source or payload alias. */
export function commentCardOccurrenceV2(
  row: ScriptDocumentV2["activeDraft"]["blocks"][number], cardId: string,
) {
  if (row.type === "narration") {
    const slots = (row.primaryVisualSequence?.slots ?? []).filter(slot => slot.id === cardId);
    const waiting = (row.unattachedVisuals ?? []).filter(item => item.slotId === cardId);
    const overlays = row.overlayEvents.filter(event => event.id === cardId);
    if (slots.length + waiting.length + overlays.length !== 1) return undefined;
    const slot = slots[0];
    if (slot?.kind === "content") return { placement: "primary" as const, payload: slot.payload, evidence: slot };
    const item = waiting[0];
    if (item) return { placement: "unattached" as const, payload: item.payload, evidence: item };
    const event = overlays[0];
    if (event?.payload.kind === "visual" && event.payload.pictureKind === "graphic")
      return { placement: "overlay" as const, payload: event.payload, evidence: event };
  } else if (row.type === "visual_only") {
    const matches = [row, ...(row.additionalVisuals ?? [])].filter(item => item.payload.payloadId === cardId);
    const item = matches[0];
    if (matches.length === 1 && item)
      return { placement: "visual_only" as const, payload: item.payload, evidence: item === row ? row.payload : item, researchClip: item.researchClip };
  }
  return undefined;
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
    if (blocks.filter(row => row.id === anchor.blockId).length !== 1 ||
        !commentCardOccurrenceV2(block, anchor.cardId)) return null;
  }
  return { anchor: structuredClone(anchor), status: "attached", tokens: [], quotedText: null };
}

/** Which picture a card holds, not only which slot: null for a payload with no ID, such as On Camera. */
function cardPayloadId(document: ScriptDocumentV2, anchor: Extract<CommentAnchorV2, { kind: "card" }>): string | null | undefined {
  const row = document.activeDraft.blocks.find(block => block.id === anchor.blockId);
  const card = row && commentCardOccurrenceV2(row, anchor.cardId);
  return card && ("payloadId" in card.payload ? card.payload.payloadId : null);
}

/** The proof a comment keeps when its whole row is deleted, not moved to Stash or to another row. */
export function removedRowProofV1(
  before: ScriptDocumentV2, after: ScriptDocumentV2, saved: CommentAttachmentV2,
): NonNullable<CommentAttachmentV2["removedRowV1"]> | null {
  const { anchor } = saved;
  if (anchor.kind === "between_blocks" || !attachment(before, anchor) ||
    [...after.activeDraft.blocks, ...stashRows(after)].some((row) => row.id === anchor.blockId)) return null;
  if (anchor.kind === "card") return { cardPayloadId: cardPayloadId(before, anchor)! };
  if (anchor.kind !== "text") return {};
  if (wordOwners([...after.activeDraft.blocks, ...stashRows(after)], saved).length) return null;
  const row = before.activeDraft.blocks.find((block): block is NarrationBlockV2 =>
    block.type === "narration" && block.id === anchor.blockId);
  const evidence = row && exactWordEvidence(row, saved);
  return evidence ? { raw: evidence.raw } : null;
}

/** The deleted row is in Draft again under its own ID, with the same words or card. */
function returnToRow(document: ScriptDocumentV2, saved: CommentAttachmentV2, returnOperationId: string): CommentAttachmentV2 | null {
  const { anchor } = saved;
  const target = attachment(document, anchor);
  if (!target || !sameAuthoringJsonV2(target.tokens, saved.tokens) || target.quotedText !== saved.quotedText) return null;
  // A proof saved without the payload identity cannot vouch for the card.
  if (anchor.kind === "card" && cardPayloadId(document, anchor) !== saved.removedRowV1?.cardPayloadId) return null;
  if (anchor.kind !== "text") return target;
  const row = document.activeDraft.blocks.find((block): block is NarrationBlockV2 =>
    block.type === "narration" && block.id === anchor.blockId);
  const raw = row && exactWordEvidence(row, saved)?.raw;
  if (!row || raw === undefined || raw !== saved.removedRowV1?.raw) return null;
  if (saved.anchorCapture) {
    // Undo writes the same words as new live characters, so the live save
    // that returns them has to capture them again.
    target.status = "stale";
    target.pendingStashReturnV1 = { kind: "move", returnOperationId, rowId: row.id, raw };
  }
  return target;
}

type TextAnchor = Extract<CommentAnchorV2, { kind: "text" }>;
type Rows = readonly ScriptDocumentV2["activeDraft"]["blocks"][number][];

function stashRows(document: ScriptDocumentV2): Rows {
  return (document.stash ?? []).flatMap((bundle) => bundle.rows);
}

// Include partial owners, so a range split across rows cannot pass as a move.
function wordOwners(rows: Rows, saved: CommentAttachmentV2): NarrationBlockV2[] {
  const ids = new Set(saved.tokens.map(({ id }) => id));
  return rows.filter((row): row is NarrationBlockV2 =>
    row.type === "narration" && row.tokens.some(({ id }) => ids.has(id)));
}

function exactWordEvidence(row: NarrationBlockV2, saved: CommentAttachmentV2):
  { anchor: TextAnchor; raw: string } | null {
  if (saved.anchor.kind !== "text" || !saved.tokens.length) return null;
  const anchor = { ...saved.anchor, blockId: row.id };
  const range = commentTextRangeV2(row, anchor);
  if (!range || !sameAuthoringJsonV2(range.tokens, saved.tokens) ||
    commentQuoteV2(row, range.start, range.end) !== saved.quotedText) return null;
  return { anchor, raw: row.text.slice(range.start, range.end) };
}

/** Only an attached range transferring from Draft to one newly parked row earns proof. */
function parkStashRange(before: ScriptDocumentV2, after: ScriptDocumentV2, saved: CommentAttachmentV2) {
  if (saved.anchor.kind !== "text") return;
  const original = wordOwners(before.activeDraft.blocks, saved);
  const parked = wordOwners(stashRows(after), saved);
  if (original.length !== 1 || original[0]!.id !== saved.anchor.blockId ||
    parked.length !== 1 || wordOwners(after.activeDraft.blocks, saved).length ||
    wordOwners(stashRows(before), saved).length ||
    stashRows(before).some((row) => row.id === parked[0]!.id)) return;
  const prior = exactWordEvidence(original[0]!, saved);
  const evidence = exactWordEvidence(parked[0]!, saved);
  if (prior && evidence && prior.raw === evidence.raw) {
    saved.parkedStashRangeV1 = { rowId: parked[0]!.id, raw: evidence.raw };
  }
}

function parkedSelection(saved: CommentAttachmentV2): CommentAttachmentV2 {
  const parked = saved.parkedStashRangeV1;
  if (!parked?.sourceTokens) return saved;
  const tokens = parked.sourceTokens;
  return { ...saved, tokens, anchor: { kind: "text", blockId: parked.rowId,
    startTokenId: tokens[0]!.id, endTokenId: tokens.at(-1)!.id } };
}

/** Maintain proof across every revision, even legacy ones. Only new replacements
 * may consume it to revive a thread; historical explicit Reattach remains valid. */
function followStashRange(before: ScriptDocumentV2, after: ScriptDocumentV2, saved: CommentAttachmentV2,
  allowReturn: boolean, returnOperationId: string): CommentAttachmentV2 {
  const proof = saved.parkedStashRangeV1;
  if (!proof) return saved;
  const selection = parkedSelection(saved);
  const matches = (owners: NarrationBlockV2[]) => owners.length === 1 &&
    owners[0]!.id === proof.rowId && exactWordEvidence(owners[0]!, selection)?.raw === proof.raw;
  const active = wordOwners(after.activeDraft.blocks, selection);
  const parked = wordOwners(stashRows(after), selection);
  const source = stashNote(before, proof.rowId);
  const remaining = stashNote(after, proof.rowId);
  const sameSource = source ? !!remaining && stashNoteContentStampV2(source) === stashNoteContentStampV2(remaining)
    : !remaining;
  const continuous = sameSource && !wordOwners(before.activeDraft.blocks, selection).length &&
    matches(wordOwners(stashRows(before), selection));
  if (continuous && !active.length && matches(parked)) return saved;
  delete saved.parkedStashRangeV1;
  if (continuous && allowReturn && !parked.length && matches(active)) {
    const evidence = exactWordEvidence(active[0]!, selection)!;
    const target = attachment(after, evidence.anchor);
    if (target && saved.anchorCapture) {
      target.status = "stale";
      target.pendingStashReturnV1 = { kind: "move", returnOperationId, rowId: proof.rowId, raw: proof.raw };
    }
    return target ?? saved;
  }
  return saved;
}

function stashNote(document: ScriptDocumentV2, rowId: string): NarrationBlockV2 | null {
  if (!document.stashOutline?.some((entry) => entry.rowId === rowId && entry.kind === "note")) return null;
  return stashRows(document).find((row): row is NarrationBlockV2 => row.type === "narration" && row.id === rowId) ?? null;
}

function sameNoteCopyContent(note: NarrationBlockV2, copy: NarrationBlockV2): boolean {
  return note.text === copy.text && note.tokens.length === copy.tokens.length &&
    note.tokens.every((token, index) => {
      const copied = copy.tokens[index];
      return copied !== undefined && copied.id !== token.id && copied.value === token.value &&
        copied.startOffset === token.startOffset && copied.endOffset === token.endOffset;
    });
}

/** A prepared placement names every new token. The source and complete
 * inserted span must both survive acceptance and any live merge. */
function wordPlacement(document: ScriptDocumentV2, proof: StashWordPlacementV2) {
  const note = stashNote(document, proof.noteRowId);
  if (note?.plainDirection !== true || stashNoteContentStampV2(note) !== proof.sourceStamp ||
      note.tokens.length !== proof.tokenIds.length) return null;
  const owner = document.activeDraft.blocks.find((row): row is NarrationBlockV2 =>
    row.type === "narration" && row.tokens.some(({ id }) => id === proof.tokenIds[0]));
  if (!owner || owner.plainDirection === true) return null;
  const range = commentTextRangeV2(owner, {
    kind: "text", blockId: owner.id, startTokenId: proof.tokenIds[0]!, endTokenId: proof.tokenIds.at(-1)!,
  });
  if (!range || !sameAuthoringJsonV2(range.tokens.map(({ id }) => id), proof.tokenIds) ||
      !sameAuthoringJsonV2(range.tokens.map(({ value }) => value), note.tokens.map(({ value }) => value)) ||
      owner.text.slice(range.start, range.end) !== note.text.slice(note.tokens[0]!.startOffset, note.tokens.at(-1)!.endOffset)) return null;
  return { note, owner };
}

function followWordPlacement(before: ScriptDocumentV2, after: ScriptDocumentV2, saved: CommentAttachmentV2,
  placements: StashWordPlacementV2[], returnOperationId: string): CommentAttachmentV2 | null {
  const parked = saved.parkedStashRangeV1;
  if (!parked) return null;
  const selection = parkedSelection(saved);
  const source = stashNote(before, parked.rowId);
  if (!source || exactWordEvidence(source, selection)?.raw !== parked.raw) return null;
  const candidates = placements.filter(proof => proof.noteRowId === source.id &&
    stashNoteContentStampV2(source) === proof.sourceStamp && wordPlacement(after, proof));
  if (candidates.length !== 1) return null;
  const proof = candidates[0]!;
  const { owner } = wordPlacement(after, proof)!;
  const ids = new Set(proof.tokenIds);
  if (before.activeDraft.blocks.some(row => row.type === "narration" && row.tokens.some(({ id }) => ids.has(id)))) return null;
  const start = source.tokens.findIndex(({ id }) => id === selection.tokens[0]?.id);
  const end = source.tokens.findIndex(({ id }) => id === selection.tokens.at(-1)?.id);
  const target = attachment(after, { kind: "text", blockId: owner.id,
    startTokenId: proof.tokenIds[start]!, endTokenId: proof.tokenIds[end]! });
  if (!target || target.quotedText !== saved.quotedText || exactWordEvidence(owner, target)?.raw !== parked.raw) return null;
  if (saved.anchorCapture) {
    target.status = "stale";
    target.pendingStashReturnV1 = {
      kind: "placement", returnOperationId, placement: structuredClone(proof), raw: parked.raw,
    };
  }
  return target;
}

/** A reversible Stash row removes the copy and leaves its original note in
 * Stash. Translate the verified selection by position in that exact copy. */
function reparkStashCopy(before: ScriptDocumentV2, after: ScriptDocumentV2, saved: CommentAttachmentV2, copyId: string) {
  if (saved.anchor.kind !== "text" || saved.anchor.blockId !== copyId ||
      saved.status !== "attached" && !saved.anchorCapture) return;
  const copy = before.activeDraft.blocks.find(row => row.id === copyId);
  if (copy?.type !== "narration" || !copy.stashOrigin?.sourceNoteRowId ||
      copy.stashOrigin.returnEligible !== true || after.activeDraft.blocks.some(row => row.id === copyId) ||
      stashRows(after).some(row => row.id === copyId)) return;
  const note = stashNote(after, copy.stashOrigin.sourceNoteRowId);
  const original = stashNote(before, copy.stashOrigin.sourceNoteRowId);
  if (!note || !original || stashNoteContentStampV2(note) !== stashNoteContentStampV2(original) ||
      copy.stashOrigin.sourceContentStamp !== stashNoteContentStampV2(note) || !sameNoteCopyContent(note, copy)) return;
  const checklist = stashChecklistV2(original);
  const unchecked = copy.stashOrigin.completionCaused && checklist.completed &&
    checklist.automaticCopyId === copy.id && checklist.manualRevision === copy.stashOrigin.completionManualRevision;
  const expected = unchecked ? { completed: false, manualRevision: checklist.manualRevision } : checklist;
  if (!sameAuthoringJsonV2(stashChecklistV2(note), expected)) return;
  const evidence = exactWordEvidence(copy, saved);
  if (!evidence) return;
  const start = copy.tokens.findIndex(({ id }) => id === saved.tokens[0]?.id);
  const end = copy.tokens.findIndex(({ id }) => id === saved.tokens.at(-1)?.id);
  const anchor = { kind: "text" as const, blockId: note.id, startTokenId: note.tokens[start]!.id, endTokenId: note.tokens[end]!.id };
  const range = commentTextRangeV2(note, anchor);
  if (!range || note.text.slice(range.start, range.end) !== evidence.raw ||
      commentQuoteV2(note, range.start, range.end) !== saved.quotedText) return;
  saved.status = "stale";
  // Keep the original live anchor available for Undo. Only a Stash placement
  // uses the mapping to tokens in the source note.
  saved.parkedStashRangeV1 = { rowId: note.id, raw: evidence.raw, sourceTokens: range.tokens };
  return true;
}

/** Verify the persisted, server-authorized note-to-copy mapping before projecting a live capture. */
export function isStashReturnCurrentV1(document: ScriptDocumentV2, saved: CommentAttachmentV2): boolean {
  const proof = saved.pendingStashReturnV1;
  if (!proof || saved.anchor.kind !== "text") return false;
  if (proof.kind === "move") {
    const owners = wordOwners(document.activeDraft.blocks, saved);
    return owners.length === 1 && owners[0]!.id === proof.rowId &&
      saved.anchor.blockId === proof.rowId && !wordOwners(stashRows(document), saved).length &&
      exactWordEvidence(owners[0]!, saved)?.raw === proof.raw;
  }
  if (proof.kind === "placement") {
    const placed = wordPlacement(document, proof.placement);
    return !!placed && saved.anchor.blockId === placed.owner.id &&
      exactWordEvidence(placed.owner, saved)?.raw === proof.raw;
  }
  const note = stashNote(document, proof.noteRowId);
  if (!note || note.plainDirection !== true || stashNoteContentStampV2(note) !== proof.sourceContentStamp) return false;
  const copies = document.activeDraft.blocks.filter((row): row is NarrationBlockV2 =>
    row.type === "narration" && row.stashOrigin?.sourceNoteRowId === proof.noteRowId);
  if (copies.length !== 1) return false;
  const copy = copies[0]!;
  if (copy.id !== proof.copyRowId || copy.stashOrigin?.kind !== "note" ||
      copy.stashOrigin.sourceContentStamp !== proof.sourceContentStamp || copy.stashOrigin.returnEligible !== true ||
      !sameNoteCopyContent(note, copy) || !Number.isSafeInteger(proof.startTokenIndex) ||
      !Number.isSafeInteger(proof.endTokenIndex) || proof.startTokenIndex < 0 ||
      proof.endTokenIndex < proof.startTokenIndex || proof.endTokenIndex >= note.tokens.length) return false;
  const start = proof.startTokenIndex;
  const end = proof.endTokenIndex;
  if (saved.anchor.blockId !== copy.id || saved.anchor.startTokenId !== copy.tokens[start]!.id ||
      saved.anchor.endTokenId !== copy.tokens[end]!.id) return false;
  const noteRange = commentTextRangeV2(note, {
    kind: "text", blockId: note.id, startTokenId: note.tokens[start]!.id, endTokenId: note.tokens[end]!.id,
  });
  const copyRange = commentTextRangeV2(copy, saved.anchor);
  if (!noteRange || !copyRange || !sameAuthoringJsonV2(copyRange.tokens, saved.tokens) ||
      !sameAuthoringJsonV2(noteRange.tokens.map(({ value }) => value), copyRange.tokens.map(({ value }) => value)) ||
      note.text.slice(noteRange.start, noteRange.end) !== proof.raw ||
      copy.text.slice(copyRange.start, copyRange.end) !== proof.raw ||
      commentQuoteV2(note, noteRange.start, noteRange.end) !== saved.quotedText ||
      commentQuoteV2(copy, copyRange.start, copyRange.end) !== saved.quotedText) return false;
  return true;
}

/** Consume a trusted place_stash_rows receipt only when every selected source word
 * is still in its original note and the new spoken row is an exact full-note copy. */
function followStashNoteCopy(
  before: ScriptDocumentV2, after: ScriptDocumentV2, saved: CommentAttachmentV2, authorizedNoteIds: readonly string[], returnOperationId: string,
): CommentAttachmentV2 | null {
  const proof = saved.parkedStashRangeV1;
  if (!proof || !authorizedNoteIds.includes(proof.rowId)) return null;
  const noteBefore = stashNote(before, proof.rowId);
  const noteAfter = stashNote(after, proof.rowId);
  if (!noteBefore || !noteAfter || noteBefore.plainDirection !== true || noteAfter.plainDirection !== true ||
      stashNoteContentStampV2(noteBefore) !== stashNoteContentStampV2(noteAfter)) return null;
  const selection = parkedSelection(saved);
  const prior = exactWordEvidence(noteBefore, selection);
  const current = exactWordEvidence(noteAfter, selection);
  if (!prior || !current || prior.raw !== proof.raw || current.raw !== proof.raw) return null;
  const startTokenIndex = noteAfter.tokens.findIndex(({ id }) => id === selection.tokens[0]?.id);
  const endTokenIndex = noteAfter.tokens.findIndex(({ id }) => id === selection.tokens.at(-1)?.id);
  if (startTokenIndex < 0 || endTokenIndex < startTokenIndex ||
      !sameAuthoringJsonV2(noteAfter.tokens.slice(startTokenIndex, endTokenIndex + 1)
        .map(({ id, value }) => ({ id, value })), selection.tokens)) return null;
  if (before.activeDraft.blocks.some((row) => row.type === "narration" &&
      row.stashOrigin?.sourceNoteRowId === proof.rowId)) return null;
  const copies = after.activeDraft.blocks.filter((row): row is NarrationBlockV2 =>
    row.type === "narration" && row.stashOrigin?.sourceNoteRowId === proof.rowId);
  if (copies.length !== 1) return null;
  const copy = copies[0]!;
  const sourceContentStamp = stashNoteContentStampV2(noteAfter);
  if (before.activeDraft.blocks.some((row) => row.id === copy.id) || copy.stashOrigin?.kind !== "note" ||
      copy.stashOrigin.sourceContentStamp !== sourceContentStamp || copy.stashOrigin.returnEligible !== true ||
      !sameNoteCopyContent(noteAfter, copy)) return null;
  const anchor: TextAnchor = { kind: "text", blockId: copy.id,
    startTokenId: copy.tokens[startTokenIndex]!.id, endTokenId: copy.tokens[endTokenIndex]!.id };
  const target = attachment(after, anchor);
  if (!target || target.quotedText !== saved.quotedText ||
      copy.text.slice(copy.tokens[startTokenIndex]!.startOffset, copy.tokens[endTokenIndex]!.endOffset) !== proof.raw) return null;
  if (saved.anchorCapture) {
    target.status = "stale";
    target.pendingStashReturnV1 = { kind: "copy", returnOperationId, noteRowId: proof.rowId, copyRowId: copy.id, sourceContentStamp,
      raw: proof.raw, startTokenIndex, endTokenIndex };
  }
  return target;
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
  const card = commentCardOccurrenceV2(row, anchor.cardId);
  if (!card) return undefined;
  const canonical = JSON.stringify(card.evidence, (_key, value: unknown) =>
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
  const before = structuredClone(thread.attachment);
  // A manual reattachment ends the Stash proof. Its inverse restores the old
  // anchor without reviving evidence that could have expired while detached.
  delete before.parkedStashRangeV1;
  delete before.pendingStashReturnV1;
  delete before.removedRowV1;
  return { before, after, ...(card !== undefined && { cardEvidence: card }) };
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
  const previous = anchor.kind === "card" ? before.activeDraft.blocks.find(block => block.id === anchor.blockId) : undefined;
  const oldCard = anchor.kind === "card" && previous ? commentCardOccurrenceV2(previous, anchor.cardId) : undefined;
  const holders = document.activeDraft.blocks.filter((block) => block.type === "narration" && block.id !== anchor.blockId && (
    anchor.kind === "text"
      ? block.tokens.some((token) => token.id === anchor.startTokenId)
      : (() => {
        const card = commentCardOccurrenceV2(block, anchor.cardId);
        return !!card && (oldCard?.placement === "overlay"
          ? card.placement === "overlay" && sameAuthoringJsonV2(card.payload, oldCard.payload)
          : card.placement !== "overlay");
      })()));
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
      const removedRowThreads = new Set(op.kind === "replace_document" ? op.removedRowThreadsV1 : []);
      for (const thread of next.threads) {
        const saved = thread.attachment;
        if (saved.pendingStashReturnV1) {
          // Consume the proof only on the revision that placed the note.
          // No later saved revision may grant a new live capture.
          delete saved.pendingStashReturnV1;
          saved.status = "stale";
          continue;
        }
        if (saved.removedRowV1) {
          if (saved.anchor.kind !== "between_blocks" && newRows.has(saved.anchor.blockId)) {
            const returned = returnToRow(document, saved, op.id);
            if (returned) thread.attachment = returned;
            else delete saved.removedRowV1;
          }
          delete saved.orphanedByDocumentOperationId;
          continue;
        }
        const removed = removedRowThreads.has(thread.id) ? removedRowProofV1(state.document, document, saved) : null;
        if (op.kind === "replace_document") {
          const copyId = saved.anchor.kind === "text" ? saved.anchor.blockId : undefined;
          if (copyId && op.reversibleStashCopyIdsV2?.includes(copyId) &&
              (!saved.anchorCapture || op.liveStashParkThreadsV1?.includes(thread.id)) &&
              reparkStashCopy(state.document, document, saved, copyId)) {
            if (!saved.anchorCapture) saved.orphanedByDocumentOperationId = op.id;
            continue;
          }
          if (op.stashWordPlacementsV2 && saved.parkedStashRangeV1) {
            const returned = followWordPlacement(state.document, document, saved, op.stashWordPlacementsV2, op.id);
            if (returned) {
              thread.attachment = returned;
              continue;
            }
          }
        }
        if (saved.anchorCapture) {
          // The service verifies this capture against the pre-edit live head
          // before allowing the exact Draft→Stash token transfer to be parked.
          if (removed && !saved.parkedStashRangeV1) {
            saved.removedRowV1 = removed;
            saved.status = "stale";
          } else if (saved.parkedStashRangeV1) {
            const noteRowId = saved.parkedStashRangeV1.rowId;
            if (op.kind === "replace_document" && op.stashNoteReturnsV1?.includes(noteRowId)) {
              const returned = followStashNoteCopy(state.document, document, saved, op.stashNoteReturnsV1, op.id);
              if (returned) thread.attachment = returned;
              else {
                delete saved.parkedStashRangeV1;
                saved.status = "stale";
              }
            } else {
              thread.attachment = followStashRange(state.document, document, saved,
                op.kind === "replace_document" && op.stashReturnV1 === true, op.id);
            }
          } else if (op.kind === "replace_document" && op.liveStashParkThreadsV1?.includes(thread.id)) {
            parkStashRange(state.document, document, saved);
            if (saved.parkedStashRangeV1) {
              saved.status = "stale";
              delete saved.orphanedByDocumentOperationId;
            }
          }
          // Existing live captures are never downgraded to snapshot-only proof.
          continue;
        }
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
          const parked = thread.attachment.parkedStashRangeV1;
          if (thread.attachment.status === "stale" && op.kind === "replace_document" && parked &&
              op.stashNoteReturnsV1?.includes(parked.rowId)) {
            const returned = followStashNoteCopy(state.document, document, thread.attachment, op.stashNoteReturnsV1, op.id);
            if (returned) thread.attachment = returned;
            else delete thread.attachment.parkedStashRangeV1;
          }
          if (thread.attachment.status === "stale") {
            thread.attachment = followStashRange(state.document, document, thread.attachment,
              op.kind === "replace_document" && op.stashReturnV1 === true, op.id);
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
          if (op.kind === "replace_document") {
            thread.attachment.orphanedByDocumentOperationId = op.id;
            parkStashRange(state.document, document, thread.attachment);
            if (removed) thread.attachment.removedRowV1 = removed;
          }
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
      } else if (op.kind === "complete_stash_return") {
        const saved = thread.attachment;
        const pending = saved.pendingStashReturnV1;
        if (!pending || !sameAuthoringJsonV2(saved.anchor, op.anchor)) throw new Error("Missing exact Stash return proof.");
        const capture = op.anchorCapture;
        if (capture && (!isStashReturnCurrentV1(next.document, saved) ||
            capture.projectId !== next.document.projectId || !capture.liveText ||
            capture.liveText.quote !== pending.raw)) throw new Error("Invalid live Stash return capture.");
        delete saved.pendingStashReturnV1;
        if (capture) {
          saved.anchorCapture = structuredClone(capture);
          saved.status = "attached";
        } else {
          saved.status = "stale";
        }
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

/** Count retained operations, excluding deletions and automatic live captures. */
export function commentOperationCountV2(state: CommentStateV2): number {
  return (state.compacted?.operations.filter(({ operation }) => operation.kind !== "delete" && operation.kind !== "complete_stash_return").length ?? 0) +
    state.history.filter((op) => op.kind !== "delete" && op.kind !== "complete_stash_return").length;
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
  const operations = (state.compacted?.operations ?? []).filter(({ operation }) => operation.kind !== "complete_stash_return");
  for (const op of state.history.slice(0, count)) {
    const result = applyRecord(base, base.revision, op, true);
    if (!result.ok) throw new Error(result.error);
    base = result.state;
    if (isDocumentOperation(op) || op.kind === "complete_stash_return") continue;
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
    } else if (op.kind !== "reattach" && op.kind !== "complete_stash_return") thread!.resolved = op.kind === "resolve";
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
