import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import {
  applyProjectAuthorizationMigration, MIGRATION_DIGEST, RESEARCHER_ROLE_MIGRATION_DIGEST, SCRIPT_LOCK_MIGRATION_DIGEST, ProjectAuthorizationService, type SqlPool, type SuiteIdentityPort,
} from "@vera/project-authorization";
import { expect, it, vi } from "vitest";

import { createProjectApiHandler } from "../src/api.js";
import { ProjectCommentService } from "../src/comments.js";
import {
  applyProjectCommentsMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration,
  applyProjectIdeasMigration, applyProjectSubtitleCopiesMigration, applyProjectDictionaryMigration,
  PROJECT_COMMENTS_MIGRATION_DIGEST, PROJECT_COMMENT_DELETION_MIGRATION_DIGEST, PROJECT_DOCUMENTS_MIGRATION_DIGEST,
  PROJECT_HISTORY_MIGRATION, PROJECT_HISTORY_MIGRATION_DIGEST,
  PROJECT_IDEAS_MIGRATION_DIGEST, PROJECT_SUBTITLE_COPIES_MIGRATION_DIGEST, PROJECT_VERSION_STORAGE_MIGRATION_DIGEST,
  PROJECT_DICTIONARY_MIGRATION_DIGEST, STASH_WORD_PLACEMENTS_DIGEST,
} from "../src/migration.js";
import {
  ProjectDocumentService, type CheckpointApprovalReceipt, type CheckpointCreateReceipt,
  type CheckpointPage, type CheckpointView, type DocumentHistoryPage, type DocumentRevisionView,
  type DocumentView, type MutationReceipt,
} from "../src/service.js";
import { initialProject } from "./helpers.js";

/* eslint-disable @typescript-eslint/require-await -- Test-only async SQL and suite identity ports. */
const issuer = "https://trusted.suite.test";
type Subject = "owner" | "editor" | "viewer";
type Access = { actorId: string; role: string; membershipVersion: number };

async function migrate(db: PGlite) {
  await applyProjectAuthorizationMigration(db);
  await applyProjectDocumentsMigration(db);
  await applyProjectCommentsMigration(db);
  await applyProjectHistoryMigration(db);
  await applyProjectIdeasMigration(db);
  await applyProjectSubtitleCopiesMigration(db);
  await applyProjectDictionaryMigration(db);
}

const migrationScriptDigests = [
  MIGRATION_DIGEST,
  RESEARCHER_ROLE_MIGRATION_DIGEST,
  SCRIPT_LOCK_MIGRATION_DIGEST,
  PROJECT_DOCUMENTS_MIGRATION_DIGEST,
  PROJECT_COMMENTS_MIGRATION_DIGEST, PROJECT_COMMENT_DELETION_MIGRATION_DIGEST, STASH_WORD_PLACEMENTS_DIGEST,
  PROJECT_HISTORY_MIGRATION_DIGEST,
  PROJECT_IDEAS_MIGRATION_DIGEST,
  PROJECT_SUBTITLE_COPIES_MIGRATION_DIGEST,
  PROJECT_VERSION_STORAGE_MIGRATION_DIGEST,
  PROJECT_DICTIONARY_MIGRATION_DIGEST,
];

function scriptDigest(sql: string): string {
  return createHash("sha256").update(sql).digest("hex");
}

async function observeMigrationScripts(db: PGlite): Promise<string[]> {
  const exec = vi.spyOn(db, "exec");
  try {
    const query = vi.spyOn(db, "query");
    try {
      await migrate(db);
      return [
        // Every exec in this scoped startup is a script dispatch.
        ...exec.mock.calls.map(([sql]) => scriptDigest(sql)),
        // Include the query fallback, but not bootstrap or receipt queries.
        ...query.mock.calls.map(([sql]) => scriptDigest(sql))
          .filter((digest) => migrationScriptDigests.includes(digest)),
      ].sort();
    } finally {
      query.mockRestore();
    }
  } finally {
    exec.mockRestore();
  }
}

async function withDatabase<T>(path: string, action: (db: PGlite) => Promise<T>): Promise<T> {
  const db = new PGlite(path);
  try {
    await db.waitReady;
    return await action(db);
  } finally {
    await db.close();
  }
}

function httpHarness(db: PGlite) {
  const pool: SqlPool = { connect: async () => db };
  const auth = new ProjectAuthorizationService(pool);
  const identity: SuiteIdentityPort = {
    authenticate: async (request) => {
      const subject = request.headers.get("X-Test-Suite-Identity");
      if (!subject) throw new Error("unverified");
      return { issuer, subject };
    },
  };
  const api = createProjectApiHandler({
    identity, authorization: auth, documents: new ProjectDocumentService(pool, auth),
    comments: new ProjectCommentService(pool, auth),
  });
  async function request<T>(path: string, subject: Subject = "viewer", method = "GET",
    expectedStatus = 200, json?: unknown): Promise<T> {
    const response = await api(new Request("https://local.stt.test/v1/projects" + path, {
      method,
      headers: {
        "X-Test-Suite-Identity": subject,
        ...(json === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(json === undefined ? {} : { body: JSON.stringify(json) }),
    }));
    const raw = await response.text();
    expect(response.status, method + " " + path + ": " + raw).toBe(expectedStatus);
    return JSON.parse(raw) as T;
  }
  return { auth, request };
}

async function receipts(db: PGlite) {
  return (await db.query<{ name: string; version: number; checksum: string; applied_at: string }>(
    "SELECT migration_name AS name,schema_version AS version,encode(checksum,'hex') AS checksum," +
      "applied_at::text FROM vera_schema_migrations ORDER BY migration_name",
  )).rows;
}

async function counts(db: PGlite, projectId: string) {
  return (await db.query(
    "SELECT (SELECT count(*)::integer FROM stt_document_revisions WHERE project_id=$1) AS revisions," +
      "(SELECT count(*)::integer FROM stt_document_checkpoints WHERE project_id=$1) AS checkpoints," +
      "(SELECT count(*)::integer FROM stt_checkpoint_approvals WHERE project_id=$1) AS approvals," +
      "(SELECT count(*)::integer FROM stt_document_restores WHERE project_id=$1) AS restores",
    [projectId],
  )).rows[0];
}

function expectIso(value: string) {
  expect(new Date(value).toISOString()).toBe(value);
}

it("retains attributed history, approved pinned checkpoint and restored head across a disk-backed restart", async () => {
  const dir = await mkdtemp(join(tmpdir(), "vera-history-persistence-"));
  const path = join(dir, "database");
  const project = initialProject();
  const id = "/" + project.projectId;
  const checkpointId = randomUUID();
  const checkpointPath = id + "/checkpoints/" + checkpointId;
  const pinned = { ...project.document, title: "Pinned editor revision" };
  const changed = { ...project.document, title: "Producer revision before restore" };
  const further = { ...project.document, title: "Producer revision after restart" };
  const editOne = { expectedRevision: 0, clientMutationId: randomUUID(), document: pinned };
  const editTwo = { expectedRevision: 1, clientMutationId: randomUUID(), document: changed };
  const restore = { expectedRevision: 2, clientMutationId: randomUUID() };
  const expectedCounts = { revisions: 4, checkpoints: 1, approvals: 1, restores: 1 };

  async function snapshot(request: ReturnType<typeof httpHarness>["request"], newest: number) {
    const access = {
      owner: await request<Access>(id + "/access", "owner"),
      editor: await request<Access>(id + "/access", "editor"),
      viewer: await request<Access>(id + "/access", "viewer"),
    };
    const pages: DocumentHistoryPage[] = [];
    let cursor: number | null = null;
    for (let revision = newest; revision >= 0; revision -= 2) {
      const page: DocumentHistoryPage = await request<DocumentHistoryPage>(id + "/history?limit=2" +
        (cursor === null ? "" : "&beforeRevision=" + cursor));
      expect(page.projectId).toBe(project.projectId);
      expect(page.revisions.map((entry) => entry.revision)).toEqual(
        revision === 0 ? [0] : [revision, revision - 1],
      );
      expect(page.nextBeforeRevision).toBe(revision >= 2 ? revision - 1 : null);
      pages.push(page);
      cursor = page.nextBeforeRevision;
    }
    const revisions: DocumentRevisionView[] = [];
    for (let revision = 0; revision <= newest; revision++) {
      const detail = await request<DocumentRevisionView>(id + "/history/" + revision);
      expect(detail).toMatchObject({ projectId: project.projectId, revision });
      revisions.push(detail);
    }
    const listed = pages.flatMap((page) => page.revisions);
    expect(listed.map(({ changeSummary, ...attribution }) => {
      expect(changeSummary).toEqual(expect.any(String));
      return attribution;
    })).toEqual(revisions.map((detail) => detail.attribution).reverse());
    return {
      access, pages, revisions,
      checkpoint: await request<CheckpointView>(checkpointPath),
      checkpoints: await request<CheckpointPage>(id + "/checkpoints?limit=1"),
      head: await request<DocumentView>(id + "/document"),
    };
  }

  try {
    const before = await withDatabase(path, async (db) => {
      expect(await observeMigrationScripts(db), "initial migration scripts")
        .toEqual([...migrationScriptDigests].sort());
      const { auth, request } = httpHarness(db);
      const genesis = await request<{ documentRevision: number; documentDigest: string }>(
        "", "owner", "POST", 201, project,
      );
      expect(genesis.documentRevision).toBe(0);
      const owner = await auth.resolveActor({ issuer, subject: "owner" });
      const editor = await auth.resolveActor({ issuer, subject: "editor" });
      const viewer = await auth.resolveActor({ issuer, subject: "viewer" });
      await auth.changeMembership(project.projectId, owner, editor.principalId, "editor");
      await auth.changeMembership(project.projectId, owner, viewer.principalId, "viewer");

      const first = await request<MutationReceipt>(id + "/document", "editor", "PUT", 200, editOne);
      expect(first).toMatchObject({ revision: 1, clientMutationId: editOne.clientMutationId, duplicateDelivery: false });
      const create = { checkpointId, clientMutationId: randomUUID(), name: "Reviewed draft", sourceRevision: 1 };
      const created = await request<CheckpointCreateReceipt>(id + "/checkpoints", "editor", "POST", 201, create);
      expect(created).toMatchObject({
        projectId: project.projectId, checkpointId, name: create.name, sourceRevision: 1,
        sourceDigest: first.digest, document: pinned, documentId: pinned.id, createdBy: editor.principalId,
        clientMutationId: create.clientMutationId, approval: null, duplicateDelivery: false,
      });
      const approval = { clientMutationId: randomUUID() };
      const approved = await request<CheckpointApprovalReceipt>(checkpointPath + "/approve", "owner", "POST", 201, approval);
      expect(approved).toMatchObject({
        projectId: project.projectId, checkpointId, approvedBy: owner.principalId,
        clientMutationId: approval.clientMutationId, duplicateDelivery: false,
      });
      expectIso(created.createdAt);
      expectIso(approved.approvedAt);
      const second = await request<MutationReceipt>(id + "/document", "owner", "PUT", 200, editTwo);
      expect(second).toMatchObject({ revision: 2, clientMutationId: editTwo.clientMutationId, duplicateDelivery: false });
      const restored = await request<MutationReceipt>(checkpointPath + "/restore", "editor", "POST", 200, restore);
      expect(restored).toEqual({
        projectId: project.projectId, revision: 3, clientMutationId: restore.clientMutationId,
        digest: first.digest, duplicateDelivery: false,
      });

      const saved = await snapshot(request, 3);
      expect(new Set([owner.principalId, editor.principalId, viewer.principalId]).size).toBe(3);
      expect(saved.access).toMatchObject({
        owner: { actorId: owner.principalId, role: "producer" },
        editor: { actorId: editor.principalId, role: "editor" },
        viewer: { actorId: viewer.principalId, role: "viewer" },
      });
      const documents = [project.document, pinned, changed, pinned];
      const digests = [genesis.documentDigest, first.digest, second.digest, first.digest];
      const actors = [owner.principalId, editor.principalId, owner.principalId, editor.principalId];
      const mutations = [project.clientRequestId, editOne.clientMutationId, editTwo.clientMutationId, restore.clientMutationId];
      expect(new Set(digests).size).toBe(3);
      for (const [revision, detail] of saved.revisions.entries()) {
        expect(detail).toMatchObject({
          document: documents[revision], digest: digests[revision],
          attribution: {
            revision, expectedRevision: revision === 0 ? null : revision - 1,
            actorId: actors[revision], clientMutationId: mutations[revision], digest: digests[revision],
            restoreOrigin: revision === 3 ? { checkpointId, sourceRevision: 1, sourceDigest: first.digest } : null,
          },
        });
        expectIso(detail.attribution.createdAt);
      }
      const summary = {
        checkpointId, name: create.name, sourceRevision: 1, sourceDigest: first.digest,
        documentId: pinned.id, createdBy: editor.principalId, createdAt: created.createdAt,
        approval: { approvedBy: owner.principalId, approvedAt: approved.approvedAt },
      };
      expect(saved.checkpoint).toEqual({ ...summary, projectId: project.projectId, document: pinned });
      expect(saved.checkpoints).toEqual({
        projectId: project.projectId, checkpoints: [summary], nextBeforeCheckpointId: null,
      });
      expect(saved.head).toEqual({ projectId: project.projectId, revision: 3, digest: first.digest, document: pinned });
      expect(await counts(db, project.projectId)).toEqual(expectedCounts);
      const migrations = await receipts(db);
      expect(migrations).toHaveLength(migrationScriptDigests.length);
      expect(migrations.filter((row) => row.name === PROJECT_HISTORY_MIGRATION)).toEqual([
        expect.objectContaining({ version: 3, checksum: PROJECT_HISTORY_MIGRATION_DIGEST }),
      ]);
      return { saved, migrations };
    });

    // withDatabase awaited close above; neither the previous SQL pool nor the
    // previous auth/service/HTTP handler is used again.
    await withDatabase(path, async (db) => {
      expect(await receipts(db)).toEqual(before.migrations);
      expect(await counts(db, project.projectId)).toEqual(expectedCounts);
      expect(await observeMigrationScripts(db), "migration scripts executed on reopen")
        .toEqual([]);
      expect(await receipts(db)).toEqual(before.migrations);
      expect(await counts(db, project.projectId)).toEqual(expectedCounts);
      const { request } = httpHarness(db);
      expect(await snapshot(request, 3)).toEqual(before.saved);

      const edit = { expectedRevision: 3, clientMutationId: randomUUID(), document: further };
      const receipt = await request<MutationReceipt>(id + "/document", "owner", "PUT", 200, edit);
      expect(receipt).toMatchObject({ revision: 4, clientMutationId: edit.clientMutationId, duplicateDelivery: false });
      const after = await snapshot(request, 4);
      expect(after.access).toEqual(before.saved.access);
      expect(after.revisions.slice(0, 4)).toEqual(before.saved.revisions);
      expect(after.revisions[4]).toMatchObject({
        projectId: project.projectId, revision: 4, document: further, digest: receipt.digest,
        attribution: {
          revision: 4, expectedRevision: 3, actorId: before.saved.access.owner.actorId,
          clientMutationId: edit.clientMutationId, digest: receipt.digest, restoreOrigin: null,
        },
      });
      expectIso(after.revisions[4]!.attribution.createdAt);
      expect(after.head).toEqual({ projectId: project.projectId, revision: 4, digest: receipt.digest, document: further });
      expect(after.checkpoint).toEqual(before.saved.checkpoint);
      expect(after.checkpoints).toEqual(before.saved.checkpoints);
      expect(await counts(db, project.projectId)).toEqual({ ...expectedCounts, revisions: 5 });
      expect(await receipts(db)).toEqual(before.migrations);
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}, 120_000);
