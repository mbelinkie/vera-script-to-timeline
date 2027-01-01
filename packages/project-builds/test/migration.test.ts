import { randomUUID } from "node:crypto";

import { PGlite } from "@electric-sql/pglite";
import { applyProjectAuthorizationMigration } from "@vera/project-authorization";
import { applyProjectCommentsMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration } from "@vera/project-documents";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  applyProjectBuildsMigration,
  BUILD_BAR_RESULTS_MIGRATION, BUILD_BAR_RESULTS_MIGRATION_DIGEST,
  CATALOG_CREDENTIAL_MIGRATION, CATALOG_CREDENTIAL_MIGRATION_DIGEST,
  PRODUCTION_NOTES_MIGRATION, PRODUCTION_NOTES_MIGRATION_DIGEST,
  FROZEN_BUILD_SOURCE_MIGRATION, FROZEN_BUILD_SOURCE_MIGRATION_DIGEST,
  SUBMITTER_ACCESS_MIGRATION, SUBMITTER_ACCESS_MIGRATION_DIGEST,
  BUILD_REFUSALS_MIGRATION,
  BUILD_REQUESTS_MIGRATION, BUILD_REQUESTS_MIGRATION_DIGEST,
  BUILD_REQUEST_EMAIL_MIGRATION, BUILD_REQUEST_EMAIL_MIGRATION_DIGEST,
  RESOLVE_INVENTORY_MIGRATION, RESOLVE_INVENTORY_MIGRATION_DIGEST,
  BUILD_REFUSALS_MIGRATION_DIGEST,
  LATEST_MUSIC_WARNINGS_MIGRATION,
  LATEST_MUSIC_WARNINGS_MIGRATION_DIGEST,
  PARTIAL_PROJECT_NAME_MIGRATION, PARTIAL_PROJECT_NAME_MIGRATION_DIGEST,
  PROJECT_BUILDS_MIGRATION,
  PROJECT_BUILDS_MIGRATION_DIGEST,
  UPDATE_APPLY_MIGRATION, UPDATE_APPLY_MIGRATION_DIGEST,
} from "../src/migration.js";

// PGlite cold initialization on the mounted test filesystem is slower than RAM.
vi.setConfig({ testTimeout: 120_000 });
const databases: PGlite[] = [];
async function fresh() {
  const db = new PGlite();
  databases.push(db);
  await db.waitReady;
  return db;
}
async function migrated() {
  const db = await fresh();
  await applyProjectAuthorizationMigration(db);
  await applyProjectDocumentsMigration(db);
  await applyProjectCommentsMigration(db);
  await applyProjectHistoryMigration(db);
  await applyProjectBuildsMigration(db);
  return db;
}
async function actorAndProject(db: PGlite): Promise<{ actor: string; project: string }> {
  const actor = randomUUID();
  const project = randomUUID();
  await db.query("INSERT INTO vera_identity_actors(id,issuer,subject) VALUES($1,'test',$2)",
    [actor, actor]);
  await db.query(
    "INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest) " +
      "VALUES($1,'Synthetic test',$2,$3,$4)",
    [project, actor, randomUUID(), "sha256:" + "a".repeat(64)],
  );
  return { actor, project };
}
const digest = "sha256:" + "b".repeat(64);
async function submission(
  db: PGlite, project: string, actor: string, requestKey = randomUUID(),
): Promise<string> {
  const id = randomUUID();
  await db.query(
    "INSERT INTO stt_build_submissions(id,project_id,target_id,submitted_by,idempotency_key," +
      "request_digest,build_class,mode,expected_revision,document_id,document_json," +
      "document_digest,settings_revision,settings_json,settings_digest,snapshot_digest) " +
      "VALUES ($1,$2,$3,$4,$5,$6,'preview','free',0,$7,'{}',$8,1,'{}',$9,$10)",
    [id, project, randomUUID(), actor, requestKey, digest, randomUUID(), digest, digest, digest],
  );
  return id;
}
afterEach(async () => {
  for (const db of databases.splice(0)) await db.close();
});

describe("forward-only checksum-pinned build schema", () => {
  it("requires predecessor schemas; applies additively, exactly once and records its hash", async () => {
    const db = await fresh();
    await expect(applyProjectBuildsMigration(db)).rejects.toThrow();
    await applyProjectAuthorizationMigration(db);
    await expect(applyProjectBuildsMigration(db)).rejects.toThrow();
    await applyProjectDocumentsMigration(db);
    // Release provenance points at checkpoints and approvals.
    await expect(applyProjectBuildsMigration(db)).rejects.toThrow();
    await applyProjectCommentsMigration(db);
    await applyProjectHistoryMigration(db);
    const tableNames = async () => (await db.query<{ table_name: string }>(
      "SELECT table_name FROM information_schema.tables WHERE table_schema='public' " +
        "AND table_type='BASE TABLE'",
    )).rows.map((row) => row.table_name);
    const predecessorTables = await tableNames();
    expect(predecessorTables).toEqual(expect.arrayContaining(["vera_project_members", "stt_document_revisions"]));
    const predecessorReceipts = (await db.query("SELECT * FROM vera_schema_migrations")).rows.length;
    await applyProjectBuildsMigration(db);
    await applyProjectBuildsMigration(db);
    expect((await tableNames()).sort()).toEqual([
      ...predecessorTables,
      "stt_build_pairing_offers", "stt_project_build_agents", "stt_build_submissions",
      "stt_build_source_pins", "stt_build_dispatches", "stt_build_events",
      "stt_build_evidence",
      "stt_build_preflight_refusals",
      "stt_project_latest_music_warnings",
      "stt_build_bar_results",
      "stt_resolve_checks", "stt_resolve_computers", "stt_resolve_items",
      "stt_build_requests",
      "stt_update_plans", "stt_update_plan_observations",
    ].sort());
    const receipts = await db.query<{ checksum: string; version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version AS version " +
        "FROM vera_schema_migrations WHERE migration_name=$1", [PROJECT_BUILDS_MIGRATION],
    );
    expect(receipts.rows).toEqual([{ checksum: PROJECT_BUILDS_MIGRATION_DIGEST, version: 1 }]);
    const refusalReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations " +
        "WHERE migration_name=$1", [BUILD_REFUSALS_MIGRATION],
    );
    expect(refusalReceipt.rows[0]?.checksum).toBe(BUILD_REFUSALS_MIGRATION_DIGEST);
    const musicWarningsReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations " +
        "WHERE migration_name=$1", [LATEST_MUSIC_WARNINGS_MIGRATION],
    );
    expect(musicWarningsReceipt.rows[0]?.checksum).toBe(LATEST_MUSIC_WARNINGS_MIGRATION_DIGEST);
    const barsReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations " +
        "WHERE migration_name=$1", [BUILD_BAR_RESULTS_MIGRATION],
    );
    expect(barsReceipt.rows[0]?.checksum).toBe(BUILD_BAR_RESULTS_MIGRATION_DIGEST);
    const credentialReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations WHERE migration_name=$1",
      [CATALOG_CREDENTIAL_MIGRATION],
    );
    expect(credentialReceipt.rows[0]?.checksum).toBe(CATALOG_CREDENTIAL_MIGRATION_DIGEST);
    const sourceReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations WHERE migration_name=$1",
      [FROZEN_BUILD_SOURCE_MIGRATION],
    );
    const accessReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations WHERE migration_name=$1",
      [SUBMITTER_ACCESS_MIGRATION],
    );
    expect(accessReceipt.rows[0]?.checksum).toBe(SUBMITTER_ACCESS_MIGRATION_DIGEST);
    expect(sourceReceipt.rows[0]?.checksum).toBe(FROZEN_BUILD_SOURCE_MIGRATION_DIGEST);
    const inventoryReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations " +
        "WHERE migration_name=$1", [RESOLVE_INVENTORY_MIGRATION],
    );
    expect(inventoryReceipt.rows[0]?.checksum).toBe(RESOLVE_INVENTORY_MIGRATION_DIGEST);
    const notesReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations WHERE migration_name=$1",
      [PRODUCTION_NOTES_MIGRATION],
    );
    expect(notesReceipt.rows[0]?.checksum).toBe(PRODUCTION_NOTES_MIGRATION_DIGEST);
    const requestsReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations WHERE migration_name=$1",
      [BUILD_REQUESTS_MIGRATION],
    );
    expect(requestsReceipt.rows[0]?.checksum).toBe(BUILD_REQUESTS_MIGRATION_DIGEST);
    const emailReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations WHERE migration_name=$1",
      [BUILD_REQUEST_EMAIL_MIGRATION],
    );
    expect(emailReceipt.rows[0]?.checksum).toBe(BUILD_REQUEST_EMAIL_MIGRATION_DIGEST);
    const updateReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations " +
        "WHERE migration_name=$1", [UPDATE_APPLY_MIGRATION],
    );
    expect(updateReceipt.rows[0]?.checksum).toBe(UPDATE_APPLY_MIGRATION_DIGEST);
    const partialReceipt = await db.query<{ checksum: string }>(
      "SELECT encode(checksum,'hex') AS checksum FROM vera_schema_migrations " +
        "WHERE migration_name=$1", [PARTIAL_PROJECT_NAME_MIGRATION],
    );
    expect(partialReceipt.rows[0]?.checksum).toBe(PARTIAL_PROJECT_NAME_MIGRATION_DIGEST);
    expect((await db.query("SELECT * FROM vera_schema_migrations")).rows).toHaveLength(predecessorReceipts + 14);
  });

  it("adds production notes to an existing database without touching old builds", async () => {
    const db = await migrated();
    await db.exec("ALTER TABLE stt_build_submissions DROP COLUMN production_notes_json");
    await db.query("DELETE FROM vera_schema_migrations WHERE migration_name=$1", [PRODUCTION_NOTES_MIGRATION]);
    const { actor, project } = await actorAndProject(db);
    const id = await submission(db, project, actor);
    const before = (await db.query<object>("SELECT * FROM stt_build_submissions")).rows[0]!;
    await applyProjectBuildsMigration(db);
    expect((await db.query("SELECT * FROM stt_build_submissions")).rows).toEqual([{ ...before, production_notes_json: null }]);
    await expect(db.query("UPDATE stt_build_submissions SET production_notes_json='[{}]' WHERE id=$1", [id]))
      .rejects.toThrow("append-only");
  });

  it("preserves a stopped job saved before the partial project name column existed", async () => {
    const db = await migrated();
    await db.exec("ALTER TABLE stt_build_dispatches DROP COLUMN partial_project_name");
    await db.query("DELETE FROM vera_schema_migrations WHERE migration_name=$1", [PARTIAL_PROJECT_NAME_MIGRATION]);
    const { actor, project } = await actorAndProject(db);
    const job = await submission(db, project, actor);
    await db.query("INSERT INTO stt_build_dispatches(project_id,job_id,status,reason_code) " +
      "VALUES($1,$2,'waiting_reconcile','local_stage_unverified')", [project, job]);
    await applyProjectBuildsMigration(db);
    expect((await db.query("SELECT status,reason_code,partial_project_name FROM stt_build_dispatches WHERE job_id=$1", [job])).rows)
      .toEqual([{ status: "waiting_reconcile", reason_code: "local_stage_unverified", partial_project_name: null }]);
  });

  it("rejects tampered checksum/version and leaves the original tables/data untouched", async () => {
    const db = await migrated();
    await db.query("UPDATE vera_schema_migrations SET checksum=decode($1,'hex') " +
      "WHERE migration_name=$2", ["ff".repeat(32), PROJECT_BUILDS_MIGRATION]);
    await expect(applyProjectBuildsMigration(db)).rejects.toThrow("checksum mismatch");
    expect((await db.query("SELECT * FROM stt_build_submissions")).rows).toHaveLength(0);
    await db.query(
      "UPDATE vera_schema_migrations SET checksum=decode($1,'hex'),schema_version=2 " +
        "WHERE migration_name=$2", [PROJECT_BUILDS_MIGRATION_DIGEST, PROJECT_BUILDS_MIGRATION],
    );
    await expect(applyProjectBuildsMigration(db)).rejects.toThrow("checksum mismatch");
  });

  it("enforces scoped foreign keys, unique request keys, hashes and frozen history", async () => {
    const db = await migrated();
    const left = await actorAndProject(db);
    const right = await actorAndProject(db);
    const offer = randomUUID();
    await db.query(
      "INSERT INTO stt_build_pairing_offers(id,project_id,created_by,offer_digest,agent_label," +
        "protocol_version,expires_at) VALUES($1,$2,$3,$4,'local','v1',now() + interval '5 minutes')",
      [offer, left.project, left.actor, digest],
    );
    const agent = randomUUID();
    await expect(db.query(
      "INSERT INTO stt_project_build_agents(id,project_id,pairing_offer_id,credential_digest," +
        "protocol_version) VALUES ($1,$2,$3,$4,'v1')",
      [agent, right.project, offer, "sha256:" + "c".repeat(64)],
    )).rejects.toThrow();
    await db.query(
      "INSERT INTO stt_project_build_agents(id,project_id,pairing_offer_id,credential_digest," +
        "protocol_version) VALUES ($1,$2,$3,$4,'v1')",
      [agent, left.project, offer, "sha256:" + "c".repeat(64)],
    );
    const requestKey = randomUUID();
    const job = await submission(db, left.project, left.actor, requestKey);
    await expect(submission(db, left.project, left.actor, requestKey)).rejects.toThrow();
    // Project membership is enforced by #379 service authorization, not by
    // the global identity FK. The idempotency key is project/actor scoped.
    await submission(db, right.project, right.actor, requestKey);
    await expect(db.query(
      "INSERT INTO stt_build_dispatches(project_id,job_id,assigned_agent_id,status) " +
        "VALUES($1,$2,$3,'queued')", [right.project, job, agent],
    )).rejects.toThrow();
    await db.query("INSERT INTO stt_build_dispatches(project_id,job_id,status) " +
      "VALUES($1,$2,'queued')", [left.project, job]);
    await expect(db.query("UPDATE stt_build_dispatches SET status='native_success' WHERE job_id=$1",
      [job])).rejects.toThrow();
    await db.query(
      "INSERT INTO stt_build_source_pins(project_id,job_id,source_id,source_revision,source_digest) " +
        "VALUES($1,$2,$3,'1',$4)",
      [left.project, job, randomUUID(), digest],
    );
    await expect(db.query("DELETE FROM stt_build_source_pins WHERE job_id=$1", [job]))
      .rejects.toThrow("append-only");
    await expect(db.query("UPDATE stt_build_submissions SET document_json='[]' WHERE id=$1",
      [job])).rejects.toThrow("append-only");
    await expect(db.query("DELETE FROM stt_build_submissions WHERE id=$1", [job]))
      .rejects.toThrow("append-only");

    const event = await db.query<{ id: string }>(
      "INSERT INTO stt_build_events(project_id,job_id,lease_epoch,status) " +
        "VALUES($1,$2,0,'queued') RETURNING id::text", [left.project, job],
    );
    const eventId = event.rows[0]?.id;
    await db.query(
      "INSERT INTO stt_build_evidence(id,project_id,job_id,event_id,stage_key," +
        "receipt_digest,output_digest,evidence_kind,verification_digest) " +
        "VALUES($1,$2,$3,$4,'compile',$5,$6,'synthetic',$7)",
      [randomUUID(), left.project, job, eventId, digest, digest, digest],
    );
    await expect(db.query("DELETE FROM stt_build_events WHERE id=$1", [eventId]))
      .rejects.toThrow("append-only");
    await expect(db.query("UPDATE stt_build_evidence SET evidence_kind='native_readback' " +
      "WHERE job_id=$1", [job])).rejects.toThrow("append-only");
  });

  it("refusal receipts are scoped, unique, hash-checked and append-only", async () => {
    const db = await migrated();
    const first = await actorAndProject(db);
    const request = randomUUID();
    await db.query(
      "INSERT INTO stt_build_preflight_refusals(project_id,submitted_by,idempotency_key," +
        "request_digest,expected_revision,reason_code) VALUES($1,$2,$3,$4,0,'settings_unavailable')",
      [first.project, first.actor, request, digest],
    );
    await expect(db.query(
      "INSERT INTO stt_build_preflight_refusals(project_id,submitted_by,idempotency_key," +
        "request_digest,expected_revision,reason_code) VALUES($1,$2,$3,$4,0,'settings_unavailable')",
      [first.project, first.actor, request, digest],
    )).rejects.toThrow();
    await expect(db.query("UPDATE stt_build_preflight_refusals SET reason_code='settings_unavailable'"))
      .rejects.toThrow("append-only");
    await expect(db.query("DELETE FROM stt_build_preflight_refusals"))
      .rejects.toThrow("append-only");
  });

  it("adds the frozen source to an existing database without rewriting or guessing old rows", async () => {
    const db = await fresh();
    await applyProjectAuthorizationMigration(db);
    await applyProjectDocumentsMigration(db);
    await applyProjectCommentsMigration(db);
    await applyProjectHistoryMigration(db);
    await applyProjectBuildsMigration(db);
    // Step back to the released 005 schema, then store rows as that release did.
    await db.exec("ALTER TABLE stt_build_submissions DROP COLUMN source_kind,DROP COLUMN checkpoint_id");
    await db.query("DELETE FROM vera_schema_migrations WHERE migration_name=$1", [FROZEN_BUILD_SOURCE_MIGRATION]);
    const { actor, project } = await actorAndProject(db);
    const id = await submission(db, project, actor);
    const before = (await db.query<object>("SELECT * FROM stt_build_submissions")).rows[0]!;
    await applyProjectBuildsMigration(db);
    expect((await db.query("SELECT * FROM stt_build_submissions")).rows)
      .toEqual([{ ...before, source_kind: null, checkpoint_id: null }]);
    await expect(db.query("UPDATE stt_build_submissions SET source_kind='saved_head' WHERE id=$1", [id]))
      .rejects.toThrow("append-only");
  });

  it("adds the submitter's membership to an existing database without rewriting or guessing old rows", async () => {
    const db = await migrated();
    // Simulate a database that applied 008 and 009 before 007, then store a legacy row.
    await db.exec("ALTER TABLE stt_build_submissions DROP COLUMN submitter_membership_version," +
      "DROP COLUMN submitter_admission_generation");
    await db.query("DELETE FROM vera_schema_migrations WHERE migration_name=$1", [SUBMITTER_ACCESS_MIGRATION]);
    const { actor, project } = await actorAndProject(db);
    const id = await submission(db, project, actor);
    const before = (await db.query<object>("SELECT * FROM stt_build_submissions")).rows[0]!;
    await applyProjectBuildsMigration(db);
    expect((await db.query("SELECT * FROM stt_build_submissions")).rows)
      .toEqual([{ ...before, submitter_membership_version: null, submitter_admission_generation: null }]);
    await expect(db.query("UPDATE stt_build_submissions SET submitter_membership_version=1 WHERE id=$1", [id]))
      .rejects.toThrow("append-only");
    // Copy the row with other values: only a complete, positive record is storable.
    const copy = (version: number | null, admission: number | null) => db.query(
      "INSERT INTO stt_build_submissions(id,project_id,target_id,submitted_by,idempotency_key,request_digest,build_class," +
        "mode,expected_revision,document_id,document_json,document_digest,settings_revision,settings_json,settings_digest," +
        "snapshot_digest,submitter_membership_version,submitter_admission_generation) " +
        "SELECT $1,project_id,$2,submitted_by,$3,request_digest,build_class,mode,expected_revision,document_id," +
        "document_json,document_digest,settings_revision,settings_json,settings_digest,snapshot_digest,$4,$5 " +
        "FROM stt_build_submissions WHERE id=$6", [randomUUID(), randomUUID(), randomUUID(), version, admission, id]);
    await copy(1, null);
    await copy(1, 0);
    for (const [version, admission] of [[0, null], [-1, 0], [null, 0], [1, -1]] as const) {
      await expect(copy(version, admission)).rejects.toThrow("stt_build_submitter_access");
    }
  });

  it("stores a Release source only for an approved checkpoint with the same project, revision and digest", async () => {
    const db = await migrated();
    const { actor, project } = await actorAndProject(db);
    const other = await actorAndProject(db);
    const checkpoint = async (projectId: string, by: string, approve: boolean) => {
      const id = randomUUID();
      await db.query("INSERT INTO stt_document_revisions(project_id,revision,document_id,document_json,content_digest," +
        "request_digest,actor_id,client_mutation_id) VALUES($1,0,$2,'{}',$3,$3,$4,$5) ON CONFLICT DO NOTHING",
      [projectId, randomUUID(), digest, by, randomUUID()]);
      await db.query("INSERT INTO stt_document_checkpoints(project_id,checkpoint_id,name,source_revision,document_id," +
        "document_json,source_digest,created_by,client_mutation_id,request_digest) VALUES($1,$2,$3,0,$4,'{}',$5,$6,$7,$5)",
      [projectId, id, id, randomUUID(), digest, by, randomUUID()]);
      if (approve) await db.query("INSERT INTO stt_checkpoint_approvals(project_id,checkpoint_id,approved_by," +
        "client_mutation_id,request_digest) VALUES($1,$2,$3,$4,$5)", [projectId, id, by, randomUUID(), digest]);
      return id;
    };
    const approved = await checkpoint(project, actor, true);
    const unapproved = await checkpoint(project, actor, false);
    const foreign = await checkpoint(other.project, other.actor, true);
    const insert = (buildClass: string, kind: string | null, checkpointId: string | null,
      revision = 0, documentDigest = digest) => db.query(
      "INSERT INTO stt_build_submissions(id,project_id,target_id,submitted_by,idempotency_key,request_digest," +
        "build_class,mode,expected_revision,document_id,document_json,document_digest,settings_revision,settings_json," +
        "settings_digest,snapshot_digest,source_kind,checkpoint_id) " +
        "VALUES($1,$2,$3,$4,$5,$6,$7,'free',$8,$9,'{}',$10,1,'{}',$6,$6,$11,$12)",
      [randomUUID(), project, randomUUID(), actor, randomUUID(), digest, buildClass, revision, randomUUID(),
        documentDigest, kind, checkpointId]);
    await insert("preview", "saved_head", null);
    await insert("release", "approved_checkpoint", approved);
    for (const [buildClass, kind, checkpointId] of [
      ["release", "saved_head", null], ["preview", "approved_checkpoint", approved], ["preview", "saved_head", approved],
      ["release", "approved_checkpoint", null], ["release", null, approved], ["release", "guess", approved],
    ] as const) await expect(insert(buildClass, kind, checkpointId)).rejects.toThrow("stt_build_source_kind");
    await expect(insert("release", "approved_checkpoint", unapproved)).rejects.toThrow("stt_build_checkpoint_approval");
    await expect(insert("release", "approved_checkpoint", foreign)).rejects.toThrow("stt_build_checkpoint_source");
    await expect(insert("release", "approved_checkpoint", approved, 1)).rejects.toThrow("stt_build_checkpoint_source");
    await expect(insert("release", "approved_checkpoint", approved, 0, "sha256:" + "e".repeat(64)))
      .rejects.toThrow("stt_build_checkpoint_source");
  });
});
