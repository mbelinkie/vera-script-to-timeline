import {
  applyProjectAuthorizationMigration,
  applySharedCatalogMigration,
  applySharedDictionaryMigration,
  SHARED_CATALOG_MIGRATION_NAME,
  SHARED_DICTIONARY_MIGRATION_DIGEST,
  SHARED_DICTIONARY_MIGRATION_NAME,
  SHARED_CATALOG_MIGRATION_DIGEST,
  MIGRATION_DIGEST,
  MIGRATION_NAME,
  RESEARCHER_ROLE_MIGRATION,
  RESEARCHER_ROLE_MIGRATION_DIGEST,
  SCRIPT_LOCK_MIGRATION,
  SCRIPT_LOCK_MIGRATION_DIGEST,
  type SqlClient,
  type SqlPool,
} from "@vera/project-authorization";
import {
  applyProjectCommentsMigration,
  applyProjectContributionReviewMigration,
  applyProjectDocumentsMigration,
  applyProjectHistoryMigration,
  applyProjectIdeasMigration,
  applyProjectPresenterRecordingsMigration,
  applyProjectSubtitleCopiesMigration,
  PROJECT_COMMENT_DELETION_MIGRATION,
  PROJECT_COMMENT_DELETION_MIGRATION_DIGEST,
  STASH_WORD_PLACEMENTS_MIGRATION, STASH_WORD_PLACEMENTS_DIGEST,
  applyProjectDictionaryMigration,
  PROJECT_COMMENTS_MIGRATION,
  PROJECT_COMMENTS_MIGRATION_DIGEST,
  PROJECT_CONTRIBUTION_REVIEW_MIGRATION,
  PROJECT_CONTRIBUTION_REVIEW_MIGRATION_DIGEST,
  PROJECT_DOCUMENTS_MIGRATION,
  PROJECT_DOCUMENTS_MIGRATION_DIGEST,
  PROJECT_HISTORY_MIGRATION,
  PROJECT_HISTORY_MIGRATION_DIGEST,
  PROJECT_IDEAS_MIGRATION,
  PROJECT_IDEAS_MIGRATION_DIGEST,
  PROJECT_PRESENTER_RECORDINGS_MIGRATION,
  PROJECT_PRESENTER_RECORDINGS_MIGRATION_DIGEST,
  PROJECT_PROMPTER_EXPORT_RECEIPTS_MIGRATION,
  PROJECT_PROMPTER_EXPORT_RECEIPTS_MIGRATION_DIGEST,
  PROJECT_PROMPTER_EXPORTS_MIGRATION,
  PROJECT_PROMPTER_EXPORTS_MIGRATION_DIGEST,
  PROJECT_SUBTITLE_COPIES_MIGRATION,
  PROJECT_SUBTITLE_COPIES_MIGRATION_DIGEST,
  PROJECT_VERSION_STORAGE_MIGRATION,
  PROJECT_VERSION_STORAGE_MIGRATION_DIGEST,
  PROJECT_DICTIONARY_MIGRATION,
  PROJECT_DICTIONARY_MIGRATION_DIGEST,
} from "@vera/project-documents";
import {
  applyProjectBuildsMigration,
  BUILD_REFUSALS_MIGRATION,
  BUILD_REFUSALS_MIGRATION_DIGEST,
  BUILD_BAR_RESULTS_MIGRATION, BUILD_BAR_RESULTS_MIGRATION_DIGEST,
  CATALOG_CREDENTIAL_MIGRATION, CATALOG_CREDENTIAL_MIGRATION_DIGEST,
  PRODUCTION_NOTES_MIGRATION, PRODUCTION_NOTES_MIGRATION_DIGEST,
  FROZEN_BUILD_SOURCE_MIGRATION, FROZEN_BUILD_SOURCE_MIGRATION_DIGEST,
  SUBMITTER_ACCESS_MIGRATION, SUBMITTER_ACCESS_MIGRATION_DIGEST,
  LATEST_MUSIC_WARNINGS_MIGRATION,
  LATEST_MUSIC_WARNINGS_MIGRATION_DIGEST,
  PROJECT_BUILDS_MIGRATION,
  PROJECT_BUILDS_MIGRATION_DIGEST,
  RESOLVE_INVENTORY_MIGRATION, RESOLVE_INVENTORY_MIGRATION_DIGEST,
  BUILD_REQUESTS_MIGRATION, BUILD_REQUESTS_MIGRATION_DIGEST,
  BUILD_REQUEST_EMAIL_MIGRATION, BUILD_REQUEST_EMAIL_MIGRATION_DIGEST,
  UPDATE_PLANS_MIGRATION, UPDATE_PLANS_MIGRATION_DIGEST,
  UPDATE_APPLY_MIGRATION, UPDATE_APPLY_MIGRATION_DIGEST,
  PARTIAL_PROJECT_NAME_MIGRATION, PARTIAL_PROJECT_NAME_MIGRATION_DIGEST,
} from "@vera/project-builds";

import {
  applyProjectCollaborationMigration,
  DOCUMENT_BASIS_MIGRATION, DOCUMENT_BASIS_DIGEST, PROJECT_COLLABORATION_MIGRATION,
  PROJECT_COLLABORATION_MIGRATION_DIGEST,
} from "@vera/project-collaboration";

import type { QaConfig, SharedCatalogConfig } from "./qa-config.js";

export class QaDatabaseRefusal extends Error {
  override readonly name = "QaDatabaseRefusal";
  constructor() { super("unsafe development-QA database target or migration state"); }
}

/** Every table the QA migrations create; the private backup tool must cover exactly these. */
export const ALLOWED_TABLES: ReadonlySet<string> = new Set([
  "vera_schema_migrations",
  "vera_identity_actors",
  "vera_project_members",
  "vera_project_write_sessions",
  "vera_project_membership_audit",
  "vera_script_locks",
  "stt_projects",
  "stt_document_heads",
  "stt_document_revisions",
  "stt_project_settings",
  "stt_settings_revisions",
  "stt_project_title_mutations",
  "stt_comment_heads",
  "stt_stash_word_placements",
  "stt_comment_events",
  "stt_document_checkpoints",
  "stt_checkpoint_approvals",
  "stt_document_restores",
  "stt_idea_heads",
  "stt_idea_revisions",
  "stt_ideas_mutation_receipts",
  "stt_subtitle_copy_heads",
  "stt_subtitle_copy_revisions",
  "stt_contribution_review",
  "stt_contribution_review_requests",
  "stt_presenter_recordings",
  "stt_presenter_analyses",
  "stt_presenter_analysis_recordings",
  "stt_presenter_takes",
  "stt_presenter_readings",
  "stt_prompter_exports",
  "stt_project_dictionary_words",
  "stt_build_pairing_offers",
  "stt_project_build_agents",
  "stt_build_submissions",
  "stt_build_source_pins",
  "stt_build_dispatches",
  "stt_build_events",
  "stt_build_evidence",
  "stt_build_requests",
  "stt_update_plans",
  "stt_update_plan_observations",
  "stt_build_preflight_refusals",
  "stt_project_latest_music_warnings",
  "stt_build_bar_results",
  "stt_resolve_checks",
  "stt_resolve_computers",
  "stt_resolve_items",
  "stt_live_heads",
  "stt_live_updates",
  "stt_live_clients",
  "stt_live_materializations",
]);

export const EXPECTED_MIGRATIONS = [
  { name: MIGRATION_NAME, version: 1, checksum: MIGRATION_DIGEST },
  { name: RESEARCHER_ROLE_MIGRATION, version: 2, checksum: RESEARCHER_ROLE_MIGRATION_DIGEST },
  { name: SCRIPT_LOCK_MIGRATION, version: 5, checksum: SCRIPT_LOCK_MIGRATION_DIGEST },
  { name: PROJECT_DOCUMENTS_MIGRATION, version: 1, checksum: PROJECT_DOCUMENTS_MIGRATION_DIGEST },
  { name: PROJECT_VERSION_STORAGE_MIGRATION, version: 9, checksum: PROJECT_VERSION_STORAGE_MIGRATION_DIGEST },
  { name: PROJECT_COMMENTS_MIGRATION, version: 2, checksum: PROJECT_COMMENTS_MIGRATION_DIGEST },
  { name: PROJECT_COMMENT_DELETION_MIGRATION, version: 10, checksum: PROJECT_COMMENT_DELETION_MIGRATION_DIGEST },
  { name: STASH_WORD_PLACEMENTS_MIGRATION, version: 11, checksum: STASH_WORD_PLACEMENTS_DIGEST },
  { name: PROJECT_HISTORY_MIGRATION, version: 3, checksum: PROJECT_HISTORY_MIGRATION_DIGEST },
  { name: PROJECT_IDEAS_MIGRATION, version: 4, checksum: PROJECT_IDEAS_MIGRATION_DIGEST },
  { name: PROJECT_SUBTITLE_COPIES_MIGRATION, version: 5, checksum: PROJECT_SUBTITLE_COPIES_MIGRATION_DIGEST },
  { name: PROJECT_CONTRIBUTION_REVIEW_MIGRATION, version: 6, checksum: PROJECT_CONTRIBUTION_REVIEW_MIGRATION_DIGEST },
  { name: PROJECT_PRESENTER_RECORDINGS_MIGRATION, version: 7, checksum: PROJECT_PRESENTER_RECORDINGS_MIGRATION_DIGEST },
  { name: PROJECT_PROMPTER_EXPORTS_MIGRATION, version: 11, checksum: PROJECT_PROMPTER_EXPORTS_MIGRATION_DIGEST },
  { name: PROJECT_PROMPTER_EXPORT_RECEIPTS_MIGRATION, version: 12, checksum: PROJECT_PROMPTER_EXPORT_RECEIPTS_MIGRATION_DIGEST },
  { name: PROJECT_DICTIONARY_MIGRATION, version: 8, checksum: PROJECT_DICTIONARY_MIGRATION_DIGEST },
  { name: PROJECT_BUILDS_MIGRATION, version: 1, checksum: PROJECT_BUILDS_MIGRATION_DIGEST },
  { name: BUILD_REFUSALS_MIGRATION, version: 1, checksum: BUILD_REFUSALS_MIGRATION_DIGEST },
  { name: LATEST_MUSIC_WARNINGS_MIGRATION, version: 1, checksum: LATEST_MUSIC_WARNINGS_MIGRATION_DIGEST },
  { name: BUILD_BAR_RESULTS_MIGRATION, version: 1, checksum: BUILD_BAR_RESULTS_MIGRATION_DIGEST },
  { name: CATALOG_CREDENTIAL_MIGRATION, version: 1, checksum: CATALOG_CREDENTIAL_MIGRATION_DIGEST },
  { name: FROZEN_BUILD_SOURCE_MIGRATION, version: 1, checksum: FROZEN_BUILD_SOURCE_MIGRATION_DIGEST },
  { name: SUBMITTER_ACCESS_MIGRATION, version: 1, checksum: SUBMITTER_ACCESS_MIGRATION_DIGEST },
  { name: RESOLVE_INVENTORY_MIGRATION, version: 1, checksum: RESOLVE_INVENTORY_MIGRATION_DIGEST },
  { name: PRODUCTION_NOTES_MIGRATION, version: 1, checksum: PRODUCTION_NOTES_MIGRATION_DIGEST },
  { name: BUILD_REQUESTS_MIGRATION, version: 1, checksum: BUILD_REQUESTS_MIGRATION_DIGEST },
  { name: BUILD_REQUEST_EMAIL_MIGRATION, version: 1, checksum: BUILD_REQUEST_EMAIL_MIGRATION_DIGEST },
  { name: UPDATE_PLANS_MIGRATION, version: 1, checksum: UPDATE_PLANS_MIGRATION_DIGEST },
  { name: UPDATE_APPLY_MIGRATION, version: 1, checksum: UPDATE_APPLY_MIGRATION_DIGEST },
  { name: PARTIAL_PROJECT_NAME_MIGRATION, version: 1, checksum: PARTIAL_PROJECT_NAME_MIGRATION_DIGEST },
  { name: PROJECT_COLLABORATION_MIGRATION, version: 1, checksum: PROJECT_COLLABORATION_MIGRATION_DIGEST },
  { name: DOCUMENT_BASIS_MIGRATION, version: 1, checksum: DOCUMENT_BASIS_DIGEST },
] as const;

export interface QaMigrationReceipt {
  readonly name: string;
  readonly version: number;
  readonly checksum: string;
}

/** Fail before performing DDL against any other database, privileged role or schema. */
export async function assertQaDatabaseTarget(db: SqlClient, config: QaConfig): Promise<void> {
  const connection = await db.query<{
    database_name: string;
    user_name: string;
    superuser: boolean;
    createdb: boolean;
    createrole: boolean;
    replication: boolean;
    bypassrls: boolean;
  }>(
    "SELECT current_database() AS database_name, current_user AS user_name, " +
    "r.rolsuper AS superuser, r.rolcreatedb AS createdb, " +
    "r.rolcreaterole AS createrole, r.rolreplication AS replication, " +
    "r.rolbypassrls AS bypassrls FROM pg_roles r WHERE r.rolname=current_user",
  );
  const actual = connection.rows[0];
  if (connection.rows.length !== 1 || !actual ||
      actual.database_name !== config.databaseName ||
      actual.user_name !== config.databaseUser ||
      actual.superuser !== false || actual.createdb !== false ||
      actual.createrole !== false || actual.replication !== false ||
      actual.bypassrls !== false) throw new QaDatabaseRefusal();

  // Include views and foreign/materialized tables as well as base tables:
  // an existing non-QA schema must not silently be accepted as a fresh QA DB.
  const tables = await db.query<{ schema_name: string; table_name: string }>(
    "SELECT n.nspname AS schema_name, c.relname AS table_name " +
    "FROM pg_class c JOIN pg_namespace n ON c.relnamespace=n.oid " +
    "WHERE n.nspname NOT IN ('pg_catalog', 'pg_toast', 'information_schema') " +
    "AND n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast_temp_%' " +
    "AND c.relkind IN ('r','p','v','m','f')",
  );
  if (tables.rows.some(({ schema_name, table_name }) =>
    schema_name !== "public" || !ALLOWED_TABLES.has(table_name))) {
    throw new QaDatabaseRefusal();
  }
}

/** Apply only the checksum-pinned QA migrations, in dependency order. */
export async function applyQaMigrations(
  pool: SqlPool,
  config: QaConfig,
): Promise<readonly QaMigrationReceipt[]> {
  const db = await pool.connect();
  try {
    await assertQaDatabaseTarget(db, config);
    await applyProjectAuthorizationMigration(db);
    await applyProjectDocumentsMigration(db);
    await applyProjectCommentsMigration(db);
    await applyProjectHistoryMigration(db);
    await applyProjectIdeasMigration(db);
    await applyProjectSubtitleCopiesMigration(db);
    await applyProjectContributionReviewMigration(db);
    await applyProjectPresenterRecordingsMigration(db);
    await applyProjectDictionaryMigration(db);
    await applyProjectBuildsMigration(db);
    await applyProjectCollaborationMigration(db);
    const receipts = await db.query<{
      name: string;
      version: number;
      checksum: string;
    }>(
      "SELECT migration_name AS name, schema_version AS version, " +
      "encode(checksum,'hex') AS checksum FROM vera_schema_migrations",
    );
    if (receipts.rows.length !== EXPECTED_MIGRATIONS.length ||
        EXPECTED_MIGRATIONS.some((expected) => !receipts.rows.some((actual) =>
          actual.name === expected.name && Number(actual.version) === expected.version &&
          actual.checksum === expected.checksum))) {
      throw new QaDatabaseRefusal();
    }
    return EXPECTED_MIGRATIONS.map(({ name, version, checksum }) => ({ name, version, checksum }));
  } finally {
    db.release?.();
  }
}

export const SHARED_ALLOWED_TABLES: ReadonlySet<string> = new Set([
  ...ALLOWED_TABLES, "vera_archived_actors", "vera_archived_projects",
]);
const READ = ["SELECT"] as const;
const APPEND = ["SELECT", "INSERT"] as const;
const HEAD = ["SELECT", "INSERT", "UPDATE"] as const;
/** Deleting a comment removes its words from the log (#1351): that column only, and only as its trigger allows. */
const COMMENT_LOG = ["SELECT", "INSERT", "UPDATE(operation_json)"] as const;
type RuntimeGrant = readonly ("SELECT" | "INSERT" | "UPDATE" | "UPDATE(operation_json)" | "DELETE")[];

/** Everything the restricted Authoring login may do, table by table. A table
 * missing here gets nothing, and startup refuses any difference. */
export const SHARED_RUNTIME_GRANTS: Readonly<Record<string, RuntimeGrant>> = {
  vera_schema_migrations: READ,
  vera_archived_actors: READ,
  vera_archived_projects: READ,
  vera_project_members: READ,
  vera_project_membership_audit: READ,
  vera_script_locks: HEAD,
  vera_identity_actors: APPEND,
  vera_project_write_sessions: ["SELECT", "INSERT", "DELETE"],
  stt_projects: HEAD,
  stt_document_heads: HEAD,
  stt_document_revisions: APPEND,
  stt_project_settings: HEAD,
  stt_settings_revisions: APPEND,
  stt_project_title_mutations: APPEND,
  stt_comment_heads: HEAD,
  stt_comment_events: COMMENT_LOG,
  stt_stash_word_placements: ["SELECT", "INSERT", "DELETE"],
  stt_document_checkpoints: APPEND,
  stt_checkpoint_approvals: APPEND,
  stt_document_restores: APPEND,
  stt_idea_heads: HEAD,
  stt_idea_revisions: APPEND,
  stt_ideas_mutation_receipts: APPEND,
  stt_subtitle_copy_heads: HEAD,
  stt_subtitle_copy_revisions: APPEND,
  stt_contribution_review: HEAD,
  stt_contribution_review_requests: APPEND,
  stt_presenter_recordings: APPEND,
  stt_presenter_analyses: APPEND,
  stt_presenter_analysis_recordings: APPEND,
  stt_presenter_takes: APPEND,
  stt_presenter_readings: APPEND,
  stt_prompter_exports: APPEND,
  stt_project_dictionary_words: ["SELECT", "INSERT", "DELETE"],
  stt_build_pairing_offers: HEAD,
  stt_project_build_agents: HEAD,
  stt_build_submissions: APPEND,
  stt_build_source_pins: APPEND,
  stt_build_dispatches: HEAD,
  stt_build_events: APPEND,
  stt_build_evidence: APPEND,
  stt_build_requests: HEAD,
  stt_update_plans: APPEND,
  stt_update_plan_observations: HEAD,
  stt_build_preflight_refusals: APPEND,
  stt_project_latest_music_warnings: HEAD,
  stt_build_bar_results: APPEND,
  stt_resolve_checks: APPEND,
  stt_resolve_computers: HEAD,
  stt_resolve_items: HEAD,
  stt_live_heads: HEAD,
  stt_live_updates: APPEND,
  stt_live_clients: APPEND,
  stt_live_materializations: APPEND,
};
export const SHARED_EXPECTED_MIGRATIONS = [
  ...EXPECTED_MIGRATIONS,
  { name: SHARED_CATALOG_MIGRATION_NAME, version: 3, checksum: SHARED_CATALOG_MIGRATION_DIGEST },
  { name: SHARED_DICTIONARY_MIGRATION_NAME, version: 4, checksum: SHARED_DICTIONARY_MIGRATION_DIGEST },
] as const;

export class SharedDatabaseRefusal extends Error {
  override readonly name = "SharedDatabaseRefusal";
  constructor() { super("unsafe shared catalog database target or migration state"); }
}

async function verifySharedReceipts(db: SqlClient): Promise<readonly QaMigrationReceipt[]> {
  const { rows } = await db.query<QaMigrationReceipt>(
    "SELECT migration_name AS name,schema_version AS version,encode(checksum,'hex') AS checksum " +
    "FROM stt_authoring.vera_schema_migrations",
  );
  if (rows.length !== SHARED_EXPECTED_MIGRATIONS.length ||
      SHARED_EXPECTED_MIGRATIONS.some(expected => !rows.some(actual =>
        actual.name === expected.name && Number(actual.version) === expected.version &&
        actual.checksum === expected.checksum))) throw new SharedDatabaseRefusal();
  return SHARED_EXPECTED_MIGRATIONS;
}

/**
 * Runtime is not a migration owner. Verify the dedicated schema, role and
 * checksum receipts without DDL; do not relax the isolated QA target guard.
 * The offline promotion manifest additionally pins the complete catalog ACL,
 * trigger/function definitions and recovery state before real activation.
 */
export async function assertSharedDatabaseTarget(db: SqlClient, config: SharedCatalogConfig): Promise<void> {
  const { rows: identities } = await db.query<{ safe: boolean }>(
    "SELECT (current_database()=$1 AND current_user='vera_authoring_runtime' " +
    "AND session_user=current_user AND (SELECT oid::text FROM pg_catalog.pg_database WHERE datname=current_database())=$2 " +
    "AND (SELECT system_identifier::text FROM pg_catalog.pg_control_system())=$3 " +
    "AND NOT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole " +
    "OR r.rolreplication OR r.rolbypassrls OR r.rolinherit) AND r.rolcanlogin " +
    "AND NOT EXISTS (SELECT 1 FROM pg_auth_members WHERE member=r.oid) " +
    "AND NOT EXISTS (SELECT 1 FROM pg_database WHERE datname=current_database() AND datdba=r.oid) " +
    "AND NOT has_database_privilege(current_database(),'CREATE,TEMP') " +
    "AND current_setting('search_path')='pg_catalog, stt_authoring, pg_temp' " +
    "AND has_schema_privilege('public','USAGE') AND has_schema_privilege('stt_authoring','USAGE') " +
    "AND NOT has_schema_privilege('public','CREATE') AND NOT has_schema_privilege('stt_authoring','CREATE') " +
    "AND (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='public')='vera_catalog_owner' " +
    "AND (SELECT pg_get_userbyid(nspowner) FROM pg_namespace WHERE nspname='stt_authoring')='vera_authoring_owner') AS safe " +
    "FROM pg_roles r WHERE r.rolname=current_user", [config.databaseName, config.databaseOid, config.systemIdentifier],
  );
  if (config.deploymentMode !== "shared-catalog" || config.databaseUser !== "vera_authoring_runtime" ||
      identities.length !== 1 || identities[0]?.safe !== true) throw new SharedDatabaseRefusal();
  const { rows: tables } = await db.query<{ schema_name: string; table_name: string; owner: string }>(
    "SELECT n.nspname AS schema_name,c.relname AS table_name,pg_get_userbyid(c.relowner) AS owner " +
    "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace " +
    "WHERE n.nspname NOT IN ('pg_catalog','pg_toast','information_schema') " +
    "AND n.nspname NOT LIKE 'pg_temp_%' AND n.nspname NOT LIKE 'pg_toast_temp_%' " +
    "AND c.relkind IN ('r','p','v','m','f')",
  );
  const authoring = tables.filter(t => t.schema_name === "stt_authoring");
  if (authoring.length !== SHARED_ALLOWED_TABLES.size ||
      authoring.some(t => t.owner !== "vera_authoring_owner" || !SHARED_ALLOWED_TABLES.has(t.table_name)) ||
      tables.some(t => t.schema_name !== "stt_authoring" &&
        (t.schema_name !== "public" || SHARED_ALLOWED_TABLES.has(t.table_name)))) throw new SharedDatabaseRefusal();

  const { rows: catalogGrants } = await db.query<{ table_name: string; column_name: string; readable: boolean; writable: boolean }>(
    "SELECT c.relname AS table_name,a.attname AS column_name,has_column_privilege(c.oid,a.attnum,'SELECT') AS readable," +
    "has_column_privilege(c.oid,a.attnum,'INSERT,UPDATE,REFERENCES') OR " +
    "has_table_privilege(c.oid,'DELETE,TRUNCATE,TRIGGER') AS writable " +
    "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace " +
    "JOIN pg_attribute a ON a.attrelid=c.oid AND a.attnum>0 AND NOT a.attisdropped " +
    "WHERE n.nspname='public' AND c.relkind IN ('r','p','v','m','f')",
  );
  const expectedRead = new Set([
    "users.id", "users.admission_disabled", "users.admission_generation", "users.handle", "users.display_name",
    "projects.id", "projects.name", "projects.version", "projects.state", "project_members.project_id", "project_members.user_id", "project_members.role", "project_members.version",
  ]);
  for (const column of catalogGrants) {
    const name = column.table_name + "." + column.column_name;
    if (column.writable || column.readable !== expectedRead.has(name)) throw new SharedDatabaseRefusal();
    expectedRead.delete(name);
  }
  if (expectedRead.size) throw new SharedDatabaseRefusal();
  const { rows: localGrants } = await db.query<{ table_name: string; readable: boolean; insertable: boolean; updatable: string | null; deletable: boolean; extra: boolean }>(
    "SELECT c.relname AS table_name,has_table_privilege(c.oid,'SELECT') AS readable," +
    "has_any_column_privilege(c.oid,'INSERT') AS insertable,CASE WHEN has_table_privilege(c.oid,'UPDATE') THEN 'UPDATE' " +
    "ELSE 'UPDATE('||(SELECT string_agg(a.attname,',' ORDER BY a.attnum) FROM pg_attribute a WHERE a.attrelid=c.oid AND a.attnum>0 " +
    "AND NOT a.attisdropped AND has_column_privilege(c.oid,a.attnum,'UPDATE'))||')' END AS updatable," +
    "has_table_privilege(c.oid,'DELETE') AS deletable," +
    "has_table_privilege(c.oid,'TRUNCATE,TRIGGER') OR has_any_column_privilege(c.oid,'REFERENCES') AS extra " +
    "FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='stt_authoring' AND c.relkind='r'",
  );
  if (localGrants.length !== SHARED_ALLOWED_TABLES.size || localGrants.some(g => {
    const allowed: RuntimeGrant = SHARED_RUNTIME_GRANTS[g.table_name] ?? [];
    return g.extra || g.readable !== allowed.includes("SELECT") || g.insertable !== allowed.includes("INSERT") ||
      g.updatable !== (allowed.find(grant => grant.startsWith("UPDATE")) ?? null) || g.deletable !== allowed.includes("DELETE");
  })) throw new SharedDatabaseRefusal();
  const { rows: lockFunctions } = await db.query<{ name: string; safe: boolean }>(
    "SELECT p.proname AS name,(pg_get_userbyid(p.proowner)='vera_catalog_lock_owner' AND p.prosecdef " +
    "AND p.provolatile='v' AND p.proconfig=ARRAY['search_path=pg_catalog, pg_temp'] " +
    "AND NOT EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl,acldefault('f',p.proowner))) a WHERE a.grantee=0 AND a.privilege_type='EXECUTE')) AS safe " +
    "FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace " +
    "WHERE n.nspname='public' AND p.prosecdef AND has_function_privilege(p.oid,'EXECUTE')",
  );
  const lockNames = new Set(["lock_authoring_membership", "lock_authoring_memberships"]);
  if (lockFunctions.length !== 2 || lockFunctions.some(f => !f.safe || !lockNames.delete(f.name))) {
    throw new SharedDatabaseRefusal();
  }
  // The exact argument types must also match, not merely the function names.
  const { rows: signatures } = await db.query<{ safe: boolean }>(
    "SELECT has_function_privilege('public.lock_authoring_membership(uuid,uuid)','EXECUTE') AND " +
    "has_function_privilege('public.lock_authoring_memberships(uuid,uuid[])','EXECUTE') AS safe",
  );
  if (signatures[0]?.safe !== true) throw new SharedDatabaseRefusal();
  await verifySharedReceipts(db);
}

export async function verifySharedCatalogStartup(pool: SqlPool, config: SharedCatalogConfig): Promise<readonly QaMigrationReceipt[]> {
  const db = await pool.connect();
  try {
    await assertSharedDatabaseTarget(db, config);
    return SHARED_EXPECTED_MIGRATIONS;
  } finally { db.release?.(); }
}

/** Offline migration only on a dedicated, already provisioned schema.
 * Existing Authoring objects may have been restored into that schema before
 * this call. Never run these DDL steps from the restricted runtime login. */
export async function applySharedAuthoringMigrations(db: SqlClient): Promise<readonly QaMigrationReceipt[]> {
  const { rows } = await db.query<{ safe: boolean }>(
    "SELECT (session_user='vera_authority_maintenance' AND current_user='vera_authoring_owner' " +
    "AND current_setting('search_path')='stt_authoring, pg_catalog, pg_temp') AS safe",
  );
  if (rows[0]?.safe !== true) throw new SharedDatabaseRefusal();
  await applyProjectAuthorizationMigration(db);
  await applyProjectDocumentsMigration(db);
  await applyProjectCommentsMigration(db);
  await applyProjectHistoryMigration(db);
  await applyProjectIdeasMigration(db);
  await applyProjectSubtitleCopiesMigration(db);
  await applyProjectContributionReviewMigration(db);
  await applyProjectPresenterRecordingsMigration(db);
  await applyProjectDictionaryMigration(db);
  await applyProjectBuildsMigration(db);
  await applyProjectCollaborationMigration(db);
  await applySharedCatalogMigration(db);
  await applySharedDictionaryMigration(db);
  await applySharedRuntimeGrants(db);
  return await verifySharedReceipts(db);
}

/** Reset the Authoring login to exactly the table above. Runs as the schema
 * owner in the offline migration, so a restore or update cannot leave a grant behind. */
async function applySharedRuntimeGrants(db: SqlClient): Promise<void> {
  await db.query("BEGIN");
  try {
    // Shared catalog 003 predates this table. Install its guards on upgrades too.
    await db.query("CREATE OR REPLACE TRIGGER vera_shared_project_archive_guard BEFORE INSERT OR UPDATE OR DELETE " +
      "ON stt_authoring.stt_prompter_exports FOR EACH ROW " +
      "EXECUTE FUNCTION stt_authoring.vera_shared_project_archive_guard('project_id')");
    await db.query("CREATE OR REPLACE TRIGGER vera_shared_no_truncate BEFORE TRUNCATE " +
      "ON stt_authoring.stt_prompter_exports FOR EACH STATEMENT " +
      "EXECUTE FUNCTION stt_authoring.vera_shared_archive_immutable()");
    await db.query("REVOKE ALL ON SCHEMA stt_authoring FROM PUBLIC");
    await db.query("REVOKE ALL ON ALL TABLES IN SCHEMA stt_authoring FROM PUBLIC,vera_authoring_runtime");
    await db.query("REVOKE ALL ON ALL SEQUENCES IN SCHEMA stt_authoring FROM PUBLIC,vera_authoring_runtime");
    await db.query("REVOKE ALL ON ALL FUNCTIONS IN SCHEMA stt_authoring FROM PUBLIC,vera_authoring_runtime");
    // Shared catalog 003 predates Update plans. Guard fresh installs and upgrades.
    for (const table of ["stt_update_plans", "stt_update_plan_observations"]) {
      await db.query("CREATE OR REPLACE TRIGGER vera_shared_project_archive_guard BEFORE INSERT OR UPDATE OR DELETE " +
        "ON stt_authoring." + table + " FOR EACH ROW " +
        "EXECUTE FUNCTION stt_authoring.vera_shared_project_archive_guard('project_id')");
      await db.query("CREATE OR REPLACE TRIGGER vera_shared_no_truncate BEFORE TRUNCATE " +
        "ON stt_authoring." + table + " FOR EACH STATEMENT " +
        "EXECUTE FUNCTION stt_authoring.vera_shared_archive_immutable()");
    }
    await db.query("GRANT USAGE ON SCHEMA stt_authoring TO vera_authoring_runtime");
    for (const [table, grants] of Object.entries(SHARED_RUNTIME_GRANTS)) {
      await db.query("GRANT " + grants.join(",") + " ON stt_authoring." + table + " TO vera_authoring_runtime");
    }
    await db.query("COMMIT");
  } catch (error) {
    await db.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}
