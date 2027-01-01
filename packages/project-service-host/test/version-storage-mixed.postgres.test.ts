import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import type { PrincipalRef } from "@vera/contracts";
import { applyRowEditV2 } from "@vera/contracts/authoring-v2";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthorizationService, type SqlClient, type SqlPool } from "@vera/project-authorization";
import { CollaborationClient, CollaborationHub, type CollaborationConnection, type JsonObject } from "@vera/project-collaboration";
import { checkedDocument, FULL_COPY_EVERY, ProjectDocumentService, SavedVersions, sha256, STORED_VERSION_COLUMNS,
  type StoredVersion } from "@vera/project-documents";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createSharedCatalogPgPool } from "../src/pg-pool.js";
import type { SharedCatalogConfig } from "../src/qa-config.js";
import { relocateAuthoringArchive } from "../src/relocate-archive.js";
import { hasPostgres, postgresTools, startDisposablePostgres, type DisposablePostgres } from "./disposable-postgres.js";
import { migrateShared, ownAuthoringSchema, provisionCatalog, seedPerson } from "./shared-postgres-fixture.js";
import { createDatabase, openVersions, randomEdit, saveAsBefore, script, seeded, typeWord, type Versions } from "./version-storage-fixture.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });
type Rows = { query<R extends pg.QueryResultRow>(sql: string, values?: unknown[]): Promise<{ rows: R[] }> };

/** Each stored row with its place on disk and the transaction that wrote it: a rewritten row would change both. */
const fingerprints = async (db: Rows, projectId: string, from = 0) => (await db.query<{ revision: number; base: number | null }>(
  "SELECT revision::int,base_revision::int AS base,ctid::text AS place,xmin::text AS written,md5(r::text) AS content" +
  " FROM stt_document_revisions r WHERE project_id=$1 AND revision>=$2 ORDER BY revision", [projectId, from])).rows;

/** Every version, opened by the product's reader, is the text that was saved; it reads at most one other version. */
async function expectSaved(db: SqlClient, projectId: string, saved: readonly string[]): Promise<void> {
  const { rows } = await db.query<StoredVersion & { revision: number }>("SELECT r.revision::int AS revision," + STORED_VERSION_COLUMNS +
    " FROM stt_document_revisions r WHERE r.project_id=$1 ORDER BY r.revision", [projectId]);
  expect(rows.map(({ revision }) => revision)).toEqual(saved.map((_, revision) => revision));
  for (const version of rows) {
    const query = vi.fn(db.query.bind(db)) as unknown as SqlClient["query"];
    const { document_json: text } = await new SavedVersions({ query }, projectId).open(version);
    expect(text === saved[version.revision], `version ${version.revision}`).toBe(true);
    expect(sha256(text)).toBe(version.content_digest);
    expect(vi.mocked(query).mock.calls.length).toBe(version.document_json === null ? 1 : 0);
  }
}

describe.skipIf(!hasPostgres)("histories written as full copies and differences", () => {
  let postgres: DisposablePostgres, h: Versions, actor: PrincipalRef;
  beforeAll(async () => {
    postgres = await startDisposablePostgres();
    await createDatabase(postgres, "versions_mixed");
    h = await openVersions(postgres, "versions_mixed");
    await h.migrate();
    actor = await h.actor();
  });
  afterAll(async () => { await h?.close(); postgres?.stop(); });

  const start = async (on: Versions, who: PrincipalRef, rows = 40) => {
    const projectId = randomUUID(), document = script(projectId, seeded(rows), rows);
    await on.documents.createProject(who, { projectId, title: "Mixed", clientRequestId: randomUUID(), document });
    return { projectId, document, saved: [checkedDocument(document, projectId).documentJson] };
  };
  type Script = Awaited<ReturnType<typeof start>>;
  const save = async (p: Script, next: ScriptDocumentV2, documents = h.documents, clientMutationId = randomUUID()) => {
    const receipt = await documents.putDocument(p.projectId, actor, { expectedRevision: p.saved.length - 1, clientMutationId, document: next });
    const text = checkedDocument(next, p.projectId).documentJson;
    expect(receipt).toMatchObject({ revision: p.saved.length, digest: sha256(text) });
    p.saved.push(text);
    p.document = next;
    return receipt;
  };

  it("keeps a full copy every 50 versions, opens both sides of each, and never touches a saved row again", async () => {
    const p = await start(h, actor), asWritten = await fingerprints(h.operator, p.projectId);
    for (let i = 1; i <= 2 * FULL_COPY_EVERY + 2; i++) {
      await save(p, typeWord(p.document, i % 40, `word${i}`));
      asWritten.push(...await fingerprints(h.operator, p.projectId, i));
    }
    expect(asWritten.map(({ base }) => base)).toEqual(p.saved.map((_, revision) =>
      revision % FULL_COPY_EVERY === 0 ? null : revision - revision % FULL_COPY_EVERY));
    await h.inTransaction(async (db) => { await expectSaved(db, p.projectId, p.saved); });
    // VERA's own login cannot change or remove a version of either form.
    for (const revision of [50, 51]) for (const sql of ["UPDATE stt_document_revisions SET content_digest=content_digest", "DELETE FROM stt_document_revisions"]) {
      await expect(h.inTransaction(async (db) => await db.query(`${sql} WHERE project_id=$1 AND revision=$2`, [p.projectId, revision]))).rejects.toThrow();
    }
    expect(await fingerprints(h.operator, p.projectId)).toEqual(asWritten);
  });

  it("keeps both people's words when two write live at once, across a full copy", async () => {
    const p = await start(h, actor);
    const second = await h.auth.resolveActor({ issuer: "urn:vera:test", subject: "second-writer" });
    await h.auth.changeMembership(p.projectId, actor, second.principalId, "editor");
    const hub = new CollaborationHub(h.collaboration, { revalidateIntervalMs: 0 });
    const enter = async (who: PrincipalRef) => {
      const client = new CollaborationClient(), early: Uint8Array[] = [], joined: { connection?: CollaborationConnection } = {};
      client.attach({ send: (bytes) => { if (joined.connection) joined.connection.receive(bytes); else early.push(bytes); }, close: () => undefined });
      const connection = joined.connection = await hub.connect(p.projectId, who, {
        send: (bytes) => { queueMicrotask(() => { client.receive(bytes); }); }, close: () => undefined });
      for (const bytes of early) connection.receive(bytes);
      await client.whenSynced();
      return client;
    };
    const clients = [await enter(actor), await enter(second)];
    const read = (client: CollaborationClient) => (client.read() as unknown as { document: ScriptDocumentV2 }).document;
    const typed: string[] = [], rounds = FULL_COPY_EVERY + 5;
    try {
      for (let round = 0; round < rounds; round++) {
        // Both change their own copy before either has seen the other's change.
        for (const [index, client] of clients.entries()) {
          const before = read(client), row = before.activeDraft.blocks[(round * 2 + index) % 40]!, word = `person${index}round${round}`;
          if (row.type !== "narration") throw new Error("expected narration");
          const edited = applyRowEditV2(before, before.rowEditRevision ?? 0, { kind: "edit_narration_text", rowId: row.id,
            startOffset: row.text.length, endOffset: row.text.length, insertedText: ` ${word}`, editId: randomUUID() });
          if (!edited.ok) throw new Error(JSON.stringify(edited.diagnostics));
          client.change((root) => { root.document = edited.document as unknown as JsonObject; });
          typed.push(word);
        }
        await Promise.all(clients.map(async (client) => { await client.whenSynced(); }));
        await h.collaboration.flush(p.projectId);
      }
    } finally { await hub.close(); for (const client of clients) client.destroy(); }
    const { document, revision } = await h.documents.getDocument(p.projectId, actor);
    const text = document.activeDraft.blocks.map((block) => block.type === "narration" ? block.text : "").join("\n");
    expect(typed.filter((word) => !new RegExp(`\\b${word}\\b`, "u").test(text))).toEqual([]);
    const rows = await fingerprints(h.operator, p.projectId);
    expect(rows).toHaveLength(revision + 1);
    expect(revision).toBeGreaterThanOrEqual(rounds);
    expect(rows.filter(({ base }) => base !== null).length).toBeGreaterThan(rounds / 2);
    expect(rows.slice(1).some(({ base }) => base === null)).toBe(true);
    // Each saved version still holds every word typed before it.
    for (const at of [rounds - 7, rounds - 1, rounds]) {
      const old = JSON.stringify((await h.documents.getDocumentRevision(p.projectId, actor, at)).document);
      expect(typed.slice(0, (at - 1) * 2).every((word) => old.includes(word))).toBe(true);
    }
    await h.inTransaction(async (db) => {
      const versions = new SavedVersions(db, p.projectId);
      for (const row of (await db.query<StoredVersion>("SELECT " + STORED_VERSION_COLUMNS + " FROM stt_document_revisions r WHERE r.project_id=$1", [p.projectId])).rows)
        expect(sha256((await versions.open(row)).document_json)).toBe(row.content_digest);
    });
  });

  it("leaves an openable history when the database dies between any two steps of a save, on both sides of a full copy", async () => {
    const p = await start(h, actor);
    while (p.saved.length < FULL_COPY_EVERY - 2) await save(p, typeWord(p.document, p.saved.length % 40, "calm"));
    const steps = ["SELECT b.revision", "INSERT INTO stt_document_revisions", "UPDATE stt_document_heads", "COMMIT", "after COMMIT"];
    for (const step of steps) {
      let armed = true;
      const dying: SqlPool = { connect: async () => {
        const db = await h.pool.connect();
        return { release: () => { db.release?.(); }, query: async <R>(sql: string, values?: readonly unknown[]) => {
          if (armed && step === "after COMMIT" && sql === "COMMIT") {
            await db.query(sql, values);
            armed = false;
            postgres.crashAndRestart();
            throw new Error("the answer never arrived");
          }
          if (armed && sql.startsWith(step)) { armed = false; postgres.crashAndRestart(); }
          return await db.query<R>(sql, values);
        } };
      } };
      const before = await fingerprints(h.operator, p.projectId);
      const next = typeWord(p.document, 3, "storm"), clientMutationId = randomUUID();
      await expect(save(p, next, new ProjectDocumentService(dying, new ProjectAuthorizationService(dying)), clientMutationId)).rejects.toThrow();
      expect(armed, step).toBe(false);
      await h.close();
      h = await openVersions(postgres, "versions_mixed");
      const committed = step === "after COMMIT", whole = committed ? [...p.saved, checkedDocument(next, p.projectId).documentJson] : p.saved;
      expect((await fingerprints(h.operator, p.projectId)).slice(0, before.length)).toEqual(before);
      await h.inTransaction(async (db) => { await expectSaved(db, p.projectId, whole); });
      const head = await h.documents.getDocument(p.projectId, actor);
      expect(checkedDocument(head.document, p.projectId).documentJson).toBe(whole.at(-1));
      // The same request sent again saves it once.
      expect((await save(p, next, h.documents, clientMutationId)).duplicateDelivery, step).toBe(committed);
    }
    expect((await fingerprints(h.operator, p.projectId)).slice(FULL_COPY_EVERY - 1).map(({ base }) => base)).toEqual([0, null, 50, 50]);
    await h.inTransaction(async (db) => { await expectSaved(db, p.projectId, p.saved); });
  });

  it("refuses to start on a database newer than itself, and changes no saved version", async () => {
    // The rule that stops a VERA from before the reading release: it accepts exactly the migrations it knows.
    await createDatabase(postgres, "versions_newer");
    const newer = await openVersions(postgres, "versions_newer");
    try {
      await newer.migrate();
      const p = await start(newer, await newer.actor());
      const before = await fingerprints(newer.operator, p.projectId);
      await newer.operator.query("INSERT INTO vera_schema_migrations(migration_name,schema_version,checksum) VALUES('stt_later_release',99,decode($1,'hex'))", ["c".repeat(64)]);
      await expect(newer.migrate()).rejects.toThrow("unsafe development-QA database target or migration state");
      expect(await fingerprints(newer.operator, p.projectId)).toEqual(before);
    } finally { await newer.close(); }
  });

  it("moves a mixed history through backup, restore and the archive copy, and the shared login keeps writing differences", async () => {
    const source = "vera_stt_qa_written", target = "vera_stt_qa_restore_written", CATALOG = "vera_catalog_written";
    for (const name of [source, target, CATALOG]) await createDatabase(postgres, name);
    const old = await openVersions(postgres, source), random = seeded(77);
    let p: Script, checkpointId: string, content: string[];
    const contents = (rows: object[]) => rows.map((row) => (row as { content: string }).content);
    try {
      await old.migrate();
      const who = await old.actor();
      p = await start(old, who);
      const add = async (next: ScriptDocumentV2) => {
        await old.documents.putDocument(p.projectId, who, { expectedRevision: p.saved.length - 1, clientMutationId: randomUUID(), document: next });
        p.saved.push(checkedDocument(next, p.projectId).documentJson);
        p.document = next;
      };
      for (let i = 0; i < 6; i++) p.saved.push(await saveAsBefore(old, p.projectId, who, p.document = randomEdit(p.document, random)));
      for (let i = 0; i < 20; i++) await add(typeWord(p.document, 1, `kept${i}`));
      checkpointId = randomUUID();
      await old.documents.createCheckpoint(p.projectId, who, { checkpointId, name: "Packed", sourceRevision: 15, clientMutationId: randomUUID() });
      for (let i = 0; i < 40; i++) await add(typeWord(p.document, 2, `later${i}`));
      const restored = await old.documents.restoreCheckpoint(p.projectId, who, checkpointId, { expectedRevision: p.saved.length - 1, clientMutationId: randomUUID() });
      expect(restored.digest).toBe(sha256(p.saved[15]!));
      p.saved.push(p.saved[15]!);
      p.document = JSON.parse(p.saved[15]!) as ScriptDocumentV2;
      for (let i = 0; i < 3; i++) await add(typeWord(p.document, 3, `after${i}`));
      const rows = await fingerprints(old.operator, p.projectId);
      expect(rows.slice(1, 7).every(({ base }) => base === null)).toBe(true);
      expect(rows.filter(({ base }) => base !== null).length).toBeGreaterThan(50);
      content = contents(rows);
      await old.inTransaction(async (db) => { await expectSaved(db, p.projectId, p.saved); });
    } finally { await old.close(); }

    const idle = async (name: string) => { await expect.poll(async () => (await h.operator.query("SELECT 1 FROM pg_stat_activity WHERE datname=$1", [name])).rows.length).toBe(0); };
    const scratch = mkdtempSync(join(realpathSync(tmpdir()), "vera-2031-written-")), root = resolve(import.meta.dirname, "../../..");
    try {
      await idle(source);
      for (const operation of ["backup", "restore"]) {
        const result = spawnSync("bash", [join(root, "scripts", `stt-qa-${operation}.sh`)], { cwd: root, encoding: "utf8", timeout: 60_000,
          env: { ...process.env, PATH: `${postgresTools}:${process.env.PATH}`, VERA_STT_MODE: "development-qa",
            VERA_STT_SOURCE_SHA: execFileSync("git", ["rev-parse", "HEAD"], { cwd: root, encoding: "utf8" }).trim(),
            VERA_STT_QA_ARCHIVE_DIR: join(scratch, "archive"), VERA_STT_QA_DATABASE_URL: old.config.databaseUrl,
            VERA_STT_QA_RESTORE_DATABASE_URL: old.config.databaseUrl.replace(source, target) } });
        expect({ status: result.status, stderr: result.stderr }).toEqual({ status: 0, stderr: "" });
      }
    } finally { rmSync(scratch, { recursive: true, force: true }); }
    const restored = await openVersions(postgres, target);
    try {
      expect(contents(await fingerprints(restored.operator, p.projectId))).toEqual(content);
      const who = await restored.actor(), next = typeWord(p.document, 4, "restored");
      await restored.documents.putDocument(p.projectId, who, { expectedRevision: p.saved.length - 1, clientMutationId: randomUUID(), document: next });
      await restored.inTransaction(async (db) => { await expectSaved(db, p.projectId, [...p.saved, checkedDocument(next, p.projectId).documentJson]); });
      expect(checkedDocument((await restored.documents.getCheckpoint(p.projectId, who, checkpointId)).document, p.projectId).documentJson).toBe(p.saved[15]);
    } finally { await restored.close(); }

    // The whole-project copy into the shared catalog, then real work there under the restricted login.
    const admin = new pg.Client({ connectionString: postgres.url("operator", CATALOG) });
    await admin.connect();
    let runtime: ReturnType<typeof createSharedCatalogPgPool> | undefined;
    try {
      const identity = await provisionCatalog(admin, CATALOG);
      await idle(source);
      await relocateAuthoringArchive({ sourceUrl: postgres.url("operator", source), targetUrl: postgres.url("operator", CATALOG),
        stagingDatabase: "written_staging", ...(postgresTools && { pgBin: postgresTools }) });
      await ownAuthoringSchema(admin);
      await migrateShared(postgres, identity);
      await admin.query("SET search_path TO stt_authoring,pg_catalog,pg_temp");
      expect(contents(await fingerprints(admin, p.projectId))).toEqual(content);

      runtime = createSharedCatalogPgPool({ deploymentMode: "shared-catalog", databaseUrl: postgres.url("vera_authoring_runtime", CATALOG),
        databaseUser: "vera_authoring_runtime", ...identity } as SharedCatalogConfig);
      const auth = new ProjectAuthorizationService(runtime, undefined, "shared-catalog"), documents = new ProjectDocumentService(runtime, auth);
      const person = await seedPerson(admin, "Writer"), projectId = randomUUID();
      await admin.query("INSERT INTO public.projects VALUES($1,'Shared')", [projectId]);
      await admin.query("INSERT INTO public.project_members VALUES($1,$2,'owner',1)", [projectId, person]);
      const who = await auth.resolveActor({ issuer: "vera-catalog", subject: person });
      const opened = await documents.openCatalogProject(projectId, who), writeSessionId = await auth.openWriteSession(projectId, who);
      const saved = [checkedDocument((await documents.getDocument(projectId, who)).document, projectId).documentJson];
      let document = { ...script(projectId, random, 40), id: opened.documentId };
      for (let i = 0; i < 6; i++) {
        await documents.putDocument(projectId, who, { expectedRevision: i, clientMutationId: randomUUID(), document, writeSessionId });
        saved.push(checkedDocument(document, projectId).documentJson);
        document = typeWord(document, i, "shared");
      }
      expect((await fingerprints(admin, projectId)).map(({ base }) => base)).toEqual([null, null, 1, 1, 1, 1, 1]);
      const db = await runtime.connect();
      try {
        await expectSaved(db, projectId, saved);
        await expectSaved(db, p.projectId, p.saved);
      } finally { db.release?.(); }
    } finally { await runtime?.close(); await admin.end(); }
  });
});
