import { randomUUID } from "node:crypto";

import type { PrincipalRef } from "@vera/contracts";
import type { ScriptDocumentV2 } from "@vera/contracts/v2";
import { checkedDocument, FULL_COPY_EVERY, packVersion, SavedVersions, STORED_VERSION_COLUMNS, sha256, unpackVersion,
  type StoredVersion } from "@vera/project-documents";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { hasPostgres, startDisposablePostgres, type DisposablePostgres } from "./disposable-postgres.js";
import { createDatabase, openVersions, randomEdit, saveAsBefore, script, seeded, type Versions } from "./version-storage-fixture.js";

vi.setConfig({ testTimeout: 120_000, hookTimeout: 120_000 });

describe.skipIf(!hasPostgres)("saving versions as differences on real PostgreSQL", () => {
  let postgres: DisposablePostgres, h: Versions, actor: PrincipalRef;
  const random = seeded(20_31);

  beforeAll(async () => {
    postgres = await startDisposablePostgres();
    await createDatabase(postgres, "versions_written");
    h = await openVersions(postgres, "versions_written");
    await h.migrate();
    actor = await h.actor();
  });
  afterAll(async () => { await h?.close(); postgres?.stop(); });

  /** A project plus the test's own full copy of everything it saved. */
  async function project(rows = 60) {
    const projectId = randomUUID();
    let document = script(projectId, random, rows);
    await h.documents.createProject(actor, { projectId, title: "Written", clientRequestId: randomUUID(), document });
    const kept = new Map([[0, checkedDocument(document, projectId).documentJson]]);
    const put = async (next: ScriptDocumentV2, expectedRevision = kept.size - 1) => {
      const saved = await h.documents.putDocument(projectId, actor, { expectedRevision, clientMutationId: randomUUID(), document: next });
      const text = checkedDocument(next, projectId).documentJson;
      expect(saved.digest).toBe(sha256(text));
      kept.set(saved.revision, text);
      document = next;
      return saved;
    };
    return { projectId, kept, put, get document() { return document; }, set document(value) { document = value; } };
  }
  const forms = async (projectId: string) => (await h.operator.query<{ revision: number; base: number | null; bytes: number; row: string }>(
    "SELECT revision::int,base_revision::int AS base,coalesce(pg_column_size(document_json),0)+coalesce(pg_column_size(document_delta),0) AS bytes," +
    "document_json::text||content_digest AS row FROM stt_document_revisions WHERE project_id=$1 ORDER BY 1", [projectId])).rows;
  /** Every stored version, compared with the test's copy, and through the ordinary History reader. */
  const everyVersionMatches = async (projectId: string, kept: ReadonlyMap<number, string>) => {
    await h.inTransaction(async (db) => {
      const { rows } = await db.query<StoredVersion & { revision: number }>("SELECT r.revision::int AS revision," + STORED_VERSION_COLUMNS +
        " FROM stt_document_revisions r WHERE r.project_id=$1 ORDER BY r.revision", [projectId]);
      expect(rows.map(({ revision }) => revision)).toEqual([...kept.keys()]);
      const versions = new SavedVersions(db, projectId);
      for (const version of rows) {
        const { document_json: text } = await versions.open(version);
        expect(text === kept.get(version.revision), `version ${version.revision}`).toBe(true);
        expect(sha256(text)).toBe(version.content_digest);
      }
    });
    const stored = await forms(projectId), full = new Set(stored.filter(({ base }) => base === null).map(({ revision }) => revision));
    for (const { revision, base } of stored) if (base !== null) {
      expect(full.has(base)).toBe(true);
      expect(revision - base).toBeLessThan(FULL_COPY_EVERY);
    }
    return stored;
  };

  it("keeps every version of a long random history, with old rows before and between, and a restore", async () => {
    const p = await project();
    const old = async (count: number) => {
      for (let i = 0; i < count; i++) {
        p.document = randomEdit(p.document, random);
        p.kept.set(p.kept.size, await saveAsBefore(h, p.projectId, actor, p.document));
      }
    };
    await old(15);
    const before = await forms(p.projectId);
    for (let i = 0; i < 90; i++) await p.put(randomEdit(p.document, random));
    await old(10); // As after going back to the reading release for a while.
    const checkpointId = randomUUID();
    await h.documents.createCheckpoint(p.projectId, actor, { checkpointId, name: "Keep", sourceRevision: 40, clientMutationId: randomUUID() });
    const restored = await h.documents.restoreCheckpoint(p.projectId, actor, checkpointId,
      { expectedRevision: p.kept.size - 1, clientMutationId: randomUUID() });
    p.kept.set(restored.revision, p.kept.get(40)!);
    p.document = JSON.parse(p.kept.get(40)!) as ScriptDocumentV2;
    for (let i = 0; i < 60; i++) await p.put(randomEdit(p.document, random));

    const stored = await everyVersionMatches(p.projectId, p.kept);
    expect(stored).toHaveLength(177);
    expect(stored.slice(0, 16)).toEqual(before);
    expect(stored.slice(106, 116).every(({ base }) => base === null)).toBe(true);
    expect(stored.filter(({ base }) => base !== null).length).toBeGreaterThan(100);
    for (const revision of [0, 15, 16, 60, 105, 116, 176]) {
      const view = await h.documents.getDocumentRevision(p.projectId, actor, revision);
      expect(checkedDocument(view.document, p.projectId).documentJson).toBe(p.kept.get(revision));
    }
  });

  it("saves typing in a long script at a small fraction of a full copy, even far above 1 MB", async () => {
    for (const [rows, saves] of [[120, 60], [700, 3]] as const) {
      const p = await project(rows);
      for (let i = 0; i < saves; i++) {
        const next = structuredClone(p.document), at = Math.floor(random() * rows), block = next.activeDraft.blocks[at]!;
        if (block.type !== "narration") throw new Error("expected narration");
const startOffset = block.text.length + 1;
        next.activeDraft.blocks[at] = { ...block, text: `${block.text} dawn`, version: block.version + 1,
          tokens: [...block.tokens, { id: randomUUID(), value: "dawn", startOffset, endOffset: startOffset + 4 }] };
        await p.put(next);
      }
      const stored = await everyVersionMatches(p.projectId, p.kept);
      if (rows === 700) expect(p.kept.get(0)!.length).toBeGreaterThan(2_000_000);
      const average = stored.slice(1).reduce((sum, { bytes }) => sum + bytes, 0) / saves;
      expect(average).toBeLessThan(stored[0]!.bytes / 20);
    }
  });

  it("starts a new full copy after a very large edit, and small edits then build on it", async () => {
    const p = await project();
    await p.put({ ...p.document, title: "Small" });
    const large = structuredClone(p.document);
    large.activeDraft.blocks.push(...script(p.projectId, random, 60).activeDraft.blocks);
    await p.put(large);
    await p.put({ ...large, title: "Small again" });
    expect((await everyVersionMatches(p.projectId, p.kept)).map(({ base }) => base)).toEqual([null, 0, null, 2]);
  });

  it("lets exactly one of several simultaneous saves win, in several projects at once", async () => {
    const other = await openVersions(postgres, "versions_written");
    try {
      const projects = [await project(30), await project(30)];
      await Promise.all(projects.map(async (p) => {
        for (let round = 0; round < 12; round++) {
          const expectedRevision = p.kept.size - 1;
          const tries = [h, other, h].map((server) => ({ server, document: randomEdit(p.document, random) }));
          const results = await Promise.allSettled(tries.map(({ server, document }) => server.documents.putDocument(p.projectId, actor,
            { expectedRevision, clientMutationId: randomUUID(), document })));
          const won = results.flatMap((result, i) => result.status === "fulfilled" ? [i] : []);
          for (const result of results) if (result.status === "rejected") {
            // A lost race, or PostgreSQL asking for more retries than the service makes; both save nothing.
            expect((result.reason as { code: string }).code).toMatch(/^(version_conflict|service_unavailable|authorization_unavailable)$/u);
          }
          expect(won.length).toBeLessThanOrEqual(1);
          if (won[0] === undefined) continue;
          p.document = tries[won[0]]!.document;
          p.kept.set(expectedRevision + 1, checkedDocument(p.document, p.projectId).documentJson);
        }
      }));
      for (const p of projects) {
        expect(p.kept.size).toBeGreaterThan(5);
        await everyVersionMatches(p.projectId, p.kept);
      }
    } finally { await other.close(); }
  });

  it("keeps saving when the full copy is damaged, wrong or unreadable, and stops using it", async () => {
    const harm = async (projectId: string, sql: string) => {
      await h.operator.query("SET session_replication_role=replica");
      try { await h.operator.query(sql, [projectId]); } finally { await h.operator.query("SET session_replication_role=DEFAULT"); }
    };
    const wrong = await project();
    await wrong.put({ ...wrong.document, title: "One" });
    await harm(wrong.projectId, "UPDATE stt_document_revisions SET document_json=document_json||' ' WHERE project_id=$1 AND revision=0");
    await wrong.put({ ...wrong.document, title: "Two" });
    await wrong.put({ ...wrong.document, title: "Three" });
    expect((await forms(wrong.projectId)).map(({ base }) => base)).toEqual([null, 0, null, 2]);

    // A lost disk page: PostgreSQL itself refuses to read the text.
    const lost = await project();
    await lost.put({ ...lost.document, title: "One" });
    const toast = await lostChunk(lost.projectId);
    await h.operator.query("SET allow_system_table_mods=on");
    const kind = async (value: "r" | "t") => await h.operator.query("UPDATE pg_class SET relkind=$1 WHERE oid=$2::regclass", [value, toast.name]);
    await kind("r"); // PostgreSQL otherwise refuses to damage its own long-value table.
    try { await h.operator.query(`DELETE FROM ${toast.name} WHERE chunk_id=$1 AND chunk_seq=1`, [toast.id]); }
    finally { await kind("t"); }
    await expect(h.operator.query("SELECT length(document_json) FROM stt_document_revisions WHERE project_id=$1 AND revision=0",
      [lost.projectId])).rejects.toThrow("chunk");
    await lost.put({ ...lost.document, title: "Two" });
    await lost.put({ ...lost.document, title: "Three" });
    expect((await h.operator.query<{ base: number | null }>("SELECT base_revision::int AS base FROM stt_document_revisions" +
      " WHERE project_id=$1 ORDER BY revision", [lost.projectId])).rows.map(({ base }) => base)).toEqual([null, 0, null, 2]);
    await expect(h.documents.getDocumentRevision(lost.projectId, actor, 1)).rejects.toMatchObject({ code: "service_unavailable" });
    for (const p of [wrong, lost]) for (const revision of [2, 3]) {
      const view = await h.documents.getDocumentRevision(p.projectId, actor, revision);
      expect(checkedDocument(view.document, p.projectId).documentJson).toBe(p.kept.get(revision));
    }
  });
  /** PostgreSQL 16 cannot say where a long value is kept: find the newest stored value of this one's size. */
  const lostChunk = async (projectId: string): Promise<{ name: string; id: string }> => {
    const name = (await h.operator.query<{ name: string }>(
      "SELECT reltoastrelid::regclass::text AS name FROM pg_class WHERE oid='stt_document_revisions'::regclass")).rows[0]!.name;
    return (await h.operator.query<{ name: string; id: string }>(`SELECT $2::text AS name,chunk_id::text AS id FROM ${name} GROUP BY chunk_id` +
      " HAVING sum(length(chunk_data))=(SELECT pg_column_size(document_json) FROM stt_document_revisions WHERE project_id=$1 AND revision=0)" +
      " ORDER BY chunk_id::text::bigint DESC LIMIT 1", [projectId, name])).rows[0]!;
  };

  it("keeps every acknowledged version, and no half-saved one, when the database is killed mid-save", async () => {
    const p = await project();
    let crashed = false, attempt = "";
    const typing = (async () => {
      while (!crashed) {
        const next = randomEdit(p.document, random);
        attempt = checkedDocument(next, p.projectId).documentJson;
        try { await p.put(next); } catch { break; }
      }
    })();
    await vi.waitFor(() => { expect(p.kept.size).toBeGreaterThan(12); }, { timeout: 30_000 });
    postgres.crashAndRestart();
    crashed = true;
    await typing;
    await h.close();
    h = await openVersions(postgres, "versions_written");
    const head = await h.documents.getDocument(p.projectId, actor);
    // The save in flight may have been committed without its answer arriving; it is then complete.
    if (head.revision === p.kept.size) p.kept.set(head.revision, attempt);
    expect(head.revision).toBe(p.kept.size - 1);
    expect(checkedDocument(head.document, p.projectId).documentJson).toBe(p.kept.get(head.revision));
    p.document = head.document;
    for (let i = 0; i < 5; i++) await p.put(randomEdit(p.document, random));
    await everyVersionMatches(p.projectId, p.kept);
  });
});

describe("packing one version", () => {
  const text = JSON.stringify({ words: Array.from({ length: 400 }, () => randomUUID()) });

  it("never returns text that does not match the digest, whatever happens to the packed bytes", async () => {
    const next = text.replace("[", '["added é🎬",'), digest = sha256(next), base = Buffer.from(text);
    const delta = (await packVersion(next, text, digest))!;
    expect(delta.length).toBeLessThan(200);
    expect(await unpackVersion(delta, base, digest)).toBe(next);
    for (let at = 0; at < delta.length; at++) {
      const flipped = Buffer.from(delta);
      flipped[at]! ^= 1 << (at % 8);
      // Some frame bits carry no meaning, so the right text is allowed; any other text is not.
      expect([undefined, next]).toContain(await unpackVersion(flipped, base, digest));
      expect(await unpackVersion(delta.subarray(0, at), base, digest)).toBeUndefined();
    }
    expect(await unpackVersion(delta, Buffer.from(text.replace("a", "b")), sha256("other"))).toBeUndefined();
  });

  it("asks for a full copy when the difference is large or the digest is not this text's", async () => {
    expect(await packVersion(JSON.stringify(Array.from({ length: 400 }, () => randomUUID())), text, "")).toBeUndefined();
    expect(await packVersion(text, text, sha256("other"))).toBeUndefined();
  });
});
