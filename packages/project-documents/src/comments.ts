import { createHash } from "node:crypto";

import type { PrincipalRef } from "@vera/contracts";
import type { ReplacedShotV2 } from "@vera/contracts/authoring-v2-comments";
import {
  MAX_COMMENT_TARGET_LABEL_UNITS,
  applyCommentOperationV2,
  commentQuoteV2,
  commentTextRangeV2,
  isStashReturnCurrentV1,
  commentAnchorInDocumentV2,
  commentCardOccurrenceV2,
  commentOperationCountV2,
  commentStatePartsV2,
  compactCommentStateV2,
  createCommentStateV2,
  deserializeCommentStateV2,
  isRedactedCommentOperationV2,
  redactCommentOperationV2,
  reattachmentProofV2,
  reattachmentHistoryProofV2,
  removedRowProofV1,
  serializeCommentStateV2,
  type CommentAnchorCaptureV2,
  type CommentAnchorV2,
  type CommentAttachmentV2,
  type CommentOperationV2,
  type CommentRecordV2,
  type CommentMessageV2,
  type CommentStateV2,
  type CommentThreadV2,
  type StashWordPlacementV2,
} from "@vera/contracts/authoring-v2";
import { researchClipTitleV2 } from "@vera/contracts/research-plain-clip";
import type { FrozenProductionNoteV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import {
  ProjectAuthError,
  ProjectAuthorizationService,
  ProjectSerializationConflictError,
  type SqlClient,
  type SqlPool,
} from "@vera/project-authorization";

import { trustedCommentOperation } from "./comment-input.js";
import {
  checkedDocument,
  fingerprint,
  ProjectDocumentError,
  ProjectDocumentInputError,
  requireHistoryLimit,
  requireRevision,
  requireUuid,
  sha256,
} from "./model.js";

export const MAX_COMMENT_OPERATIONS = 5_000;
/** Deletions do not count towards the limit, so deleting always stays possible: at most one for each message. */
export const MAX_SAVED_COMMENT_OPERATIONS = 2 * MAX_COMMENT_OPERATIONS;
const MAX_STATE_BYTES = 8 * 1024 * 1024;

interface DocumentRow {
  document_id: string;
  revision: string;
  document_json: string;
  content_digest: string;
}
interface CommentRow {
  document_id: string;
  document_revision: string;
  comment_revision: string;
  state_json: string;
  state_digest: string;
}
interface EventRow {
  comment_revision: string;
  expected_comment_revision: string;
  document_revision: string;
  request_digest: string;
  operation_json: string;
}

/** Acquired under the transaction's live-head lock, before its saved document lock. */
export interface CommentLiveHead {
  documentRevision: number;
  liveSequence: number;
  materialized: boolean;
  matches(capture: CommentAnchorCaptureV2, documentId: string): Promise<boolean>;
  /** Verify a selection against the locked head and saved tokens before a Stash transfer. */
  matchesLockedRange?(capture: CommentAnchorCaptureV2, documentId: string,
    expectedDocument: ScriptDocumentV2): Promise<boolean>;
  capture?(anchor: CommentAnchorV2, documentId: string): Promise<CommentAnchorCaptureV2 | null>;
}
export type CommentAnchorResolver = (db: SqlClient, projectId: string, lock?: "update") => Promise<CommentLiveHead | null>;

export interface CommentDocumentRevisionContext {
  /** Live head locked before the saved document head; absent means no live proof is granted. */
  live?: CommentLiveHead | null;
  /** Note IDs copied by the server's actual place_stash_rows command. */
  stashNoteReturnsV1?: readonly string[];
  reversibleStashCopyId?: string;
  /** Occurrence verified against the saved document and the proposed replacement. */
  replacedShot?: ReplacedShotV2;
}

function containsStashedAnchorRange(document: ScriptDocumentV2, attachment: CommentStateV2["threads"][number]["attachment"]): boolean {
  const originalAnchor = attachment.anchor;
  if (originalAnchor.kind !== "text") return false;
  const selected = attachment.tokens.map(({ id, value }) => ({ id, value }));
  return (document.stash ?? []).some((bundle) => bundle.rows.some((row) => {
    if (row.type !== "narration") return false;
    const anchor = { kind: "text" as const, blockId: row.id,
      startTokenId: originalAnchor.startTokenId, endTokenId: originalAnchor.endTokenId };
    const range = commentTextRangeV2(row, anchor);
    return range !== null && JSON.stringify(range.tokens.map(({ id, value }) => ({ id, value }))) ===
      JSON.stringify(selected) && commentQuoteV2(row, range.start, range.end) === attachment.quotedText;
  }));
}

export interface CommentMentionPage {
  targets: { actorId: string }[];
  nextAfterActorId: string | null;
}

export interface CommentView {
  projectId: string;
  documentRevision: number;
  commentRevision: number;
  threads: CommentThreadView[];
}

type CommentHistoryEntry = Pick<
  Exclude<Extract<CommentOperationV2, { threadId: string }>, { kind: "complete_stash_return" }>,
  "kind" | "actorId"
> & {
  authorLabel?: string;
  actedAt?: string;
  targetLabel?: string;
};
/** Times are when the server saved each text. They come from its events, so they are never client-supplied. */
export interface CommentVersionView { body: string; postedAt?: string }
export type CommentMessageView = Omit<CommentMessageV2, "versions"> & {
  authorLabel?: string;
  postedAt?: string;
  editedAt?: string;
  /** Earlier texts, newest first, for everyone who can see the thread. */
  versions?: CommentVersionView[];
};
export type CommentThreadView = Omit<CommentThreadV2, "messages"> & {
  messages: CommentMessageView[]; history: CommentHistoryEntry[];
};
export interface CommentMutationInput {
  expectedCommentRevision: number;
  clientMutationId: string;
  operation: unknown;
  /** Issued by the existing editing session service, for editing actions only. */
  writeSessionId?: string;
}
export interface CommentMutationReceipt {
  projectId: string;
  clientMutationId: string;
  commentRevision: number;
  digest: string;
  duplicateDelivery: boolean;
}

const unavailable = (): ProjectDocumentError => new ProjectDocumentError("service_unavailable", 503);
const missing = (): ProjectDocumentError => new ProjectDocumentError("not_found", 404);
const anchorConflict = (): ProjectDocumentError =>
  new ProjectDocumentError("version_conflict", 409, { commentAnchor: "selection_changed" });
const reused = (): ProjectDocumentError => new ProjectDocumentError("idempotency_conflict", 409);

/** Shared catalog only: an edit adds these mentions, and their membership was not locked with the author's. */
class UncheckedMentions extends Error {
  constructor(readonly actorIds: readonly string[]) { super("Comment mentions are not checked yet."); }
}

function safeInt(value: string): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw unavailable();
  return number;
}
function pgCode(error: unknown): string | undefined {
  if (error && typeof error === "object" && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return undefined;
}
async function retry<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ProjectDocumentError || error instanceof ProjectAuthError ||
          error instanceof UncheckedMentions) throw error;
      if (error instanceof ProjectSerializationConflictError ||
          pgCode(error) === "40001" || pgCode(error) === "40P01") {
        if (attempt < 2) continue;
      }
      throw unavailable();
    }
  }
  throw unavailable();
}

// Open pages read comments every few seconds, and a replay costs more the longer the history. The
// digest names the exact saved bytes, so an unchanged state is replayed once per process. Applying an
// operation never changes the state it is given. One entry per project: a newer state replaces it.
const replayed = new Map<string, { digest: string; state: CommentStateV2 }>();
const MAX_REPLAYED_PROJECTS = 32;
function replay(projectId: string, row: CommentRow): CommentStateV2 {
  const known = replayed.get(projectId);
  replayed.delete(projectId);
  const entry = known?.digest === row.state_digest ? known : { digest: row.state_digest, state: deserializeCommentStateV2(row.state_json) };
  replayed.set(projectId, entry);
  if (replayed.size > MAX_REPLAYED_PROJECTS) replayed.delete(replayed.keys().next().value!);
  return entry.state;
}

/** The caller must hold the document row lock before accessing a comment head. */
async function readCommentState(
  db: SqlClient, projectId: string, document: ScriptDocumentV2,
  documentRevision: number, lock: "FOR UPDATE" | "FOR SHARE" | "",
): Promise<{ state: CommentStateV2; row: CommentRow | undefined }> {
  const result = await db.query<CommentRow>(
    "SELECT document_id,document_revision::text,comment_revision::text,state_json,state_digest " +
      `FROM stt_comment_heads WHERE project_id=$1 ${lock}`,
    [projectId],
  );
  const row = result.rows[0];
  if (!row) return { state: createCommentStateV2(document), row: undefined };
  if (row.document_id !== document.id || safeInt(row.document_revision) !== documentRevision ||
      Buffer.byteLength(row.state_json, "utf8") > MAX_STATE_BYTES ||
      sha256(row.state_json) !== row.state_digest) throw unavailable();
  let state: CommentStateV2;
  try {
    state = replay(projectId, row);
  } catch {
    throw unavailable();
  }
  if (safeInt(row.comment_revision) !== state.revision || commentOperationCountV2(state) > MAX_COMMENT_OPERATIONS ||
      state.document.projectId !== projectId || state.document.id !== document.id ||
      fingerprint(state.document) !== fingerprint(document)) throw unavailable();
  return { state, row };
}

/** Folded comment operations keep the revision they made; the rest follow on from the fold. */
function savedOperations(state: CommentStateV2): { revision: number; operation: CommentRecordV2 }[] {
  return [...state.compacted?.operations ?? [],
    ...state.history.map((operation, index) => ({ operation, revision: (state.compacted?.revision ?? 0) + index + 1 }))];
}

/** The digest of the state each comment operation in `history` was saved in, by revision. */
function receiptDigests(state: CommentStateV2): Map<number, string> {
  const { head, operations, tail } = commentStatePartsV2(state);
  const digests = new Map<number, string>();
  const hash = createHash("sha256").update(head);
  const before = state.compacted?.revision ?? 0;
  operations.forEach((json, i) => {
    hash.update((i ? "," : "") + json);
    const op = state.history[i]!;
    if ("threadId" in op && op.kind !== "complete_stash_return") {
      digests.set(before + i + 1, "sha256:" + hash.copy().update(tail).digest("hex"));
    }
  });
  return digests;
}

/** The same digest for a first answer and for every replay of it. */
function receiptDigest(state: CommentStateV2, revision: number): string {
  const digest = state.compacted?.operations.find((entry) => entry.revision === revision)?.digest ??
    receiptDigests({ ...state, history: state.history.slice(0, revision - (state.compacted?.revision ?? 0)) }).get(revision);
  if (!digest) throw unavailable();
  return digest;
}

function overLimit(state: CommentStateV2): string | null {
  if (commentOperationCountV2(state) > MAX_COMMENT_OPERATIONS) return "Comment history limit exceeded.";
  const { head, operations, tail } = commentStatePartsV2(state);
  const json = [head, ...operations, tail];
  const bytes = json.reduce((sum, part) => sum + Buffer.byteLength(part, "utf8"), Math.max(0, operations.length - 1));
  return bytes > MAX_STATE_BYTES ? "Comment state size limit exceeded." : null;
}

/**
 * The state as it will be stored. Each document save adds a whole copy of the script, so a
 * long script reaches the limits after a few saves (#2033). The older copies are folded away
 * then; if that is not enough, the latest edit is too, which only ends its comment Undo.
 */
function storableState(state: CommentStateV2): CommentStateV2 {
  if (!overLimit(state)) return state;
  let folded: CommentStateV2;
  try {
    const digests = receiptDigests(state);
    // A comment already answered must keep its receipt's digest, so it is never left outside the fold.
    const edit = state.history.findLastIndex((op) => op.kind === "replace_document");
    const answered = state.history.slice(edit + 1, -1).some((op) => "threadId" in op && op.kind !== "complete_stash_return");
    folded = compactCommentStateV2(state, !answered, digests);
    if (overLimit(folded)) folded = compactCommentStateV2(state, false, digests);
  } catch {
    throw unavailable();
  }
  const refusal = overLimit(folded);
  if (refusal) throw new ProjectDocumentInputError(refusal);
  return folded;
}

async function persistCommentState(
  db: SqlClient, projectId: string, documentId: string, documentRevision: number,
  previous: CommentRow | undefined, state: CommentStateV2, actorId: string,
): Promise<CommentStateV2> {
  const stored = storableState(state);
  let json: string;
  try {
    json = serializeCommentStateV2(stored);
  } catch {
    throw unavailable();
  }
  const digest = sha256(json);
  if (previous) {
    const updated = await db.query<{ project_id: string }>(
      "UPDATE stt_comment_heads SET document_revision=$3,comment_revision=$4,state_json=$5," +
      "state_digest=$6,updated_by=$7,updated_at=now() " +
      "WHERE project_id=$1 AND document_revision=$2 AND comment_revision=$8 RETURNING project_id",
      [projectId, safeInt(previous.document_revision), documentRevision, state.revision,
        json, digest, actorId, safeInt(previous.comment_revision)],
    );
    if (!updated.rows[0]) throw unavailable();
  } else {
    await db.query(
      "INSERT INTO stt_comment_heads(project_id,document_id,document_revision,comment_revision," +
      "state_json,state_digest,updated_by) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [projectId, documentId, documentRevision, state.revision, json, digest, actorId],
    );
  }
  return stored;
}

/** Store only exact addresses issued by the server's row command. These are
 * consumed by the first save containing those IDs, under the document lock. */
export async function rememberStashWordPlacements(
  db: SqlClient, projectId: string, placements: StashWordPlacementV2[],
): Promise<void> {
  if (!placements.length) return;
  await db.query("DELETE FROM stt_stash_word_placements WHERE project_id=$1 AND created_at < now() - interval '1 day'", [projectId]);
  for (const placement of placements) {
    await db.query(
      "INSERT INTO stt_stash_word_placements(project_id,first_token_id,placement_json)" +
      " SELECT $1,$2,$3 WHERE EXISTS (SELECT 1 FROM stt_comment_heads WHERE project_id=$1)" +
      " ON CONFLICT DO NOTHING",
      [projectId, placement.tokenIds[0], JSON.stringify(placement)],
    );
  }
}

async function consumeStashWordPlacements(
  db: SqlClient, projectId: string, before: ScriptDocumentV2, after: ScriptDocumentV2,
): Promise<StashWordPlacementV2[]> {
  const tokens = (document: ScriptDocumentV2) => document.activeDraft.blocks.flatMap(row =>
    row.type === "narration" ? row.tokens.map(({ id }) => id) : []);
  const previous = new Set(tokens(before));
  const current = new Set(tokens(after));
  const introduced = [...current].filter(id => !previous.has(id));
  const removed = [...previous].filter(id => !current.has(id));
  if (!introduced.length && !removed.length) return [];
  const { rows } = await db.query<{ placement_json: string }>(
    "DELETE FROM stt_stash_word_placements WHERE project_id=$1 AND first_token_id=ANY($2::uuid[])" +
    " RETURNING placement_json", [projectId, [...introduced, ...removed]],
  );
  return rows.map(({ placement_json }) => JSON.parse(placement_json) as StashWordPlacementV2)
    .filter(proof => proof.reversibleCopyId
      ? proof.tokenIds.every(id => previous.has(id) && !current.has(id))
      : proof.tokenIds.every(id => current.has(id) && !previous.has(id)))
    .sort((a, b) => a.tokenIds[0]!.localeCompare(b.tokenIds[0]!));
}

/** Called within the document PUT's authorized transaction, with its document head locked.
 * No event row is written for internal document changes.
 */
export async function reconcileCommentsForDocumentRevision(
  db: SqlClient, projectIdInput: string, previousDocument: ScriptDocumentV2,
  previousDocumentRevision: number, nextDocument: ScriptDocumentV2,
  nextDocumentRevision: number, trustedActorId: string, context: CommentDocumentRevisionContext = {},
): Promise<boolean> {
  const projectId = requireUuid(projectIdInput);
  const actorId = requireUuid(trustedActorId);
  const previousRevision = requireRevision(previousDocumentRevision);
  const nextRevision = requireRevision(nextDocumentRevision);
  if (nextRevision !== previousRevision + 1) throw new ProjectDocumentInputError("Invalid document revision transition.");
  const oldDocument = checkedDocument(previousDocument, projectId).document;
  const newDocument = checkedDocument(nextDocument, projectId, oldDocument.id).document;
  const { state, row } = await readCommentState(db, projectId, oldDocument, previousRevision, "FOR UPDATE");
  if (!row) return false;
  if (fingerprint(oldDocument) !== fingerprint(newDocument)) {
    const operation = { id: `document-revision:${nextRevision}`, actorId, document: newDocument };
    const receipts = await consumeStashWordPlacements(db, projectId, oldDocument, newDocument);
    const placements = receipts.flatMap(({ reversibleCopyId, ...proof }) => reversibleCopyId ? [] : [proof]);
    const reversibleCopies = new Set(context.reversibleStashCopyId ? [context.reversibleStashCopyId] : []);
    for (const receipt of receipts) {
      if (receipt.reversibleCopyId) reversibleCopies.add(receipt.reversibleCopyId);
    }
    const liveStashParkThreadsV1: string[] = [];
    const removedRowThreadsV1: string[] = [];
    for (const { id, attachment } of state.threads) {
      if (!attachment.anchorCapture && attachment.status === "attached" &&
          removedRowProofV1(oldDocument, newDocument, attachment)) removedRowThreadsV1.push(id);
    }
    if (context.live && context.live.documentRevision === previousRevision &&
        (context.live.materialized || context.live.matchesLockedRange)) {
      for (const thread of state.threads) {
        const capture = thread.attachment.anchorCapture;
        const anchor = thread.attachment.anchor;
        const reversibleReturn = anchor.kind === "text" && reversibleCopies.has(anchor.blockId);
        const removed = !reversibleReturn && removedRowProofV1(oldDocument, newDocument, thread.attachment) !== null;
        if (!capture || (!reversibleReturn && !removed && !containsStashedAnchorRange(newDocument, thread.attachment))) continue;
        try {
          const matches = !context.live.materialized && context.live.matchesLockedRange
            ? await context.live.matchesLockedRange(capture, oldDocument.id, oldDocument)
            : await context.live.matches(capture, oldDocument.id);
          if (matches) (removed ? removedRowThreadsV1 : liveStashParkThreadsV1).push(thread.id);
        } catch {
          // A live-head verification failure must fail closed without blocking the document save.
        }
      }
    }
    const lastEdit = state.history.findLast((item) => item.kind === "replace_document" || item.kind === "undo_document");
    // Only the contract can verify the latest edit's exact preimage and next
    // row-edit revision. Every other new save opts in to exact Stash return.
    const undo = !context.replacedShot && reversibleCopies.size === 0 && lastEdit?.kind === "replace_document" ? applyCommentOperationV2(state, state.revision, {
      ...operation, kind: "undo_document", undoOfOperationId: lastEdit.id,
    }) : undefined;
    const result = undo?.ok ? undo : applyCommentOperationV2(state, state.revision, {
      ...operation, kind: "replace_document", stashReturnV1: true,
      ...(context.replacedShot && { replacedShot: context.replacedShot }),
      ...(placements.length ? { stashWordPlacementsV2: placements } : {}),
      ...(reversibleCopies.size ? { reversibleStashCopyIdsV2: [...reversibleCopies].sort() } : {}),
      ...(context.stashNoteReturnsV1?.length ? { stashNoteReturnsV1: [...context.stashNoteReturnsV1] } : {}),
      ...(liveStashParkThreadsV1.length ? { liveStashParkThreadsV1: liveStashParkThreadsV1.sort() } : {}),
      ...(removedRowThreadsV1.length ? { removedRowThreadsV1: removedRowThreadsV1.sort() } : {}),
    });
    if (!result.ok) throw unavailable();
    await persistCommentState(db, projectId, oldDocument.id, nextRevision, row, result.state, actorId);
    return result.state.threads.some(thread => thread.attachment.pendingStashReturnV1 !== undefined);
  } else {
    // A byte-identical document still increments its storage revision, but the
    // pure anchor engine deliberately rejects a no-op replace_document.
    const result = await db.query<{ project_id: string }>(
      "UPDATE stt_comment_heads SET document_revision=$3,updated_by=$4,updated_at=now() " +
      "WHERE project_id=$1 AND document_revision=$2 AND comment_revision=$5 RETURNING project_id",
      [projectId, previousRevision, nextRevision, actorId, state.revision],
    );
    if (!result.rows[0]) throw unavailable();
  }
  return false;
}

/** Consume the placement proof during the exact collaboration save, before
 * accepting another edit. Internal replayable operation, never a GET write. */
export async function completeStashReturns(
  db: SqlClient, projectId: string, actorId: string, live: Omit<CommentLiveHead, "matches">, merged?: ScriptDocumentV2,
): Promise<void> {
  const head = await checkedDocumentHead(db, projectId, "FOR SHARE");
  if ((!live.materialized && !merged) || live.documentRevision !== head.revision || !live.capture) return;
  const { state, row } = await readCommentState(db, projectId, head.document, head.revision, "FOR UPDATE");
  if (!row) return;
  let next = state;
  for (const thread of state.threads) {
    const attachment = thread.attachment;
    const pending = attachment.pendingStashReturnV1;
    if (!pending) continue;
    // The originating operation ID remains in the replay-derived proof even
    // when history compaction folds away the corresponding document edit.
    let capture: CommentAnchorCaptureV2 | null = null;
    if (pending.returnOperationId === `document-revision:${head.revision}` &&
        isStashReturnCurrentV1(head.document, attachment) &&
        (!merged || isStashReturnCurrentV1(merged, attachment))) {
      capture = await live.capture(attachment.anchor, head.document.id);
      if (!capture || capture.projectId !== projectId || capture.documentRevision !== head.revision ||
          capture.liveSequence !== live.liveSequence ||
          JSON.stringify(capture.anchor) !== JSON.stringify(attachment.anchor) ||
          capture.liveText?.quote !== pending.raw) capture = null;
    }
    const result = applyCommentOperationV2(next, next.revision, {
      kind: "complete_stash_return", id: `stash-return:${head.revision}:${thread.id}`,
      actorId, threadId: thread.id, anchor: attachment.anchor,
      ...(capture ? { anchorCapture: capture } : {}),
    });
    if (!result.ok) throw unavailable();
    next = result.state;
  }
  if (next !== state) await persistCommentState(db, projectId, head.document.id, head.revision, row, next, actorId);
}

async function checkedDocumentHead(db: SqlClient, projectId: string, lock: "FOR UPDATE" | "FOR SHARE" | "") {
  const result = await db.query<DocumentRow>(
    "SELECT document_id,revision::text,document_json,content_digest " +
      `FROM stt_document_heads WHERE project_id=$1 ${lock}`,
    [projectId],
  );
  const row = result.rows[0];
  if (!row) throw missing();
  if (sha256(row.document_json) !== row.content_digest) throw unavailable();
  let document: ScriptDocumentV2;
  try {
    document = checkedDocument(JSON.parse(row.document_json) as unknown, projectId, row.document_id).document;
  } catch {
    throw unavailable();
  }
  return { document, revision: safeInt(row.revision) };
}

async function verifyMentions(db: SqlClient, projectId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const result = await db.query<{ actor_id: string }>(
    "SELECT m.actor_id FROM vera_project_members m " +
      "JOIN vera_identity_actors a ON a.id=m.actor_id " +
      "WHERE m.project_id=$1 AND m.actor_id=ANY($2::uuid[]) AND m.active=true " +
      "AND a.disabled_at IS NULL FOR SHARE OF m,a",
    [projectId, ids],
  );
  // One indistinguishable refusal for missing, disabled and foreign actors.
  if (result.rows.length !== ids.length) throw new ProjectDocumentInputError("Invalid comment mentions.");
}

async function isLiveAttachmentCurrent(
  capture: CommentAnchorCaptureV2, live: CommentLiveHead | null, documentId: string, revision: number,
): Promise<boolean> {
  return live !== null && live.documentRevision === revision && await live.matches(capture, documentId);
}

/** The status people see: selection evidence is judged against the live script, the rest is as saved. */
async function currentStatus(
  { anchorCapture, status }: CommentAttachmentV2, live: CommentLiveHead | null, documentId: string, revision: number,
): Promise<CommentAttachmentV2["status"]> {
  if (!anchorCapture) return status;
  return await isLiveAttachmentCurrent(anchorCapture, live, documentId, revision) ? "attached" : "stale";
}

async function verifySelection(
  capture: CommentAnchorCaptureV2, live: CommentLiveHead | null,
  document: ScriptDocumentV2, revision: number,
): Promise<void> {
  if (capture.projectId !== document.projectId || capture.documentRevision !== revision ||
      capture.liveSequence !== live?.liveSequence ||
      live && (!live.materialized || live.documentRevision !== revision)) throw anchorConflict();
  if (capture.liveText && !await isLiveAttachmentCurrent(capture, live, document.id, revision)) {
    throw anchorConflict();
  }
}

/** Save times by comment revision: the operation at history index n was saved as revision n + 1. */
async function eventTimes(db: SqlClient, projectId: string): Promise<Map<number, string>> {
  const { rows } = await db.query<{ comment_revision: string; created_at: Date | string }>(
    "SELECT comment_revision::text,created_at FROM stt_comment_events WHERE project_id=$1", [projectId]);
  return new Map(rows.map(row => [safeInt(row.comment_revision), new Date(row.created_at).toISOString()]));
}

/**
 * The open production notes, oldest first, placed against the exact script a build
 * freezes. Call inside the submitting SERIALIZABLE transaction: its one snapshot is
 * what keeps the notes and the script together, so no comment row is locked.
 * A resolved note is dismissed. Citations and ordinary comments are never returned.
 * Null when this script never had a production note; empty when it has none left, so
 * that a later update knows to take their markers off.
 */
export async function readProductionNotes(
  db: SqlClient, projectIdInput: string, frozen: { revision: number; documentJson: string },
  resolveAnchors?: CommentAnchorResolver,
): Promise<FrozenProductionNoteV2[] | null> {
  const projectId = requireUuid(projectIdInput);
  const stored = (await db.query<Pick<CommentRow, "state_json" | "state_digest">>(
    "SELECT state_json,state_digest FROM stt_comment_heads WHERE project_id=$1", [projectId])).rows[0];
  if (!stored) return null;
  if (sha256(stored.state_json) !== stored.state_digest) throw unavailable();
  // The saved log is plain JSON.stringify output, so this skips replaying a history without notes.
  if (!stored.state_json.includes('"type":"productionNote"')) return null;
  const head = await checkedDocumentHead(db, projectId, "");
  const { state } = await readCommentState(db, projectId, head.document, head.revision, "");
  const threads = state.threads.filter(({ type, resolved, messages }) =>
    type === "productionNote" && !resolved && !messages[0]?.deleted);
  if (threads.length === 0) return [];
  const document = checkedDocument(JSON.parse(frozen.documentJson) as unknown, projectId, head.document.id).document;
  const isHead = frozen.revision === head.revision;
  if (isHead && fingerprint(document) !== fingerprint(head.document)) throw unavailable();
  const live = isHead && threads.some(({ attachment }) => attachment.anchorCapture)
    ? await resolveAnchors?.(db, projectId) ?? null : null;
  const notes: FrozenProductionNoteV2[] = [];
  for (const { id, attachment, messages } of threads) {
    // An older frozen script has no live tree: only the very same target in it counts.
    const placed = isHead ? attachment.anchor : commentAnchorInDocumentV2(document, attachment);
    const status = isHead ? await currentStatus(attachment, live, head.document.id, head.revision)
      : placed ? "attached" : "stale";
    notes.push({ threadId: id, note: messages[0]!.body.replace(/\p{Surrogate}/gu, "\ufffd"),
      anchor: placed ?? attachment.anchor, status });
  }
  return notes;
}

function messageView({ versions, ...message }: CommentMessageV2, times: (string | undefined)[]): CommentMessageView {
  if (message.deleted) return message;
  const at = (key: "postedAt" | "editedAt", value: string | undefined) => value === undefined ? {} : { [key]: value };
  return { ...message, ...at("postedAt", times[0]), ...(versions && { ...at("editedAt", times[versions.length]),
    versions: versions.map(({ body }, index) => ({ body, ...at("postedAt", times[index]) })).reverse() }) };
}

function savedCardLabel(document: ScriptDocumentV2, { blockId, cardId }: Extract<CommentAnchorV2, { kind: "card" }>): string {
  // Match the occurrence, including cards that share a source or payload.
  const rows = document.activeDraft.blocks.filter(block => block.id === blockId);
  const row = rows[0];
  const match = rows.length === 1 && row ? commentCardOccurrenceV2(row, cardId) : undefined;
  if (!match) throw anchorConflict();
  const card = match.payload;
  const clip = match.placement === "visual_only" ? match.researchClip : match.payload.kind === "visual" ? match.payload.researchClip : undefined;
  const stillTitle = match.placement !== "visual_only" && match.payload.kind === "visual" ? match.payload.researchStill?.title : undefined;
  if (card.kind === "on_camera") return "On Camera" + (card.framing ? (card.framing === "tight" ? " · Tight" : " · Wide") : "");
  if (card.kind === "undefined") return card.description.trim() || "Visual";
  const labels: Record<string, string> = { clip: "Footage", image: "Still Image", capture: "Web Capture", graphic: "Graphic" };
  const description = card.source.kind === "unresolved_visual" ? card.source.description : undefined;
  return [card.displayName, clip && researchClipTitleV2(clip), stillTitle, description, labels[card.pictureKind]]
    .map(value => value?.trim()).find(Boolean) || "Visual";
}

function savedRowLabel(document: ScriptDocumentV2, rowId: string): string {
  const row = document.activeDraft.blocks.find(block => block.id === rowId);
  const words = (block: NonNullable<typeof row>) => ("text" in block && typeof block.text === "string" ? block.text : "")
    .replace(/\[[^\]]*\]/gu, " ").trim().split(/\s+/u).filter(Boolean);
  const own = row ? words(row) : [];
  if (!own.length) return row?.type === "section" ? row.title : "New empty row";
  const phrase = (tokens: string[]) => tokens.join(" ").replace(/[.,;:]+$/u, "");
  if (own.length <= 5) return phrase(own) || "New empty row";

  // r36 uses the first differing words after the longest shared opening in Draft or Stash.
  let shared = 0;
  for (const other of [...document.activeDraft.blocks, ...(document.stash ?? []).flatMap(bundle => bundle.rows)]) {
    if (other.id === rowId) continue;
    const tokens = words(other);
    let prefix = 0;
    while (prefix < own.length && prefix < tokens.length && own[prefix] === tokens[prefix]) prefix++;
    shared = Math.max(shared, prefix);
  }
  if (shared < 5 || shared === own.length) return phrase(own.slice(0, 5)) + "…";
  return phrase(own.slice(0, 3)) + "… " + phrase(own.slice(shared, shared + 5)) + (own.length > shared + 5 ? "…" : "");
}

function savedReattachmentLabel(document: ScriptDocumentV2, { anchor, quotedText }: CommentAttachmentV2, cardLabel: string): string {
  const quote = (text: string) => "“" + text + "”";
  const rowLabel = anchor.kind === "card" ? "" :
    quote(savedRowLabel(document, anchor.kind === "between_blocks" ? anchor.beforeBlockId : anchor.blockId));
  const label = (anchor.kind === "card" ? quote(cardLabel) : anchor.kind === "text" ? quote(quotedText ?? "") + " in " + rowLabel :
    anchor.kind === "between_blocks" ? "the gap before " + rowLabel : "the whole row " + rowLabel).replace(/\s+/gu, " ");
  if (label.length <= MAX_COMMENT_TARGET_LABEL_UNITS) return label;
  // r36 leaves room for an ellipsis. Keep the closing quote and the last complete character.
  return label.slice(0, MAX_COMMENT_TARGET_LABEL_UNITS - 2).replace(/[\uD800-\uDBFF]$/u, "") + "…”";
}

/** Authenticated, SERIALIZABLE comment reads and mutations; no build-visible state. */
export class ProjectCommentService {
  constructor(
    private readonly pool: SqlPool,
    private readonly auth: ProjectAuthorizationService,
    private readonly resolveAnchors?: CommentAnchorResolver,
  ) {}

  async getComments(projectIdInput: string, principal: PrincipalRef): Promise<CommentView> {
    const projectId = requireUuid(projectIdInput);
    return await retry(async () => await this.auth.withAuthorizedMutation(
      projectId, principal, "view_comments", async (db) => {
        try {
          const live = await this.resolveAnchors?.(db, projectId) ?? null;
          const head = await checkedDocumentHead(db, projectId, "FOR SHARE");
          const { state } = await readCommentState(db, projectId, head.document, head.revision, "FOR SHARE");
          const savedAt = await eventTimes(db, projectId);
          // Each message's save times in order: posted, then every edit.
          const times = new Map<string, (string | undefined)[]>();
          const saved = savedOperations(state);
          for (const { operation, revision } of saved) {
            if (!("messageId" in operation)) continue;
            const list = times.get(operation.messageId) ?? [];
            list.push(savedAt.get(revision));
            times.set(operation.messageId, list);
          }
          const threads: CommentThreadView[] = structuredClone(state.threads).map(thread => ({ ...thread, history: [],
            messages: thread.messages.map(message => messageView(message, times.get(message.id) ?? [])) }));
          const attributed: Pick<CommentMessageView, "actorId" | "authorLabel">[] =
            threads.flatMap(thread => thread.messages.filter(message => !message.deleted));
          const historyByThread = new Map(threads.map(thread => [thread.id, thread.history]));
          // Project the replayed log without exposing document edits or selection evidence.
          const present = new Set(threads.flatMap(thread => thread.messages.map(({ id }) => id)));
          for (const { operation, revision } of saved) {
            // An edit is shown with its message, as its earlier versions. A deleted reply leaves no trace.
            if ("threadId" in operation && operation.kind !== "edit" && operation.kind !== "delete" &&
                operation.kind !== "complete_stash_return" &&
                !(operation.kind === "reply" && !present.has(operation.messageId))) {
              const history = historyByThread.get(operation.threadId);
              if (!history) continue;
              const entry: CommentHistoryEntry = { kind: operation.kind, actorId: operation.actorId };
              if (operation.kind === "resolve" || operation.kind === "reopen" || operation.kind === "reattach") {
                const actedAt = savedAt.get(revision);
                if (actedAt !== undefined) entry.actedAt = actedAt;
                attributed.push(entry);
              }
              if (operation.kind === "reattach" && operation.targetLabel !== undefined) {
                entry.targetLabel = operation.targetLabel;
              }
              history.push(entry);
            }
          }
          const names = await this.auth.historyAuthorNamesInTransaction(db, projectId, attributed.map(({ actorId }) => actorId));
          for (const entry of attributed) {
            const name = names.get(entry.actorId);
            if (name !== undefined) entry.authorLabel = name;
          }
          for (const { attachment } of threads) {
            delete attachment.parkedStashRangeV1;
            delete attachment.pendingStashReturnV1;
            delete attachment.removedRowV1;
            attachment.status = await currentStatus(attachment, live, head.document.id, head.revision);
            delete attachment.anchorCapture;
          }
          return { projectId, documentRevision: head.revision, commentRevision: state.revision, threads };
        } catch (error) {
          if (error instanceof ProjectDocumentError) throw error;
          // Let the outer retry replay the entire authorized transaction after
          // a SERIALIZABLE write conflict, not disguise it as an outage.
          if (error instanceof ProjectSerializationConflictError ||
              pgCode(error) === "40001" || pgCode(error) === "40P01") throw error;
          throw unavailable();
        }
      },
    ));
  }

  /** Current active members only. The identity store has no permitted display label. */
  async getMentionTargets(
    projectIdInput: string, principal: PrincipalRef, input: { limit?: number; afterActorId?: string } = {},
  ): Promise<CommentMentionPage> {
    const projectId = requireUuid(projectIdInput);
    const limit = requireHistoryLimit(input.limit ?? 50);
    const after = input.afterActorId === undefined ? null : requireUuid(input.afterActorId);
    return await retry(async () => await this.auth.withAuthorizedMutation(
      projectId, principal, "view_comments", async (db) => {
        const rows = await this.auth.mentionTargetRows(db, projectId, after, limit + 1);
        const targets = rows.slice(0, limit).map(({ actor_id }) => ({ actorId: actor_id }));
        return { targets, nextAfterActorId: rows.length > limit ? targets.at(-1)!.actorId : null };
      },
    ));
  }

  async applyOperation(
    projectIdInput: string, principal: PrincipalRef, input: CommentMutationInput,
  ): Promise<CommentMutationReceipt> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    const expected = requireRevision(input.expectedCommentRevision);
    if (principal.principalKind !== "user") throw new ProjectDocumentInputError("Expected suite user actor.");
    // Snapshot the normalized input before selecting the permission and awaiting the transaction.
    const parsed = trustedCommentOperation(principal.principalId, mutationId, input.operation);
    // Every role may write and change its own words. Whose words they are is checked below, under the lock.
    const discussion = ["create", "reply", "edit", "delete"].includes(parsed.kind);
    if (!discussion && this.resolveAnchors && input.writeSessionId === undefined) {
      throw new ProjectAuthError("action_not_allowed", 403);
    }
    const sessionId = discussion ? undefined : input.writeSessionId;
    let checkedMentions: readonly string[] = parsed.kind === "create" || parsed.kind === "reply" ? parsed.mentionActorIds : [];
    // Stamp the actor from the authorization callback within the committing transaction.
    const attempt = async () => await retry(async () => await this.auth.withAuthorizedMutation(
      // Commenting goes on while a script is locked, and so does resolving a comment (#2046).
      projectId, principal, discussion ? "comment" : "work_beside_script", async (db, actor) => {
        const operation = { ...parsed, actorId: requireUuid(actor) };
        const requestDigest = fingerprint({ expectedCommentRevision: expected, operation });
        try {
          const anchored = operation.kind === "create" || operation.kind === "reattach";
          const live = anchored || operation.kind === "reattach_history" ? await this.resolveAnchors?.(db, projectId) ?? null : null;
          // The already-existing document row is the deterministic first-writer
          // lock even when there is no comment head yet.
          const doc = await checkedDocumentHead(db, projectId, "FOR UPDATE");
          const { state, row } = await readCommentState(db, projectId, doc.document, doc.revision, "FOR UPDATE");
          const prior = await db.query<EventRow>(
            "SELECT comment_revision::text,expected_comment_revision::text,document_revision::text," +
              "request_digest,operation_json FROM stt_comment_events " +
              "WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3",
            [projectId, actor, mutationId],
          );
          const event = prior.rows[0];
          if (event) {
            if (event.request_digest !== requestDigest) throw reused();
            const revision = safeInt(event.comment_revision);
            const folded = state.compacted?.operations.find(entry => entry.revision === revision);
            const original = folded?.operation ?? state.history[revision - (state.compacted?.revision ?? 0) - 1];
            // The event holds the public operation; the replay state retains the server-written fields.
            const publicOriginal = original?.kind === "reattach"
              ? Object.fromEntries(Object.entries(original).filter(([key]) => key !== "reattachHistory" && key !== "targetLabel")) : original;
            if (revision === 0 || safeInt(event.expected_comment_revision) !== expected ||
                safeInt(event.document_revision) > doc.revision ||
                JSON.stringify(publicOriginal) !== event.operation_json || JSON.stringify(publicOriginal) !== JSON.stringify(
                original && isRedactedCommentOperationV2(original) && "body" in operation
                  ? redactCommentOperationV2(operation) : operation)) throw unavailable();
            // Reconstitute the exact original saved-state digest, not the
            // possibly newer comment head digest. Deleting a message changes
            // the digest of what follows it, except where history is folded.
            return { projectId, clientMutationId: mutationId, commentRevision: revision,
              digest: receiptDigest(state, revision), duplicateDelivery: true };
          }
          const own = operation.kind === "edit" || operation.kind === "delete" ? state.threads.find(({ id }) => id === operation.threadId)
            ?.messages.find(({ id }) => id === operation.messageId) : undefined;
          // No role, Producer included, changes someone else's words.
          if (own && own.actorId !== actor) throw new ProjectAuthError("action_not_allowed", 403);
          if (state.revision !== expected) {
            throw new ProjectDocumentError("version_conflict", 409, { currentCommentRevision: state.revision });
          }
          if (expected >= Number.MAX_SAFE_INTEGER) throw new ProjectDocumentInputError("Revision exhausted.");
          if (anchored) {
            const capture = operation.anchorCapture;
            if (this.resolveAnchors) {
              if (!capture) throw anchorConflict();
              await verifySelection(capture, live, doc.document, doc.revision);
            } else if (capture) {
              throw new ProjectDocumentInputError("Comment anchor capture is not enabled.");
            }
          }
          let cardLabel = "";
          if (operation.kind === "reattach") {
            if (this.resolveAnchors && !["text", "card"].includes(operation.anchor.kind)) {
              throw new ProjectDocumentInputError("Reattachment requires words or a card.");
            }
            if (this.resolveAnchors && (!live || !operation.anchorCapture ||
                operation.anchorCapture.liveSequence === undefined ||
                operation.anchor.kind === "text" && !operation.anchorCapture.liveText)) throw anchorConflict();
            const thread = state.threads.find(({ id }) => id === operation.threadId);
            if (!thread || thread.resolved) throw new ProjectDocumentInputError("Only unresolved stale threads can be reattached.");
            if (operation.anchor.kind === "card") cardLabel = savedCardLabel(doc.document, operation.anchor);
            const priorCapture = thread.attachment.anchorCapture;
            if (priorCapture && (!this.resolveAnchors || !operation.anchorCapture ||
                await isLiveAttachmentCurrent(priorCapture, live, doc.document.id, doc.revision))) {
              throw new ProjectDocumentInputError("Only stale threads can be reattached.");
            }
          }
          if (!this.auth.sharedCatalog && (operation.kind === "create" || operation.kind === "reply")) {
            await verifyMentions(db, projectId, operation.mentionActorIds);
          }
          if (operation.kind === "edit") {
            // Someone already mentioned may have left since; only a newly added mention must be a member.
            const added = operation.mentionActorIds.filter(id => !own?.mentionActorIds.includes(id));
            if (!this.auth.sharedCatalog) await verifyMentions(db, projectId, added);
            // The catalog locks everyone involved in one step, before the saved message can be read.
            else if (added.some(id => !checkedMentions.includes(id))) throw new UncheckedMentions(added);
          }
          let savedOperation: CommentOperationV2 = operation;
          if (operation.kind === "reattach") {
            const proof = reattachmentProofV2(state, operation);
            if (!proof) throw new ProjectDocumentInputError("Missing reattachment evidence.");
            savedOperation = { ...operation, reattachHistory: proof,
              targetLabel: savedReattachmentLabel(doc.document, proof.after, cardLabel) };
          } else if (operation.kind === "reattach_history") {
            const proof = reattachmentHistoryProofV2(state, operation);
            if (!proof || this.resolveAnchors && (!live?.materialized || live.documentRevision !== doc.revision) ||
                await currentStatus(proof.before, live, doc.document.id, doc.revision) !== "stale" ||
                await currentStatus(proof.after, live, doc.document.id, doc.revision) !== "attached") {
              throw anchorConflict();
            }
          }
          const result = applyCommentOperationV2(state, expected, savedOperation);
          if (!result.ok) throw new ProjectDocumentInputError(result.error);
          const stored = await persistCommentState(
            db, projectId, doc.document.id, doc.revision, row, result.state, actor,
          );
          if (operation.kind === "delete") {
            // The log holds its own copy of every text: remove it in the same transaction as the state's.
            const before = new Map(savedOperations(state).map(({ revision, operation }) => [revision, operation]));
            for (const { revision, operation: record } of savedOperations(result.state)) {
              if (record === before.get(revision) || !isRedactedCommentOperationV2(record)) continue;
              const erased = await db.query<{ project_id: string }>(
                "UPDATE stt_comment_events SET operation_json=$3 WHERE project_id=$1 AND comment_revision=$2 RETURNING project_id",
                [projectId, revision, JSON.stringify(record)]);
              if (!erased.rows[0]) throw unavailable();
            }
          }
          await db.query(
            "INSERT INTO stt_comment_events(project_id,comment_revision,expected_comment_revision," +
              "document_revision,actor_id,client_mutation_id,request_digest,operation_json) " +
              "VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
            [projectId, result.state.revision, expected, doc.revision, actor, mutationId,
              requestDigest, JSON.stringify(operation)],
          );
          return { projectId, clientMutationId: mutationId, commentRevision: result.state.revision,
            digest: receiptDigest(stored, result.state.revision), duplicateDelivery: false };
        } catch (error) {
          if (error instanceof ProjectDocumentError || error instanceof ProjectAuthError ||
              error instanceof UncheckedMentions) throw error;
          // Never swallow PostgreSQL's serialization/deadlock signal here:
          // the bounded retry must obtain a fresh authorized snapshot.
          if (error instanceof ProjectSerializationConflictError ||
              pgCode(error) === "40001" || pgCode(error) === "40P01") throw error;
          throw unavailable();
        }
      }, sessionId, checkedMentions,
    ));
    try {
      return await attempt();
    } catch (error) {
      if (!(error instanceof UncheckedMentions)) throw error;
      checkedMentions = error.actorIds;
      return await attempt();
    }
  }
}
