import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { SqlClient } from "@vera/project-authorization";

export const PROJECT_BUILDS_MIGRATION = "stt_project_builds_001";
const SQL = readFileSync(new URL("../migrations/001_project_builds.sql", import.meta.url), "utf8");
export const PROJECT_BUILDS_MIGRATION_DIGEST = createHash("sha256").update(SQL).digest("hex");
export const BUILD_REFUSALS_MIGRATION = "stt_project_builds_002_preflight_refusals";
const REFUSALS_SQL = readFileSync(new URL("../migrations/002_preflight_refusals.sql", import.meta.url), "utf8");
export const BUILD_REFUSALS_MIGRATION_DIGEST =
  createHash("sha256").update(REFUSALS_SQL).digest("hex");
export const LATEST_MUSIC_WARNINGS_MIGRATION = "stt_project_builds_003_latest_music_warnings";
const MUSIC_WARNINGS_SQL = readFileSync(
  new URL("../migrations/003_latest_music_warnings.sql", import.meta.url), "utf8",
);
export const LATEST_MUSIC_WARNINGS_MIGRATION_DIGEST =
  createHash("sha256").update(MUSIC_WARNINGS_SQL).digest("hex");

export const BUILD_BAR_RESULTS_MIGRATION = "stt_project_builds_004_build_bar_results";
const BAR_RESULTS_SQL = readFileSync(
  new URL("../migrations/004_build_bar_results.sql", import.meta.url), "utf8",
);
export const BUILD_BAR_RESULTS_MIGRATION_DIGEST =
  createHash("sha256").update(BAR_RESULTS_SQL).digest("hex");

export const CATALOG_CREDENTIAL_MIGRATION = "stt_project_builds_005_catalog_credential_stamps";
const CATALOG_CREDENTIAL_SQL = readFileSync(
  new URL("../migrations/005_catalog_credential_stamps.sql", import.meta.url), "utf8",
);
export const CATALOG_CREDENTIAL_MIGRATION_DIGEST =
  createHash("sha256").update(CATALOG_CREDENTIAL_SQL).digest("hex");

export const FROZEN_BUILD_SOURCE_MIGRATION = "stt_project_builds_006_frozen_build_source";
const FROZEN_BUILD_SOURCE_SQL = readFileSync(
  new URL("../migrations/006_frozen_build_source.sql", import.meta.url), "utf8",
);
export const FROZEN_BUILD_SOURCE_MIGRATION_DIGEST =
  createHash("sha256").update(FROZEN_BUILD_SOURCE_SQL).digest("hex");

export const SUBMITTER_ACCESS_MIGRATION = "stt_project_builds_007_submitter_access";
const SUBMITTER_ACCESS_SQL = readFileSync(
  new URL("../migrations/007_submitter_access.sql", import.meta.url), "utf8",
);
export const SUBMITTER_ACCESS_MIGRATION_DIGEST =
  createHash("sha256").update(SUBMITTER_ACCESS_SQL).digest("hex");

export const RESOLVE_INVENTORY_MIGRATION = "stt_project_builds_008_resolve_inventory";
const RESOLVE_INVENTORY_SQL = readFileSync(
  new URL("../migrations/008_resolve_inventory.sql", import.meta.url), "utf8",
);
export const RESOLVE_INVENTORY_MIGRATION_DIGEST =
  createHash("sha256").update(RESOLVE_INVENTORY_SQL).digest("hex");

export const PRODUCTION_NOTES_MIGRATION = "stt_project_builds_009_production_notes";
const PRODUCTION_NOTES_SQL = readFileSync(
  new URL("../migrations/009_production_notes.sql", import.meta.url), "utf8",
);
export const PRODUCTION_NOTES_MIGRATION_DIGEST =
  createHash("sha256").update(PRODUCTION_NOTES_SQL).digest("hex");

export const BUILD_REQUESTS_MIGRATION = "stt_project_builds_010_build_requests";
const BUILD_REQUESTS_SQL = readFileSync(
  new URL("../migrations/010_build_requests.sql", import.meta.url), "utf8",
);
export const BUILD_REQUESTS_MIGRATION_DIGEST =
  createHash("sha256").update(BUILD_REQUESTS_SQL).digest("hex");

export const BUILD_REQUEST_EMAIL_MIGRATION = "stt_project_builds_011_build_request_email";
const BUILD_REQUEST_EMAIL_SQL = readFileSync(new URL("../migrations/011_build_request_email.sql", import.meta.url), "utf8");
export const BUILD_REQUEST_EMAIL_MIGRATION_DIGEST = createHash("sha256").update(BUILD_REQUEST_EMAIL_SQL).digest("hex");

export const UPDATE_PLANS_MIGRATION = "stt_project_builds_012_update_plans";
const UPDATE_PLANS_SQL = readFileSync(new URL("../migrations/012_update_plans.sql", import.meta.url), "utf8");
export const UPDATE_PLANS_MIGRATION_DIGEST = createHash("sha256").update(UPDATE_PLANS_SQL).digest("hex");

export const UPDATE_APPLY_MIGRATION = "stt_project_builds_013_update_apply";
const UPDATE_APPLY_SQL = readFileSync(new URL("../migrations/013_update_apply.sql", import.meta.url), "utf8");
export const UPDATE_APPLY_MIGRATION_DIGEST = createHash("sha256").update(UPDATE_APPLY_SQL).digest("hex");

export const PARTIAL_PROJECT_NAME_MIGRATION = "stt_project_builds_014_partial_project_name";
const PARTIAL_PROJECT_NAME_SQL = readFileSync(new URL("../migrations/014_partial_project_name.sql", import.meta.url), "utf8");
export const PARTIAL_PROJECT_NAME_MIGRATION_DIGEST = createHash("sha256").update(PARTIAL_PROJECT_NAME_SQL).digest("hex");

/** Apply *after* authorization, project-documents and project-history migrations on one DB. */
export async function applyProjectBuildsMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_200_001]);
    for (const step of [
      { name: PROJECT_BUILDS_MIGRATION, sql: SQL, digest: PROJECT_BUILDS_MIGRATION_DIGEST },
      { name: BUILD_REFUSALS_MIGRATION, sql: REFUSALS_SQL, digest: BUILD_REFUSALS_MIGRATION_DIGEST },
      { name: LATEST_MUSIC_WARNINGS_MIGRATION, sql: MUSIC_WARNINGS_SQL,
        digest: LATEST_MUSIC_WARNINGS_MIGRATION_DIGEST },
      { name: BUILD_BAR_RESULTS_MIGRATION, sql: BAR_RESULTS_SQL,
        digest: BUILD_BAR_RESULTS_MIGRATION_DIGEST },
      { name: CATALOG_CREDENTIAL_MIGRATION, sql: CATALOG_CREDENTIAL_SQL,
        digest: CATALOG_CREDENTIAL_MIGRATION_DIGEST },
      { name: FROZEN_BUILD_SOURCE_MIGRATION, sql: FROZEN_BUILD_SOURCE_SQL,
        digest: FROZEN_BUILD_SOURCE_MIGRATION_DIGEST },
      { name: SUBMITTER_ACCESS_MIGRATION, sql: SUBMITTER_ACCESS_SQL,
        digest: SUBMITTER_ACCESS_MIGRATION_DIGEST },
      { name: RESOLVE_INVENTORY_MIGRATION, sql: RESOLVE_INVENTORY_SQL,
        digest: RESOLVE_INVENTORY_MIGRATION_DIGEST },
      { name: PRODUCTION_NOTES_MIGRATION, sql: PRODUCTION_NOTES_SQL,
        digest: PRODUCTION_NOTES_MIGRATION_DIGEST },
      { name: BUILD_REQUESTS_MIGRATION, sql: BUILD_REQUESTS_SQL,
        digest: BUILD_REQUESTS_MIGRATION_DIGEST },
      { name: BUILD_REQUEST_EMAIL_MIGRATION, sql: BUILD_REQUEST_EMAIL_SQL,
        digest: BUILD_REQUEST_EMAIL_MIGRATION_DIGEST },
      { name: UPDATE_PLANS_MIGRATION, sql: UPDATE_PLANS_SQL, digest: UPDATE_PLANS_MIGRATION_DIGEST },
      { name: UPDATE_APPLY_MIGRATION, sql: UPDATE_APPLY_SQL, digest: UPDATE_APPLY_MIGRATION_DIGEST },
      { name: PARTIAL_PROJECT_NAME_MIGRATION, sql: PARTIAL_PROJECT_NAME_SQL,
        digest: PARTIAL_PROJECT_NAME_MIGRATION_DIGEST },
    ]) {
      const previous = await db.query<{ checksum: string; schema_version: number }>(
        "SELECT encode(checksum,'hex') AS checksum,schema_version " +
          "FROM vera_schema_migrations WHERE migration_name=$1",
        [step.name],
      );
      if (previous.rows.length > 1) throw new Error("project builds duplicate migration receipt");
      if (previous.rows.length === 1) {
        if (previous.rows[0]?.checksum !== step.digest ||
            Number(previous.rows[0]?.schema_version) !== 1) {
          throw new Error("project builds migration checksum mismatch");
        }
      } else {
        if (db.exec) await db.exec(step.sql);
        else await db.query(step.sql);
        await db.query(
          "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) " +
            "VALUES($1,1,decode($2,'hex'))",
          [step.name, step.digest],
        );
      }
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
