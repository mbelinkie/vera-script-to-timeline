import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import pg from "pg";

import { ALLOWED_TABLES, EXPECTED_MIGRATIONS, SharedDatabaseRefusal } from "./migrate.js";

const run = promisify(execFile);
const NAME = /^[a-z][a-z0-9_]{0,62}$/u;

type Rows = { query<R extends pg.QueryResultRow>(sql: string, values?: unknown[]): Promise<{ rows: R[] }> };

/** Digest every stored row of every Authoring table, as text PostgreSQL itself prints. */
export async function digestAuthoringRecords(db: Rows, schema: "public" | "stt_authoring"): Promise<Record<string, string>> {
  await db.query("SET TIME ZONE 'UTC'");
  await db.query("SET DateStyle TO 'ISO, YMD'");
  const { rows: tables } = await db.query<{ name: string }>(
    "SELECT relname AS name FROM pg_class WHERE relnamespace=$1::regnamespace AND relkind IN ('r','p','v','m','f') ORDER BY 1", [schema]);
  if (tables.length !== ALLOWED_TABLES.size || tables.some(t => !ALLOWED_TABLES.has(t.name))) throw new SharedDatabaseRefusal();
  const digests: Record<string, string> = {};
  for (const { name } of tables) {
    const { rows } = await db.query<{ row: string }>(
      `SELECT t::text AS row FROM ${schema}.${name} t ORDER BY t::text COLLATE "C"`);
    digests[name] = createHash("sha256").update(JSON.stringify(rows.map(r => r.row))).digest("hex");
  }
  return digests;
}

/**
 * Copy an existing Authoring database, unchanged, into `stt_authoring` of the
 * shared catalog database. The old database is only read. Offline operator
 * step: the old writer must already be stopped and nothing else connected.
 * `applySharedAuthoringMigrations` afterwards seals these records as the archive.
 */
export async function relocateAuthoringArchive(input: {
  /** Operator URL of the old Authoring database. */
  readonly sourceUrl: string;
  /** Operator URL of the shared catalog database, same local cluster. */
  readonly targetUrl: string;
  /** Unused name for a temporary database that this call creates and drops. */
  readonly stagingDatabase: string;
  readonly pgBin?: string;
}): Promise<Record<string, string>> {
  const source = new URL(input.sourceUrl), target = new URL(input.targetUrl);
  if (source.hostname !== "127.0.0.1" || target.hostname !== "127.0.0.1" || source.port !== target.port ||
      source.pathname === target.pathname || !NAME.test(input.stagingDatabase) ||
      ["/" + input.stagingDatabase].some(name => name === source.pathname || name === target.pathname)) throw new SharedDatabaseRefusal();
  const staging = new URL(target);
  staging.pathname = "/" + input.stagingDatabase;
  const tool = async (name: "pg_dump" | "pg_restore", url: URL, args: string[]) => {
    await run(input.pgBin ? join(input.pgBin, name) : name, [...args, "--no-password"], { env: {
      PATH: process.env.PATH, PGHOST: url.hostname, PGPORT: url.port || "5432", PGDATABASE: url.pathname.slice(1),
      PGUSER: decodeURIComponent(url.username), PGPASSWORD: decodeURIComponent(url.password), PGCONNECT_TIMEOUT: "5",
    } });
  };
  const connected = async <T>(url: URL, work: (db: pg.Client) => Promise<T>): Promise<T> => {
    const db = new pg.Client({ connectionString: url.toString(), connectionTimeoutMillis: 5000 });
    await db.connect();
    try { return await work(db); } finally { await db.end(); }
  };
  const before = await connected(source, async (db) => {
    const { rows: sessions } = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND pid<>pg_backend_pid()");
    const { rows: receipts } = await db.query<{ name: string; version: number; checksum: string }>(
      "SELECT migration_name AS name,schema_version AS version,encode(checksum,'hex') AS checksum FROM public.vera_schema_migrations");
    const { rows: pending } = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM public.stt_live_heads WHERE materialization<>'current'");
    // An accepted live edit that is not yet a saved revision must be saved first.
    if (sessions[0]?.n !== 0 || pending[0]?.n !== 0 || receipts.length !== EXPECTED_MIGRATIONS.length ||
        EXPECTED_MIGRATIONS.some(e => !receipts.some(r => r.name === e.name && Number(r.version) === e.version &&
          r.checksum === e.checksum))) throw new SharedDatabaseRefusal();
    return await digestAuthoringRecords(db, "public");
  });
  await connected(target, async (db) => {
    const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM pg_namespace WHERE nspname='stt_authoring'");
    if (rows[0]?.n !== 0) throw new SharedDatabaseRefusal();
  });
  const directory = await mkdtemp(join(tmpdir(), "vera-archive-"));
  try {
    const original = join(directory, "original.dump"), moved = join(directory, "moved.dump");
    await tool("pg_dump", source, ["--format=custom", "--no-owner", "--no-privileges", "--schema=public", "--file", original]);
    await connected(target, async (db) => { await db.query(`CREATE DATABASE "${input.stagingDatabase}" TEMPLATE template0`); });
    try {
      await connected(staging, async (db) => { await db.query("DROP SCHEMA public"); });
      await tool("pg_restore", staging, ["--no-owner", "--no-privileges", "--single-transaction", "--exit-on-error",
        "--dbname", input.stagingDatabase, original]);
      await connected(staging, async (db) => { await db.query("ALTER SCHEMA public RENAME TO stt_authoring"); });
      await tool("pg_dump", staging, ["--format=custom", "--no-owner", "--no-privileges", "--schema=stt_authoring", "--file", moved]);
      await tool("pg_restore", target, ["--no-owner", "--no-privileges", "--single-transaction", "--exit-on-error",
        "--dbname", target.pathname.slice(1), moved]);
    } finally {
      await connected(target, async (db) => { await db.query(`DROP DATABASE "${input.stagingDatabase}"`); });
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
  const after = await connected(target, async (db) => await digestAuthoringRecords(db, "stt_authoring"));
  if (Object.keys(before).length !== Object.keys(after).length ||
      Object.entries(before).some(([table, digest]) => after[table] !== digest)) throw new SharedDatabaseRefusal();
  return after;
}
