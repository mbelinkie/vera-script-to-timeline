import { statfs } from "node:fs/promises";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

import type { SqlClient, SqlPool } from "@vera/project-authorization";

import { dailyGrowth, daysUntilFull, HISTORY_TABLES, historyWarnings, plainSize, type HistorySpace } from "./history-size-limits.js";
import { createQaPgPool, createSharedReportPgPool, type QaPgPool } from "./pg-pool.js";
import { parseDatabaseUrl, parseSharedDatabaseUrl } from "./qa-config.js";

const DAY_MS = 86_400_000;
const GROWTH_DAYS = 7;
const SAMPLES = 40;

/** Numbered rows, so a project's row count and week-old position come from the primary key alone. */
const NUMBERED = [
  { table: "stt_live_updates", sequence: "live_sequence", body: "update_base64" },
  { table: "stt_idea_revisions", sequence: "revision", body: "ideas_json" },
  { table: "stt_comment_events", sequence: "comment_revision", body: "operation_json" },
  { table: "stt_settings_revisions", sequence: "settings_revision", body: "settings_json" },
] as const;
/** Added up row by row. Most saved versions are small differences and about one in 50 is a full copy (#2031), so
 * samples would be far off; reading stored sizes does not unpack any script. The rest are few, made by hand. */
const COUNTED = [
  { table: "stt_document_revisions", bytes: "coalesce(pg_column_size(document_json),0)+coalesce(pg_column_size(document_delta),0)" },
  { table: "stt_document_checkpoints", bytes: "pg_column_size(document_json)" },
  { table: "stt_subtitle_copy_revisions", bytes: "pg_column_size(source_json)+pg_column_size(track_json)" },
  { table: "stt_prompter_exports", bytes: "pg_column_size(snapshot)+coalesce(pg_column_size(export_result),0)" },
] as const;

export interface ProjectHistory {
  readonly projectId: string;
  readonly title: string;
  readonly bytes: number;
  readonly recentBytes: number;
  readonly savedVersions: number;
}

export interface HistorySize extends HistorySpace {
  readonly databaseBytes: number;
  readonly growth: { readonly bytes: number; readonly ms: number };
  /** Largest first. Estimates that add up to `historyBytes`, apart from empty-table overhead. */
  readonly projects: readonly ProjectHistory[];
}

interface Weight { id: string; bytes: string; recent: string; versions: string }

/**
 * One table's weight per project without reading the table: find the first and last row and the first row
 * since the cutoff by primary key, then size at most 40 evenly spaced rows on each side of the cutoff.
 * pg_column_size reports the stored size and does not unpack the script.
 */
function numberedSql({ table, sequence, body }: (typeof NUMBERED)[number]): string {
  const stratum = (from: string, to: string): string =>
    `(SELECT coalesce(avg(row.size),0)*(${to}-${from}) AS bytes FROM ` +
    `generate_series(0,least(${to}-${from},${SAMPLES})-1) AS i CROSS JOIN LATERAL ` +
    `(SELECT pg_column_size(t.${body})+200 AS size FROM ${table} t WHERE t.project_id=f.id AND ` +
    `t.${sequence}>=${from}+(2*i+1)*(${to}-${from})/(2*least(${to}-${from},${SAMPLES})) ORDER BY t.${sequence} LIMIT 1) AS row)`;
  return "WITH RECURSIVE ends AS (SELECT p.id," +
    ` (SELECT min(t.${sequence}) FROM ${table} t WHERE t.project_id=p.id) AS first,` +
    ` (SELECT max(t.${sequence})+1 FROM ${table} t WHERE t.project_id=p.id) AS past FROM stt_projects p),` +
    " search(id,low,high) AS (SELECT id,first,past FROM ends WHERE first IS NOT NULL UNION ALL" +
    " SELECT s.id, CASE WHEN m.created_at<$1 THEN s.middle+1 ELSE s.low END," +
    " CASE WHEN m.created_at<$1 THEN s.high ELSE s.middle END" +
    " FROM (SELECT id,low,high,(low+high)/2 AS middle FROM search WHERE low<high) s CROSS JOIN LATERAL" +
    ` (SELECT t.created_at FROM ${table} t WHERE t.project_id=s.id AND t.${sequence}>=s.middle` +
    ` ORDER BY t.${sequence} LIMIT 1) m),` +
    " found AS (SELECT e.id,e.first,e.past,s.low AS split FROM ends e JOIN search s ON s.id=e.id AND s.low=s.high)" +
    " SELECT f.id, (older.bytes+newer.bytes)::text AS bytes, newer.bytes::text AS recent, (f.past-f.first)::text AS versions" +
    ` FROM found f CROSS JOIN LATERAL ${stratum("f.first", "f.split")} older` +
    ` CROSS JOIN LATERAL ${stratum("f.split", "f.past")} newer`;
}

function countedSql({ table, bytes }: (typeof COUNTED)[number]): string {
  return `SELECT project_id AS id, sum(${bytes}+200)::text AS bytes,` +
    ` coalesce(sum(${bytes}+200) FILTER (WHERE created_at>=$1),0)::text AS recent, count(*)::text AS versions` +
    ` FROM ${table} GROUP BY project_id`;
}

/** Free space for ordinary users on the disk holding `path`; undefined when it cannot be read. */
export async function freeDiskBytes(path: string): Promise<number | undefined> {
  try {
    const disk = await statfs(path);
    return disk.bavail * disk.bsize;
  } catch { return undefined; }
}

/** Where to look for free space. The database role may not ask PostgreSQL where its files are. */
export function databaseDisk(env: NodeJS.ProcessEnv): string {
  return env.VERA_STT_DATABASE_DISK || homedir();
}

async function measure(db: SqlClient, now: number): Promise<Omit<HistorySize, "freeBytes">> {
  const sizes = await db.query<{ name: string; bytes: string | null }>(
    "SELECT name, pg_total_relation_size(to_regclass(name))::text AS bytes FROM unnest($1::text[]) AS name",
    [HISTORY_TABLES]);
  // A table that is not there has no size at all, which must not pass for an empty one.
  const disk = new Map(sizes.rows.map(({ name, bytes }) => [name, bytes === null ? NaN : Number(bytes)]));
  if (HISTORY_TABLES.some((name) => !Number.isFinite(disk.get(name)))) throw new Error("history tables missing");
  const historyBytes = [...disk.values()].reduce((sum, bytes) => sum + bytes, 0);
  const database = await db.query<{ bytes: string }>("SELECT pg_database_size(current_database())::text AS bytes");
  const named = await db.query<{ id: string; title: string; age: string }>(
    "SELECT id, title, (extract(epoch FROM now()-created_at)*1000)::text AS age FROM stt_projects");
  const cutoff = new Date(now - GROWTH_DAYS * DAY_MS).toISOString();
  const totals = new Map(named.rows.map(({ id }) => [id, { bytes: 0, recent: 0, versions: 0 }]));
  const attribute = (table: string, weights: readonly Weight[]): void => {
    // Share the table's real size on disk, indexes and all, in proportion to each project's rows.
    const all = weights.reduce((sum, { bytes }) => sum + Number(bytes), 0);
    for (const { id, bytes, recent, versions } of all > 0 ? weights : []) {
      const total = totals.get(id);
      if (!total) continue; // Created since the list was read.
      total.bytes += disk.get(table)! * Number(bytes) / all;
      total.recent += disk.get(table)! * Number(recent) / all;
      if (table === "stt_document_revisions") total.versions = Number(versions);
    }
  };
  for (const entry of NUMBERED) attribute(entry.table, (await db.query<Weight>(numberedSql(entry), [cutoff])).rows);
  for (const entry of COUNTED) attribute(entry.table, (await db.query<Weight>(countedSql(entry), [cutoff])).rows);
  // The remaining tables hold a small receipt per edit; they follow the edits themselves.
  const known = [...totals.values()].reduce((sum, { bytes }) => sum + bytes, 0);
  const scale = known > 0 ? historyBytes / known : 0;
  const projects = named.rows.map(({ id, title }): ProjectHistory => {
    const total = totals.get(id)!;
    return { projectId: id, title, bytes: total.bytes * scale, recentBytes: total.recent * scale, savedVersions: total.versions };
  }).sort((a, b) => b.bytes - a.bytes);
  const oldest = named.rows.reduce((age, project) => Math.max(age, Number(project.age)), 0);
  return {
    historyBytes, databaseBytes: Number(database.rows[0]!.bytes), projects,
    growth: { bytes: projects.reduce((sum, { recentBytes }) => sum + recentBytes, 0),
      ms: Math.min(oldest, GROWTH_DAYS * DAY_MS) },
  };
}

/** Reads sizes only, inside a transaction PostgreSQL itself holds to read-only. */
export async function readHistorySize(pool: SqlPool, diskPath: string, now = Date.now()): Promise<HistorySize> {
  const db = await pool.connect();
  try {
    await db.query("BEGIN READ ONLY");
    try {
      await db.query("SET LOCAL statement_timeout='20s'");
      await db.query("SET LOCAL jit=off");
      const size = await measure(db, now);
      const freeBytes = await freeDiskBytes(diskPath);
      return { ...size, ...(freeBytes === undefined ? {} : { freeBytes }) };
    } finally { await db.query("ROLLBACK"); }
  } finally { db.release?.(); }
}

const about = (days: number): string => days < 60 ? `${days} ${days === 1 ? "day" : "days"}`
  : days < 730 ? `${Math.round(days / 30)} months` : days < 36_500 ? `${Math.round(days / 365)} years` : "more than 100 years";

/** The whole report, as printed by `npm run history:size`. */
export function describeHistorySize(size: HistorySize, diskPath: string): string {
  const days = daysUntilFull(size);
  const period = size.growth.ms >= GROWTH_DAYS * DAY_MS ? `the last ${GROWTH_DAYS} days`
    : size.growth.ms > DAY_MS ? `the ${about(Math.ceil(size.growth.ms / DAY_MS))} since the first project began`
      : "the last day";
  const warnings = historyWarnings(size);
  const used = size.projects.filter(({ savedVersions }) => savedVersions > 0);
  return [
    `Saved history takes ${plainSize(size.historyBytes)}. The whole database takes ${plainSize(size.databaseBytes)}.`,
    size.growth.bytes > 0
      ? `It grew by about ${plainSize(size.growth.bytes)} in ${period}, or ${plainSize(dailyGrowth(size))} a day.`
      : `It did not grow in ${period}.`,
    size.freeBytes === undefined ? `Free disk space could not be read at ${diskPath}.`
      : `This computer has ${plainSize(size.freeBytes)} free` +
        (days === undefined ? "." : `, enough for about ${about(days)} at that pace.`),
    "",
    used.length ? "By project, largest first (estimated):" : "No projects yet.",
    ...used.map((project) => `  ${plainSize(project.bytes).padStart(14)}  ${project.title.replace(/\p{Cc}/gu, " ")}` +
      ` (${project.savedVersions.toLocaleString("en-US")} saved ${project.savedVersions === 1 ? "version" : "versions"}, ` +
      (project.recentBytes > 0 ? `${plainSize(project.recentBytes)} of it in ${period}` : `none in ${period}`) + ")"),
    "",
    ...(warnings.length ? warnings.map((warning) => `WARNING: ${warning}`) : ["Nothing needs attention."]),
    "Nothing was changed or deleted.",
    `Free space was read at ${diskPath}. If the database is on another disk, set VERA_STT_DATABASE_DISK to a folder there.`,
    "",
  ].join("\n");
}

/**
 * The service's own check. It runs once at startup and then, at most once a day, when someone loads or
 * saves something or edits live, so a server left running for months still speaks up. It never delays or fails a request.
 * Project titles stay out of the service's output.
 */
export function createHistorySizeWatch(read: () => Promise<HistorySize>, write: (line: string) => void,
  now: () => number = Date.now): { check: () => void; settled: () => Promise<void> } {
  let last = -Infinity;
  let running = Promise.resolve();
  return {
    check() {
      if (now() - last < DAY_MS) return;
      const starting = last === -Infinity;
      last = now();
      running = running.then(read).then((size) => {
        const warnings = historyWarnings(size);
        for (const warning of warnings) write(`WARNING: ${warning}`);
        if (warnings.length) write("Nothing has been deleted. For the details, run: npm run history:size");
        else if (starting) {
          write(`Saved history: ${plainSize(size.historyBytes)}. Free disk space: ` +
            (size.freeBytes === undefined ? "could not be read." : `${plainSize(size.freeBytes)}.`));
        }
      }).catch(() => { write("The size of saved history could not be checked. Try: npm run history:size"); });
    },
    settled: () => running,
  };
}

/** Ordinary Authoring's database or the shared one, whichever address is set. Never a guess between two. */
function reportPool(env: NodeJS.ProcessEnv): QaPgPool {
  const { VERA_STT_QA_DATABASE_URL: own, VERA_STT_SHARED_DATABASE_URL: shared } = env;
  if (own && shared) throw new Error("two databases");
  return shared ? createSharedReportPgPool(parseSharedDatabaseUrl(shared).databaseUrl) : createQaPgPool(parseDatabaseUrl(own));
}

async function main(): Promise<void> {
  let pool: QaPgPool;
  try { pool = reportPool(process.env); } catch {
    process.stderr.write("Set VERA_STT_QA_DATABASE_URL to the same database address the service uses, or " +
      "VERA_STT_SHARED_DATABASE_URL for the shared service. Set only one of them, then run this again.\n");
    process.exitCode = 1;
    return;
  }
  try {
    const diskPath = databaseDisk(process.env);
    process.stdout.write(describeHistorySize(await readHistorySize(pool, diskPath), diskPath));
  } catch {
    // Database errors can name the host, user or SQL, so none of them are printed.
    process.stderr.write("The size of saved history could not be read. Check that the database is running, that its address is right, " +
      "and that the service has been started on it at least once.\n");
    process.exitCode = 1;
  } finally { await pool.close(); }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main();
