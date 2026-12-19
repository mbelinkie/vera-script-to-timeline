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

const migrations = [
  { name: MIGRATION_NAME, version: 1, digest: MIGRATION_DIGEST, sql: SQL },
  { name: RESEARCHER_ROLE_MIGRATION, version: 2, digest: RESEARCHER_ROLE_MIGRATION_DIGEST, sql: RESEARCHER_ROLE_SQL },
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
