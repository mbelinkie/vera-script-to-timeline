import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { hasPostgres, postgresTools, startDisposablePostgres } from "../packages/project-service-host/test/disposable-postgres.ts";

test("QA restore ignores collation and rolls back a failed inventory before retry", { skip: !hasPostgres }, async () => {
  const postgres = await startDisposablePostgres();
  const scratch = mkdtempSync(join(tmpdir(), "vera-2190-"));
  const source = "vera_stt_qa_collation", target = "vera_stt_qa_restore_collation";
  const user = "qa_owner";
  const other = "vera_stt_qa_restore_retry";
  const psql = (db, sql, login = "operator") => execFileSync(join(postgresTools, "psql"),
    ["-X", "-qAt", "-v", "ON_ERROR_STOP=1", postgres.url(login, db), "-c", sql], { encoding: "utf8" }).trim();
  const archive = join(scratch, "archive");
  const run = (operation, destination = target) => spawnSync(process.execPath, ["scripts/stt-qa-ops.mjs", operation], {
    encoding: "utf8", timeout: 60_000,
    env: { ...process.env, PATH: postgresTools + ":" + process.env.PATH, VERA_STT_MODE: "development-qa",
      VERA_STT_SOURCE_SHA: execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim(),
      VERA_STT_QA_ARCHIVE_DIR: archive, VERA_STT_QA_DATABASE_URL: postgres.url(user, source),
      VERA_STT_QA_RESTORE_DATABASE_URL: postgres.url(user, destination) },
  });
  try {
    psql("postgres", "CREATE ROLE qa_owner LOGIN");
    psql("postgres", `CREATE DATABASE ${source} OWNER ${user} TEMPLATE template0 LOCALE 'C'`);
    psql("postgres", `CREATE DATABASE ${target} OWNER ${user} TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'en-US'`);
    assert.equal(psql(source, "SELECT string_agg(v, ',' ORDER BY v) FROM (VALUES ('Z'),('a')) t(v)"), "Z,a");
    assert.equal(psql(target, "SELECT string_agg(v, ',' ORDER BY v) FROM (VALUES ('Z'),('a')) t(v)"), "a,Z");
    // Apply the exact migration SQL and receipts the operator expects, on a real isolated server.
    psql(source, "CREATE TABLE vera_schema_migrations (migration_name text PRIMARY KEY, schema_version integer NOT NULL, checksum bytea NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())", user);
    const script = readFileSync("scripts/stt-qa-ops.mjs", "utf8");
    for (const [, name, version, file] of script.matchAll(/\["([a-z0-9_]+)", (\d+), "(packages\/[^"]+\.sql)"\]/gu)) {
      const sql = readFileSync(file, "utf8");
      psql(source, sql, user);
      psql(source, `INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES ('${name}',${version},decode('${createHash("sha256").update(sql).digest("hex")}','hex'))`, user);
    }
    psql(source, "INSERT INTO vera_identity_actors(id,issuer,subject) VALUES ('00000000-0000-0000-0000-000000000001','test','writer')", user);
    // U+2028 and U+2029 are ordinary text to PostgreSQL, but JavaScript counts them as line breaks.
    psql(source, "INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest) VALUES ('00000000-0000-0000-0000-000000000003','Synthetic \u2028 two \u2029 three','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000004','sha256:' || repeat('0',64))", user);
    // The dictionary's JSON sort key starts with the word, before the project ID.
    psql(source, "INSERT INTO stt_project_dictionary_words(project_id,word_key,word) VALUES ('00000000-0000-0000-0000-000000000003','z','Z'),('00000000-0000-0000-0000-000000000003','a','a')", user);
    psql("postgres", `CREATE DATABASE ${other} OWNER ${user} TEMPLATE template0 LOCALE_PROVIDER icu ICU_LOCALE 'en-US'`);
    const backup = run("backup");
    assert.equal(backup.status, 0, backup.stderr);
    const cross = run("restore", other);
    const manifestPath = join(archive, "manifest.json");
    const original = readFileSync(manifestPath, "utf8");
    const damaged = JSON.parse(original);
    damaged.inventory.tables.stt_project_dictionary_words.sha256 = "0".repeat(64);
    writeFileSync(manifestPath, JSON.stringify(damaged));
    assert.equal(run("restore").status, 1);
    assert.deepEqual({ crossCollationExit: cross.status, remainingTables: psql(target, "SELECT count(*) FROM pg_tables WHERE schemaname='public'") },
      { crossCollationExit: 0, remainingTables: "0" }, "cross-collation restore and rollback must both succeed");
    writeFileSync(manifestPath, original);
    const restore = run("restore");
    assert.equal(restore.status, 0, restore.stderr);
    assert.equal(psql(target, "SELECT string_agg(word, ',' ORDER BY word COLLATE \"C\") FROM stt_project_dictionary_words"), "Z,a");
    assert.equal(run("restore").status, 1, "populated target remains refused");
  } finally {
    postgres.stop();
    rmSync(scratch, { recursive: true, force: true });
  }
});
