import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { SqlClient } from "@vera/project-authorization";

export const PROJECT_COLLABORATION_MIGRATION = "stt_project_collaboration_001";
const SQL = readFileSync(new URL("../migrations/001_stt_live_collaboration.sql", import.meta.url), "utf8");
export const PROJECT_COLLABORATION_MIGRATION_DIGEST = createHash("sha256").update(SQL).digest("hex");

export const DOCUMENT_BASIS_MIGRATION = "stt_project_collaboration_002";
const BASIS_SQL = readFileSync(new URL("../migrations/002_document_basis.sql", import.meta.url), "utf8");
export const DOCUMENT_BASIS_DIGEST = createHash("sha256").update(BASIS_SQL).digest("hex");

/** Run after the project documents, history and Ideas migrations on the same database. */
export async function applyProjectCollaborationMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_005]);
    for (const [name, digest, sql] of [
      [PROJECT_COLLABORATION_MIGRATION, PROJECT_COLLABORATION_MIGRATION_DIGEST, SQL],
      [DOCUMENT_BASIS_MIGRATION, DOCUMENT_BASIS_DIGEST, BASIS_SQL],
    ] as const) {
      const old = await db.query<{ checksum: string; schema_version: number }>(
        "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
        [name],
      );
      if (old.rows.length) {
        if (old.rows[0]?.checksum !== digest ||
            Number(old.rows[0]?.schema_version) !== 1) {
          throw new Error("project collaboration migration checksum mismatch");
        }
      } else {
        if (db.exec) await db.exec(sql);
        else await db.query(sql);
        await db.query(
          "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,1,decode($2,'hex'))",
          [name, digest],
        );
      }
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
