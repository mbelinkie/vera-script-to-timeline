#!/usr/bin/env node
// Local synthetic development-QA operator tool. Not a production backup service.
import { Buffer } from "node:buffer";
import { spawn, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { pipeline } from "node:stream/promises";
import { clearTimeout, setTimeout } from "node:timers";
import {
  closeSync, constants, createReadStream, fstatSync, lstatSync,
  mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, URL } from "node:url";

import { HISTORY_TABLES, historyWarnings, plainSize } from "../packages/project-service-host/src/history-size-limits.ts";

const root = fileURLToPath(new URL("../", import.meta.url));
const commonGit = spawnSync("git", ["rev-parse", "--git-common-dir"], {
  cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
});
const mainRepository = commonGit.status === 0
  ? dirname(realpathSync(resolve(root, commonGit.stdout.trim())))
  : root;
const FAIL = new Error("refused");
const hex64 = /^[0-9a-f]{64}$/u;
const dbName = /^vera_stt_qa_[a-z0-9][a-z0-9_]{2,50}$/u;
const restoreName = /^vera_stt_qa_restore_[a-z0-9][a-z0-9_]{2,40}$/u;
const userName = /^[a-z_][a-z0-9_]{0,62}$/u;
// Applied by packages/project-service-host/src/migrate.ts, in this order. Tables and functions
// are derived from the SQL itself so the backup inventory cannot drift from the migrations;
// backup-guards.test.ts compares this list with the service's EXPECTED_MIGRATIONS.
const migrationFiles = [
  ["vera_project_identity_membership_001", 1, "packages/project-authorization/migrations/001_identity_membership.sql"],
  ["vera_project_identity_membership_002", 2, "packages/project-authorization/migrations/002_researcher_role.sql"],
  ["vera_script_lock_005", 5, "packages/project-authorization/migrations/005_script_lock.sql"],
  ["stt_project_documents_001", 1, "packages/project-documents/migrations/001_stt_projects_documents.sql"],
  ["stt_version_storage_009", 9, "packages/project-documents/migrations/009_stt_version_storage.sql"],
  ["stt_project_comments_002", 2, "packages/project-documents/migrations/002_stt_project_comments.sql"],
  ["stt_comment_deletion_010", 10, "packages/project-documents/migrations/010_stt_comment_deletion.sql"],
  ["stt_stash_word_placements_011", 11, "packages/project-documents/migrations/011_stt_stash_word_placements.sql"],
  ["stt_project_history_003", 3, "packages/project-documents/migrations/003_stt_project_history.sql"],
  ["stt_project_ideas_004", 4, "packages/project-documents/migrations/002_stt_ideas.sql"],
  ["stt_subtitle_copies_005", 5, "packages/project-documents/migrations/005_stt_subtitle_copies.sql"],
  ["stt_contribution_review_006", 6, "packages/project-documents/migrations/006_stt_contribution_review.sql"],
  ["stt_presenter_recordings_007", 7, "packages/project-documents/migrations/007_stt_presenter_recordings.sql"],
  ["stt_prompter_exports_011", 11, "packages/project-documents/migrations/011_stt_prompter_exports.sql"],
  ["stt_prompter_export_receipts_012", 12, "packages/project-documents/migrations/012_stt_prompter_export_receipts.sql"],
  ["stt_project_dictionary_008", 8, "packages/project-documents/migrations/008_stt_project_dictionary.sql"],
  ["stt_project_builds_001", 1, "packages/project-builds/migrations/001_project_builds.sql"],
  ["stt_project_builds_002_preflight_refusals", 1, "packages/project-builds/migrations/002_preflight_refusals.sql"],
  ["stt_project_builds_003_latest_music_warnings", 1, "packages/project-builds/migrations/003_latest_music_warnings.sql"],
  ["stt_project_builds_004_build_bar_results", 1, "packages/project-builds/migrations/004_build_bar_results.sql"],
  ["stt_project_builds_005_catalog_credential_stamps", 1, "packages/project-builds/migrations/005_catalog_credential_stamps.sql"],
  ["stt_project_builds_006_frozen_build_source", 1, "packages/project-builds/migrations/006_frozen_build_source.sql"],
  ["stt_project_builds_007_submitter_access", 1, "packages/project-builds/migrations/007_submitter_access.sql"],
  ["stt_project_builds_008_resolve_inventory", 1, "packages/project-builds/migrations/008_resolve_inventory.sql"],
  ["stt_project_builds_009_production_notes", 1, "packages/project-builds/migrations/009_production_notes.sql"],
  ["stt_project_builds_010_build_requests", 1, "packages/project-builds/migrations/010_build_requests.sql"],
  ["stt_project_builds_011_build_request_email", 1, "packages/project-builds/migrations/011_build_request_email.sql"],
  ["stt_project_builds_012_update_plans", 1, "packages/project-builds/migrations/012_update_plans.sql"],
  ["stt_project_builds_013_update_apply", 1, "packages/project-builds/migrations/013_update_apply.sql"],
  ["stt_project_builds_014_partial_project_name", 1, "packages/project-builds/migrations/014_partial_project_name.sql"],
  ["stt_project_collaboration_001", 1, "packages/project-collaboration/migrations/001_stt_live_collaboration.sql"],
  ["stt_project_collaboration_002", 1, "packages/project-collaboration/migrations/002_document_basis.sql"],
].map(([name, version, file]) => ({ name, version, sql: readFileSync(join(root, file)) }));
const sqlNames = (kind) => migrationFiles.flatMap(({ sql }) =>
  [...sql.toString("utf8").matchAll(new RegExp(`^\\s*CREATE (?:OR REPLACE )?${kind} (?:IF NOT EXISTS )?([a-z_][a-z0-9_]*)`, "gimu"))]
    .map((match) => match[1]));
const tableNames = ["vera_schema_migrations", ...sqlNames("TABLE")];
// Allowed functions are matched by full signature (name plus argument list), so an extra
// overload of an allowed name is refused. Migration-defined signatures are written as e.g. "name()".
const functionSignatures = [...new Set(migrationFiles.flatMap(({ sql }) =>
  [...sql.toString("utf8").matchAll(/^\s*CREATE (?:OR REPLACE )?FUNCTION ([a-z_][a-z0-9_]*)\s*\(([^)]*)\)/gimu)]
    .map((match) => `${match[1]}(${match[2].trim().replace(/\s+/gu, " ")})`)))];
// Indexes created by the migrations themselves (e.g. ux_stt_checkpoint_name); constraint-backed
// indexes are covered by the prefix rule in targetGuard.
const indexNames = new Set(sqlNames("(?:UNIQUE )?INDEX"));
const migrations = migrationFiles.map(({ name, version, sql }) => ({
  name, version, checksum: createHash("sha256").update(sql).digest("hex"),
})).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

function refuse(condition) { if (condition) throw FAIL; }

function checkoutPin(env) {
  refuse(env.VERA_STT_MODE !== "development-qa" || !/^[0-9a-f]{40}$/u.test(env.VERA_STT_SOURCE_SHA ?? ""));
  const result = spawnSync("git", ["rev-parse", "HEAD"], {
    cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"],
  });
  refuse(result.status !== 0 || result.stdout.trim() !== env.VERA_STT_SOURCE_SHA);
  return result.stdout.trim();
}

function parseDb(value, restore) {
  refuse(!value || value.length > 4096);
  let url;
  try { url = new URL(value); } catch { throw FAIL; }
  refuse(!["postgres:", "postgresql:"].includes(url.protocol) || url.hostname !== "127.0.0.1" ||
    url.search !== "" || url.hash !== "" || !/^\/[a-z0-9_]+$/u.test(url.pathname) ||
    !dbName.test(url.pathname.slice(1)) || !userName.test(url.username) ||
    ["root", "postgres"].includes(url.username) || !url.password ||
    (restore ? !restoreName.test(url.pathname.slice(1)) : restoreName.test(url.pathname.slice(1))) ||
    (url.port !== "" && (!/^\d+$/u.test(url.port) || Number(url.port) < 1 || Number(url.port) > 65535)));
  return {
    name: url.pathname.slice(1), user: url.username,
    port: url.port || "5432", password: decodeURIComponent(url.password),
  };
}

function privateDirectory(env, creating) {
  const path = env.VERA_STT_QA_ARCHIVE_DIR;
  refuse(!path || !isAbsolute(path) || path.includes("\0"));
  const leaf = basename(path);
  refuse(leaf === "" || leaf === "." || leaf === "..");
  // Resolve symlinks in the ORIGINAL parent first (kernel realpath semantics), then normalize:
  // lexically collapsing ".." before resolving would pick a different directory when an earlier
  // component is a symlink (e.g. /var/../x on macOS).
  const parent = realpathSync.native(dirname(path));
  // Canonical destination: all later I/O uses this path, never the possibly aliased original.
  const candidate = join(parent, leaf);
  for (const repository of [root, mainRepository]) {
    const rel = relative(realpathSync(repository), candidate);
    refuse(rel === "" || (!rel.startsWith("../") && rel !== ".." && !isAbsolute(rel)));
  }
  if (creating) {
    // mkdir without recursive is atomic: preexisting dir/file/symlink always fails.
    mkdirSync(candidate, { mode: 0o700 });
  }
  const st = lstatSync(candidate);
  refuse(!st.isDirectory() || st.isSymbolicLink() || st.uid !== process.getuid() || (st.mode & 0o777) !== 0o700);
  // Compare canonical forms: the parent is already resolved (macOS /var -> /private/var),
  // and the final component was lstat-checked above to not be a symlink.
  refuse(realpathSync.native(candidate) !== candidate);
  return candidate;
}

function privateFile(dir, file) {
  const path = join(dir, file);
  const st = lstatSync(path);
  refuse(!st.isFile() || st.isSymbolicLink() || st.nlink !== 1 ||
    st.uid !== process.getuid() || (st.mode & 0o777) !== 0o600);
  return path;
}

function pgEnv(db) {
  // A small allowlist prevents PGHOST/PGSERVICE/PGOPTIONS and shell overrides.
  return {
    PATH: process.env.PATH || "/usr/bin:/bin", PGPASSWORD: db.password,
    PGCONNECT_TIMEOUT: "5", PGSSLMODE: "disable", PGTZ: "UTC", PGCLIENTENCODING: "UTF8",
  };
}

function connectionArgs(db) {
  return ["--host", "127.0.0.1", "--port", db.port, "--username", db.user, "--dbname", db.name];
}

const TOOL_TIMEOUT_MS = 120_000;
/** Kept history only grows, so a dump or restore gets extra time for its size (at 2 MB a second, #540). */
const timeoutFor = (bytes) => TOOL_TIMEOUT_MS + Math.ceil(bytes / 2_000);

function run(tool, args, db, outputFd, timeout = TOOL_TIMEOUT_MS) {
  const result = spawnSync(tool, args, {
    env: pgEnv(db), encoding: outputFd === undefined ? "utf8" : undefined,
    stdio: ["ignore", outputFd ?? "pipe", "pipe"], maxBuffer: 16 * 1024 * 1024,
    timeout,
  });
  // Never echo child stderr: libpq may include host, usernames or SQL.
  refuse(result.status !== 0 || result.error);
  return result.stdout?.toString() ?? "";
}

function query(db, sql) {
  return run("psql", ["-X", "-w", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1",
    ...connectionArgs(db), "-c", sql], db).trim();
}

async function targetGuard(db, fresh, read = (sql) => query(db, sql)) {
  const row = (await read("SELECT current_database(),current_user,pg_get_userbyid(d.datdba)," +
    "r.rolsuper,r.rolcreatedb,r.rolcreaterole,r.rolreplication,r.rolbypassrls " +
    "FROM pg_database d JOIN pg_roles r ON r.rolname=current_user " +
    "WHERE d.datname=current_database()")).split("|");
  refuse(row.length !== 8 || row[0] !== db.name || row[1] !== db.user || row[2] !== db.user ||
    row.slice(3).some((v) => v !== "f"));
  const objects = await read("SELECT n.nspname||'.'||c.relname,c.relkind FROM pg_class c " +
    "JOIN pg_namespace n ON n.oid=c.relnamespace " +
    "WHERE n.nspname NOT IN ('pg_catalog','pg_toast','information_schema') " +
    "AND n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast_temp_%' " +
    "AND c.relkind IN ('r','p','v','m','f','S','i','I')");
  const entries = objects === "" ? [] : objects.split("\n");
  refuse(entries.some((entry) => {
    const [name, kind] = entry.split("|");
    if (!name?.startsWith("public.")) return true;
    if (fresh) return true;
    if (kind === "r") return !tableNames.includes(name.slice(7));
    // Identity sequences are owned by the append-only build event ID column.
    if (kind === "S") return name !== "public.stt_build_events_id_seq";
    return kind !== "i" || (!indexNames.has(name.slice(7)) &&
      !/^(stt_|vera_|ix_vera_)[a-z0-9_]+$/u.test(name.slice(7)));
  }));
  refuse(await read("SELECT count(*) FROM pg_namespace WHERE nspname NOT IN " +
    "('public','pg_catalog','pg_toast','information_schema') AND nspname NOT LIKE 'pg_temp_%' " +
    "AND nspname NOT LIKE 'pg_toast_temp_%'") !== "0");
  refuse(await read("SELECT count(*) FROM pg_extension WHERE extname <> 'plpgsql'") !== "0");
  if (fresh) {
    refuse(entries.length !== 0);
    refuse(await read("SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace " +
      "WHERE n.nspname='public'") !== "0");
  } else {
    refuse(tableNames.some((name) => !entries.includes(`public.${name}|r`)));
    refuse(await read("SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace " +
      "WHERE n.nspname='public' AND p.proname||'('||pg_get_function_identity_arguments(p.oid)||')' NOT IN " +
      `(${functionSignatures.map((signature) => `'${signature}'`).join(",")})`) !== "0");
  }
  // The operator must stop the HTTP host and all other clients first.
  // PostgreSQL caches the activity snapshot inside a transaction. Refresh it
  // so the final guard observes connections opened during the restore.
  await read("SELECT pg_stat_clear_snapshot()");
  refuse(await read("SELECT count(*) FROM pg_stat_activity WHERE datname=current_database() " +
    "AND pid<>pg_backend_pid()") !== "0");
}

async function migrationInventory(read) {
  const rows = await read("SELECT migration_name||'|'||schema_version||'|'||encode(checksum,'hex') " +
    "FROM public.vera_schema_migrations ORDER BY migration_name COLLATE \"C\"");
  const got = rows.split("\n").map((row) => {
    const [name, version, checksum] = row.split("|");
    return { name, version: Number(version), checksum };
  });
  refuse(JSON.stringify(got) !== JSON.stringify(migrations));
  return got;
}

function digestSql(table) {
  return `COPY (SELECT row_to_json(t)::text FROM public.${table} t ` +
    'ORDER BY to_jsonb(t)::text COLLATE "C", row_to_json(t)::text COLLATE "C") TO STDOUT';
}

async function tableDigest(db, table) {
  const child = spawn("psql", ["-X", "-w", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1",
    ...connectionArgs(db), "-c", digestSql(table)],
  { env: pgEnv(db), stdio: ["ignore", "pipe", "pipe"] });
  const hash = createHash("sha256");
  let rows = 0;
  child.stdout.on("data", (chunk) => {
    hash.update(chunk);
    for (const byte of chunk) if (byte === 10) rows += 1;
  });
  // Swallow tool errors rather than relaying SQL or credentials.
  child.stderr.resume();
  const status = await new Promise((done, reject) => {
    child.once("error", reject); child.once("close", done);
  }).catch(() => { throw FAIL; });
  refuse(status !== 0);
  return { rows, sha256: hash.digest("hex") };
}

async function inventory(db, session) {
  const read = session ? session.query : (sql) => query(db, sql);
  await targetGuard(db, false, read);
  const receipts = await migrationInventory(read);
  const tables = {};
  for (const name of tableNames) tables[name] = session
    ? await session.digest(name) : await tableDigest(db, name);
  await targetGuard(db, false, read);
  return { migrations: receipts, tables };
}

async function fileDigest(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

function checkManifest(manifest) {
  refuse(manifest?.version !== 1 || !dbName.test(manifest.sourceDatabase ?? "") ||
    restoreName.test(manifest.sourceDatabase) || !/^[0-9a-f]{40}$/u.test(manifest.sourceSha ?? "") ||
    !hex64.test(manifest.archiveSha256 ?? "") || !Number.isSafeInteger(manifest.archiveBytes) ||
    manifest.archiveBytes < 1 ||
    JSON.stringify(manifest.inventory?.migrations) !== JSON.stringify(migrations) ||
    Object.keys(manifest.inventory?.tables ?? {}).sort().join("|") !== tableNames.slice().sort().join("|"));
  for (const table of tableNames) {
    const value = manifest.inventory.tables[table];
    refuse(!Number.isSafeInteger(value?.rows) || value.rows < 0 || !hex64.test(value.sha256));
  }
}

/** The backup itself is already done; a failed size check must not make it look refused. */
function reportHistorySize(db) {
  try {
    const historyBytes = Number(query(db, `SELECT sum(pg_total_relation_size('public.'||name)) FROM ` +
      `unnest(ARRAY[${HISTORY_TABLES.map((name) => `'${name}'`).join(",")}]) AS name`));
    refuse(!Number.isSafeInteger(historyBytes) || historyBytes <= 0);
    process.stdout.write(`Saved history: ${plainSize(historyBytes)}\n`);
    for (const warning of historyWarnings({ historyBytes })) {
      process.stdout.write(`WARNING: ${warning} For the details, run: npm run history:size\n`);
    }
  } catch { process.stdout.write("The size of saved history could not be checked\n"); }
}

async function backup(env) {
  const sourceSha = checkoutPin(env);
  const db = parseDb(env.VERA_STT_QA_DATABASE_URL, false);
  // All non-archive checks before creating a private directory.
  const before = await inventory(db);
  const databaseBytes = Number(query(db, "SELECT pg_database_size(current_database())"));
  refuse(!Number.isSafeInteger(databaseBytes));
  const dir = privateDirectory(env, true);
  const file = join(dir, "qa.dump");
  const fd = openSync(file, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW, 0o600);
  try {
    refuse((fstatSync(fd).mode & 0o777) !== 0o600);
    // Omitting --file sends bytes to our already-open exclusive 0600 fd.
    // --file=- means a *literal file named -* to pg_dump; never use it.
    run("pg_dump", [...connectionArgs(db), "--format=custom", "--no-owner", "--no-acl"], db, fd, timeoutFor(databaseBytes));
  } finally { closeSync(fd); }
  refuse(statSync(file).size === 0);
  run("pg_restore", ["--list", file], db);
  const after = await inventory(db);
  refuse(JSON.stringify(before) !== JSON.stringify(after));
  const manifest = {
    version: 1, mode: "development-qa", sourceDatabase: db.name, sourceSha,
    archiveBytes: statSync(file).size, archiveSha256: await fileDigest(file),
    inventory: after,
  };
  checkManifest(manifest);
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n", { flag: "wx", mode: 0o600 });
  process.stdout.write("STT development-QA private backup complete\n");
  reportHistorySize(db);
}

// psql's output, one row at a time, as the bytes tableDigest hashes. Not readline: it also
// splits at U+2028 and U+2029, which a saved script may hold inside one row.
async function* outputRows(stream) {
  let parts = [];
  for await (const chunk of stream) {
    let start = 0;
    for (let end = chunk.indexOf(10); end !== -1; end = chunk.indexOf(10, start)) {
      yield Buffer.concat([...parts, chunk.subarray(start, end)]);
      parts = [];
      start = end + 1;
    }
    parts.push(chunk.subarray(start));
  }
}

// Stage the restore inside a transaction on the existing restricted target. A
// separate staging database would require CREATEDB (expressly forbidden by
// targetGuard). psql reads the archive SQL and the verification queries on
// one connection; only a fully verified inventory is allowed to commit.
async function restoreVerified(db, file, manifest) {
  const child = spawn("psql", ["-X", "-w", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1",
    ...connectionArgs(db), "-f", "-"], { env: pgEnv(db), stdio: ["pipe", "pipe", "pipe"] });
  const closed = new Promise((done) => {
    child.once("error", () => done(null));
    child.once("close", done);
  });
  child.stderr.resume();
  // EPIPE is reported by the write callback, or by the missing response marker.
  child.stdin.on("error", () => {});
  const rows = outputRows(child.stdout);
  const execute = async (sql, onRow = () => {}) => {
    const marker = "qa_verify_" + randomUUID(), end = Buffer.from(marker);
    await new Promise((done, reject) => child.stdin.write(sql + ";\n\\echo " + marker + "\n",
      (error) => error ? reject(error) : done()));
    while (true) {
      const row = await rows.next();
      refuse(row.done);
      if (row.value.equals(end)) return;
      onRow(row.value);
    }
  };
  const session = {
    query: async (sql) => {
      const result = [];
      await execute(sql, (row) => result.push(row.toString("utf8")));
      return result.join("\n").trim();
    },
    digest: async (table) => {
      const hash = createHash("sha256");
      let count = 0;
      await execute(digestSql(table), (row) => { hash.update(row).update("\n"); count += 1; });
      return { rows: count, sha256: hash.digest("hex") };
    },
  };
  let dump, dumped;
  const timeout = setTimeout(() => { dump?.kill(); child.kill(); }, timeoutFor(manifest.archiveBytes));
  try {
    await execute("BEGIN");
    // Repeat the fresh guard on the actual transaction connection.
    await targetGuard(db, true, session.query);
    dump = spawn("pg_restore", ["--exit-on-error", "--no-owner", "--no-acl", "--file=-", file],
      { env: pgEnv(db), stdio: ["ignore", "pipe", "pipe"] });
    dumped = new Promise((done) => {
      dump.once("error", () => done(null));
      dump.once("close", done);
    });
    dump.stderr.resume();
    await pipeline(dump.stdout, child.stdin, { end: false });
    refuse(await dumped !== 0);
    // pg_restore's SQL sets search_path to empty; all verification relations are
    // explicitly qualified. Drain any archive command output before querying.
    await execute("SET search_path = pg_catalog, public");
    try {
      const actual = await inventory(db, session);
      refuse(JSON.stringify(actual) !== JSON.stringify(manifest.inventory));
    } catch {
      // The SQL stream has completed, so this is a valid statement boundary.
      // Wait for rollback before reporting an inventory refusal.
      await execute("ROLLBACK");
      throw FAIL;
    }
    await execute("COMMIT");
    child.stdin.end();
    // Read to the end: an unread pipe would keep the process from closing.
    refuse(!(await rows.next()).done || await closed !== 0);
  } finally {
    clearTimeout(timeout);
    dump?.kill();
    // On any error, EOF/connection loss aborts the uncommitted transaction.
    child.stdin.destroy();
    child.stdout.destroy();
    child.kill();
    await closed;
    if (dumped) await dumped;
  }
}

async function restore(env) {
  const sourceSha = checkoutPin(env);
  const db = parseDb(env.VERA_STT_QA_RESTORE_DATABASE_URL, true);
  const dir = privateDirectory(env, false);
  const file = privateFile(dir, "qa.dump");
  const manifestPath = privateFile(dir, "manifest.json");
  let manifest;
  try { manifest = JSON.parse(readFileSync(manifestPath, "utf8")); } catch { throw FAIL; }
  checkManifest(manifest);
  refuse(manifest.sourceSha !== sourceSha || manifest.sourceDatabase === db.name ||
    statSync(file).size !== manifest.archiveBytes ||
    await fileDigest(file) !== manifest.archiveSha256);
  run("pg_restore", ["--list", file], db);
  await targetGuard(db, true);
  await restoreVerified(db, file, manifest);
  process.stdout.write("STT development-QA fresh-database restore verified\n");
}

async function main() {
  refuse(process.argv.length !== 3 || !["backup", "restore"].includes(process.argv[2]));
  if (process.argv[2] === "backup") await backup(process.env);
  else await restore(process.env);
}

main().catch(() => {
  // No URLs, tool output, archive contents, user payloads or credentials in logs.
  process.stderr.write("STT development-QA backup/restore refused\n");
  process.exitCode = 1;
});
