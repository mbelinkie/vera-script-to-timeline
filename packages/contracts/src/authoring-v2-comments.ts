import type { NarrationBlockV2, ScriptDocumentV2 } from "./generated/contracts-v2.js";
import { deserializeAuthoringDocumentV2, serializeAuthoringDocumentV2 } from "./authoring-v2-rows.js";
import { sameAuthoringJsonV2 } from "./authoring-v2-json.js";
import { commentQuoteV2 } from "./authoring-v2-stage-directions.js";
import { stashNoteContentStampV2 } from "./authoring-v2-stash-checklist.js";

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

export interface CommentMessageV2 {
  id: string; actorId: string; body: string; mentionActorIds: string[];
}
export interface CommentAttachmentV2 {
  anchor: CommentAnchorV2;
  status: "attached" | "stale";
  /** Exact semantic evidence, never a search query for automatic repair. */
  tokens: { id: string; value: string }[];
  quotedText: string | null;
  /** Replay-derived provenance for a single document edit, not an auto-repair hint. */
  orphanedByDocumentOperationId?: string;
  /** Replay-only evidence of uninterrupted ownership of the exact text in Stash. */
  parkedStashRangeV1?: { rowId: string; raw: string };
  /** Exact return proof awaiting capture in the corresponding live save. */
  pendingStashReturnV1?: { kind: "move"; rowId: string; raw: string } | {
    kind: "copy"; noteRowId: string; copyRowId: string; sourceContentStamp: string; raw: string;
    startTokenIndex: number; endTokenIndex: number;
  };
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
type Attribution = { id: string; actorId: string };
type Anchored = { anchor: CommentAnchorV2; anchorCapture?: CommentAnchorCaptureV2 };
type MessageInput = { messageId: string; body: string; mentionActorIds: string[] };
export type CommentOperationV2 = Attribution & (
  /** An omitted type is ordinary, which is how every comment saved before types existed reads. */
  | ({ kind: "create"; threadId: string; type?: CommentTypeV2 } & Anchored & MessageInput)
  | ({ kind: "reply"; threadId: string } & MessageInput)
  | { kind: "resolve"; threadId: string }
  | { kind: "reopen"; threadId: string }
  | ({ kind: "reattach"; threadId: string } & Anchored)
  | { kind: "complete_stash_return"; threadId: string; anchor: CommentAnchorV2; anchorCapture?: CommentAnchorCaptureV2 }
  | { kind: "replace_document"; document: ScriptDocumentV2; stashReturnV1?: true;
      stashNoteReturnsV1?: string[]; liveStashParkThreadsV1?: string[] }
  | { kind: "undo_document"; document: ScriptDocumentV2; undoOfOperationId: string }
);
export interface CommentStateV2 {
  initialDocument: ScriptDocumentV2;
  document: ScriptDocumentV2;
  revision: number;
  threads: CommentThreadV2[];
  history: CommentOperationV2[];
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

function operationInput(value: unknown): CommentOperationV2 {
  const op = record(value);
  const names = op.kind === "create" ? "id actorId kind threadId anchor messageId body mentionActorIds"
    : op.kind === "reply" ? "id actorId kind threadId messageId body mentionActorIds"
      : op.kind === "resolve" || op.kind === "reopen" ? "id actorId kind threadId"
        : op.kind === "reattach" ? "id actorId kind threadId anchor"
          : op.kind === "complete_stash_return" ? "id actorId kind threadId anchor"
          : op.kind === "replace_document" ? "id actorId kind document"
            : op.kind === "undo_document" ? "id actorId kind document undoOfOperationId" : "";
  if (!names) throw new Error("Unsupported comment operation.");
  const capture = (op.kind === "create" || op.kind === "reattach" || op.kind === "complete_stash_return") && Object.hasOwn(op, "anchorCapture");
  const typed = op.kind === "create" && Object.hasOwn(op, "type");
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
  fields(op, names + (capture ? " anchorCapture" : "") + (stashReturn ? " stashReturnV1" : "") +
    (stashNoteReturns ? " stashNoteReturnsV1" : "") + (liveStashParks ? " liveStashParkThreadsV1" : "") + (typed ? " type" : ""));
  for (const key of ["id", "actorId", "threadId", "messageId", "body", "undoOfOperationId"]) {
    if (key in op && !nonempty(op[key])) throw new Error(`${key} must be nonempty.`);
  }
  if ("anchor" in op) {
    const anchor = anchorInput(op.anchor);
    if (capture) validateCommentAnchorCaptureV2(op.anchorCapture, anchor);
  }
  if ("mentionActorIds" in op && (!Array.isArray(op.mentionActorIds) || !Array.from(op.mentionActorIds).every(nonempty) || new Set(op.mentionActorIds).size !== op.mentionActorIds.length)) throw new Error("Mentions must be distinct stable actor IDs.");
  return op as unknown as CommentOperationV2;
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

/** Maintain proof across every revision, even legacy ones. Only new replacements
 * may consume it to revive a thread; historical explicit Reattach remains valid. */
function followStashRange(before: ScriptDocumentV2, after: ScriptDocumentV2, saved: CommentAttachmentV2,
  allowReturn: boolean): CommentAttachmentV2 {
  const proof = saved.parkedStashRangeV1;
  if (!proof) return saved;
  const matches = (owners: NarrationBlockV2[]) => owners.length === 1 &&
    owners[0]!.id === proof.rowId && exactWordEvidence(owners[0]!, saved)?.raw === proof.raw;
  const active = wordOwners(after.activeDraft.blocks, saved);
  const parked = wordOwners(stashRows(after), saved);
  const source = stashNote(before, proof.rowId);
  const remaining = stashNote(after, proof.rowId);
  const sameSource = source ? !!remaining && stashNoteContentStampV2(source) === stashNoteContentStampV2(remaining)
    : !remaining;
  const continuous = sameSource && !wordOwners(before.activeDraft.blocks, saved).length &&
    matches(wordOwners(stashRows(before), saved));
  if (continuous && !active.length && matches(parked)) return saved;
  delete saved.parkedStashRangeV1;
  if (continuous && allowReturn && !parked.length && matches(active)) {
    const evidence = exactWordEvidence(active[0]!, saved)!;
    const target = attachment(after, evidence.anchor);
    if (target && saved.anchorCapture) {
      target.status = "stale";
      target.pendingStashReturnV1 = { kind: "move", rowId: proof.rowId, raw: proof.raw };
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
  before: ScriptDocumentV2, after: ScriptDocumentV2, saved: CommentAttachmentV2, authorizedNoteIds: readonly string[],
): CommentAttachmentV2 | null {
  const proof = saved.parkedStashRangeV1;
  if (!proof || !authorizedNoteIds.includes(proof.rowId)) return null;
  const noteBefore = stashNote(before, proof.rowId);
  const noteAfter = stashNote(after, proof.rowId);
  if (!noteBefore || !noteAfter || noteBefore.plainDirection !== true || noteAfter.plainDirection !== true ||
      stashNoteContentStampV2(noteBefore) !== stashNoteContentStampV2(noteAfter)) return null;
  const prior = exactWordEvidence(noteBefore, saved);
  const current = exactWordEvidence(noteAfter, saved);
  if (!prior || !current || prior.raw !== proof.raw || current.raw !== proof.raw) return null;
  const startTokenIndex = noteAfter.tokens.findIndex(({ id }) => id === saved.tokens[0]?.id);
  const endTokenIndex = noteAfter.tokens.findIndex(({ id }) => id === saved.tokens.at(-1)?.id);
  if (startTokenIndex < 0 || endTokenIndex < startTokenIndex ||
      !sameAuthoringJsonV2(noteAfter.tokens.slice(startTokenIndex, endTokenIndex + 1)
        .map(({ id, value }) => ({ id, value })), saved.tokens)) return null;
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
    target.pendingStashReturnV1 = { kind: "copy", noteRowId: proof.rowId, copyRowId: copy.id, sourceContentStamp,
      raw: proof.raw, startTokenIndex, endTokenIndex };
  }
  return target;
}

function capturedAttachment(document: ScriptDocumentV2, op: Anchored): CommentAttachmentV2 | null {
  if (op.anchorCapture && op.anchorCapture.projectId !== document.projectId) return null;
  const target = attachment(document, op.anchor);
  if (target && op.anchorCapture?.liveText) target.anchorCapture = structuredClone(op.anchorCapture);
  return target;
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

/** A sequential local transaction; refusal returns the original state, including its history. */
export function applyCommentOperationV2(state: CommentStateV2, expectedRevision: number, input: CommentOperationV2): CommentResultV2 {
  try {
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== state.revision || expectedRevision === Number.MAX_SAFE_INTEGER) throw new Error("Stale comment revision.");
    const op = operationInput(input);
    if (state.history.some((prior) => prior.id === op.id)) throw new Error("Duplicate operation ID.");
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
      for (const thread of next.threads) {
        const saved = thread.attachment;
        if (saved.pendingStashReturnV1) {
          // Consume the proof only on the revision that placed the note.
          // No later saved revision may grant a new live capture.
          delete saved.pendingStashReturnV1;
          saved.status = "stale";
          continue;
        }
        if (saved.anchorCapture) {
          // The service verifies this capture against the pre-edit live head
          // before allowing the exact Draft→Stash token transfer to be parked.
          if (op.kind === "replace_document" && saved.parkedStashRangeV1) {
            const noteRowId = saved.parkedStashRangeV1.rowId;
            if (op.stashNoteReturnsV1?.includes(noteRowId)) {
              const returned = followStashNoteCopy(state.document, document, saved, op.stashNoteReturnsV1);
              if (returned) thread.attachment = returned;
              else {
                delete saved.parkedStashRangeV1;
                saved.status = "stale";
              }
            } else {
              thread.attachment = followStashRange(state.document, document, saved, op.stashReturnV1 === true);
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
          if (op.kind === "undo_document" && thread.attachment.orphanedByDocumentOperationId === op.undoOfOperationId) {
            const restored = attachment(document, thread.attachment.anchor);
            if (restored && sameAuthoringJsonV2(restored.tokens, thread.attachment.tokens) &&
              restored.quotedText === thread.attachment.quotedText) thread.attachment = restored;
          }
          const parked = thread.attachment.parkedStashRangeV1;
          if (thread.attachment.status === "stale" && op.kind === "replace_document" && parked &&
              op.stashNoteReturnsV1?.includes(parked.rowId)) {
            const returned = followStashNoteCopy(state.document, document, thread.attachment, op.stashNoteReturnsV1);
            if (returned) thread.attachment = returned;
            else delete thread.attachment.parkedStashRangeV1;
          }
          if (thread.attachment.status === "stale") {
            thread.attachment = followStashRange(state.document, document, thread.attachment,
              op.kind === "replace_document" && op.stashReturnV1 === true);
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
          }
        }
        else thread.attachment.quotedText = current.quotedText;
      }
    } else {
      let thread = next.threads.find((thread) => thread.id === op.threadId);
      if (op.kind === "create") {
        if (thread) throw new Error("Duplicate thread ID.");
        const target = capturedAttachment(next.document, op);
        if (!target) throw new Error("Missing or ambiguous anchor target.");
        thread = { id: op.threadId, type: op.type ?? "ordinary", attachment: target, resolved: false, messages: [] };
        next.threads.push(thread);
      }
      if (!thread) throw new Error("Missing comment thread.");
      if (op.kind === "reply" && thread.type === "citation") throw new Error("Citation comments do not accept replies.");
      if (op.kind === "create" || op.kind === "reply") {
        if (next.threads.some((item) => item.messages.some((message) => message.id === op.messageId))) throw new Error("Duplicate message ID.");
        thread.messages.push({ id: op.messageId, actorId: op.actorId, body: op.body, mentionActorIds: [...op.mentionActorIds] });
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
      } else {
        // The service proves staleness of live attachments at commit time.
        if (thread.attachment.status !== "stale" && !(thread.attachment.anchorCapture && op.anchorCapture)) {
          throw new Error("Only stale threads can be reattached.");
        }
        const target = capturedAttachment(next.document, op);
        if (!target) throw new Error("Missing or ambiguous reattachment target.");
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

/** Local value round trip via validated replay, not durable service storage. */
export function serializeCommentStateV2(state: CommentStateV2): string {
  const json = JSON.stringify({ schemaVersion: "authoring-comments/v1", initialDocument: state.initialDocument, operations: state.history });
  const replayed = deserializeCommentStateV2(json);
  if (!sameAuthoringJsonV2(state, replayed)) throw new Error("Comment state does not match its operation history.");
  return json;
}
export function deserializeCommentStateV2(json: string): CommentStateV2 {
  const saved = record(JSON.parse(json) as unknown);
  fields(saved, "schemaVersion initialDocument operations");
  if (saved.schemaVersion !== "authoring-comments/v1" || !Array.isArray(saved.operations)) throw new Error("Unsupported comment save format.");
  const document = deserializeAuthoringDocumentV2(JSON.stringify(saved.initialDocument));
  if (!document.ok) throw new Error("Invalid saved comment document.");
  let state = createCommentStateV2(document.document);
  for (const operation of saved.operations) {
    const result = applyCommentOperationV2(state, state.revision, operationInput(operation));
    if (!result.ok) throw new Error(result.error);
    state = result.state;
  }
  return state;
}
