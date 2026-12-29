import { Buffer } from "node:buffer";
import { createHmac, timingSafeEqual } from "node:crypto";

import type { PrincipalRef } from "@vera/contracts";
import { deserializeAuthoringDocumentV2, deserializeCommentStateV2, isRedactedCommentOperationV2, type CommentOperationV2, type CommentRecordV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectSerializationConflictError, type ProjectAuthorizationService, type SqlClient } from "@vera/project-authorization";
import { fingerprint, MAX_SAVED_COMMENT_OPERATIONS, ProjectDocumentError, requireUuid, SavedVersions, sha256,
  type StoredVersion } from "@vera/project-documents";
import * as Y from "yjs";

import { documentContributionFacts, documentContributionTargets, EvidenceLimitError, type ContributionFact } from "./contribution-evidence-normalize.js";
import type { CurrentContributionTarget } from "./contribution-projection.js";
import { findDraftRowText, readRoot } from "./tree.js";

export type {
  ContributionChangeKind, ContributionEvidence, ContributionLocation, ContributionTargetKind, ContributionText,
} from "./contribution-evidence-normalize.js";

export type ContributionStream = "live" | "document" | "comment";
export interface ContributionCutoff {
  /** null denotes a stream the project has never opened/initialized. */
  liveSequence: number | null;
  documentRevision: number;
  commentRevision: number | null;
}
export interface ContributionBoundary {
  cutoff: ContributionCutoff;
  boundaryToken: string;
}
export interface ContributionRecord extends ContributionFact {
  sourceCursor: { stream: ContributionStream; position: number; ordinal: number };
  actorId: string | null;
  occurredAt: string;
  origin: "user" | "system" | "unknown";
  /**
   * Document records only: the live position of the revision this save was
   * made from. Every live operation at or below it precedes this record.
   */
  liveBasis?: number;
  /** Saved revision incorporated at acceptance or folded by this server update. */
  documentBasis?: number;
}
export interface ContributionGap {
  stream: ContributionStream;
  /** First affected position for this reason in the requested window. */
  position: number;
  reason: "missing_history" | "invalid_history" | "payload_limit" | "replay_limit" |
    "unlinked_reconciliation" | "unresolved_live_dependencies";
}
export interface ContributionPage extends ContributionBoundary {
  records: ContributionRecord[];
  /** Coverage is cumulative. Read through nextPageToken === null for the whole window. */
  coverage: "complete" | "partial" | "unavailable";
  gaps: ContributionGap[];
  nextPageToken: string | null;
}
export interface ContributionPageRequest {
  boundaryToken: string;
  /** Exclusive lower cutoff from trusted server state (e.g. the reviewed cursor). */
  after?: ContributionCutoff;
  pageToken?: string;
  /** Maximum source rows to inspect. One source row may yield several facts. */
  limit?: number;
}

export type ContributionTargetRequest = Pick<CurrentContributionTarget, "collection" | "semanticId">;
export interface ContributionTargetView {
  targets: CurrentContributionTarget[];
  gaps: ContributionGap[];
}

type Position = Record<ContributionStream, number>;
interface BoundaryData {
  type: "contribution-boundary/v1";
  projectId: string;
  documentId: string;
  actorId: string;
  membershipVersion: number;
  cutoff: ContributionCutoff;
  /** The saved revision incorporated in the live room at capture. */
  liveDocumentRevision?: number | null;
}
type ActorScope = Pick<BoundaryData, "actorId" | "membershipVersion">;
interface PageData {
  type: "contribution-page/v1";
  boundary: string;
  after: Position;
  position: Position;
  gaps: ContributionGap[];
  verified: boolean;
}

interface LiveRow {
  document_basis: string | null;
  position: string;
  actor_id: string;
  occurred_at: Date | string;
  origin: string;
  payload: string | null;
  limited: boolean;
}
interface DocumentRow {
  position: string;
  expected: string | null;
  actor_id: string;
  occurred_at: Date | string;
  payload: string | null;
  content_digest: string;
}
interface CommentRow {
  position: string;
  expected: string;
  document_revision: string;
  actor_id: string;
  occurred_at: Date | string;
  client_mutation_id: string;
  payload: string | null;
  request_digest: string;
}

const streams = ["live", "document", "comment"] as const;
const maxPageRows = 16;
const maxRowBytes = 2 * 1024 * 1024;
const maxCommentStateBytes = 8 * 1024 * 1024;
const maxFactBytes = 64 * 1024;
const maxReplayRows = 512;
const maxReplayBytes = 8 * 1024 * 1024;
const maxBasisBytes = 4 * 1024 * 1024;
const maxLiveTextUnits = 128 * 1024;
const maxCachedBases = 8;
const maxTokenChars = 8192;

const unavailable = (): ProjectDocumentError => new ProjectDocumentError("service_unavailable", 503);
const invalidCursor = (): ContributionCursorError => new ContributionCursorError();

export class ContributionCursorError extends Error {
  constructor() {
    super("Invalid contribution cursor.");
    this.name = "ContributionCursorError";
  }
}

/** Internal: the read starts past one transaction's replay budget. */
class ReplayBehind extends Error {
  constructor(readonly position: number) { super("Contribution replay is behind."); }
}

interface ReplayBase { position: number; update: Uint8Array }

function number(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw unavailable();
  return parsed;
}

function positions(cutoff?: ContributionCutoff): Position {
  return { live: cutoff?.liveSequence ?? 0, document: cutoff?.documentRevision ?? 0, comment: cutoff?.commentRevision ?? 0 };
}

function gap(page: PageData, stream: ContributionStream, position: number, reason: ContributionGap["reason"]): void {
  if (!page.gaps.some((entry) => entry.stream === stream && entry.reason === reason)) {
    page.gaps.push({ stream, position, reason });
  }
}

function appendFacts(
  page: PageData, records: ContributionRecord[], stream: ContributionStream, position: number,
  row: { actor_id: string; occurred_at: Date | string }, origin: ContributionRecord["origin"],
  facts: ContributionFact[], liveBasis?: number, documentBasis?: number,
): void {
  // One source operation is atomic across pages, even if it has many targets.
  const bytes = Buffer.byteLength(JSON.stringify(facts), "utf8");
  if (bytes > maxFactBytes) {
    gap(page, stream, position, "payload_limit");
    return;
  }
  const occurredAt = new Date(row.occurred_at).toISOString();
  page.verified ||= origin !== "unknown";
  const offset = records.at(-1)?.sourceCursor;
  const first = offset?.stream === stream && offset.position === position ? offset.ordinal + 1 : 0;
  for (const [ordinal, fact] of facts.entries()) {
    records.push({ ...fact, actorId: origin === "user" ? row.actor_id : null, origin, occurredAt,
      sourceCursor: { stream, position, ordinal: first + ordinal }, ...liveBasis === undefined ? {} : { liveBasis },
      ...documentBasis === undefined ? {} : { documentBasis } });
  }
}

function savedDocument(row: DocumentRow, projectId: string, documentId: string): ScriptDocumentV2 | null {
  if (row.payload === null || sha256(row.payload) !== row.content_digest) return null;
  try {
    const decoded = deserializeAuthoringDocumentV2(row.payload);
    return decoded.ok && decoded.document.projectId.toLowerCase() === projectId &&
      decoded.document.id.toLowerCase() === documentId ? decoded.document : null;
  } catch {
    return null;
  }
}

function liveDocument(doc: Y.Doc, projectId: string, documentId: string): ScriptDocumentV2 {
  // Before projecting rows/derived tokens, bound visible shared text and the
  // serialized state. Accepted updates can build up a large cumulative state.
  let textUnits = 0;
  for (const structs of doc.store.clients.values()) {
    for (const struct of structs) {
      if (struct instanceof Y.Item && !struct.deleted && struct.content instanceof Y.ContentString) {
        textUnits += struct.length;
        if (textUnits > maxLiveTextUnits) throw new EvidenceLimitError();
      }
    }
  }
  if (Y.encodeStateAsUpdate(doc).byteLength > maxBasisBytes) throw new EvidenceLimitError();
  try {
    const value = readRoot(doc).document as unknown as ScriptDocumentV2;
    // Live state can be temporarily unstorable. Still require its root identity
    // and traverse only known fields in the evidence normalizer.
    if (value?.projectId.toLowerCase() !== projectId || value.id.toLowerCase() !== documentId || !value.activeDraft) {
      throw unavailable();
    }
    return value;
  } catch {
    throw unavailable();
  }
}

function applyLive(doc: Y.Doc, row: LiveRow): void {
  if (row.payload === null) throw new EvidenceLimitError();
  const update = Buffer.from(row.payload, "base64");
  if (update.toString("base64") !== row.payload) throw unavailable();
  try {
    Y.applyUpdate(doc, update);
  } catch {
    throw unavailable();
  }
}

// Retained spans are necessary for a rekey, but a snapshot fold can synthesize
// Y.Text edits by matching text. Equal repeated words do not prove identity.
function observeFold(doc: Y.Doc, before: ScriptDocumentV2) {
  const rows = new Map(before.activeDraft.blocks.map(row => [row.id, row]));
  const stop: (() => void)[] = [];
  const spans = new Map<string, { start: number; end: number; shift: number }[]>();
  for (const row of rows.values()) {
    if (row.type !== "narration") continue;
    const text = findDraftRowText(doc, row.id);
    if (!text || text.toJSON() !== row.text) continue;
    const runs = [{ start: 0, end: text.length, shift: 0 }];
    spans.set(row.id, runs);
    const observe = (event: Y.YTextEvent) => {
      runs.length = 0;
      let start = 0, shift = 0;
      for (const op of event.delta) {
        if (op.retain) {
          runs.push({ start, end: start + op.retain, shift });
          start += op.retain;
        } else if (op.delete) {
          start += op.delete; shift -= op.delete;
        } else if (typeof op.insert === "string") shift += op.insert.length;
        else { runs.length = 0; return; }
      }
      runs.push({ start, end: row.text.length, shift });
    };
    text.observe(observe);
    stop.push(() => {
      text.unobserve(observe);
      if (findDraftRowText(doc, row.id) !== text) spans.delete(row.id);
    });
  }
  return { detach: () => stop.forEach(fn => fn()), facts(after: ScriptDocumentV2) {
    const result: ContributionFact[] = [];
    for (const [index, row] of after.activeDraft.blocks.entries()) {
      const prior = rows.get(row.id), runs = spans.get(row.id);
      if (!runs || prior?.type !== "narration" || row.type !== "narration") continue;
      const oldIds = new Set(prior.tokens.map(t => t.id)), newIds = new Set(row.tokens.map(t => t.id));
      if (oldIds.size !== prior.tokens.length || newIds.size !== row.tokens.length) continue;
      const frequencies = (value: typeof row) => {
        const counts = new Map<string, number>();
        for (const token of value.tokens) {
          const word = value.text.slice(token.startOffset, token.endOffset);
          counts.set(word, (counts.get(word) ?? 0) + 1);
        }
        return counts;
      };
      const oldCounts = frequencies(prior), newCounts = frequencies(row);
      const byStart = new Map(row.tokens.map(t => [t.startOffset, t]));
      const rekeys: [string, string][] = [];
      const ambiguousRekeys: string[] = [];
      let i = 0;
      for (const token of prior.tokens) {
        while (runs[i] && runs[i]!.end <= token.startOffset) i++;
        const run = runs[i];
        if (!run || token.startOffset < run.start || token.endOffset > run.end) continue;
        const next = byStart.get(token.startOffset + run.shift);
        const word = prior.text.slice(token.startOffset, token.endOffset);
        if (next && next.id !== token.id && newIds.has(token.id) &&
            (oldCounts.get(word)! > 1 || newCounts.get(word)! > 1) &&
            word === row.text.slice(next.startOffset, next.endOffset)) {
          ambiguousRekeys.push(token.id);
        }
        if (next && !oldIds.has(next.id) && next.endOffset === token.endOffset + run.shift &&
            !newIds.has(token.id) && oldCounts.get(word) === 1 && newCounts.get(word) === 1 &&
            word === row.text.slice(next.startOffset, next.endOffset)) {
          rekeys.push([token.id, next.id]);
        }
      }
      if (!rekeys.length && !ambiguousRekeys.length) continue;
      const location = { surface: "script" as const, collection: "row", parentId: null, sectionId: null, index };
      const snapshot = (value: typeof row) => ({ value: value.text,
        tokens: value.tokens.map(({ id, startOffset, endOffset }) => ({ id, startOffset, endOffset })) });
      result.push({ semanticId: row.id, targetKind: "script", changeKind: "modified", evidence: {
        kind: "entity", fields: [], before: location, after: location, beforeContentId: null, afterContentId: null,
        beforeText: snapshot(prior), afterText: snapshot(row), rekeys, ambiguousRekeys } });
    }
    return result;
  } };
}

function hasPending(doc: Y.Doc): boolean {
  return doc.store.pendingStructs !== null || doc.store.pendingDs !== null;
}

async function readCutoff(db: SqlClient, projectId: string): Promise<Pick<BoundaryData, "documentId" | "cutoff" | "liveDocumentRevision">> {
  const { rows } = await db.query<{ document_id: string; live: string | null; document: string; comment: string | null; live_document: string | null }>(
    "SELECT d.document_id,l.live_sequence::text AS live,d.revision::text AS document,c.comment_revision::text AS comment," +
    " l.document_revision::text AS live_document " +
    "FROM stt_document_heads d LEFT JOIN stt_live_heads l ON l.project_id=d.project_id " +
    "LEFT JOIN stt_comment_heads c ON c.project_id=d.project_id WHERE d.project_id=$1", [projectId],
  );
  const row = rows[0];
  if (!row) throw new ProjectDocumentError("not_found", 404);
  return { documentId: row.document_id, liveDocumentRevision: row.live_document === null ? null : number(row.live_document), cutoff: {
    liveSequence: row.live === null ? null : number(row.live), documentRevision: number(row.document),
    commentRevision: row.comment === null ? null : number(row.comment),
  } };
}

async function documentRow(db: SqlClient, projectId: string, lower: number, upper: number,
  versions: SavedVersions): Promise<DocumentRow | undefined> {
  const row = (await db.query<DocumentRow & Pick<StoredVersion, "document_delta" | "base_revision">>(
    "SELECT revision::text AS position,expected_revision::text AS expected,actor_id,created_at AS occurred_at," +
    " CASE WHEN octet_length(document_json)<=$4 THEN document_json END AS payload,content_digest,document_delta," +
    "base_revision::text AS base_revision " +
    "FROM stt_document_revisions WHERE project_id=$1 AND revision>$2 AND revision<=$3 ORDER BY revision LIMIT 1",
    [projectId, lower, upper, maxRowBytes],
  )).rows[0];
  if (!row || row.base_revision === null) return row;
  try {
    const { document_json: payload } = await versions.open({ ...row, document_json: null });
    return { ...row, payload: Buffer.byteLength(payload) <= maxRowBytes ? payload : null };
  } catch (error) {
    if (!(error instanceof ProjectDocumentError)) throw error;
    // One damaged version is a gap here, not a failed request. Empty text never matches its digest.
    return { ...row, payload: "" };
  }
}

async function liveRows(db: SqlClient, projectId: string, lower: number, upper: number, limit: number, budget: number) {
  return (await db.query<LiveRow>(
    "WITH bounded AS (SELECT live_sequence,document_basis,actor_id,created_at,origin,update_base64,octet_length(update_base64) AS bytes " +
    "FROM stt_live_updates WHERE project_id=$1 AND live_sequence>$2 AND live_sequence<=$3 ORDER BY live_sequence LIMIT $4) " +
    "SELECT live_sequence::text AS position,document_basis::text,actor_id,created_at AS occurred_at,origin," +
    " CASE WHEN bytes<=$5 AND sum(bytes) OVER (ORDER BY live_sequence)<=$6 THEN update_base64 END AS payload," +
    " bytes>$5 AS limited FROM bounded ORDER BY live_sequence",
    [projectId, lower, upper, limit, maxRowBytes, budget],
  )).rows;
}

/** A deleted comment leaves no contribution: neither its words, now gone from the event, nor the deletion. */
function commentErased(row: CommentRow): boolean {
  if (row.payload === null) return false;
  const operation = JSON.parse(row.payload) as CommentRecordV2 | null;
  return operation?.actorId === row.actor_id && operation.id === row.client_mutation_id &&
    (operation.kind === "delete" || isRedactedCommentOperationV2(operation));
}

function commentFact(row: CommentRow): ContributionFact | null {
  if (row.payload === null) return null;
  const operation = JSON.parse(row.payload) as CommentOperationV2;
  if (operation?.actorId !== row.actor_id || operation.id !== row.client_mutation_id ||
      fingerprint({ expectedCommentRevision: number(row.expected), operation }) !== row.request_digest) return null;
  if (operation.kind === "replace_document" || operation.kind === "undo_document" ||
      typeof operation.threadId !== "string") return null;
  const evidence: ContributionFact["evidence"] = { kind: "comment", documentRevision: number(row.document_revision) };
  switch (operation.kind) {
    case "create":
    case "reply":
    case "edit":
      evidence.message = { id: operation.messageId, body: operation.body, mentionActorIds: operation.mentionActorIds };
      break;
    case "reattach":
    case "reattach_history":
    case "resolve":
    case "reopen":
      break;
    default:
      return null;
  }
  if (operation.kind === "create" || operation.kind === "reattach") evidence.anchor = operation.anchor;
  return { targetKind: "comment", semanticId: operation.threadId, changeKind: operation.kind === "reattach_history" ? "reattach" : operation.kind, evidence };
}

/** Only the application event table counts for discussion. Verify actual gaps
 * against the bounded state history, which also includes internal revisions. */
async function commentHistory(db: SqlClient, projectId: string): Promise<{
  reason: ContributionGap["reason"];
  /** Zero when the history cannot be read. */
  revision: number;
  kindAt(position: number): string | undefined;
}> {
  const { rows } = await db.query<{ payload: string | null; state_digest: string; revision: string }>(
    "SELECT comment_revision::text AS revision,state_digest," +
    " CASE WHEN octet_length(state_json)<=$2 THEN state_json END AS payload FROM stt_comment_heads WHERE project_id=$1",
    [projectId, maxCommentStateBytes],
  );
  const row = rows[0];
  if (!row) return { revision: 0, kindAt: () => undefined, reason: "missing_history" };
  if (row.payload === null) return { revision: 0, kindAt: () => undefined, reason: "payload_limit" };
  try {
    if (sha256(row.payload) !== row.state_digest) throw unavailable();
    const saved = JSON.parse(row.payload) as { operations?: { kind: string }[];
      compacted?: { revision: number; operations: { revision: number; operation: { kind: string } }[] } };
    const revision = number(row.revision), folded = saved.compacted;
    if (!Array.isArray(saved.operations) || saved.operations.length + (folded?.revision ?? 0) !== revision ||
        saved.operations.length + (folded?.operations.length ?? 0) > MAX_SAVED_COMMENT_OPERATIONS) throw unavailable();
    // Folding older history keeps every comment operation with its revision; the rest were document edits.
    const comments = new Map(folded?.operations.map((entry) => [entry.revision, entry.operation.kind]));
    return { reason: "missing_history", revision, kindAt: (position) => comments.get(position) ??
      (position <= (folded?.revision ?? 0) ? "replace_document" : saved.operations![position - (folded?.revision ?? 0) - 1]?.kind) };
  } catch {
    return { revision: 0, kindAt: () => undefined, reason: "invalid_history" };
  }
}

/** Trusted server reader. Authenticate the PrincipalRef at the host boundary.
 * Inject the same stable, secret 32+ byte signing key on every API instance.
 * Tokens carry positions and identity only, and grant no access on their own.
 */
export class ContributionEvidenceReader {
  private readonly key: Buffer;
  // A bounded process cache of replay bases. Losing it affects replay cost
  // only. Every access still rechecks current project authority.
  private readonly bases = new Map<string, ReplayBase>();

  constructor(private readonly auth: ProjectAuthorizationService, signingKey: Uint8Array) {
    if (signingKey.byteLength < 32) throw new Error("A contribution cursor key requires at least 32 bytes.");
    this.key = Buffer.from(signingKey);
  }

  private sign(data: BoundaryData | PageData): string {
    const body = Buffer.from(JSON.stringify(data)).toString("base64url");
    return body + "." + createHmac("sha256", this.key).update(body).digest("base64url");
  }

  private decode(token: string): BoundaryData | PageData {
    if (typeof token !== "string" || token.length > maxTokenChars || !/^[\w-]+\.[\w-]{43}$/u.test(token)) throw invalidCursor();
    const [body, signature] = token.split(".") as [string, string];
    const expected = createHmac("sha256", this.key).update(body).digest();
    const candidate = Buffer.from(signature, "base64url");
    if (candidate.toString("base64url") !== signature || !timingSafeEqual(candidate, expected)) throw invalidCursor();
    return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as BoundaryData | PageData;
  }

  private boundary(projectId: string, actor: ActorScope, token: string): BoundaryData {
    const data = this.decode(token);
    if (data.type !== "contribution-boundary/v1" || data.projectId !== projectId || data.actorId !== actor.actorId ||
        data.membershipVersion !== actor.membershipVersion) {
      throw invalidCursor();
    }
    return data;
  }

  private async scope(db: SqlClient, projectId: string, principal: PrincipalRef): Promise<ActorScope> {
    const decision = await this.auth.authorizeInTransaction(db, projectId, principal, "view_history");
    await this.auth.authorizeInTransaction(db, projectId, principal, "view_comments");
    const { membershipVersion } = decision;
    if (membershipVersion === undefined || !Number.isSafeInteger(membershipVersion)) throw unavailable();
    return { actorId: requireUuid(decision.principal.principalId), membershipVersion };
  }

  private async authorized<T>(
    projectId: string, principal: PrincipalRef, read: (db: SqlClient, actor: ActorScope) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.auth.withAuthorizedMutation(projectId, principal, "view_document", async (db) => {
          return await read(db, await this.scope(db, projectId, principal));
        });
      } catch (error) {
        if (!(error instanceof ProjectSerializationConflictError) || attempt >= 3) throw error;
      }
    }
  }

  private keepBase(projectId: string, base: ReplayBase): void {
    this.bases.delete(projectId);
    this.bases.set(projectId, base);
    if (this.bases.size > maxCachedBases) this.bases.delete(this.bases.keys().next().value!);
  }

  /** Runs a read again from a caught-up base when its start is past one
   * transaction's replay budget: a first visit to a long script, a restart, or
   * another read that moved the shared cache. */
  private async withReplay<T>(projectId: string, principal: PrincipalRef, boundaryToken: string,
    read: (base?: ReplayBase) => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      if (!(error instanceof ReplayBehind)) throw error;
      return await read(await this.catchUp(projectId, principal, boundaryToken, error.position));
    }
  }

  /** Replays up to `target` in bounded transactions, so a long log never holds one
   * open. Each batch rechecks authority and the boundary. It stops early at a row
   * it cannot verify; the read then reports that gap itself. */
  private async catchUp(projectId: string, principal: PrincipalRef, boundaryToken: string, target: number): Promise<ReplayBase> {
    const doc = new Y.Doc();
    let position = 0;
    try {
      const cached = this.bases.get(projectId);
      if (cached && cached.position <= target) {
        Y.applyUpdate(doc, cached.update);
        position = cached.position;
      }
      for (let ended = false; !ended && position < target;) {
        const start = position;
        const rows = await this.authorized(projectId, principal, async (db, actor) => {
          this.boundary(projectId, actor, boundaryToken);
          return await liveRows(db, projectId, start, target, maxReplayRows, maxReplayBytes);
        });
        try {
          for (const row of rows) {
            // The batch's byte budget ran out; the next one starts at this row.
            if (row.payload === null && !row.limited && position > start) break;
            if (number(row.position) !== position + 1 ||
                (position === 0 ? row.origin !== "seed" : row.origin !== "client" && row.origin !== "document_save")) {
              ended = true;
              break;
            }
            applyLive(doc, row);
            position++;
          }
        } catch (error) {
          if (!(error instanceof EvidenceLimitError) && !(error instanceof ProjectDocumentError)) throw error;
          ended = true;
        }
        ended ||= position === start;
      }
      const base = { position, update: Y.encodeStateAsUpdate(doc) };
      if (base.update.byteLength <= maxBasisBytes) this.keepBase(projectId, base);
      return base;
    } finally {
      doc.destroy();
    }
  }

  async capture(projectIdInput: string, principal: PrincipalRef): Promise<ContributionBoundary> {
    const projectId = requireUuid(projectIdInput);
    return await this.authorized(projectId, principal, async (db, actor) => {
      const state = await readCutoff(db, projectId);
      return { cutoff: state.cutoff,
        boundaryToken: this.sign({ type: "contribution-boundary/v1", projectId, ...actor, ...state }) };
    });
  }

  /** Use from a trusted transaction that advances this actor's reviewed
   * position. This rechecks membership and returns the original frozen cutoffs. */
  async verifyBoundaryInTransaction(
    db: SqlClient, projectIdInput: string, principal: PrincipalRef, boundaryToken: string,
  ): Promise<ContributionCutoff> {
    const projectId = requireUuid(projectIdInput);
    await this.auth.authorizeInTransaction(db, projectId, principal, "view_document");
    const frozen = this.boundary(projectId, await this.scope(db, projectId, principal), boundaryToken);
    const current = await readCutoff(db, projectId);
    const upper = positions(frozen.cutoff);
    const head = positions(current.cutoff);
    if (frozen.documentId !== current.documentId || streams.some((stream) => upper[stream] > head[stream])) {
      throw invalidCursor();
    }
    return frozen.cutoff;
  }

  /** Reconstruct only the requested semantic targets at the signed cutoff. A
   * missing or divergent source is unknown, never proof of removal. No latest
   * document or live room is substituted for a historic view. */
  async readTargets(projectIdInput: string, principal: PrincipalRef, boundaryToken: string,
    requested: readonly ContributionTargetRequest[]): Promise<ContributionTargetView> {
    const projectId = requireUuid(projectIdInput);
    if (requested.length > 8192) throw invalidCursor();
    return await this.withReplay(projectId, principal, boundaryToken, base =>
      this.targets(projectId, principal, boundaryToken, requested, base));
  }

  private async targets(projectId: string, principal: PrincipalRef, boundaryToken: string,
    requested: readonly ContributionTargetRequest[], base?: ReplayBase): Promise<ContributionTargetView> {
    return await this.authorized(projectId, principal, async (db, actor) => {
      const frozen = this.boundary(projectId, actor, boundaryToken);
      const { cutoff, documentId } = frozen;
      const head = await readCutoff(db, projectId);
      if (head.documentId !== documentId || streams.some(stream => positions(cutoff)[stream] > positions(head.cutoff)[stream])) {
        throw invalidCursor();
      }
      const gaps: ContributionGap[] = [];
      const targets: CurrentContributionTarget[] = [];
      const unknown = (items: readonly ContributionTargetRequest[], stream: ContributionStream,
        position: number, reason: ContributionGap["reason"]) => {
        gaps.push({ stream, position, reason });
        targets.push(...items.map(item => ({ ...item, state: "unknown" as const, location: null })));
      };
      const entities = requested.filter(item => item.collection !== "comment");
      const comments = requested.filter(item => item.collection === "comment");
      if (entities.length) {
        const saved = await documentRow(db, projectId, cutoff.documentRevision - 1, cutoff.documentRevision, new SavedVersions(db, projectId));
        const document = saved && number(saved.position) === cutoff.documentRevision && savedDocument(saved, projectId, documentId);
        if (!document) {
          unknown(entities, "document", cutoff.documentRevision, !saved ? "missing_history" :
            saved.payload === null ? "payload_limit" : "invalid_history");
        } else if (cutoff.liveSequence === null) {
          try { targets.push(...documentContributionTargets(document, entities)); }
          catch (error) { unknown(entities, "document", cutoff.documentRevision,
            error instanceof EvidenceLimitError ? "payload_limit" : "invalid_history"); }
        } else if (frozen.liveDocumentRevision !== cutoff.documentRevision) {
          // A saved head not yet folded into live state is not a unified view.
          unknown(entities, "live", cutoff.liveSequence, "unlinked_reconciliation");
        } else {
          const doc = new Y.Doc();
          let position = 0;
          try {
            const cached = base ?? this.bases.get(projectId);
            if (cached && cached.position <= cutoff.liveSequence) {
              Y.applyUpdate(doc, cached.update);
              position = cached.position;
            }
            if (cutoff.liveSequence - position > maxReplayRows) throw new EvidenceLimitError();
            const rows = await liveRows(db, projectId, position, cutoff.liveSequence, maxReplayRows, maxReplayBytes);
            for (const row of rows) {
              if (number(row.position) !== position + 1) break;
              if (position === 0 ? row.origin !== "seed" : row.origin !== "client" && row.origin !== "document_save") throw unavailable();
              applyLive(doc, row);
              position++;
            }
            if (position !== cutoff.liveSequence) unknown(entities, "live", position + 1, "missing_history");
            else if (hasPending(doc)) unknown(entities, "live", position, "unresolved_live_dependencies");
            else targets.push(...documentContributionTargets(liveDocument(doc, projectId, documentId), entities));
          } catch (error) {
            if (!base && error instanceof EvidenceLimitError) throw new ReplayBehind(cutoff.liveSequence);
            unknown(entities, "live", position + 1, error instanceof EvidenceLimitError ? "replay_limit" : "invalid_history");
          } finally { doc.destroy(); }
        }
      }
      if (comments.length) {
        if (cutoff.commentRevision === null) {
          targets.push(...comments.map(item => ({ ...item, state: "absent" as const, location: null })));
        } else {
          const { rows } = await db.query<{ payload: string | null; state_digest: string; revision: string; document_id: string }>(
            "SELECT document_id,comment_revision::text AS revision,state_digest," +
            " CASE WHEN octet_length(state_json)<=$2 THEN state_json END AS payload FROM stt_comment_heads WHERE project_id=$1",
            [projectId, maxCommentStateBytes]);
          const row = rows[0];
          if (!row || row.payload === null) unknown(comments, "comment", cutoff.commentRevision, row ? "payload_limit" : "missing_history");
          else try {
            if (row.document_id !== documentId || sha256(row.payload) !== row.state_digest) throw unavailable();
            const value = JSON.parse(row.payload) as { operations: unknown[];
              compacted?: { revision: number; operations: unknown[] } };
            const folded = value.compacted;
            const base = folded?.revision ?? 0;
            const revision = number(row.revision);
            if (!Array.isArray(value.operations) || !Number.isSafeInteger(base) || base < 0 ||
                (folded && !Array.isArray(folded.operations)) || value.operations.length + base !== revision ||
                value.operations.length + (folded?.operations.length ?? 0) > MAX_SAVED_COMMENT_OPERATIONS ||
                revision < cutoff.commentRevision) throw unavailable();
            // Replay the whole log: a deleted message's words are gone from its earlier
            // operations too, so a log cut before the deletion no longer replays.
            const state = deserializeCommentStateV2(row.payload);
            if (state.document.id !== documentId || state.document.projectId !== projectId || state.revision !== revision) throw unavailable();
            // Folding retains every application comment operation with its original revision,
            // so which threads existed at the cutoff is known without using later anchors.
            // One deleted since is absent: nothing of it is left to show or to open.
            const commentCutoff = cutoff.commentRevision;
            const existed = new Set([...state.compacted?.operations ?? [],
              ...state.history.map((operation, index) => ({ revision: base + index + 1, operation }))]
              .flatMap(({ revision: made, operation }) => made <= commentCutoff && operation.kind === "create" ? [operation.threadId] : []));
            const threads = new Map(state.threads.filter(thread => existed.has(thread.id)).map((thread, index) => [thread.id, index]));
            for (const item of comments) {
              const index = threads.get(item.semanticId);
              // The Comments panel navigates by thread ID, independently of a stale Script anchor.
              targets.push(index === undefined ? { ...item, state: "absent", location: null } :
                { ...item, state: "present", location: { surface: "script", collection: "comment", parentId: null, sectionId: null, index } });
            }
          } catch { unknown(comments, "comment", cutoff.commentRevision, "invalid_history"); }
        }
      }
      return { targets, gaps };
    });
  }

  private async readLive(
    db: SqlClient, projectId: string, documentId: string, page: PageData, upper: number, documentUpper: number, limit: number,
    records: ContributionRecord[], base?: ReplayBase,
  ): Promise<number> {
    const doc = new Y.Doc();
    const start = page.position.live;
    let replaying = true;
    try {
      const cached = base ?? this.bases.get(projectId);
      let basis = 0;
      if (cached && cached.position <= start) {
        Y.applyUpdate(doc, cached.update);
        basis = cached.position;
      }
      if (start - basis > maxReplayRows) throw new EvidenceLimitError();
      const baseRows = await liveRows(db, projectId, basis, start, maxReplayRows, maxReplayBytes);
      for (const row of baseRows) {
        if (number(row.position) !== basis + 1) break;
        if (basis === 0 ? row.origin !== "seed" : row.origin !== "client" && row.origin !== "document_save") throw unavailable();
        applyLive(doc, row);
        basis++;
      }
      if (basis !== start) {
        gap(page, "live", basis + 1, "missing_history");
        page.position.live = upper;
        return 1;
      }

      const rows = await liveRows(db, projectId, start, upper, limit, limit * maxRowBytes);
      let before = start === 0 ? null : liveDocument(doc, projectId, documentId);
      replaying = false;
      for (const row of rows) {
        const position = number(row.position);
        if (position !== page.position.live + 1) break;
        const seed = position === 1 && row.origin === "seed";
        if (!seed && row.origin !== "client" && row.origin !== "document_save") throw unavailable();
        if (row.limited) {
          gap(page, "live", position, "payload_limit");
          page.position.live = upper;
          return position - start;
        }
        const pendingBefore = hasPending(doc);
        const fold = row.origin === "document_save" && before ? observeFold(doc, before) : null;
        try { applyLive(doc, row); } finally { fold?.detach(); }
        const after = liveDocument(doc, projectId, documentId);
        const previous = before;
        before = after;
        page.position.live = position;
        if (pendingBefore || hasPending(doc)) {
          gap(page, "live", position, "unresolved_live_dependencies");
          continue;
        }
        if (seed) {
          appendFacts(page, records, "live", position, row, "system", [{
            targetKind: "project", semanticId: projectId, changeKind: "seed", evidence: { kind: "system", reason: "seed" },
          }]);
          continue;
        }
        try {
          const facts = documentContributionFacts(previous!, after);
          if (row.origin === "client") {
            const saved = row.document_basis === null ? 0 : number(row.document_basis);
            appendFacts(page, records, "live", position, row, "user", facts, undefined,
              saved > 0 && saved <= documentUpper ? saved : undefined);
            continue;
          }
          const links = fold?.facts(after) ?? [];
          const revision = row.document_basis === null ? 0 : number(row.document_basis);
          if (links.length && revision > 0 && revision <= documentUpper) {
            appendFacts(page, records, "live", position, row, "system", links, undefined, revision);
          }
          if (!facts.length) {
            page.verified = true;
            continue;
          }
          gap(page, "live", position, "unlinked_reconciliation");
          appendFacts(page, records, "live", position, row, "unknown", [{
            targetKind: "project", semanticId: projectId, changeKind: "unattributed",
            evidence: { kind: "unknown", reason: "unlinked_reconciliation" },
          }]);
        } catch (error) {
          gap(page, "live", position, error instanceof EvidenceLimitError ? "payload_limit" : "invalid_history");
        }
      }
      const scanned = page.position.live - start;
      if (scanned < limit && page.position.live < upper) {
        gap(page, "live", page.position.live + 1, "missing_history");
        page.position.live = upper;
        return scanned + 1;
      }
      if (scanned > 0) {
        const update = Y.encodeStateAsUpdate(doc);
        if (update.byteLength <= maxBasisBytes) {
          this.keepBase(projectId, { position: page.position.live, update });
        }
      }
      return scanned;
    } catch (error) {
      if (!(error instanceof EvidenceLimitError) && !(error instanceof ProjectDocumentError)) throw error;
      if (replaying && !base && error instanceof EvidenceLimitError) throw new ReplayBehind(start);
      const limitReason = replaying ? "replay_limit" : "payload_limit";
      gap(page, "live", page.position.live + 1, error instanceof EvidenceLimitError ? limitReason : "invalid_history");
      const scanned = page.position.live - start;
      page.position.live = upper;
      return scanned + 1;
    } finally {
      doc.destroy();
    }
  }

  private async readDocuments(
    db: SqlClient, projectId: string, documentId: string, page: PageData, upper: number, liveUpper: number,
    limit: number, records: ContributionRecord[],
  ): Promise<number> {
    const start = page.position.document;
    const versions = new SavedVersions(db, projectId);
    let previous = await documentRow(db, projectId, start - 1, start, versions);
    let before = previous && savedDocument(previous, projectId, documentId);
    let scanned = 0;
    while (page.position.document < upper && scanned < limit) {
      const expected = page.position.document;
      const row = await documentRow(db, projectId, expected, upper, versions);
      scanned++;
      if (!row) {
        gap(page, "document", expected + 1, "missing_history");
        page.position.document = upper;
        break;
      }
      const position = number(row.position);
      page.position.document = position;
      const after = savedDocument(row, projectId, documentId);
      if (position !== expected + 1 || !previous || row.expected !== String(expected)) {
        gap(page, "document", expected + 1, "missing_history");
      } else if (row.payload === null || previous.payload === null) {
        gap(page, "document", position, "payload_limit");
      } else if (!before || !after) {
        gap(page, "document", position, "invalid_history");
      } else {
        const stamp = after.liveHeadSequence;
        let materialized = false;
        if (stamp > 0 && stamp <= liveUpper) {
          const link = await db.query(
            "SELECT 1 FROM stt_live_materializations WHERE project_id=$1 AND live_sequence=$2 AND document_revision=$3",
            [projectId, stamp, position],
          );
          materialized = link.rows.length > 0;
        }
        if (materialized) {
          // The live operations already carry their own actors and evidence.
          page.verified = true;
        } else {
          try {
            const facts = documentContributionFacts(before, after);
            if (facts.length && stamp > 0 && stamp !== before.liveHeadSequence) {
              // A fresh live stamp without its matching link does not prove a
              // direct authored save. An unchanged stamp can be carried forward.
              gap(page, "document", position, "missing_history");
            } else {
              // The basis orders live operations before this save only when the
              // stamp it was saved from is proven by a materialization link at or
              // before the revision it was saved from. A stamp alone is not proof.
              const basis = before.liveHeadSequence;
              let verifiedBasis: number | undefined;
              if (basis > 0 && basis <= liveUpper) {
                const link = await db.query(
                  "SELECT 1 FROM stt_live_materializations WHERE project_id=$1 AND live_sequence=$2 AND document_revision<=$3",
                  [projectId, basis, position - 1],
                );
                if (link.rows.length > 0) verifiedBasis = basis;
              }
              appendFacts(page, records, "document", position, row, "user", facts, verifiedBasis);
            }
          } catch (error) {
            gap(page, "document", position, error instanceof EvidenceLimitError ? "payload_limit" : "invalid_history");
          }
        }
      }
      previous = row;
      before = after;
    }
    return scanned;
  }

  private async readComments(
    db: SqlClient, projectId: string, page: PageData, upper: number, limit: number, records: ContributionRecord[],
  ): Promise<void> {
    const lower = page.position.comment;
    const { rows } = await db.query<CommentRow>(
      "SELECT comment_revision::text AS position,expected_comment_revision::text AS expected,document_revision::text," +
      " actor_id,created_at AS occurred_at,client_mutation_id,request_digest," +
      " CASE WHEN octet_length(operation_json)<=$5 THEN operation_json END AS payload " +
      "FROM stt_comment_events WHERE project_id=$1 AND comment_revision>$2 AND comment_revision<=$3 " +
      "ORDER BY comment_revision LIMIT $4", [projectId, lower, upper, limit, maxRowBytes],
    );
    let history: Awaited<ReturnType<typeof commentHistory>> | undefined;
    async function checkGap(from: number, to: number): Promise<void> {
      if (from > to) return;
      history ??= await commentHistory(db, projectId);
      if (to > history.revision) {
        gap(page, "comment", from, history.reason);
        return;
      }
      for (let i = from; i <= to; i++) {
        const kind = history.kindAt(i);
        if (kind !== "replace_document" && kind !== "undo_document" && kind !== "complete_stash_return") {
          gap(page, "comment", i, "missing_history");
          return;
        }
      }
      page.verified = true;
    }
    for (const row of rows) {
      const position = number(row.position);
      await checkGap(page.position.comment + 1, position - 1);
      page.position.comment = position;
      if (row.payload === null) {
        gap(page, "comment", position, "payload_limit");
        continue;
      }
      try {
        if (row.expected === String(position - 1) && commentErased(row)) continue;
        const fact = commentFact(row);
        if (!fact || row.expected !== String(position - 1)) throw unavailable();
        appendFacts(page, records, "comment", position, row, "user", [fact]);
      } catch {
        gap(page, "comment", position, "invalid_history");
      }
    }
    if (rows.length < limit) {
      await checkGap(page.position.comment + 1, upper);
      page.position.comment = upper;
    }
  }

  async readPage(projectIdInput: string, principal: PrincipalRef, request: ContributionPageRequest): Promise<ContributionPage> {
    const projectId = requireUuid(projectIdInput);
    const limit = request.limit ?? maxPageRows;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > maxPageRows) throw invalidCursor();
    return await this.withReplay(projectId, principal, request.boundaryToken, base =>
      this.page(projectId, principal, request, limit, base));
  }

  private async page(projectId: string, principal: PrincipalRef, request: ContributionPageRequest, limit: number,
    base?: ReplayBase): Promise<ContributionPage> {
    return await this.authorized(projectId, principal, async (db, actor) => {
      const { cutoff, documentId } = this.boundary(projectId, actor, request.boundaryToken);
      const upper = positions(cutoff);
      const lower = positions(request.after);
      if (streams.some((stream) => !Number.isSafeInteger(lower[stream]) || lower[stream] < 0 || lower[stream] > upper[stream])) {
        throw invalidCursor();
      }
      const initial: PageData = { type: "contribution-page/v1", boundary: request.boundaryToken,
        after: lower, position: { ...lower }, gaps: [], verified: false };
      const page = request.pageToken === undefined ? initial : this.decode(request.pageToken);
      if (page.type !== "contribution-page/v1" || page.boundary !== request.boundaryToken ||
          (request.after !== undefined && streams.some((stream) => page.after[stream] !== lower[stream]))) {
        throw invalidCursor();
      }

      const records: ContributionRecord[] = [];
      let remaining = limit;
      if (page.position.live < upper.live) {
        remaining -= await this.readLive(db, projectId, documentId, page, upper.live, upper.document, remaining, records, base);
      }
      if (remaining > 0 && page.position.document < upper.document) {
        remaining -= await this.readDocuments(db, projectId, documentId, page, upper.document, upper.live, remaining, records);
      }
      if (remaining > 0 && page.position.comment < upper.comment) {
        await this.readComments(db, projectId, page, upper.comment, remaining, records);
      }
      const more = streams.some((stream) => page.position[stream] < upper[stream]);
      return { cutoff, boundaryToken: request.boundaryToken, records, gaps: page.gaps,
        coverage: page.gaps.length === 0 ? "complete" : (page.verified || more ? "partial" : "unavailable"),
        nextPageToken: more ? this.sign(page) : null };
    });
  }
}
