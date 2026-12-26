import { randomUUID } from "node:crypto";

import { ProjectAuthorizationService, type SqlPool } from "@vera/project-authorization";
import { FROZEN_BUILD_SOURCE_MIGRATION, ProjectBuildSubmissionService, SUBMITTER_ACCESS_MIGRATION,
  type SavedHeadBuildGuard } from "@vera/project-builds";
import { CollaborationClient, CollaborationHub, ProjectCollaborationService } from "@vera/project-collaboration";
import { ProjectDocumentService, sha256 } from "@vera/project-documents";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";

import { editRow, link, scriptFor, settle } from "../../project-collaboration/test/helpers.js";
import { applyQaMigrations, SHARED_EXPECTED_MIGRATIONS, verifySharedCatalogStartup } from "../src/migrate.js";
import { createQaPgPool, createSharedCatalogPgPool } from "../src/pg-pool.js";
import type { QaConfig, SharedCatalogConfig } from "../src/qa-config.js";
import { hasPostgres, startDisposablePostgres } from "./disposable-postgres.js";
import { migrateShared, ownAuthoringSchema, provisionCatalog } from "./shared-postgres-fixture.js";

vi.setConfig({ testTimeout: 60_000 });

describe.skipIf(!hasPostgres)("a Preview and a live edit at the same instant, on real PostgreSQL", () => {
  it("orders the edit after the frozen script, or refuses the Preview", async () => {
    const postgres = await startDisposablePostgres();
    const name = "vera_stt_qa_785";
    const operator = new pg.Client({ connectionString: postgres.url("operator", "postgres") });
    await operator.connect();
    await operator.query("CREATE ROLE qa_app LOGIN");
    await operator.query(`CREATE DATABASE ${name} OWNER qa_app`);
    const config = { deploymentMode: "development-qa", databaseUrl: postgres.url("qa_app", name),
      databaseName: name, databaseUser: "qa_app" } as QaConfig;
    const pool = createQaPgPool(config);
    let hub: CollaborationHub | undefined;
    try {
      await applyQaMigrations(pool, config);
      const auth = new ProjectAuthorizationService(pool);
      const documents = new ProjectDocumentService(pool, auth);
      const owner = await auth.resolveActor({ issuer: "fixture", subject: "owner" });
      const projectId = randomUUID();
      const document = scriptFor(projectId, ["Before the build"]);
      const rowId = document.activeDraft.blocks[1]!.id;
      await documents.createProject(owner, { projectId, title: "Synthetic", clientRequestId: randomUUID(), document,
        settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId, version: 1,
          settingsHash: sha256("settings") } });
      const collaboration = new ProjectCollaborationService(pool, auth, documents, { materializeDelayMs: 3_600_000 });
      hub = new CollaborationHub(collaboration, { revalidateIntervalMs: 0 });
      const client = new CollaborationClient();
      const connection = await link(hub, projectId, owner, client);
      await settle(connection);
      const head = await documents.getDocument(projectId, owner);
      const intent = () => ({ buildClass: "preview", mode: "free", expectedRevision: head.revision,
        expectedDigest: head.digest, expectedLiveSequence: client.status!.liveSequence,
        idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false });
      const waiting = async () => (await operator.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock' " +
          "AND query LIKE '%stt_live_heads%'", [name])).rows[0]!.n;
      const checked: SavedHeadBuildGuard = (db, id, liveSequence) =>
        collaboration.assertNoPendingPageWrite(db, id, liveSequence);

      // The Preview has checked the live script; the edit arrives before it commits.
      let typing = false;
      const racing = new ProjectBuildSubmissionService(pool, auth, async (db, id, liveSequence) => {
        await checked(db, id, liveSequence);
        if (typing) return;
        typing = true;
        editRow(client, rowId, () => "During the build");
        await vi.waitFor(async () => { expect(await waiting()).toBe(1); }, 5000);
      });
      const built = await racing.submit(projectId, owner, intent());
      expect(built.status).toBe("queued");
      await settle(connection);
      expect(client.status?.materialization).toBe("pending");
      const db = await pool.connect();
      try {
        const frozen = (await db.query<{ document_json: string; document_digest: string }>(
          "SELECT document_json,document_digest FROM stt_build_submissions WHERE id=$1", [built.jobId])).rows[0]!;
        expect(frozen.document_digest).toBe(head.digest);
        expect(frozen.document_json).toContain("Before the build");
        expect(frozen.document_json).not.toContain("During the build");
      } finally { db.release?.(); }

      // The edit was accepted first, so the same request is now refused.
      await expect(new ProjectBuildSubmissionService(pool, auth, checked).submit(projectId, owner, intent()))
        .rejects.toMatchObject({ code: "saved_head_pending", status: 409 });
      connection.drop();
    } finally {
      await hub?.close();
      await pool.close();
      await operator.end();
      postgres.stop();
    }
  });
});

describe.skipIf(!hasPostgres)("one request sent more than once, on real PostgreSQL", () => {
  it("answers every copy with the same job, whether they arrive together or after a lost answer", async () => {
    const postgres = await startDisposablePostgres();
    const name = "vera_stt_qa_785_copies";
    const operator = new pg.Client({ connectionString: postgres.url("operator", "postgres") });
    await operator.connect();
    await operator.query("CREATE ROLE qa_app LOGIN");
    await operator.query(`CREATE DATABASE ${name} OWNER qa_app`);
    const config = { deploymentMode: "development-qa", databaseUrl: postgres.url("qa_app", name),
      databaseName: name, databaseUser: "qa_app" } as QaConfig;
    const pool = createQaPgPool(config);
    try {
      await applyQaMigrations(pool, config);
      const auth = new ProjectAuthorizationService(pool);
      const documents = new ProjectDocumentService(pool, auth);
      const owner = await auth.resolveActor({ issuer: "fixture", subject: "owner" });
      const project = async (withSettings: boolean) => {
        const projectId = randomUUID();
        await documents.createProject(owner, { projectId, title: "Synthetic", clientRequestId: randomUUID(),
          document: scriptFor(projectId, ["Before the build"]),
          ...(withSettings && { settings: { schemaVersion: "authoring-project-settings/v1", id: randomUUID(), projectId,
            version: 1, settingsHash: sha256("settings") } }) });
        const head = await documents.getDocument(projectId, owner);
        return { projectId, input: () => ({ buildClass: "preview", mode: "free", expectedRevision: head.revision,
          expectedDigest: head.digest, idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false }) };
      };
      const count = async (table: string, projectId: string) => {
        const db = await pool.connect();
        try { return (await db.query(`SELECT 1 FROM ${table} WHERE project_id=$1`, [projectId])).rows.length; } finally { db.release?.(); }
      };
      const together = async (projectId: string, first: unknown, second: unknown) => {
        // The first copy is still uncommitted when the second starts and waits for its key.
        let other: Promise<unknown> | undefined;
        const plain = new ProjectBuildSubmissionService(pool, auth, () => Promise.resolve());
        const submissions = new ProjectBuildSubmissionService(pool, auth, async () => {
          other = plain.submit(projectId, owner, second);
          other.catch(() => undefined);
          await vi.waitFor(async () => {
            expect((await operator.query("SELECT 1 FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock' " +
              "AND query LIKE '%pg_advisory_xact_lock%'", [name])).rows).toHaveLength(1);
          }, 5000);
        });
        const [one] = await Promise.allSettled([submissions.submit(projectId, owner, first)]);
        const [two] = await Promise.allSettled([other]);
        return [one, two] as const;
      };

      const ready = await project(true);
      const input = ready.input();
      const [one, two] = await together(ready.projectId, input, input);
      expect(one).toMatchObject({ status: "fulfilled", value: { status: "queued", duplicateDelivery: false } });
      expect(two).toEqual({ status: "fulfilled", value: { ...(one as { value: object }).value, duplicateDelivery: true } });
      // The same key for another request is still refused, however close together they arrive.
      const mixed = ready.input();
      const [kept, refused] = await together(ready.projectId, mixed, { ...mixed, mode: "studio" });
      expect(kept.status).toBe("fulfilled");
      expect(refused).toMatchObject({ status: "rejected", reason: { code: "idempotency_conflict", status: 409 } });
      expect(await count("stt_build_submissions", ready.projectId)).toBe(2);

      const unready = await project(false);
      const early = unready.input();
      for (const copy of await together(unready.projectId, early, early)) {
        expect(copy).toMatchObject({ status: "rejected", reason: { code: "settings_unavailable", status: 409 } });
      }
      expect(await count("stt_build_preflight_refusals", unready.projectId)).toBe(1);

      // The server dies just before, then just after, the commit: the caller hears nothing either time.
      const dying = (when: "before" | "after"): SqlPool => ({ connect: async () => {
        const db = await pool.connect();
        return { ...db, query: async (sql: string, parameters?: readonly unknown[]) => {
          if (sql !== "COMMIT") return await db.query(sql, parameters) as never;
          if (when === "after") await db.query(sql);
          throw new Error("connection lost");
        } };
      } });
      const interrupted = ready.input();
      const attempt = (when: "before" | "after") => new ProjectBuildSubmissionService(pool,
        new ProjectAuthorizationService(dying(when)), () => Promise.resolve()).submit(ready.projectId, owner, interrupted);
      await expect(attempt("before")).rejects.toMatchObject({ status: 503 });
      expect(await count("stt_build_submissions", ready.projectId)).toBe(2);
      await expect(attempt("after")).rejects.toMatchObject({ status: 503 });
      expect(await count("stt_build_submissions", ready.projectId)).toBe(3);
      expect(await new ProjectBuildSubmissionService(pool, auth, () => Promise.resolve())
        .submit(ready.projectId, owner, interrupted)).toMatchObject({ status: "queued", duplicateDelivery: true });
      for (const table of ["stt_build_submissions", "stt_build_dispatches", "stt_build_events"]) {
        expect(await count(table, ready.projectId), table).toBe(3);
      }
    } finally {
      await pool.close();
      await operator.end();
      postgres.stop();
    }
  });
});

describe.skipIf(!hasPostgres)("a shared database that already holds archived builds", () => {
  it("takes the later build migrations without touching a row or loosening the restricted login", async () => {
    // What each migration after the shared catalog's own 005 added, so it can be taken away again.
    const later = [{ migration: FROZEN_BUILD_SOURCE_MIGRATION, columns: ["source_kind", "checkpoint_id"] },
      { migration: SUBMITTER_ACCESS_MIGRATION, columns: ["submitter_membership_version", "submitter_admission_generation"] }];
    const postgres = await startDisposablePostgres();
    const name = "vera_catalog_archived_builds";
    const bootstrap = new pg.Client({ connectionString: postgres.url("operator", "postgres") });
    await bootstrap.connect();
    await bootstrap.query(`CREATE DATABASE ${name}`);
    await bootstrap.end();
    const admin = new pg.Client({ connectionString: postgres.url("operator", name) });
    await admin.connect();
    try {
      const identity = await provisionCatalog(admin, name);
      await ownAuthoringSchema(admin);
      await migrateShared(postgres, identity);
      await admin.query("SET search_path TO stt_authoring,pg_catalog,pg_temp");
      for (const { migration, columns } of [...later].reverse()) {
        await admin.query("ALTER TABLE stt_build_submissions " + columns.map(column => "DROP COLUMN " + column).join(","));
        await admin.query("DELETE FROM vera_schema_migrations WHERE migration_name=$1", [migration]);
      }
      // Rows as an archive restored before these migrations holds them.
      await admin.query("SET session_replication_role=replica");
      const actor = randomUUID(), project = randomUUID(), digest = "sha256:" + "d".repeat(64);
      await admin.query("INSERT INTO vera_identity_actors(id,issuer,subject) VALUES($1,'urn:legacy','old')", [actor]);
      await admin.query("INSERT INTO vera_archived_actors VALUES($1)", [actor]);
      await admin.query("INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest) " +
        "VALUES($1,'Old',$2,$3,$4)", [project, actor, randomUUID(), digest]);
      await admin.query("INSERT INTO vera_archived_projects VALUES($1)", [project]);
      for (const [buildClass, status] of [["preview", "queued"], ["release", "blocked"]] as const) {
        const job = randomUUID();
        await admin.query("INSERT INTO stt_build_submissions(id,project_id,target_id,submitted_by,idempotency_key,request_digest," +
          "build_class,mode,expected_revision,document_id,document_json,document_digest,settings_revision,settings_json," +
          "settings_digest,snapshot_digest) VALUES($1,$2,$3,$4,$5,$6,$7,'free',0,$8,'{}',$6,1,'{}',$6,$6)",
        [job, project, randomUUID(), actor, randomUUID(), digest, buildClass, randomUUID()]);
        await admin.query("INSERT INTO stt_build_dispatches(project_id,job_id,status) VALUES($1,$2,$3)", [project, job, status]);
      }
      await admin.query("SET session_replication_role=origin");
      const rows = async () => (await admin.query<Record<string, unknown>>("SELECT * FROM stt_build_submissions ORDER BY id")).rows;
      const before = await rows();
      expect(before).toHaveLength(2);

      await migrateShared(postgres, identity);
      const added = Object.fromEntries(later.flatMap(({ columns }) => columns).map(column => [column, null]));
      expect(await rows()).toEqual(before.map(row => ({ ...row, ...added })));
      // Startup compares every table's grants and every receipt with the exact expected list.
      const config = { deploymentMode: "shared-catalog", databaseUrl: postgres.url("vera_authoring_runtime", name),
        databaseUser: "vera_authoring_runtime", ...identity } as SharedCatalogConfig;
      const runtime = createSharedCatalogPgPool(config);
      try {
        expect(await verifySharedCatalogStartup(runtime, config)).toEqual(SHARED_EXPECTED_MIGRATIONS);
        const db = await runtime.connect();
        try {
          await expect(db.query("UPDATE stt_build_submissions SET source_kind='saved_head'")).rejects.toThrow("permission denied");
          await expect(db.query("INSERT INTO stt_build_dispatches(project_id,job_id) VALUES($1,$2)", [project, randomUUID()]))
            .rejects.toThrow("Archived project is read only");
        } finally { db.release?.(); }
      } finally { await runtime.close(); }
    } finally {
      await admin.end();
      postgres.stop();
    }
  });
});
