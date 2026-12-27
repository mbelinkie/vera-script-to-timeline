import { randomUUID } from "node:crypto";

import { ProjectAuthorizationService, type SqlPool } from "@vera/project-authorization";
import { ProjectCommentService, ProjectDocumentService } from "@vera/project-documents";
import { describe, expect, it } from "vitest";
import * as Y from "yjs";

import {
  applyProjectContributionReviewMigration, ContributionReviewService,
  PROJECT_CONTRIBUTION_REVIEW_MIGRATION, PROJECT_CONTRIBUTION_REVIEW_MIGRATION_DIGEST,
} from "../../project-documents/src/contribution-review.js";
import { ContributionEvidenceReader } from "../src/contribution-evidence.js";
import { findDraftRowText } from "../src/tree.js";
import { harness, scriptFor } from "./helpers.js";

const key = new Uint8Array(32).fill(17);
async function fixture() {
  const h = await harness(["hello world"], { materializeDelayMs: 60_000 });
  await applyProjectContributionReviewMigration(h.db);
  // PGlite has one connection; lease it for entire overlapping transactions.
  let tail = Promise.resolve();
  const pool: SqlPool = { async connect() {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    return { query: <R>(sql: string, parameters?: readonly unknown[]) => h.db.query<R>(sql, parameters?.slice()),
      release };
  } };
  const auth = new ProjectAuthorizationService(pool);
  const reader = new ContributionEvidenceReader(auth, key);
  const review = new ContributionReviewService(auth, reader);
  return { ...h, auth, reader, review, documents: new ProjectDocumentService(pool, auth),
    comments: new ProjectCommentService(pool, auth) };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function save(h: Fixture, title: string) {
  const saved = await h.documents.getDocument(h.projectId, h.owner);
  await h.documents.putDocument(h.projectId, h.owner, {
    expectedRevision: saved.revision, clientMutationId: randomUUID(), document: { ...saved.document, title },
  });
}

async function sharedState(h: Fixture) {
  const tables = ["stt_projects", "stt_document_heads", "stt_document_revisions", "stt_document_checkpoints",
    "stt_document_restores", "stt_checkpoint_approvals", "stt_comment_heads", "stt_comment_events", "stt_live_heads", "stt_live_updates",
    "stt_live_materializations", "stt_project_settings", "stt_settings_revisions"];
  return await Promise.all(tables.map(async (table) => (await h.db.query(
    `SELECT * FROM ${table} WHERE ${table === "stt_projects" ? "id" : "project_id"}=$1 ORDER BY 1,2`,
    [h.projectId])).rows));
}

describe("personal contribution review persistence", () => {
  it("initializes once, retains prior visits across service restart and isolates actor/project state", async () => {
    const h = await fixture();
    const initial = await h.reader.capture(h.projectId, h.editor);
    const visits = await Promise.all([h.review.recordVisit(h.projectId, h.editor, initial.boundaryToken),
      h.review.recordVisit(h.projectId, h.editor, initial.boundaryToken)]);
    expect(visits.map((v) => v.firstVisit)).toEqual([true, false]);
    expect(visits.every((v) => v.reviewed.documentRevision === 0)).toBe(true);
    await save(h, "Second draft");
    const later = await h.reader.capture(h.projectId, h.editor);
    const restarted = new ContributionReviewService(h.auth, new ContributionEvidenceReader(h.auth, key));
    expect(await restarted.recordVisit(h.projectId, h.editor, later.boundaryToken)).toEqual({
      reviewed: initial.cutoff, priorVisit: initial.cutoff, firstVisit: false,
    });
    expect(await restarted.recordVisit(h.projectId, h.editor, later.boundaryToken)).toEqual({
      reviewed: initial.cutoff, priorVisit: later.cutoff, firstVisit: false,
    });
    expect(await restarted.recordVisit(h.projectId, h.editor, initial.boundaryToken)).toEqual({
      reviewed: initial.cutoff, priorVisit: later.cutoff, firstVisit: false,
    });
    expect((await restarted.recordVisit(h.projectId, h.editor, later.boundaryToken)).priorVisit).toEqual(later.cutoff);
    const owner = await h.reader.capture(h.projectId, h.owner);
    expect(await h.review.recordVisit(h.projectId, h.owner, owner.boundaryToken)).toMatchObject({
      reviewed: owner.cutoff, firstVisit: true,
    });
    const otherProject = randomUUID();
    await h.documents.createProject(h.editor, { projectId: otherProject, title: "Other",
      clientRequestId: randomUUID(), document: scriptFor(otherProject, ["another row"]) });
    const other = await h.reader.capture(otherProject, h.editor);
    expect(await restarted.recordVisit(otherProject, h.editor, other.boundaryToken)).toMatchObject({
      reviewed: other.cutoff, firstVisit: true,
    });
    await expect(restarted.review(otherProject, h.editor, { boundaryToken: later.boundaryToken,
      clientMutationId: randomUUID() })).rejects.toThrow();
    await expect(restarted.review(h.projectId, h.editor, { boundaryToken: owner.boundaryToken,
      clientMutationId: randomUUID() })).rejects.toThrow();
    expect((await h.review.recordVisit(h.projectId, h.editor, later.boundaryToken)).reviewed).toEqual(initial.cutoff);
  });

  it("acknowledges only frozen positions, never regresses, and leaves shared identities unchanged", async () => {
    const h = await fixture();
    const initial = await h.reader.capture(h.projectId, h.editor);
    await h.review.recordVisit(h.projectId, h.editor, initial.boundaryToken);
    await save(h, "Second draft");
    const older = await h.reader.capture(h.projectId, h.editor);
    await h.comments.applyOperation(h.projectId, h.owner, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId: randomUUID(), messageId: randomUUID(), body: "Comment",
        mentionActorIds: [], anchor: { kind: "block", blockId: h.rowIds[0] } },
    });
    const newer = await h.reader.capture(h.projectId, h.editor);
    await save(h, "Third draft");
    const latest = await h.reader.capture(h.projectId, h.editor);
    expect(latest.cutoff.documentRevision).toBeGreaterThan(newer.cutoff.documentRevision);
    const before = await sharedState(h);
    const first = { boundaryToken: older.boundaryToken, clientMutationId: randomUUID() };
    expect(await h.review.review(h.projectId, h.editor, first)).toEqual(older.cutoff);
    const request = { boundaryToken: newer.boundaryToken, clientMutationId: randomUUID() };
    expect(await Promise.all([h.review.review(h.projectId, h.editor, request),
      h.review.review(h.projectId, h.editor, first)])).toEqual([newer.cutoff, newer.cutoff]);
    // A late tab's distinct request must exercise the update, not the receipt shortcut.
    expect(await h.review.review(h.projectId, h.editor, {
      boundaryToken: older.boundaryToken, clientMutationId: randomUUID(),
    })).toEqual(newer.cutoff);
    await expect(h.review.review(h.projectId, h.editor, { ...request, boundaryToken: latest.boundaryToken }))
      .rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(await h.review.review(h.projectId, h.editor, request)).toEqual(newer.cutoff);
    expect((await h.review.recordVisit(h.projectId, h.editor, latest.boundaryToken)).reviewed).toEqual(newer.cutoff);
    expect(await sharedState(h)).toEqual(before);
  });

  it("retains independent live stream positions when a newer operation arrives", async () => {
    const h = await fixture();
    const doc = new Y.Doc();
    try {
      const initial = await h.reader.capture(h.projectId, h.editor);
      expect(initial.cutoff.liveSequence).toBeNull();
      await h.review.recordVisit(h.projectId, h.editor, initial.boundaryToken);
      const { writeSessionId, status } = await h.collaboration.open(h.projectId, h.owner);
      Y.applyUpdate(doc, await h.collaboration.encodeState(h.projectId));
      const frozen = await h.reader.capture(h.projectId, h.editor);
      expect(frozen.cutoff.liveSequence).toBe(1);
      const before = Y.encodeStateVector(doc);
      findDraftRowText(doc, h.rowIds[0]!)!.insert(6, "new ");
      await h.collaboration.applyUpdate(h.projectId, h.owner, writeSessionId!,
        Y.encodeStateAsUpdate(doc, before), status.restoreRevision ?? 0);
      const latest = await h.reader.capture(h.projectId, h.editor);
      expect(latest.cutoff.liveSequence).toBe(2);
      expect(await h.review.review(h.projectId, h.editor, {
        boundaryToken: frozen.boundaryToken, clientMutationId: randomUUID(),
      })).toEqual(frozen.cutoff);
      const visit = await h.review.recordVisit(h.projectId, h.editor, latest.boundaryToken);
      expect(visit.reviewed).toEqual(frozen.cutoff);
      const pending = await h.reader.readPage(h.projectId, h.editor, {
        boundaryToken: latest.boundaryToken, after: visit.reviewed,
      });
      expect(pending.records).toEqual([expect.objectContaining({
        actorId: h.owner.principalId, sourceCursor: { stream: "live", position: 2, ordinal: 0 },
      })]);
    } finally {
      doc.destroy();
      await h.collaboration.close();
    }
  });

  it("refuses invalid, stale or unreachable boundaries and rolls back a failed write", async () => {
    const h = await fixture();
    const initial = await h.reader.capture(h.projectId, h.editor);
    await h.review.recordVisit(h.projectId, h.editor, initial.boundaryToken);
    await save(h, "Second draft");
    const later = await h.reader.capture(h.projectId, h.editor);
    const request = { boundaryToken: later.boundaryToken, clientMutationId: randomUUID() };
    const viewer = await h.reader.capture(h.projectId, h.viewer);
    await h.review.recordVisit(h.projectId, h.viewer, viewer.boundaryToken);
    await expect(h.review.review(h.projectId, h.viewer, { ...request, boundaryToken: viewer.boundaryToken }))
      .rejects.toMatchObject({ status: 403 });
    await expect(h.review.review(h.projectId, h.editor, { ...request, boundaryToken: "invalid" })).rejects.toThrow();
    // Generated fixture failure after cursor update but before receipt insert.
    await h.db.exec("ALTER TABLE stt_contribution_review_requests ADD CONSTRAINT reject_fixture_write CHECK (false) NOT VALID");
    try {
      await expect(h.review.review(h.projectId, h.editor, request)).rejects.toThrow();
    } finally {
      await h.db.exec("ALTER TABLE stt_contribution_review_requests DROP CONSTRAINT reject_fixture_write");
    }
    expect((await h.review.recordVisit(h.projectId, h.editor, later.boundaryToken)).reviewed).toEqual(initial.cutoff);
    await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, "viewer");
    await expect(h.review.review(h.projectId, h.editor, request)).rejects.toMatchObject({ status: 403 });
    await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, "editor");
    await expect(h.review.review(h.projectId, h.editor, request)).rejects.toThrow();
    const fresh = await h.reader.capture(h.projectId, h.editor);
    expect((await h.review.recordVisit(h.projectId, h.editor, fresh.boundaryToken)).reviewed).toEqual(initial.cutoff);
    // Model an expired immutable revision on throwaway data, without changing the product schema.
    await h.db.exec("ALTER TABLE stt_document_revisions DISABLE TRIGGER USER");
    try {
      await h.db.query("DELETE FROM stt_document_revisions WHERE project_id=$1 AND revision=$2",
        [h.projectId, fresh.cutoff.documentRevision]);
    } finally {
      await h.db.exec("ALTER TABLE stt_document_revisions ENABLE TRIGGER USER");
    }
    await expect(h.review.review(h.projectId, h.editor, { ...request, boundaryToken: fresh.boundaryToken }))
      .rejects.toMatchObject({ code: "version_conflict" });
    const stored = await h.db.query("SELECT reviewed_document::integer AS revision FROM stt_contribution_review " +
      "WHERE project_id=$1 AND actor_id=$2", [h.projectId, h.editor.principalId]);
    expect(stored.rows).toEqual([{ revision: 0 }]);
    const migration = await h.db.query("SELECT schema_version,encode(checksum,'hex') AS checksum FROM vera_schema_migrations " +
      "WHERE migration_name=$1", [PROJECT_CONTRIBUTION_REVIEW_MIGRATION]);
    expect(migration.rows).toEqual([{ schema_version: 6, checksum: PROJECT_CONTRIBUTION_REVIEW_MIGRATION_DIGEST }]);
  });
});
