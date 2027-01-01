import { beforeEach, describe, expect, it, vi } from "vitest";

const migrations = vi.hoisted(() => ({
  auth: vi.fn(), docs: vi.fn(), comments: vi.fn(), history: vi.fn(), ideas: vi.fn(), subtitle: vi.fn(), contribution: vi.fn(), presenter: vi.fn(), dictionary: vi.fn(), builds: vi.fn(), collaboration: vi.fn(),
}));
vi.mock("@vera/project-authorization", async (importOriginal) => ({
  ...await importOriginal<object>(),
  applyProjectAuthorizationMigration: migrations.auth,
}));
vi.mock("@vera/project-documents", async (importOriginal) => ({
  ...await importOriginal<object>(),
  applyProjectDocumentsMigration: migrations.docs,
  applyProjectCommentsMigration: migrations.comments,
  applyProjectHistoryMigration: migrations.history,
  applyProjectIdeasMigration: migrations.ideas,
  applyProjectSubtitleCopiesMigration: migrations.subtitle,
  applyProjectContributionReviewMigration: migrations.contribution,
  applyProjectPresenterRecordingsMigration: migrations.presenter,
  applyProjectDictionaryMigration: migrations.dictionary,
}));
vi.mock("@vera/project-builds", async (importOriginal) => ({
  ...await importOriginal<object>(),
  applyProjectBuildsMigration: migrations.builds,
}));

vi.mock("@vera/project-collaboration", async (importOriginal) => ({
  ...await importOriginal<object>(),
  applyProjectCollaborationMigration: migrations.collaboration,
}));

import { MIGRATION_DIGEST, MIGRATION_NAME, RESEARCHER_ROLE_MIGRATION, RESEARCHER_ROLE_MIGRATION_DIGEST, SCRIPT_LOCK_MIGRATION, SCRIPT_LOCK_MIGRATION_DIGEST, type SqlClient, type SqlPool } from "@vera/project-authorization";
import { DOCUMENT_BASIS_MIGRATION, DOCUMENT_BASIS_DIGEST, PROJECT_COLLABORATION_MIGRATION, PROJECT_COLLABORATION_MIGRATION_DIGEST } from "@vera/project-collaboration";
import { PROJECT_DOCUMENTS_MIGRATION, PROJECT_DOCUMENTS_MIGRATION_DIGEST,
  PROJECT_COMMENT_DELETION_MIGRATION, PROJECT_COMMENT_DELETION_MIGRATION_DIGEST,
  STASH_WORD_PLACEMENTS_MIGRATION, STASH_WORD_PLACEMENTS_DIGEST,
  PROJECT_COMMENTS_MIGRATION, PROJECT_COMMENTS_MIGRATION_DIGEST } from "@vera/project-documents";
import { PROJECT_HISTORY_MIGRATION, PROJECT_HISTORY_MIGRATION_DIGEST,
  PROJECT_IDEAS_MIGRATION, PROJECT_IDEAS_MIGRATION_DIGEST } from "@vera/project-documents";
import { PROJECT_SUBTITLE_COPIES_MIGRATION, PROJECT_SUBTITLE_COPIES_MIGRATION_DIGEST } from "@vera/project-documents";
import { PROJECT_CONTRIBUTION_REVIEW_MIGRATION, PROJECT_CONTRIBUTION_REVIEW_MIGRATION_DIGEST } from "@vera/project-documents";
import { PROJECT_VERSION_STORAGE_MIGRATION, PROJECT_VERSION_STORAGE_MIGRATION_DIGEST } from "@vera/project-documents";
import { PROJECT_PRESENTER_RECORDINGS_MIGRATION, PROJECT_PRESENTER_RECORDINGS_MIGRATION_DIGEST } from "@vera/project-documents";
import { PROJECT_PROMPTER_EXPORTS_MIGRATION, PROJECT_PROMPTER_EXPORTS_MIGRATION_DIGEST } from "@vera/project-documents";
import { PROJECT_PROMPTER_EXPORT_RECEIPTS_MIGRATION, PROJECT_PROMPTER_EXPORT_RECEIPTS_MIGRATION_DIGEST } from "@vera/project-documents";
import { PROJECT_DICTIONARY_MIGRATION, PROJECT_DICTIONARY_MIGRATION_DIGEST } from "@vera/project-documents";
import { PROJECT_BUILDS_MIGRATION, PROJECT_BUILDS_MIGRATION_DIGEST,
  BUILD_REFUSALS_MIGRATION, BUILD_REFUSALS_MIGRATION_DIGEST,
  BUILD_BAR_RESULTS_MIGRATION, BUILD_BAR_RESULTS_MIGRATION_DIGEST,
  BUILD_REQUESTS_MIGRATION, BUILD_REQUESTS_MIGRATION_DIGEST,
  BUILD_REQUEST_EMAIL_MIGRATION, BUILD_REQUEST_EMAIL_MIGRATION_DIGEST,
  UPDATE_PLANS_MIGRATION, UPDATE_PLANS_MIGRATION_DIGEST,
  UPDATE_APPLY_MIGRATION, UPDATE_APPLY_MIGRATION_DIGEST,
  PARTIAL_PROJECT_NAME_MIGRATION, PARTIAL_PROJECT_NAME_MIGRATION_DIGEST,
  CATALOG_CREDENTIAL_MIGRATION, CATALOG_CREDENTIAL_MIGRATION_DIGEST,
  PRODUCTION_NOTES_MIGRATION, PRODUCTION_NOTES_MIGRATION_DIGEST,
  FROZEN_BUILD_SOURCE_MIGRATION, FROZEN_BUILD_SOURCE_MIGRATION_DIGEST,
  SUBMITTER_ACCESS_MIGRATION, SUBMITTER_ACCESS_MIGRATION_DIGEST,
  LATEST_MUSIC_WARNINGS_MIGRATION, LATEST_MUSIC_WARNINGS_MIGRATION_DIGEST,
  RESOLVE_INVENTORY_MIGRATION, RESOLVE_INVENTORY_MIGRATION_DIGEST } from "@vera/project-builds";

import { applyQaMigrations, assertQaDatabaseTarget, QaDatabaseRefusal } from "../src/migrate.js";
import type { QaConfig } from "../src/qa-config.js";

const config = {
  databaseName: "vera_stt_qa_sandbox",
  databaseUser: "qa_actor",
} as QaConfig;
const user = {
  database_name: "vera_stt_qa_sandbox", user_name: "qa_actor", superuser: false,
  createdb: false, createrole: false, replication: false, bypassrls: false,
};
const receipts = [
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
];

function harness(args: { user?: typeof user; tables?: { schema_name: string; table_name: string }[];
  receipts?: typeof receipts } = {}) {
  const release = vi.fn();
  const query = vi.fn((sql: string) => {
    if (sql.includes("current_database()")) return Promise.resolve({ rows: [args.user ?? user] });
    if (sql.includes("FROM pg_class")) return Promise.resolve({ rows: args.tables ?? [] });
    if (sql.includes("FROM vera_schema_migrations")) return Promise.resolve({ rows: args.receipts ?? receipts });
    throw new Error(`unrecognized fake SQL: ${sql}`);
  });
  const client = { query, release } as unknown as SqlClient;
  const pool: SqlPool = { connect: vi.fn().mockResolvedValue(client) };
  return { client, pool, query, release };
}

describe("QA target preflight and ordered migrations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    migrations.auth.mockResolvedValue(undefined);
    migrations.docs.mockResolvedValue(undefined);
    migrations.comments.mockResolvedValue(undefined);
    migrations.history.mockResolvedValue(undefined);
    migrations.ideas.mockResolvedValue(undefined);
    migrations.subtitle.mockResolvedValue(undefined);
    migrations.contribution.mockResolvedValue(undefined);
    migrations.presenter.mockResolvedValue(undefined);
    migrations.dictionary.mockResolvedValue(undefined);
    migrations.builds.mockResolvedValue(undefined);
    migrations.collaboration.mockResolvedValue(undefined);
  });

  it("checks identity and all preexisting tables before any DDL", async () => {
    const h = harness({ tables: [
      { schema_name: "public", table_name: "vera_project_members" },
      { schema_name: "public", table_name: "stt_document_heads" },
      { schema_name: "public", table_name: "stt_comment_heads" },
      { schema_name: "public", table_name: "stt_comment_events" },
      { schema_name: "public", table_name: "stt_document_checkpoints" },
      { schema_name: "public", table_name: "stt_checkpoint_approvals" },
      { schema_name: "public", table_name: "stt_document_restores" },
      { schema_name: "public", table_name: "stt_idea_heads" },
      { schema_name: "public", table_name: "stt_idea_revisions" },
      { schema_name: "public", table_name: "stt_ideas_mutation_receipts" },
      { schema_name: "public", table_name: "stt_subtitle_copy_heads" },
      { schema_name: "public", table_name: "stt_subtitle_copy_revisions" },
      { schema_name: "public", table_name: "stt_contribution_review" },
      { schema_name: "public", table_name: "stt_contribution_review_requests" },
      { schema_name: "public", table_name: "stt_presenter_readings" },
      { schema_name: "public", table_name: "stt_project_dictionary_words" },
    ] });
    await expect(assertQaDatabaseTarget(h.client, config)).resolves.toBeUndefined();
    expect(h.query).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["wrong database", { database_name: "postgres" }],
    ["wrong role", { user_name: "postgres" }],
    ["superuser", { superuser: true }],
    ["createdb", { createdb: true }],
    ["createrole", { createrole: true }],
    ["replication", { replication: true }],
    ["bypassrls", { bypassrls: true }],
  ])("refuses %s before migrations", async (_name, replacement) => {
    const h = harness({ user: { ...user, ...replacement } });
    await expect(applyQaMigrations(h.pool, config)).rejects.toThrow(QaDatabaseRefusal);
    expect(migrations.auth).not.toHaveBeenCalled();
    expect(migrations.docs).not.toHaveBeenCalled();
    expect(migrations.comments).not.toHaveBeenCalled();
    expect(migrations.history).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledOnce();
  });

  it("refuses non-service and Research tables or schemas", async () => {
    for (const table of [
      { schema_name: "public", table_name: "research_clips" },
      { schema_name: "research", table_name: "stt_projects" },
      { schema_name: "public", table_name: "stt_comment_notifications" },
      { schema_name: "public", table_name: "stt_document_restore_unsafe" },
      { schema_name: "public", table_name: "stt_idea_unverified" },
    ]) {
      const h = harness({ tables: [table] });
      await expect(applyQaMigrations(h.pool, config)).rejects.toThrow(QaDatabaseRefusal);
    }
    expect(migrations.auth).not.toHaveBeenCalled();
  });

  it("runs auth before documents on a single held client, then verifies exact checksums", async () => {
    const calls: string[] = [];
    migrations.auth.mockImplementation((db: SqlClient) => {
      calls.push("auth"); expect(db).toBe(h.client);
      return Promise.resolve();
    });
    migrations.docs.mockImplementation((db: SqlClient) => {
      calls.push("docs"); expect(db).toBe(h.client);
      return Promise.resolve();
    });
    migrations.comments.mockImplementation((db: SqlClient) => {
      calls.push("comments"); expect(db).toBe(h.client);
      return Promise.resolve();
    });
    migrations.history.mockImplementation((db: SqlClient) => {
      calls.push("history"); expect(db).toBe(h.client);
      return Promise.resolve();
    });
    migrations.ideas.mockImplementation((db: SqlClient) => {
      calls.push("ideas"); expect(db).toBe(h.client);
      return Promise.resolve();
    });
    migrations.subtitle.mockImplementation((db: SqlClient) => {
      calls.push("subtitle"); expect(db).toBe(h.client);
      return Promise.resolve();
    });
    migrations.contribution.mockImplementation((db: SqlClient) => {
      calls.push("contribution"); expect(db).toBe(h.client);
      return Promise.resolve();
    });
    migrations.presenter.mockImplementation((db: SqlClient) => {
      calls.push("presenter"); expect(db).toBe(h.client);
      return Promise.resolve();
    });
    migrations.dictionary.mockImplementation((db: SqlClient) => {
      calls.push("dictionary"); expect(db).toBe(h.client);
      return Promise.resolve();
    });
    migrations.builds.mockImplementation((db: SqlClient) => {
      calls.push("builds"); expect(db).toBe(h.client);
      return Promise.resolve();
    });
    const h = harness();
    expect(await applyQaMigrations(h.pool, config)).toEqual(receipts);
    expect(calls).toEqual(["auth", "docs", "comments", "history", "ideas", "subtitle", "contribution", "presenter", "dictionary", "builds"]);
    expect(h.query.mock.calls.map(([sql]) => sql.includes("FROM vera_schema_migrations")))
      .toEqual([false, false, true]);
    expect(h.release).toHaveBeenCalledOnce();
  });

  it("fails shut on bad or extra migration receipts", async () => {
    for (const changed of [
      receipts.map((row) => row.name === PROJECT_HISTORY_MIGRATION ?
        { ...row, checksum: "0".repeat(64) } : row),
      receipts.map((row) => row.name === PROJECT_HISTORY_MIGRATION ?
        { ...row, version: 99 } : row),
      receipts.map((row) => row.name === PROJECT_IDEAS_MIGRATION ?
        { ...row, checksum: "0".repeat(64) } : row),
      receipts.map((row) => row.name === PROJECT_SUBTITLE_COPIES_MIGRATION ?
        { ...row, checksum: "0".repeat(64) } : row),
      receipts.filter((row) => row.name !== RESEARCHER_ROLE_MIGRATION),
      receipts.map((row) => row.name === RESEARCHER_ROLE_MIGRATION ?
        { ...row, checksum: "0".repeat(64) } : row),
      receipts.filter((row) => row.name !== PROJECT_IDEAS_MIGRATION),
      receipts.filter((row) => row.name !== PROJECT_SUBTITLE_COPIES_MIGRATION),
      receipts.filter((row) => row.name !== PROJECT_DICTIONARY_MIGRATION),
      receipts.map((row) => row.name === PROJECT_DICTIONARY_MIGRATION ?
        { ...row, checksum: "0".repeat(64) } : row),
      receipts.map((row) => row.name === PROJECT_DICTIONARY_MIGRATION ?
        { ...row, version: 7 } : row),
      [receipts[0]!],
      [...receipts, { name: "unexpected", version: 1, checksum: "c".repeat(64) }],
    ]) {
      const h = harness({ receipts: changed });
      await expect(applyQaMigrations(h.pool, config)).rejects.toThrow(QaDatabaseRefusal);
      expect(h.release).toHaveBeenCalledOnce();
    }
  });

  it("does not start docs on an auth failure and always releases the client", async () => {
    migrations.auth.mockRejectedValueOnce(new Error("checksum refused"));
    const h = harness();
    await expect(applyQaMigrations(h.pool, config)).rejects.toThrow("checksum refused");
    expect(migrations.docs).not.toHaveBeenCalled();
    expect(migrations.comments).not.toHaveBeenCalled();
    expect(migrations.history).not.toHaveBeenCalled();
    expect(migrations.ideas).not.toHaveBeenCalled();
    expect(migrations.builds).not.toHaveBeenCalled();
    expect(h.release).toHaveBeenCalledOnce();
  });
});
