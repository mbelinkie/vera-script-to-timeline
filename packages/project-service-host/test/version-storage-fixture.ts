import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { PrincipalRef } from "@vera/contracts";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { applyProjectAuthorizationMigration, ProjectAuthorizationService, type SqlClient, type SqlPool } from "@vera/project-authorization";
import { applyProjectBuildsMigration } from "@vera/project-builds";
import { applyProjectCollaborationMigration, ProjectCollaborationService, ContributionEvidenceReader } from "@vera/project-collaboration";
import { applyProjectCommentsMigration, applyProjectHistoryMigration, applyProjectIdeasMigration, applyProjectPresenterRecordingsMigration,
  applyProjectSubtitleCopiesMigration, checkedDocument, packVersion, PROJECT_DOCUMENTS_MIGRATION, PROJECT_DOCUMENTS_MIGRATION_DIGEST,
  ProjectDocumentService, SavedVersions, STORED_VERSION_COLUMNS, type StoredVersion } from "@vera/project-documents";
import pg from "pg";

import { applyQaMigrations } from "../src/migrate.js";
import type { QaConfig } from "../src/qa-config.js";
import type { DisposablePostgres } from "./disposable-postgres.js";

const OWNER = "version_owner";

/** Repeatable random numbers, so a failing run can be run again. */
export function seeded(seed: number): () => number {
  return () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };
}

const WORDS = "harbor gate dawn ferry crew bell caretaker notebook émigré naïve Köln 東京 🎬 “quoted” line\u2028break back\\slash".split(" ");
const sentence = (random: () => number, words: number): string =>
  Array.from({ length: words }, () => WORDS[Math.floor(random() * WORDS.length)]!).join(" ");

export function row(text: string): NarrationBlockV2 {
  const id = randomUUID();
  return { type: "narration", id, orderKey: `row-${id}`, text, version: 1,
    tokens: [...text.matchAll(/\S+/gu)].map((match) => ({ id: randomUUID(), value: match[0],
      startOffset: match.index, endOffset: match.index + match[0].length })),
    primaryVisualSequence: { id: randomUUID(), version: 1, slots: [{ id: randomUUID(), kind: "content",
      relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1 }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [] };
}

export function script(projectId: string, random: () => number, rows: number): ScriptDocumentV2 {
  return { schemaVersion: "script-document/v2", id: randomUUID(), projectId, title: "Version storage",
    activeDraft: { blocks: Array.from({ length: rows }, () => row(sentence(random, 25))), supportingItems: [] },
    ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"0".repeat(64)}` };
}

/** One random change: mostly typing, sometimes a new, removed or moved row, rarely a very large paste. */
export function randomEdit(before: ScriptDocumentV2, random: () => number): ScriptDocumentV2 {
  const next = structuredClone(before), { blocks } = next.activeDraft;
  const at = Math.floor(random() * blocks.length), kind = random();
  if (kind < 0.03) blocks.splice(at, 0, ...Array.from({ length: 30 }, () => row(sentence(random, 40))));
  else if (kind < 0.12) blocks.splice(at, 0, row(sentence(random, 12)));
  else if (kind < 0.2 && blocks.length > 20) blocks.splice(at, 1);
  else if (kind < 0.27) blocks.push(...blocks.splice(at, 1));
  else if (kind < 0.32) next.title = sentence(random, 4).trim();
  else if (kind < 0.33) blocks.reverse();
  else {
    const old = blocks[at];
    if (old?.type === "narration") blocks[at] = { ...row(`${old.text} ${sentence(random, 1 + Math.floor(random() * 5))}`), id: old.id };
    else blocks.push(row(sentence(random, 5)));
  }
  return next;
}

/** One word typed at the end of a row: far smaller than the script, so it is always stored as a difference. */
export function typeWord(before: ScriptDocumentV2, at: number, word: string): ScriptDocumentV2 {
  const next = structuredClone(before), old = next.activeDraft.blocks[at];
  if (old?.type !== "narration") throw new Error("expected narration");
  const startOffset = old.text.length + 1;
  next.activeDraft.blocks[at] = { ...old, text: `${old.text} ${word}`, version: old.version + 1,
    tokens: [...old.tokens, { id: randomUUID(), value: word, startOffset, endOffset: startOffset + word.length }] };
  return next;
}

export async function openVersions(postgres: DisposablePostgres, database: string) {
  const config = { deploymentMode: "development-qa", databaseUrl: postgres.url(OWNER, database),
    databaseName: database, databaseUser: OWNER } as QaConfig;
  const backend = new pg.Pool({ connectionString: config.databaseUrl, max: 5 });
  // The crash test cuts connections while they are in use; the product's own pool only listens to idle ones.
  backend.on("connect", (client) => { client.on("error", () => undefined); });
  backend.on("error", () => undefined);
  const pool: SqlPool = { connect: async () => {
    const client = await backend.connect();
    return { query: async <R>(sql: string, values?: readonly unknown[]) => ({ rows: (await client.query(sql, values ? [...values] : [])).rows as R[] }),
      release: () => { client.release(); } };
  } };
  const auth = new ProjectAuthorizationService(pool), documents = new ProjectDocumentService(pool, auth);
  const collaboration = new ProjectCollaborationService(pool, auth, documents, { materializeDelayMs: 2 ** 30 });
  const operator = new pg.Client({ connectionString: postgres.url("operator", database) });
  operator.on("error", () => undefined); // The crash test ends this connection on purpose.
  await operator.connect();
  return { config, pool, auth, documents, collaboration, operator,
    evidence: new ContributionEvidenceReader(auth, new Uint8Array(32).fill(3)),
    migrate: async () => await applyQaMigrations(pool, config),
    actor: async () => await auth.resolveActor({ issuer: "urn:vera:test", subject: "writer" }),
    inTransaction: async <T>(work: (db: SqlClient) => Promise<T>): Promise<T> => {
      const db = await pool.connect();
      try {
        await db.query("BEGIN");
        try { return await work(db); } finally { await db.query("ROLLBACK"); }
      } finally { db.release?.(); }
    },
    close: async () => { await collaboration.close(); await operator.end().catch(() => undefined); await backend.end(); } };
}
export type Versions = Awaited<ReturnType<typeof openVersions>>;

export async function createDatabase(postgres: DisposablePostgres, database: string, template?: string): Promise<void> {
  const admin = new pg.Client({ connectionString: postgres.url("operator", "postgres") });
  await admin.connect();
  try {
    await admin.query(`DO $$ BEGIN CREATE ROLE ${OWNER} LOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
    await admin.query(`CREATE DATABASE ${database} OWNER ${OWNER}` + (template ? ` TEMPLATE ${template}` : ""));
  } finally { await admin.end(); }
}

const DOCUMENTS_SQL = readFileSync(new URL("../../project-documents/migrations/001_stt_projects_documents.sql", import.meta.url), "utf8");
/** Every migration before #2031's, in the order the previous release ran them. The documents migration is written out
 * because this release's own function also adds the new columns. */
export async function migrateAsBefore(db: SqlClient): Promise<void> {
  await applyProjectAuthorizationMigration(db);
  await db.query(DOCUMENTS_SQL);
  await db.query("INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES($1,1,decode($2,'hex'))",
    [PROJECT_DOCUMENTS_MIGRATION, PROJECT_DOCUMENTS_MIGRATION_DIGEST]);
  await applyProjectCommentsMigration(db);
  await applyProjectHistoryMigration(db);
  await applyProjectIdeasMigration(db);
  await applyProjectSubtitleCopiesMigration(db);
  await applyProjectPresenterRecordingsMigration(db);
  await applyProjectBuildsMigration(db);
  await applyProjectCollaborationMigration(db);
}

/** Save exactly as VERA did before #2031: the whole text, in the revision and in the head. */
export async function saveAsBefore(h: Versions, projectId: string, actor: PrincipalRef, document: ScriptDocumentV2): Promise<string> {
  const { documentJson: text, digest } = checkedDocument(document, projectId);
  await h.operator.query("WITH head AS (UPDATE stt_document_heads SET revision=revision+1,document_json=$2,content_digest=$3" +
    " WHERE project_id=$1 RETURNING *) INSERT INTO stt_document_revisions(project_id,revision,document_id,expected_revision," +
    "actor_id,client_mutation_id,request_digest,content_digest,document_json) SELECT project_id,revision,document_id," +
    "revision-1,$4,$5,$3,$3,$2 FROM head", [projectId, text, digest, actor.principalId, randomUUID()]);
  return text;
}

/** Test databases only: store a history again with a full copy every `every` versions, whichever forms it was saved in.
 * Returns how many versions are then differences. */
export async function packHistory(h: Versions, projectId: string, every: number): Promise<number> {
  const rows = await h.inTransaction(async (db) => {
    const stored = await db.query<StoredVersion & { revision: string }>("SELECT r.revision::text AS revision," + STORED_VERSION_COLUMNS +
      " FROM stt_document_revisions r WHERE r.project_id=$1 ORDER BY r.revision", [projectId]);
    const versions = new SavedVersions(db, projectId), opened = [];
    for (const version of stored.rows) opened.push(await versions.open(version));
    return opened;
  });
  let base = rows[0]!, packed = 0;
  await h.operator.query("ALTER TABLE stt_document_revisions DISABLE TRIGGER USER");
  for (const [index, version] of rows.entries()) {
    const delta = index % every === 0 ? undefined : packVersion(version.document_json, base.document_json, version.content_digest);
    if (!delta) {
      if (version.base_revision !== null) await h.operator.query("UPDATE stt_document_revisions SET document_json=$3,document_delta=NULL," +
        "base_revision=NULL WHERE project_id=$1 AND revision=$2", [projectId, version.revision, version.document_json]);
      base = version;
      continue;
    }
    await h.operator.query("UPDATE stt_document_revisions SET document_json=NULL,document_delta=$3,base_revision=$4" +
      " WHERE project_id=$1 AND revision=$2", [projectId, version.revision, delta, base.revision]);
    packed++;
  }
  await h.operator.query("ALTER TABLE stt_document_revisions ENABLE TRIGGER USER");
  return packed;
}
