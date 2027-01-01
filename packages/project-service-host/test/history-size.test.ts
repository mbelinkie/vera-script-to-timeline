import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";

import { PGlite } from "@electric-sql/pglite";
import type { SqlClient, SqlPool } from "@vera/project-authorization";
import { beforeAll, describe, expect, it } from "vitest";

import { applyProjectAuthorizationMigration } from "@vera/project-authorization";
import { applyProjectBuildsMigration } from "@vera/project-builds";
import { applyProjectCollaborationMigration } from "@vera/project-collaboration";
import { applyProjectCommentsMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration,
  applyProjectIdeasMigration, applyProjectPresenterRecordingsMigration, applyProjectSubtitleCopiesMigration } from "@vera/project-documents";
import { daysUntilFull, HISTORY_TABLES, historyWarnings, LARGE_HISTORY_BYTES, LOW_DISK_BYTES, plainSize } from "../src/history-size-limits.js";
import { createHistorySizeWatch, databaseDisk, describeHistorySize, freeDiskBytes, readHistorySize, type HistorySize } from "../src/history-size.js";
import { ALLOWED_TABLES } from "../src/migrate.js";

const DAY = 86_400_000;
const digest = `sha256:${"a".repeat(64)}`;
const actor = randomUUID();
let db: PGlite;
const statements: string[] = [];
const pool: SqlPool = { connect: () => Promise.resolve({
  query: async <R>(sql: string, parameters?: readonly unknown[]) => {
    statements.push(sql);
    return { rows: (await db.query<R>(sql, parameters ? [...parameters] : [])).rows };
  },
} as SqlClient) };

/** `ages` is each saved version's age in days, oldest first; `letters` sizes the script. */
async function project(title: string, ages: number[], letters: number): Promise<string> {
  const id = randomUUID();
  await db.query("INSERT INTO stt_projects(id,title,created_by,client_create_request_id,create_request_digest,created_at)" +
    " VALUES($1,$2,$3,$4,$5,now()-make_interval(days=>$6::int))", [id, title, actor, randomUUID(), digest, ages[0]]);
  // Random hex barely compresses, so the stored size follows `letters`.
  await db.query("INSERT INTO stt_document_revisions(project_id,revision,document_id,actor_id,client_mutation_id," +
    "request_digest,content_digest,document_json,created_at) SELECT $1,n-1,$2,$3,gen_random_uuid(),$4,$4," +
    "(SELECT string_agg(md5(random()::text||n||i),'') FROM generate_series(1,$5::int/32) i), now()-make_interval(days=>age)" +
    " FROM unnest($6::int[]) WITH ORDINALITY AS a(age,n)", [id, randomUUID(), actor, digest, letters, ages]);
  return id;
}

beforeAll(async () => {
  db = new PGlite();
  for (const migrate of [applyProjectAuthorizationMigration, applyProjectDocumentsMigration, applyProjectCommentsMigration,
    applyProjectHistoryMigration, applyProjectIdeasMigration, applyProjectSubtitleCopiesMigration,
    applyProjectPresenterRecordingsMigration, applyProjectBuildsMigration, applyProjectCollaborationMigration]) await migrate(db);
  await db.query("INSERT INTO vera_identity_actors(id,issuer,subject) VALUES($1,'urn:test','writer')", [actor]);
  // 300 old versions then 100 recent ones, so both sides of the cutoff are sampled rather than read whole.
  await project("Harbor Lights", [...Array<number>(300).fill(30), ...Array<number>(100).fill(2)], 32_000);
  await project("Quiet one", Array<number>(100).fill(20), 32_000);
}, 60_000);

describe("reading the size of saved history", () => {
  it("adds up to the tables' real size and splits it by project and by week", async () => {
    const size = await readHistorySize(pool, tmpdir());
    const real = await db.query<{ bytes: string }>("SELECT sum(pg_total_relation_size(name::regclass))::text AS bytes" +
      " FROM unnest($1::text[]) AS name", [[...HISTORY_TABLES]]);
    expect(size.historyBytes).toBe(Number(real.rows[0]!.bytes));
    expect(size.databaseBytes).toBeGreaterThan(size.historyBytes);
    expect(size.freeBytes).toBeGreaterThan(0);
    const [harbor, quiet] = size.projects;
    expect(size.projects.map(({ title, savedVersions }) => [title, savedVersions])).toEqual([["Harbor Lights", 400], ["Quiet one", 100]]);
    expect(harbor!.bytes + quiet!.bytes).toBeCloseTo(size.historyBytes, -1);
    expect(harbor!.bytes / quiet!.bytes).toBeCloseTo(4, 0);
    expect(harbor!.recentBytes / harbor!.bytes).toBeCloseTo(0.25, 1);
    expect(quiet!.recentBytes).toBe(0);
    expect(size.growth).toEqual({ bytes: harbor!.recentBytes, ms: 7 * DAY });
  });

  it("holds itself to a read-only transaction and never leaves one open", async () => {
    statements.length = 0;
    await readHistorySize(pool, tmpdir());
    expect(statements[0]).toBe("BEGIN READ ONLY");
    expect(statements.at(-1)).toBe("ROLLBACK");
    expect(statements.filter((sql) => /\b(?:INSERT|UPDATE|DELETE|TRUNCATE|VACUUM|ALTER|DROP|CREATE)\b/u.test(sql))).toEqual([]);
  });

  it("counts every append-only table the migrations create", async () => {
    const guarded = await db.query<{ name: string }>("SELECT DISTINCT c.relname AS name FROM pg_trigger t" +
      " JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_proc p ON p.oid=t.tgfoid WHERE p.proname IN ('stt_revision_immutable','stt_comment_event_guard')");
    // Builds and recording analyses are records of work done, not edits to a script. The whole-database figure has them.
    const presenter = guarded.rows.map(({ name }) => name).filter((name) => name.startsWith("stt_presenter_"));
    expect(presenter).toHaveLength(5);
    const edits = guarded.rows.map(({ name }) => name).filter((name) => !name.startsWith("stt_build_") &&
      !name.startsWith("stt_project_build") && !presenter.includes(name));
    expect([...HISTORY_TABLES].sort()).toEqual(edits.sort());
    expect(HISTORY_TABLES.every((name) => ALLOWED_TABLES.has(name))).toBe(true);
  });

  it("fails rather than calling history empty when a history table is missing", async () => {
    await db.query("ALTER TABLE stt_live_clients RENAME TO moved_away");
    try { await expect(readHistorySize(pool, tmpdir())).rejects.toThrow("history tables missing"); }
    finally { await db.query("ALTER TABLE moved_away RENAME TO stt_live_clients"); }
  });

  it("reports unknown free space instead of guessing", async () => {
    expect(await freeDiskBytes("/no/such/folder")).toBeUndefined();
    const size = await readHistorySize(pool, "/no/such/folder");
    expect(size).not.toHaveProperty("freeBytes");
    expect(describeHistorySize(size, "/no/such/folder")).toContain("Free disk space could not be read at /no/such/folder.");
    expect(databaseDisk({ VERA_STT_DATABASE_DISK: "/Volumes/Data" })).toBe("/Volumes/Data");
  });
});

const calm: HistorySize = { historyBytes: 1.2e9, databaseBytes: 1.5e9, freeBytes: 212e9,
  growth: { bytes: 700e6, ms: 7 * DAY },
  projects: [{ projectId: randomUUID(), title: "Harbor\u001b[31m Lights", bytes: 1.2e9, recentBytes: 700e6, savedVersions: 6120 }] };

describe("saying it in plain words", () => {
  it("prints total, growth, free space and each project", () => {
    expect(describeHistorySize(calm, "/Users/me")).toBe([
      "Saved history takes 1.2 GB. The whole database takes 1.5 GB.",
      "It grew by about 700 MB in the last 7 days, or 100 MB a day.",
      "This computer has 212 GB free, enough for about 6 years at that pace.",
      "",
      "By project, largest first (estimated):",
      "          1.2 GB  Harbor [31m Lights (6,120 saved versions, 700 MB of it in the last 7 days)",
      "",
      "Nothing needs attention.",
      "Nothing was changed or deleted.",
      "Free space was read at /Users/me. If the database is on another disk, set VERA_STT_DATABASE_DISK to a folder there.",
      "",
    ].join("\n"));
  });

  it("warns at each limit and not just below it", () => {
    expect(historyWarnings(calm)).toEqual([]);
    expect(historyWarnings({ historyBytes: LARGE_HISTORY_BYTES - 1, freeBytes: LOW_DISK_BYTES })).toEqual([]);
    expect(historyWarnings({ historyBytes: LARGE_HISTORY_BYTES })).toEqual([
      `Saved history has grown large: ${plainSize(LARGE_HISTORY_BYTES)}.`]);
    expect(historyWarnings({ historyBytes: 0, freeBytes: 3e9 })).toEqual(["This computer is low on disk space: 3.0 GB free."]);
    expect(historyWarnings({ ...calm, growth: { bytes: 70e9, ms: 7 * DAY } })).toEqual([
      "At the pace of the last week, the disk fills up in about 21 days."]);
    expect(daysUntilFull({ historyBytes: 0, freeBytes: 1e9, growth: { bytes: 0, ms: DAY } })).toBeUndefined();
  });
});

describe("the service's own check", () => {
  it("speaks at startup, stays quiet for a day, then warns again without any schedule", async () => {
    let at = 0, reads = 0;
    let size = calm;
    const lines: string[] = [];
    const watch = createHistorySizeWatch(() => { reads += 1; return Promise.resolve(size); }, (line) => lines.push(line), () => at);
    watch.check(); watch.check();
    await watch.settled();
    expect(lines.splice(0)).toEqual(["Saved history: 1.2 GB. Free disk space: 212 GB."]);
    size = { ...calm, historyBytes: LARGE_HISTORY_BYTES };
    at = DAY - 1; watch.check(); await watch.settled();
    expect(reads).toBe(1);
    at = DAY; watch.check(); await watch.settled();
    expect(lines.splice(0)).toEqual([`WARNING: Saved history has grown large: ${plainSize(LARGE_HISTORY_BYTES)}.`,
      "Nothing has been deleted. For the details, run: npm run history:size"]);
    size = calm; at = 2 * DAY; watch.check(); await watch.settled();
    expect(lines).toEqual([]);
  });

  it("says so when the check fails, without the reason", async () => {
    const lines: string[] = [];
    const watch = createHistorySizeWatch(() => Promise.reject(new Error("postgres://secret")), (line) => lines.push(line));
    watch.check(); await watch.settled();
    expect(lines).toEqual(["The size of saved history could not be checked. Try: npm run history:size"]);
  });
});
