import { randomUUID } from "node:crypto";

import { ProjectAuthorizationService } from "@vera/project-authorization";
import { ProjectBuildSubmissionService, type SavedHeadBuildGuard } from "@vera/project-builds";
import { CollaborationClient, CollaborationHub, ProjectCollaborationService } from "@vera/project-collaboration";
import { ProjectDocumentService, sha256 } from "@vera/project-documents";
import pg from "pg";
import { describe, expect, it, vi } from "vitest";

import { editRow, link, scriptFor, settle } from "../../project-collaboration/test/helpers.js";
import { applyQaMigrations } from "../src/migrate.js";
import { createQaPgPool } from "../src/pg-pool.js";
import type { QaConfig } from "../src/qa-config.js";
import { hasPostgres, startDisposablePostgres } from "./disposable-postgres.js";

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
        expectedDigest: head.digest, idempotencyKey: randomUUID(), selectedSources: [], render: false, delivery: false });
      const waiting = async () => (await operator.query<{ n: number }>(
        "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=$1 AND wait_event_type='Lock' " +
          "AND query LIKE '%stt_live_heads%'", [name])).rows[0]!.n;
      const checked: SavedHeadBuildGuard = (db, id) => collaboration.assertNoPendingPageWrite(db, id);

      // The Preview has checked the live script; the edit arrives before it commits.
      let typing = false;
      const racing = new ProjectBuildSubmissionService(pool, auth, async (db, id) => {
        await checked(db, id);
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
