import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import type { SqlClient } from "@vera/project-authorization";

export const PROJECT_DOCUMENTS_MIGRATION = "stt_project_documents_001";
const SQL = readFileSync(new URL("../migrations/001_stt_projects_documents.sql", import.meta.url), "utf8");
export const PROJECT_DOCUMENTS_MIGRATION_DIGEST = createHash("sha256").update(SQL).digest("hex");

export const PROJECT_COMMENTS_MIGRATION = "stt_project_comments_002";
const COMMENTS_SQL = readFileSync(new URL("../migrations/002_stt_project_comments.sql", import.meta.url), "utf8");
export const PROJECT_COMMENTS_MIGRATION_DIGEST = createHash("sha256").update(COMMENTS_SQL).digest("hex");

export const PROJECT_COMMENT_DELETION_MIGRATION = "stt_comment_deletion_010";
const COMMENT_DELETION_SQL = readFileSync(new URL("../migrations/010_stt_comment_deletion.sql", import.meta.url), "utf8");
export const PROJECT_COMMENT_DELETION_MIGRATION_DIGEST = createHash("sha256").update(COMMENT_DELETION_SQL).digest("hex");

export const STASH_WORD_PLACEMENTS_MIGRATION = "stt_stash_word_placements_011";
const STASH_WORD_PLACEMENTS_SQL = readFileSync(new URL("../migrations/011_stt_stash_word_placements.sql", import.meta.url), "utf8");
export const STASH_WORD_PLACEMENTS_DIGEST = createHash("sha256").update(STASH_WORD_PLACEMENTS_SQL).digest("hex");

export const PROJECT_HISTORY_MIGRATION = "stt_project_history_003";
const HISTORY_SQL = readFileSync(new URL("../migrations/003_stt_project_history.sql", import.meta.url), "utf8");
export const PROJECT_HISTORY_MIGRATION_DIGEST = createHash("sha256").update(HISTORY_SQL).digest("hex");

// Names/version are independent: comments already owns 002 and history 003.
export const PROJECT_IDEAS_MIGRATION = "stt_project_ideas_004";
const IDEAS_SQL = readFileSync(new URL("../migrations/002_stt_ideas.sql", import.meta.url), "utf8");
export const PROJECT_IDEAS_MIGRATION_DIGEST = createHash("sha256").update(IDEAS_SQL).digest("hex");

export const PROJECT_SUBTITLE_COPIES_MIGRATION = "stt_subtitle_copies_005";
const SUBTITLE_COPIES_SQL = readFileSync(new URL("../migrations/005_stt_subtitle_copies.sql", import.meta.url), "utf8");
export const PROJECT_SUBTITLE_COPIES_MIGRATION_DIGEST = createHash("sha256")
  .update(SUBTITLE_COPIES_SQL).digest("hex");

// 006 is contribution-review.ts.
export const PROJECT_PRESENTER_RECORDINGS_MIGRATION = "stt_presenter_recordings_007";
const PRESENTER_RECORDINGS_SQL = readFileSync(new URL("../migrations/007_stt_presenter_recordings.sql", import.meta.url), "utf8");
export const PROJECT_PRESENTER_RECORDINGS_MIGRATION_DIGEST = createHash("sha256")
  .update(PRESENTER_RECORDINGS_SQL).digest("hex");

export const PROJECT_PROMPTER_EXPORTS_MIGRATION = "stt_prompter_exports_011";
const PROMPTER_EXPORTS_SQL = readFileSync(new URL("../migrations/011_stt_prompter_exports.sql", import.meta.url), "utf8");
export const PROJECT_PROMPTER_EXPORTS_MIGRATION_DIGEST = createHash("sha256").update(PROMPTER_EXPORTS_SQL).digest("hex");

export const PROJECT_PROMPTER_EXPORT_RECEIPTS_MIGRATION = "stt_prompter_export_receipts_012";
const PROMPTER_EXPORT_RECEIPTS_SQL = readFileSync(new URL("../migrations/012_stt_prompter_export_receipts.sql", import.meta.url), "utf8");
export const PROJECT_PROMPTER_EXPORT_RECEIPTS_MIGRATION_DIGEST = createHash("sha256").update(PROMPTER_EXPORT_RECEIPTS_SQL).digest("hex");

/** Part of applyProjectDocumentsMigration, so no host can have the table without these columns. */
export const PROJECT_VERSION_STORAGE_MIGRATION = "stt_version_storage_009";
const VERSION_STORAGE_SQL = readFileSync(new URL("../migrations/009_stt_version_storage.sql", import.meta.url), "utf8");
export const PROJECT_VERSION_STORAGE_MIGRATION_DIGEST = createHash("sha256")
  .update(VERSION_STORAGE_SQL).digest("hex");

export const PROJECT_DICTIONARY_MIGRATION = "stt_project_dictionary_008";
const DICTIONARY_SQL = readFileSync(new URL("../migrations/008_stt_project_dictionary.sql", import.meta.url), "utf8");
export const PROJECT_DICTIONARY_MIGRATION_DIGEST = createHash("sha256")
  .update(DICTIONARY_SQL).digest("hex");

/** Run after applyProjectAuthorizationMigration, using the same PostgreSQL database. */
export async function applyProjectDocumentsMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_001]);
    const old = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [PROJECT_DOCUMENTS_MIGRATION],
    );
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== PROJECT_DOCUMENTS_MIGRATION_DIGEST ||
          Number(old.rows[0]?.schema_version) !== 1) {
        throw new Error("project documents migration checksum mismatch");
      }
    } else {
      if (db.exec) await db.exec(SQL);
      else await db.query(SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,1,decode($2,'hex'))",
        [PROJECT_DOCUMENTS_MIGRATION, PROJECT_DOCUMENTS_MIGRATION_DIGEST],
      );
    }
    const stored = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [PROJECT_VERSION_STORAGE_MIGRATION],
    );
    if (stored.rows.length) {
      if (stored.rows[0]?.checksum !== PROJECT_VERSION_STORAGE_MIGRATION_DIGEST ||
          Number(stored.rows[0]?.schema_version) !== 9) {
        throw new Error("project version storage migration checksum mismatch");
      }
    } else {
      if (db.exec) await db.exec(VERSION_STORAGE_SQL);
      else await db.query(VERSION_STORAGE_SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,9,decode($2,'hex'))",
        [PROJECT_VERSION_STORAGE_MIGRATION, PROJECT_VERSION_STORAGE_MIGRATION_DIGEST],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/** Run only after applyProjectDocumentsMigration; never rewrite/checksum-bypass 001. */
export async function applyProjectCommentsMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_002]);
    const old = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [PROJECT_COMMENTS_MIGRATION],
    );
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== PROJECT_COMMENTS_MIGRATION_DIGEST ||
          Number(old.rows[0]?.schema_version) !== 2) {
        throw new Error("project comments migration checksum mismatch");
      }
    } else {
      if (db.exec) await db.exec(COMMENTS_SQL);
      else await db.query(COMMENTS_SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,2,decode($2,'hex'))",
        [PROJECT_COMMENTS_MIGRATION, PROJECT_COMMENTS_MIGRATION_DIGEST],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
  await applyProjectCommentDeletionMigration(db);
  await applyStashWordPlacementsMigration(db);
}

async function applyStashWordPlacementsMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_011]);
    const old = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [STASH_WORD_PLACEMENTS_MIGRATION],
    );
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== STASH_WORD_PLACEMENTS_DIGEST || Number(old.rows[0]?.schema_version) !== 11) {
        throw new Error("Stash word placements migration checksum mismatch");
      }
    } else {
      if (db.exec) await db.exec(STASH_WORD_PLACEMENTS_SQL);
      else await db.query(STASH_WORD_PLACEMENTS_SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,11,decode($2,'hex'))",
        [STASH_WORD_PLACEMENTS_MIGRATION, STASH_WORD_PLACEMENTS_DIGEST],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/** Runs straight after 002 wherever comments are installed; 002 itself is never rewritten. */
async function applyProjectCommentDeletionMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_010]);
    const old = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [PROJECT_COMMENT_DELETION_MIGRATION],
    );
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== PROJECT_COMMENT_DELETION_MIGRATION_DIGEST ||
          Number(old.rows[0]?.schema_version) !== 10) {
        throw new Error("project comment deletion migration checksum mismatch");
      }
    } else {
      if (db.exec) await db.exec(COMMENT_DELETION_SQL);
      else await db.query(COMMENT_DELETION_SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,10,decode($2,'hex'))",
        [PROJECT_COMMENT_DELETION_MIGRATION, PROJECT_COMMENT_DELETION_MIGRATION_DIGEST],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/** Run after 001/002 on the same identity-enabled database; append-only and checksum-pinned. */
export async function applyProjectHistoryMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_003]);
    const old = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [PROJECT_HISTORY_MIGRATION],
    );
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== PROJECT_HISTORY_MIGRATION_DIGEST ||
          Number(old.rows[0]?.schema_version) !== 3) {
        throw new Error("project history migration checksum mismatch");
      }
    } else {
      if (db.exec) await db.exec(HISTORY_SQL);
      else await db.query(HISTORY_SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,3,decode($2,'hex'))",
        [PROJECT_HISTORY_MIGRATION, PROJECT_HISTORY_MIGRATION_DIGEST],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/** Additive Ideas sidecar: run after project documents/history, not in a build transaction. */
export async function applyProjectIdeasMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_004]);
    const old = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [PROJECT_IDEAS_MIGRATION],
    );
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== PROJECT_IDEAS_MIGRATION_DIGEST ||
          Number(old.rows[0]?.schema_version) !== 4) {
        throw new Error("project Ideas migration checksum mismatch");
      }
    } else {
      if (db.exec) await db.exec(IDEAS_SQL);
      else await db.query(IDEAS_SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,4,decode($2,'hex'))",
        [PROJECT_IDEAS_MIGRATION, PROJECT_IDEAS_MIGRATION_DIGEST],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/** Forward-only per-occurrence subtitle-copy sidecar; existing document and Research pins are untouched. */
export async function applyProjectSubtitleCopiesMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_005]);
    const old = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [PROJECT_SUBTITLE_COPIES_MIGRATION],
    );
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== PROJECT_SUBTITLE_COPIES_MIGRATION_DIGEST ||
          Number(old.rows[0]?.schema_version) !== 5) {
        throw new Error("project subtitle copies migration checksum mismatch");
      }
    } else {
      if (db.exec) await db.exec(SUBTITLE_COPIES_SQL);
      else await db.query(SUBTITLE_COPIES_SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,5,decode($2,'hex'))",
        [PROJECT_SUBTITLE_COPIES_MIGRATION, PROJECT_SUBTITLE_COPIES_MIGRATION_DIGEST],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/** Forward-only presenter catalogue and prompter exports; run after 001. */
export async function applyProjectPresenterRecordingsMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_007]);
    const old = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [PROJECT_PRESENTER_RECORDINGS_MIGRATION],
    );
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== PROJECT_PRESENTER_RECORDINGS_MIGRATION_DIGEST ||
          Number(old.rows[0]?.schema_version) !== 7) {
        throw new Error("project presenter recordings migration checksum mismatch");
      }
    } else {
      if (db.exec) await db.exec(PRESENTER_RECORDINGS_SQL);
      else await db.query(PRESENTER_RECORDINGS_SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,7,decode($2,'hex'))",
        [PROJECT_PRESENTER_RECORDINGS_MIGRATION, PROJECT_PRESENTER_RECORDINGS_MIGRATION_DIGEST],
      );
    }
    for (const [name, version, checksum, sql] of [
      [PROJECT_PROMPTER_EXPORTS_MIGRATION, 11, PROJECT_PROMPTER_EXPORTS_MIGRATION_DIGEST, PROMPTER_EXPORTS_SQL],
      [PROJECT_PROMPTER_EXPORT_RECEIPTS_MIGRATION, 12, PROJECT_PROMPTER_EXPORT_RECEIPTS_MIGRATION_DIGEST, PROMPTER_EXPORT_RECEIPTS_SQL],
    ] as const) {
      const { rows } = await db.query<{ checksum: string; schema_version: number }>(
        "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1", [name],
      );
      if (rows[0]) {
        if (rows[0].checksum !== checksum || Number(rows[0].schema_version) !== version) {
          throw new Error("project prompter exports migration checksum mismatch");
        }
      } else {
        if (db.exec) await db.exec(sql);
        else await db.query(sql);
        await db.query(
          "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,$2,decode($3,'hex'))",
          [name, version, checksum],
        );
      }
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

/** Additive project-scoped dictionary; run after the project documents migration. */
export async function applyProjectDictionaryMigration(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock($1)", [38_000_008]);
    const old = await db.query<{ checksum: string; schema_version: number }>(
      "SELECT encode(checksum,'hex') AS checksum,schema_version FROM vera_schema_migrations WHERE migration_name=$1",
      [PROJECT_DICTIONARY_MIGRATION],
    );
    if (old.rows.length) {
      if (old.rows[0]?.checksum !== PROJECT_DICTIONARY_MIGRATION_DIGEST ||
          Number(old.rows[0]?.schema_version) !== 8) {
        throw new Error("project dictionary migration checksum mismatch");
      }
    } else {
      if (db.exec) await db.exec(DICTIONARY_SQL);
      else await db.query(DICTIONARY_SQL);
      await db.query(
        "INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,8,decode($2,'hex'))",
        [PROJECT_DICTIONARY_MIGRATION, PROJECT_DICTIONARY_MIGRATION_DIGEST],
      );
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
