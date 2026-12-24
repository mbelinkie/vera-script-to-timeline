import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { applySharedCatalogMigration, type SqlClient } from "@vera/project-authorization";
import { checkedDocument, packVersion, SavedVersions, sha256, STORED_VERSION_COLUMNS,
  type StoredVersion } from "@vera/project-documents";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { hasPostgres, startDisposablePostgres, type DisposablePostgres } from "./disposable-postgres.js";
import { migrateShared, ownAuthoringSchema, provisionCatalog, seedPerson } from "./shared-postgres-fixture.js";
import { migrateAsBefore, row, script, seeded } from "./version-storage-fixture.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
const ROOT = resolve(import.meta.dirname, "../../..");

/** The shared database from the previous release: updated, then holding both forms. */
describe.skipIf(!hasPostgres)("version storage in the shared database", () => {
  let postgres: DisposablePostgres, scratch: string;
  beforeAll(async () => {
    postgres = await startDisposablePostgres();
    scratch = mkdtempSync(join(realpathSync(tmpdir()), "vera-2031-release-"));
  });
  afterAll(() => { postgres?.stop(); if (scratch) rmSync(scratch, { recursive: true, force: true }); });

  const command = (file: string, args: string[], env: Record<string, string>) => new Promise<{ code: number; out: string; err: string }>((done) => {
    execFile(file, args, { cwd: ROOT, env: { PATH: process.env.PATH, HOME: scratch, ...env } },
      (error, out, err) => { done({ code: error ? Number(error.code) : 0, out, err }); });
  });
  const rowsOf = async (db: pg.Client, sql: string) => (await db.query<Record<string, unknown>>(sql)).rows;
  /** Each stored row exactly as it was, with where it lies on disk: a rewritten row would move. */
  const OLD_ROWS = "SELECT revision::int,ctid::text,xmin::text,document_id,expected_revision::text,actor_id,client_mutation_id," +
    "request_digest,content_digest,created_at::text,encode(convert_to(document_json,'UTF8'),'hex') AS bytes" +
    " FROM stt_document_revisions ORDER BY project_id,revision";
  const stored = async (db: SqlClient, projectId: string) => (await db.query<StoredVersion & { revision: number }>("SELECT r.revision::int," +
    STORED_VERSION_COLUMNS + " FROM stt_document_revisions r WHERE r.project_id=$1 ORDER BY r.revision", [projectId])).rows;

  it("updates a shared database, and reports its history by project from npm run history:size", async () => {
    const NAME = "vera_catalog_versions", admin = new pg.Client({ connectionString: postgres.url("operator", "postgres") });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${NAME}`);
    await admin.end();
    const operator = new pg.Client({ connectionString: postgres.url("operator", NAME) });
    await operator.connect();
    const maintenance = new pg.Client({ connectionString: postgres.url("vera_authority_maintenance", NAME) });
    try {
      const identity = await provisionCatalog(operator, NAME);
      await ownAuthoringSchema(operator);
      await maintenance.connect();
      await maintenance.query("SET ROLE vera_authoring_owner");
      await maintenance.query("SET search_path TO stt_authoring,pg_catalog,pg_temp");
      const owner: SqlClient = { query: async <R>(sql: string, values?: readonly unknown[]) =>
        ({ rows: (await maintenance.query(sql, values ? [...values] : undefined)).rows as R[] }) };
      await migrateAsBefore(owner);
      await applySharedCatalogMigration(owner);

      await operator.query("SET search_path TO stt_authoring,pg_catalog,pg_temp");
      const large = randomUUID(), small = randomUUID(), random = seeded(31), texts = new Map<string, string[]>();
      for (const [projectId, title, versions] of [[large, "Harbor", 12], [small, "Ferry", 3]] as const) {
        const person = await seedPerson(operator, title), saved: string[] = [];
        await operator.query("INSERT INTO public.projects VALUES($1,$2)", [projectId, title]);
        await operator.query("INSERT INTO vera_identity_actors(id,issuer,subject) VALUES($1,'vera-catalog',$2)", [person, person]);
        let document = script(projectId, random, 40);
        for (let revision = 0; revision < versions; revision++) {
          const { documentJson, digest } = checkedDocument(document, projectId), mutation = randomUUID();
          if (revision === 0) {
            await operator.query("INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest) VALUES($1,$2,$3,$4,$5)",
              [projectId, title, person, mutation, digest]);
          }
          await operator.query("INSERT INTO stt_document_revisions(project_id,revision,document_id,expected_revision,actor_id,client_mutation_id," +
            "request_digest,content_digest,document_json) VALUES($1,$2,$3,$4,$5,$6,$7,$7,$8)",
          [projectId, revision, document.id, revision || null, person, mutation, digest, documentJson]);
          saved.push(documentJson);
          document = structuredClone(document);
          document.activeDraft.blocks[revision] = row(`Changed line ${revision}`);
        }
        texts.set(projectId, saved);
      }
      const rows = async () => await rowsOf(operator, OLD_ROWS);
      const old = await rows();
      await migrateShared(postgres, identity);
      expect(await rows()).toEqual(old);

      const shared = { VERA_STT_SHARED_DATABASE_URL: postgres.url("vera_authoring_runtime", NAME) };
      const report = async (env: Record<string, string>) => await command("npm", ["run", "--silent", "history:size"], env);
      const full = await report(shared);
      expect(full).toMatchObject({ code: 0, err: "" });

      // Turn the larger project's history into differences, as the next release will store it.
      const [base, ...later] = texts.get(large)!;
      await operator.query("ALTER TABLE stt_document_revisions DISABLE TRIGGER USER");
      for (const [index, text] of later.entries()) {
        const delta = packVersion(text, base!, sha256(text));
        expect(delta).toBeDefined();
        await operator.query("UPDATE stt_document_revisions SET document_json=NULL,document_delta=$3,base_revision=0 WHERE project_id=$1 AND revision=$2",
          [large, index + 1, delta]);
      }
      await operator.query("ALTER TABLE stt_document_revisions ENABLE TRIGGER USER");
      const everything = async () => await rowsOf(operator, "SELECT r::text FROM stt_document_revisions r ORDER BY project_id,revision");
      const packed = await everything();

      // The restricted login opens both forms.
      const runtime = new pg.Client({ connectionString: shared.VERA_STT_SHARED_DATABASE_URL });
      await runtime.connect();
      try {
        await runtime.query("SET search_path TO pg_catalog,stt_authoring,pg_temp");
        const db: SqlClient = { query: async <R>(sql: string, values?: readonly unknown[]) =>
          ({ rows: (await runtime.query(sql, values ? [...values] : undefined)).rows as R[] }) };
        for (const [projectId, saved] of texts) {
          const versions = await stored(db, projectId), open = new SavedVersions(db, projectId);
          expect(versions.filter(({ document_json }) => document_json === null)).toHaveLength(projectId === large ? 11 : 0);
          for (const version of versions) expect((await open.open(version)).document_json).toBe(saved[version.revision]);
        }
      } finally { await runtime.end(); }

      const mixed = await report(shared);
      expect(mixed).toMatchObject({ code: 0, err: "" });
      const order = (out: string) => [...out.matchAll(/ {2}(Harbor|Ferry) \((\d+) saved versions, /gu)].map(([, title, count]) => [title, Number(count)]);
      expect(order(full.out)).toEqual([["Harbor", 12], ["Ferry", 3]]);
      // One full copy and eleven small differences take less than three full copies.
      expect(order(mixed.out)).toEqual([["Ferry", 3], ["Harbor", 12]]);
      expect(mixed.out).toContain("Nothing was changed or deleted.");
      expect(await everything()).toEqual(packed);

      const refused = [{}, { ...shared, VERA_STT_QA_DATABASE_URL: postgres.url("version_owner", "vera_stt_qa_versions") },
        { VERA_STT_QA_DATABASE_URL: shared.VERA_STT_SHARED_DATABASE_URL },
        ...[postgres.url("operator", NAME), postgres.url("vera_authoring_runtime", "postgres"), postgres.url("vera_authoring_runtime", "vera_stt_qa_versions"),
          shared.VERA_STT_SHARED_DATABASE_URL.replace("127.0.0.1", "db.example.org"), shared.VERA_STT_SHARED_DATABASE_URL + "?options=-csearch_path%3Dpublic"]
          .map((url) => ({ VERA_STT_SHARED_DATABASE_URL: url }))];
      for (const answer of await Promise.all(refused.map(report))) {
        expect({ code: answer.code, out: answer.out }).toEqual({ code: 1, out: "" });
        expect(answer.err).toContain("Set only one of them");
        expect(answer.err).not.toContain("synthetic");
      }
    } finally { await maintenance.end(); await operator.end(); }
  });
});
