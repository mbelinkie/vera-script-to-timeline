import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, mkdtempSync, mkdirSync, readFileSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ALLOWED_TABLES, EXPECTED_MIGRATIONS } from "../src/migrate.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasPostgres } from "./disposable-postgres.js";

// These are multi-process correctness checks, not latency assertions.
// Allow cold shared-runner I/O without changing any refusal expectations.
vi.setConfig({ testTimeout: 20_000 });

const root = resolve(import.meta.dirname, "../../..");
const testTimeout = 30_000;
const sha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim();
const emptySha = createHash("sha256").digest("hex");
// Derived from the service's own migration list so this test fails if the backup tool drifts.
const names = [...ALLOWED_TABLES].sort();
// Objects the migrations create, scanned from the same SQL files the service applies.
const migrationSql = [
  "project-authorization/migrations/001_identity_membership.sql",
  "project-authorization/migrations/002_researcher_role.sql",
  "project-authorization/migrations/005_script_lock.sql",
  "project-documents/migrations/001_stt_projects_documents.sql",
  "project-documents/migrations/002_stt_project_comments.sql",
  "project-documents/migrations/003_stt_project_history.sql",
  "project-documents/migrations/002_stt_ideas.sql",
  "project-documents/migrations/005_stt_subtitle_copies.sql",
  "project-documents/migrations/006_stt_contribution_review.sql",
  "project-documents/migrations/007_stt_presenter_recordings.sql",
  "project-documents/migrations/011_stt_prompter_exports.sql",
  "project-documents/migrations/012_stt_prompter_export_receipts.sql",
  "project-documents/migrations/008_stt_project_dictionary.sql",
  "project-builds/migrations/001_project_builds.sql",
  "project-builds/migrations/002_preflight_refusals.sql",
  "project-builds/migrations/003_latest_music_warnings.sql",
  "project-builds/migrations/004_build_bar_results.sql",
  "project-builds/migrations/008_resolve_inventory.sql",
  "project-builds/migrations/010_build_requests.sql",
  "project-collaboration/migrations/001_stt_live_collaboration.sql",
  "project-collaboration/migrations/002_document_basis.sql",
].map((file) => readFileSync(join(root, "packages", file), "utf8")).join("\n");
const migrated = (kind: string): string[] => [
  ...migrationSql.matchAll(new RegExp(`^\\s*CREATE (?:OR REPLACE )?${kind} (?:IF NOT EXISTS )?([a-z_][a-z0-9_]*)`, "gimu")),
].map((match) => match[1]!);
// Signatures as the migrations define them, e.g. "stt_revision_immutable()".
const functionSignatures = [...new Set(
  [...migrationSql.matchAll(/^\s*CREATE (?:OR REPLACE )?FUNCTION ([a-z_][a-z0-9_]*)\s*\(([^)]*)\)/gimu)]
    .map((match) => `${match[1]!}(${match[2]!.trim().replace(/\s+/gu, " ")})`),
)];
const indexNames = [...new Set(migrated("(?:UNIQUE )?INDEX"))];
const receipts = EXPECTED_MIGRATIONS
  .map((m) => `${m.name}|${m.version}|${m.checksum}`)
  .sort((a, b) => a.split("|")[0]!.localeCompare(b.split("|")[0]!));

interface Manifest {
  archiveSha256: string;
  inventory: {
    migrations: unknown[];
    tables: Record<string, { rows: number; sha256: string }>;
  };
}

const readManifest = (path: string): Manifest => JSON.parse(readFileSync(path, "utf8")) as Manifest;

describe("private development-QA backup/restore command guards", () => {
  let scratch: string;
  let archive: string;
  let environment: NodeJS.ProcessEnv;
  let fakeTools: string;

  function run(operation: "backup" | "restore", overrides: NodeJS.ProcessEnv = {}) {
    const result = spawnSync("bash", [join(root, "scripts", `stt-qa-${operation}.sh`)], {
      cwd: root, env: { ...environment, ...overrides }, encoding: "utf8", timeout: 20_000,
    });
    expect(result.error).toBeUndefined();
    return result;
  }

  // A dump built from the source database's actual table contents (optionally losing one table).
  function fakeDump(omit?: string): string {
    return `#!/usr/bin/env bash
set -euo pipefail
for arg in "$@"; do if [[ "$arg" == '--file=-' || "$arg" == '-f' ]]; then exit 8; fi; done
for f in '${join(scratch, "source-db")}'/*; do
  table="$(basename "$f")"
  ${omit ? `if [[ "$table" == '${omit}' ]]; then continue; fi` : ""}
  printf '@@TABLE %s\\n' "$table"
  cat "$f"
done
`;
  }

  beforeEach(() => {
    scratch = mkdtempSync(join(realpathSync(tmpdir()), "vera-159-backup-test-"));
    fakeTools = join(scratch, "bin");
    archive = join(scratch, "private-backup");
    mkdirSync(fakeTools);
    // The fake psql responds to bounded, read-only preflight queries. It never connects.
    const fakePsql = `#!/usr/bin/env bash
set -euo pipefail
db='' user='' sql='' interactive=false
while (( $# )); do
  case "$1" in
    --dbname) db="$2"; shift 2;;
    --username) user="$2"; shift 2;;
    -c) sql="$2"; shift 2;;
    -f) interactive=true; shift 2;;
    *) shift;;
  esac
done
respond() {
case "$sql" in
  *'SELECT current_database()'*)
    if [[ "$db" == *privileged* ]]; then echo "$db|$user|$user|t|f|f|f|f";
    else echo "$db|$user|$user|f|f|f|f|f"; fi;;
  *'FROM pg_class c'*)
    if [[ "$db" != *restore* || "$db" == *existing* || -e '${join(scratch, "restored")}' || ( "$interactive" == true && -d '${join(scratch, "restore-stage")}' ) ]]; then
      ${names.map((n) => `echo 'public.${n}|r'`).join("\n      ")}
      echo 'public.stt_build_events_id_seq|S'
      ${indexNames.map((n) => `echo 'public.${n}|i'`).join("\n      ")}
    fi;;
  *'FROM public.vera_schema_migrations'*)
    printf '%s\\n' ${receipts.map((r) => `'${r}'`).join(" ")};;
  *'COPY (SELECT row_to_json'*)
    if [[ "$db" == *restore* ]]; then
      if [[ -d '${join(scratch, "restore-stage")}' ]]; then data='${join(scratch, "restore-stage")}'; else data='${join(scratch, "restore-db")}'; fi
    else data='${join(scratch, "source-db")}'; fi
    if [[ "$sql" =~ public\\.([a-z_0-9]+)\\ t ]] && [[ -f "$data/\${BASH_REMATCH[1]}" ]]; then cat "$data/\${BASH_REMATCH[1]}"; fi;;
  *'SELECT pg_stat_clear_snapshot()'*) ;;
  *'SELECT count(*)'*)
    if [[ "$sql" == *'pg_get_function_identity_arguments'* ]]; then
      # Evaluate the tool's function filter against the functions the migrations create.
      unlisted=0
      installed=(${functionSignatures.map((f) => `'${f}'`).join(" ")})
      if [[ "$db" == *overload* ]]; then installed+=('stt_subtitle_copy_head_guard(text)'); fi
      for fn in "\${installed[@]}"; do
        if [[ "$sql" != *"'$fn'"* ]]; then unlisted=$((unlisted + 1)); fi
      done
      if [[ "$db" == *rogue* ]]; then unlisted=$((unlisted + 1)); fi
      echo "$unlisted"
    else echo 0; fi;;
  *'pg_database_size'*) echo 1500000000;;
  *'pg_total_relation_size'*)
    if [[ "$db" == *unsized* ]]; then exit 1; elif [[ "$db" == *large* ]]; then echo 50000000000; else echo 1200000000; fi;;
  *) exit 9;;
esac
}
if ! $interactive; then respond; exit; fi
stage='${join(scratch, "restore-stage")}'
table=''
while IFS= read -r line; do
  case "$line" in
    'BEGIN;') rm -rf "$stage";;
    '@@TABLE '*)
      table="\${line#@@TABLE }"
      mkdir -p "$stage"; : > "$stage/$table";;
    '@@END') table='';;
    'ROLLBACK;') rm -rf "$stage";;
    'COMMIT;')
      mv "$stage" '${join(scratch, "restore-db")}'
      touch '${join(scratch, "restored")}';;
    'SET search_path = pg_catalog, public;') ;;
    '\\echo '*) printf '%s\n' "\${line#* }";;
    *)
      if [[ -n "$table" ]]; then printf '%s\n' "$line" >> "$stage/$table"
      else sql="\${line%;}"; respond; fi;;
  esac
done
# EOF without COMMIT discards staged changes.
rm -rf "$stage"
`;
    const fakeRestore = `#!/usr/bin/env bash
set -euo pipefail
if [[ "$1" == '--list' ]]; then echo 'mock archive list'; exit 0; fi
dump="\${@: -1}"
cat "$dump"
printf '@@END\n'`;
    for (const [name, script] of [["psql", fakePsql], ["pg_dump", fakeDump()], ["pg_restore", fakeRestore]]) {
      writeFileSync(join(fakeTools, name!), script!, { mode: 0o700 });
    }
    // Populate every table of the source database with one row, so rows can be lost.
    mkdirSync(join(scratch, "source-db"));
    for (const table of names) {
      writeFileSync(join(scratch, "source-db", table), `{"id":"row-in-${table}"}\n`);
    }
    environment = {
      ...process.env, PATH: `${fakeTools}:${process.env.PATH}`,
      VERA_STT_MODE: "development-qa", VERA_STT_SOURCE_SHA: sha,
      VERA_STT_QA_ARCHIVE_DIR: archive,
      VERA_STT_QA_DATABASE_URL: "postgres://qaowner:synthetic-only@127.0.0.1:5432/vera_stt_qa_synthetica",
      VERA_STT_QA_RESTORE_DATABASE_URL:
        "postgres://qaowner:synthetic-only@127.0.0.1:5432/vera_stt_qa_restore_synthetica",
    };
  });

  afterEach(() => { rmSync(scratch, { recursive: true, force: true }); });

  it("creates private fresh archive with SHA-256 and all migration/table inventories; verifies restore", () => {
    const backup = run("backup");
    expect(backup.status, backup.stderr).toBe(0);
    const manifest = readManifest(join(archive, "manifest.json"));
    const dump = readFileSync(join(archive, "qa.dump"));
    expect(manifest.archiveSha256).toBe(createHash("sha256").update(dump).digest("hex"));
    for (const table of names) expect(dump.toString("utf8")).toContain(`row-in-${table}`);
    expect(manifest.inventory.migrations).toHaveLength(receipts.length);
    expect(Object.keys(manifest.inventory.tables).sort()).toEqual(names);
    const seeded = createHash("sha256").update('{"id":"row-in-stt_live_updates"}\n').digest("hex");
    expect(manifest.inventory.tables.stt_live_updates).toEqual({ rows: 1, sha256: seeded });
    expect(manifest.inventory.tables.stt_live_updates!.sha256).not.toBe(emptySha);
    expect(run("restore").status).toBe(0);
    // Restored database content must equal what was archived, table by table.
    for (const table of names) {
      expect(readFileSync(join(scratch, "restore-db", table), "utf8")).toBe(`{"id":"row-in-${table}"}\n`);
    }
  }, testTimeout);

  it("ends a finished backup with the size of saved history, and never fails because of it", () => {
    const size = (name: string) => {
      const result = run("backup", { VERA_STT_QA_ARCHIVE_DIR: join(scratch, name),
        VERA_STT_QA_DATABASE_URL: `postgres://qaowner:synthetic-only@127.0.0.1:5432/vera_stt_qa_${name}` });
      expect(result.status, result.stderr).toBe(0);
      return result.stdout.split("\n").slice(1, -1);
    };
    expect(size("ordinary")).toEqual(["Saved history: 1.2 GB"]);
    expect(size("large")).toEqual(["Saved history: 50 GB",
      "WARNING: Saved history has grown large: 50 GB. For the details, run: npm run history:size"]);
    expect(size("unsized")).toEqual(["The size of saved history could not be checked"]);
  }, testTimeout);

  it.each(["stt_live_updates", "stt_project_dictionary_words"])("fails restore verification when archive omits rows from %s", (table) => {
    writeFileSync(join(fakeTools, "pg_dump"), fakeDump(table), { mode: 0o700 });
    expect(run("backup").status).toBe(0);
    expect(run("restore").status).not.toBe(0);
    expect(() => readFileSync(join(scratch, "restored"))).toThrow();
  }, testTimeout);

  it("refuses a database with an extra overload of an allowed function name", () => {
    const url = "postgres://qaowner:[REDACTED]@127.0.0.1/vera_stt_qa_overload";
    expect(run("backup", { VERA_STT_QA_DATABASE_URL: url }).status).not.toBe(0);
  }, testTimeout);

  it("resolves symlinks in the archive parent before normalizing '..'", () => {
    const real = join(scratch, "real-parent");
    mkdirSync(join(real, "sub"), { recursive: true });
    symlinkSync(join(real, "sub"), join(scratch, "linked-sub"));
    // Kernel semantics: linked-sub/.. is real-parent, not scratch.
    const viaDotDot = `${join(scratch, "linked-sub")}/../private-dotdot`;
    expect(run("backup", { VERA_STT_QA_ARCHIVE_DIR: viaDotDot }).status).toBe(0);
    expect(readManifest(join(real, "private-dotdot", "manifest.json")).archiveSha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(() => readFileSync(join(scratch, "private-dotdot", "manifest.json"))).toThrow();
    expect(run("restore", { VERA_STT_QA_ARCHIVE_DIR: viaDotDot }).status).toBe(0);
  }, testTimeout);

  it("accepts an archive path whose parent is reached through a symlink (macOS /var -> /private/var)", () => {
    const real = join(scratch, "real-parent");
    mkdirSync(real);
    symlinkSync(real, join(scratch, "linked-parent"));
    const viaLink = join(scratch, "linked-parent", "private-backup");
    expect(run("backup", { VERA_STT_QA_ARCHIVE_DIR: viaLink }).status).toBe(0);
    expect(readManifest(join(real, "private-backup", "manifest.json")).archiveSha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(run("restore", { VERA_STT_QA_ARCHIVE_DIR: viaLink }).status).toBe(0);
  }, testTimeout);

  it("uses the canonical archive path for all I/O after validating a symlinked parent", () => {
    const real = join(scratch, "real-parent");
    const evil = join(scratch, "evil-parent");
    mkdirSync(real);
    mkdirSync(join(evil, "private-backup"), { recursive: true, mode: 0o700 });
    symlinkSync(real, join(scratch, "linked-parent"));
    // Once validated, redirect the alias while pg_dump runs; later I/O must not follow it.
    writeFileSync(join(fakeTools, "pg_dump"), `#!/usr/bin/env bash
set -euo pipefail
ln -sfn '${evil}' '${join(scratch, "linked-parent")}'
printf 'PRIVATE_FAKE_DUMP_159'
`, { mode: 0o700 });
    const viaLink = join(scratch, "linked-parent", "private-backup");
    expect(run("backup", { VERA_STT_QA_ARCHIVE_DIR: viaLink }).status).toBe(0);
    expect(readManifest(join(real, "private-backup", "manifest.json")).archiveSha256).toMatch(/^[0-9a-f]{64}$/u);
    expect(() => readFileSync(join(evil, "private-backup", "manifest.json"))).toThrow();
    // The alias really was retargeted while the dump ran, so the assertions above are meaningful.
    expect(readlinkSync(join(scratch, "linked-parent"))).toBe(evil);
  }, testTimeout);

  it("refuses wrong DB names, loopback bypass, elevated role, source-as-destination and existing backups", () => {
    for (const url of [
      "postgres://qaowner:secret@localhost/vera_stt_qa_synthetica",
      "postgres://qaowner:secret@127.0.0.1/vera_production",
      "postgres://qaowner:secret@127.0.0.1/vera_stt_qa_restore_existing?options=-cfoo",
    ]) {
      expect(run("backup", { VERA_STT_QA_DATABASE_URL: url }).status).not.toBe(0);
    }
    expect(run("backup", { VERA_STT_QA_DATABASE_URL:
      "postgres://qaowner:secret@127.0.0.1/vera_stt_qa_privileged" }).status).not.toBe(0);
    expect(run("backup", { VERA_STT_QA_DATABASE_URL:
      "postgres://qaowner:secret@127.0.0.1/vera_stt_qa_rogue" }).status).not.toBe(0);
    expect(run("backup").status).toBe(0);
    expect(run("backup").status).not.toBe(0);
    expect(run("restore", { VERA_STT_QA_RESTORE_DATABASE_URL: environment.VERA_STT_QA_DATABASE_URL }).status).not.toBe(0);
    expect(run("restore", { VERA_STT_QA_RESTORE_DATABASE_URL:
      "postgres://qaowner:secret@127.0.0.1/vera_stt_qa_restore_existing" }).status).not.toBe(0);
    expect(run("restore", { VERA_STT_QA_RESTORE_DATABASE_URL:
      "postgres://qaowner:secret@127.0.0.2/vera_stt_qa_restore_synthetica" }).status).not.toBe(0);
    expect(run("restore", { VERA_STT_QA_ARCHIVE_DIR: join(root, "private-qa-dump") }).status).not.toBe(0);
  }, testTimeout);

  it("refuses checksum/manifest tampering, soft permissions, symlink archives and source mismatch", () => {
    expect(run("backup").status).toBe(0);
    expect(run("restore", { VERA_STT_SOURCE_SHA: "a".repeat(40) }).status).not.toBe(0);
    chmodSync(join(archive, "manifest.json"), 0o644);
    expect(run("restore").status).not.toBe(0);
    chmodSync(join(archive, "manifest.json"), 0o600);
    const original = readFileSync(join(archive, "qa.dump"));
    const tampered = Buffer.from(original);
    tampered[0] = tampered[0]! ^ 1; // Same byte count: only SHA-256 can detect this.
    writeFileSync(join(archive, "qa.dump"), tampered);
    expect(run("restore").status).not.toBe(0);
    writeFileSync(join(archive, "qa.dump"), original);
    const manifest = readManifest(join(archive, "manifest.json"));
    const validChecksum = (manifest.inventory.migrations[0] as { checksum: string }).checksum;
    (manifest.inventory.migrations[0] as { checksum: string }).checksum = "b".repeat(64);
    writeFileSync(join(archive, "manifest.json"), JSON.stringify(manifest));
    expect(run("restore").status).not.toBe(0);
    // Restore a valid manifest so only the symlink guard can refuse the linked archive.
    (manifest.inventory.migrations[0] as { checksum: string }).checksum = validChecksum;
    writeFileSync(join(archive, "manifest.json"), JSON.stringify(manifest), { mode: 0o600 });
    expect(run("restore").status).toBe(0);
    rmSync(join(scratch, "restored")); // Make the fake restore target fresh again.
    rmSync(join(scratch, "restore-db"), { recursive: true, force: true });
    const link = join(scratch, "linked-archive");
    symlinkSync(archive, link);
    expect(run("restore", { VERA_STT_QA_ARCHIVE_DIR: link }).status).not.toBe(0);
  }, testTimeout);

  it("fails closed when dump, list, or restore tool exits unsuccessfully", () => {
    writeFileSync(join(fakeTools, "pg_dump"), "#!/usr/bin/env bash\nexit 3\n", { mode: 0o700 });
    const refusedDump = run("backup");
    expect(refusedDump.status).not.toBe(0);
    expect(refusedDump.stderr).toBe("STT development-QA backup/restore refused\n");
    archive = join(scratch, "backup2");
    environment.VERA_STT_QA_ARCHIVE_DIR = archive;
    writeFileSync(join(fakeTools, "pg_dump"), "#!/usr/bin/env bash\nprintf 'PRIVATE_FAKE_DUMP_159'\n", { mode: 0o700 });
    expect(run("backup").status).toBe(0);
    writeFileSync(join(fakeTools, "pg_restore"), "#!/usr/bin/env bash\nexit 6\n", { mode: 0o700 });
    const refusedRestore = run("restore");
    expect(refusedRestore.status).not.toBe(0);
    expect(refusedRestore.stderr).toBe("STT development-QA backup/restore refused\n");
  }, testTimeout);
});

describe("real PostgreSQL QA restore", () => {
  it.skipIf(!hasPostgres)("verifies differing collations and permits a retry after inventory refusal", () => {
    const result = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "scripts/stt-qa-restore-regression.test.mjs"], {
      cwd: root, encoding: "utf8", timeout: 120_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status, result.stdout + result.stderr).toBe(0);
    expect(result.stdout).toContain("pass 1");
  }, 125_000);
});
