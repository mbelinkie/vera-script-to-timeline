import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { SqlClient } from "./service.js";

export const MIGRATION_NAME = "vera_project_identity_membership_001";
const SQL = readFileSync(
  new URL("../migrations/001_identity_membership.sql", import.meta.url),
  "utf8",
);
export const MIGRATION_DIGEST = createHash("sha256").update(SQL).digest("hex");

export const RESEARCHER_ROLE_MIGRATION = "vera_project_identity_membership_002";
const RESEARCHER_ROLE_SQL = readFileSync(
  new URL("../migrations/002_researcher_role.sql", import.meta.url),
  "utf8",
);
export const RESEARCHER_ROLE_MIGRATION_DIGEST = createHash("sha256").update(RESEARCHER_ROLE_SQL).digest("hex");

// 003 is shared-only (below) and #2065 takes 004.
export const SCRIPT_LOCK_MIGRATION = "vera_script_lock_005";
const SCRIPT_LOCK_SQL = readFileSync(new URL("../migrations/005_script_lock.sql", import.meta.url), "utf8");
export const SCRIPT_LOCK_MIGRATION_DIGEST = createHash("sha256").update(SCRIPT_LOCK_SQL).digest("hex");

const migrations = [
  { name: MIGRATION_NAME, version: 1, digest: MIGRATION_DIGEST, sql: SQL },
  { name: RESEARCHER_ROLE_MIGRATION, version: 2, digest: RESEARCHER_ROLE_MIGRATION_DIGEST, sql: RESEARCHER_ROLE_SQL },
  { name: SCRIPT_LOCK_MIGRATION, version: 5, digest: SCRIPT_LOCK_MIGRATION_DIGEST, sql: SCRIPT_LOCK_SQL },
] as const;

export async function applyProjectAuthorizationMigration(
  client: SqlClient,
): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query(
      "CREATE TABLE IF NOT EXISTS vera_schema_migrations (" +
      "migration_name text PRIMARY KEY, schema_version integer NOT NULL, " +
      "checksum bytea NOT NULL CHECK (octet_length(checksum) = 32), " +
      "applied_at timestamptz NOT NULL DEFAULT now())",
    );
    await client.query("SELECT pg_advisory_xact_lock($1)", [37_900_001]);
    for (const { name, version, digest, sql } of migrations) {
      const old = await client.query<{ checksum: string; schema_version: number }>(
        "SELECT encode(checksum, 'hex') AS checksum, schema_version " +
        "FROM vera_schema_migrations WHERE migration_name=$1",
        [name],
      );
      if (old.rows.length > 0) {
        if (old.rows[0]?.checksum !== digest ||
            Number(old.rows[0]?.schema_version) !== version) {
          throw new Error("project authorization migration checksum mismatch");
        }
      } else {
        if (client.exec) await client.exec(sql);
        else await client.query(sql);
        await client.query(
          "INSERT INTO vera_schema_migrations " +
          "(migration_name,schema_version,checksum) VALUES ($1,$2,decode($3,'hex'))",
          [name, version, digest],
        );
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

// Shared mode is opt-in: QA keeps the original schema and pinned receipt set.
export const SHARED_CATALOG_MIGRATION_NAME = "vera_shared_catalog_003";
const SHARED_SQL = readFileSync(new URL("../migrations/003_shared_catalog.sql", import.meta.url), "utf8");
export const SHARED_CATALOG_MIGRATION_DIGEST = createHash("sha256").update(SHARED_SQL).digest("hex");

export const SHARED_DICTIONARY_MIGRATION_NAME = "vera_shared_project_dictionary_004";
const SHARED_DICTIONARY_SQL = readFileSync(new URL("../migrations/004_shared_project_dictionary.sql", import.meta.url), "utf8");
export const SHARED_DICTIONARY_MIGRATION_DIGEST = createHash("sha256").update(SHARED_DICTIONARY_SQL).digest("hex");

/** Offline only; caller must have moved/created all Authoring objects in its dedicated schema. */
export async function applySharedCatalogMigration(client: SqlClient): Promise<void> {
  await applySharedMigration(client, { name: SHARED_CATALOG_MIGRATION_NAME, version: 3,
    checksum: SHARED_CATALOG_MIGRATION_DIGEST, sql: SHARED_SQL, label: "shared catalog" });
}

/** Offline only; run after applySharedCatalogMigration and the project dictionary migration. */
export async function applySharedDictionaryMigration(client: SqlClient): Promise<void> {
  await applySharedMigration(client, { name: SHARED_DICTIONARY_MIGRATION_NAME, version: 4,
    checksum: SHARED_DICTIONARY_MIGRATION_DIGEST, sql: SHARED_DICTIONARY_SQL, label: "shared project dictionary" });
}

async function applySharedMigration(client: SqlClient, migration: {
  name: string; version: number; checksum: string; sql: string; label: string;
}): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT pg_advisory_xact_lock($1)", [37_900_001]);
    const old = await client.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM stt_authoring.vera_schema_migrations WHERE migration_name=$1",
      [migration.name],
    );
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== migration.checksum ||
          Number(old.rows[0]?.schema_version) !== migration.version) throw new Error(migration.label + " migration checksum mismatch");
    } else {
      if (client.exec) await client.exec(migration.sql);
      else await client.query(migration.sql);
      await client.query("INSERT INTO stt_authoring.vera_schema_migrations(migration_name,schema_version,checksum) " +
        "VALUES($1,$2,decode($3,'hex'))", [migration.name, migration.version, migration.checksum]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}
