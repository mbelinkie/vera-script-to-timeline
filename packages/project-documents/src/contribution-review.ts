import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { PrincipalRef } from "@vera/contracts";
import { ProjectSerializationConflictError, type ProjectAuthorizationService, type SqlClient } from "@vera/project-authorization";

import { ProjectDocumentError, requireUuid, sha256 } from "./model.js";

// Dedicated migration entry point for the serialized host integration owner.
export const PROJECT_CONTRIBUTION_REVIEW_MIGRATION = "stt_contribution_review_006";
const SQL = readFileSync(new URL("../migrations/006_stt_contribution_review.sql", import.meta.url), "utf8");
export const PROJECT_CONTRIBUTION_REVIEW_MIGRATION_DIGEST = createHash("sha256").update(SQL).digest("hex");

export async function applyProjectContributionReviewMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_006]);
    const old = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [PROJECT_CONTRIBUTION_REVIEW_MIGRATION]);
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== PROJECT_CONTRIBUTION_REVIEW_MIGRATION_DIGEST ||
          Number(old.rows[0]?.schema_version) !== 6) throw new Error("contribution review migration checksum mismatch");
    } else {
      if (db.exec) await db.exec(SQL);
      else await db.query(SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,6,decode($2,'hex'))",
        [PROJECT_CONTRIBUTION_REVIEW_MIGRATION, PROJECT_CONTRIBUTION_REVIEW_MIGRATION_DIGEST]);
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/** Structural counterpart of the collaboration reader's trusted cutoff. */
export interface ContributionReviewCutoff {
  liveSequence: number | null;
  documentRevision: number;
  commentRevision: number | null;
}

/** Inject ContributionEvidenceReader, avoiding a documents -> collaboration dependency. */
export interface ContributionReviewVerifier {
  verifyBoundaryInTransaction(db: SqlClient, projectId: string, principal: PrincipalRef,
    boundaryToken: string): Promise<ContributionReviewCutoff>;
}

export interface ContributionVisit {
  reviewed: ContributionReviewCutoff;
  priorVisit: ContributionReviewCutoff;
  firstVisit: boolean;
}

interface CursorRow {
  reviewed_live: string | null;
  reviewed_document: string;
  reviewed_comment: string | null;
  visit_live: string | null;
  visit_document: string;
  visit_comment: string | null;
}

function position(value: string): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 0) throw new ProjectDocumentError("service_unavailable", 503);
  return n;
}

function nullable(value: string | null): number | null {
  return value === null ? null : position(value);
}

function reviewed(row: CursorRow): ContributionReviewCutoff {
  return { liveSequence: nullable(row.reviewed_live), documentRevision: position(row.reviewed_document),
    commentRevision: nullable(row.reviewed_comment) };
}

function visited(row: CursorRow): ContributionReviewCutoff {
  return { liveSequence: nullable(row.visit_live), documentRevision: position(row.visit_document),
    commentRevision: nullable(row.visit_comment) };
}

const columns = "reviewed_live::text,reviewed_document::text,reviewed_comment::text," +
  "visit_live::text,visit_document::text,visit_comment::text";
const unavailable = () => new ProjectDocumentError("service_unavailable", 503);
const conflict = () => new ProjectDocumentError("version_conflict", 409);

async function retry<T>(operation: () => Promise<T>): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!(error instanceof ProjectSerializationConflictError) || attempt >= 2) throw error;
    }
  }
}

async function current(db: SqlClient, projectId: string, actorId: string): Promise<CursorRow | undefined> {
  const result = await db.query<CursorRow>(
    "SELECT " + columns + " FROM stt_contribution_review WHERE project_id=$1 AND actor_id=$2 FOR UPDATE",
    [projectId, actorId]);
  return result.rows[0];
}

function args(cutoff: ContributionReviewCutoff): [number | null, number, number | null] {
  return [cutoff.liveSequence, cutoff.documentRevision, cutoff.commentRevision];
}

export class ContributionReviewService {
  constructor(private readonly auth: ProjectAuthorizationService, private readonly verifier: ContributionReviewVerifier) {}

  private async verified(db: SqlClient, projectId: string, principal: PrincipalRef,
    token: string): Promise<ContributionReviewCutoff> {
    const cutoff = await this.verifier.verifyBoundaryInTransaction(db, projectId, principal, token);
    // A head alone cannot establish reachability if its immutable boundary row
    // has been lost. Comment positions may represent internal document replaces,
    // so their reachability is governed by the shared reader, not event equality.
    const { rows } = await db.query<{ reachable: boolean }>(
      "SELECT EXISTS(SELECT 1 FROM stt_document_revisions WHERE project_id=$1 AND revision=$3) " +
      "AND ($2::bigint IS NULL OR EXISTS(SELECT 1 FROM stt_live_updates WHERE project_id=$1 AND live_sequence=$2)) " +
      "AND ($4::bigint IS NULL OR EXISTS(SELECT 1 FROM stt_comment_heads WHERE project_id=$1 AND comment_revision >= $4)) AS reachable",
      [projectId, cutoff.liveSequence, cutoff.documentRevision, cutoff.commentRevision]);
    if (rows[0]?.reachable !== true) throw conflict();
    return cutoff;
  }

  /** Call once per authorized project open, with the captured view's token.
   * The first visit establishes both cursors; subsequent visits never acknowledge. */
  async recordVisit(projectIdInput: string, principal: PrincipalRef, boundaryToken: string): Promise<ContributionVisit> {
    const projectId = requireUuid(projectIdInput);
    return await retry(async () => await this.auth.withAuthorizedMutation(projectId, principal, "view_document",
      async (db, actorId) => {
        const cutoff = await this.verified(db, projectId, principal, boundaryToken);
        const inserted = await db.query<CursorRow>(
          "INSERT INTO stt_contribution_review(project_id,actor_id,reviewed_live,reviewed_document,reviewed_comment," +
          "visit_live,visit_document,visit_comment) VALUES($1,$2,$3,$4,$5,$3,$4,$5) " +
          "ON CONFLICT(project_id,actor_id) DO NOTHING RETURNING " + columns,
          [projectId, actorId, ...args(cutoff)]);
        if (inserted.rows[0]) return { reviewed: cutoff, priorVisit: cutoff, firstVisit: true };

        const prior = await current(db, projectId, actorId);
        if (!prior) throw unavailable();
        await db.query("UPDATE stt_contribution_review SET visit_live=GREATEST(visit_live,$3)," +
          "visit_document=GREATEST(visit_document,$4),visit_comment=GREATEST(visit_comment,$5) " +
          "WHERE project_id=$1 AND actor_id=$2", [projectId, actorId, ...args(cutoff)]);
        return { reviewed: reviewed(prior), priorVisit: visited(prior), firstVisit: false };
      }));
  }

  /** Filters and continuations reuse the original visit; read current review
   * progress without updating either cursor. Reverify the frozen view first. */
  async readReviewed(projectIdInput: string, principal: PrincipalRef, boundaryToken: string): Promise<ContributionReviewCutoff> {
    const projectId = requireUuid(projectIdInput);
    return await retry(async () => await this.auth.withAuthorizedMutation(projectId, principal, "view_document",
      async (db, actorId) => {
        await this.verifier.verifyBoundaryInTransaction(db, projectId, principal, boundaryToken);
        const row = await current(db, projectId, actorId);
        if (!row) throw conflict();
        return reviewed(row);
      }));
  }

  /** Mark all reviewed through the exact frozen token, independently of filters.
   * A viewer may record visits, but only a current editing role can acknowledge. */
  async review(projectIdInput: string, principal: PrincipalRef,
    input: { boundaryToken: string; clientMutationId: string }): Promise<ContributionReviewCutoff> {
    const projectId = requireUuid(projectIdInput);
    const mutationId = requireUuid(input.clientMutationId);
    return await retry(async () => await this.auth.withAuthorizedMutation(projectId, principal, "work_beside_script",
      async (db, actorId) => {
        const cutoff = await this.verified(db, projectId, principal, input.boundaryToken);
        const prior = await current(db, projectId, actorId);
        if (!prior) throw conflict();
        const digest = sha256(input.boundaryToken);
        const receipt = await db.query<{ token_digest: string }>(
          "SELECT token_digest FROM stt_contribution_review_requests " +
          "WHERE project_id=$1 AND actor_id=$2 AND client_mutation_id=$3", [projectId, actorId, mutationId]);
        if (receipt.rows[0]) {
          if (receipt.rows[0].token_digest !== digest) throw new ProjectDocumentError("idempotency_conflict", 409);
          return reviewed(prior);
        }

        const result = await db.query<CursorRow>(
          "UPDATE stt_contribution_review SET reviewed_live=GREATEST(reviewed_live,$3)," +
          "reviewed_document=GREATEST(reviewed_document,$4),reviewed_comment=GREATEST(reviewed_comment,$5) " +
          "WHERE project_id=$1 AND actor_id=$2 RETURNING " + columns, [projectId, actorId, ...args(cutoff)]);
        if (!result.rows[0]) throw unavailable();
        await db.query("INSERT INTO stt_contribution_review_requests(project_id,actor_id,client_mutation_id,token_digest) " +
          "VALUES($1,$2,$3,$4)", [projectId, actorId, mutationId, digest]);
        return reviewed(result.rows[0]);
      }));
  }
}
