import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { PresenterAnalysisSubmissionV1, ScriptDocumentV2 } from "@vera/contracts/v2";
import pg from "pg";
import {
  applyProjectAuthorizationMigration,
  ProjectAuthorizationService,
  type SqlClient,
  type SqlPool,
} from "@vera/project-authorization";
import { describe, expect, it, vi } from "vitest";

import { ProjectCommentService } from "../src/comments.js";
import {
  applyProjectCommentsMigration, applyProjectDocumentsMigration, applyProjectHistoryMigration,
  applyProjectPresenterRecordingsMigration, applyProjectDictionaryMigration,
} from "../src/migration.js";
import { PresenterRecordingsService } from "../src/presenter-recordings.js";
import { ProjectDocumentService } from "../src/service.js";
import { documentFor, extrasDocumentFor, initialProject } from "./helpers.js";

/** Run only with a disposable PostgreSQL DB, never a live deployment. */
const scratchUrl = process.env.VERA_PROJECT_DOCUMENTS_TEST_DATABASE_URL;
const postgres = scratchUrl ? describe : describe.skip;
vi.setConfig({ testTimeout: 90_000 });

postgres("independent PostgreSQL connections", () => {
  it("serializes presenter publishes: one copy of a repeat, unique take numbers, shared recordings", async () => {
    const server = new pg.Pool({ connectionString: scratchUrl, max: 8 });
    const pool: SqlPool = { connect: async (): Promise<SqlClient> => {
      const client = await server.connect();
      return {
        query: async <R>(sql: string, params?: readonly unknown[]) =>
          ({ rows: (await client.query(sql, params ? [...params] : [])).rows as R[] }),
        release: () => { client.release(); },
      };
    } };
    try {
      const db = await pool.connect();
      try {
        await applyProjectAuthorizationMigration(db);
        await applyProjectDocumentsMigration(db);
        await applyProjectPresenterRecordingsMigration(db);
      } finally { db.release?.(); }
      // A fresh project per run: the example's project ID would collide on a second run.
      const projectId = randomUUID();
      const { script, submissions: [submission] } = JSON.parse(readFileSync(new URL(
        "../../../tests/data/presenter_recordings/example.v1.json", import.meta.url), "utf8")
        .replaceAll("00000001-0000-4000-8000-000000000001", projectId)
        .replaceAll("00000001-0000-4000-8000-000000000002", randomUUID())) as {
        script: ScriptDocumentV2; submissions: [PresenterAnalysisSubmissionV1] };
      const auth = new ProjectAuthorizationService(pool);
      const service = new ProjectDocumentService(pool, auth);
      const owner = await auth.resolveActor({ issuer: "https://presenter-races.test", subject: randomUUID() });
      await service.createProject(owner, { projectId, title: "Races", clientRequestId: randomUUID(), document: script });
      submission.script.digest = (await service.getDocument(projectId, owner)).digest;
      const recordings = new PresenterRecordingsService(auth);
      const repeats = await Promise.all([1, 2, 3].map(() => recordings.publish(projectId, owner, submission)));
      expect(repeats.map(({ duplicateDelivery }) => duplicateDelivery).sort()).toEqual([false, true, true]);
      expect(new Set(repeats.map(({ analysis }) => analysis.analysisId)).size).toBe(1);
      const extra = (at: number) => {
        const next = structuredClone(submission);
        next.takes.push({ rowId: submission.takes[0]!.rowId, recordingSha256: submission.takes[0]!.recordingSha256,
          order: 9, span: { startFrame: at, endFrame: at + 40 }, readings: [] });
        return next;
      };
      const added = await Promise.all([500, 600].map((at) => recordings.publish(projectId, owner, extra(at))));
      expect(added.map(({ analysis }) => analysis.takes.at(-1)!.number).sort()).toEqual([3, 4]);
      const list = await recordings.list(projectId, owner);
      expect(list.analyses.map(({ sequence }) => sequence)).toEqual([1, 2, 3]);
      expect(list.recordings.map(({ importOrder }) => importOrder)).toEqual([1, 2]);
    } finally { await server.end(); }
  });

  it("serializes independent dictionary writers, duplicate adds and the final capacity slot", async () => {
    const server = new pg.Pool({ connectionString: scratchUrl, max: 8 });
    const pool: SqlPool = { connect: async (): Promise<SqlClient> => {
      const client = await server.connect();
      return {
        query: async <R>(sql: string, params?: readonly unknown[]) => {
          const result = await client.query(sql, params ? [...params] : []);
          return { rows: result.rows as R[] };
        },
        release: () => { client.release(); },
      };
    } };
    try {
      const db = await pool.connect();
      try {
        await applyProjectAuthorizationMigration(db);
        await applyProjectDocumentsMigration(db);
        await applyProjectDictionaryMigration(db);
      } finally { db.release?.(); }
      const auth = new ProjectAuthorizationService(pool);
      const service = new ProjectDocumentService(pool, auth);
      const owner = await auth.resolveActor({ issuer: "https://dictionary-races.test", subject: randomUUID() });
      const writer = await auth.resolveActor({ issuer: "https://dictionary-races.test", subject: randomUUID() });
      const initial = initialProject();
      const id = initial.projectId;
      await service.createProject(owner, initial);
      await auth.changeMembership(id, owner, writer.principalId, "editor");
      const before = await service.getDocument(id, owner);
      const both = await Promise.all([
        service.addDictionaryWord(id, owner, "Ada"),
        service.addDictionaryWord(id, writer, "Grace"),
      ]);
      expect(both.map(result => result.changed)).toEqual([true, true]);
      expect((await service.getDictionary(id, owner)).words).toEqual(["Ada", "Grace"]);
      // A whole team at the same instant, one of them removing, in a second project too.
      const team = initialProject();
      await service.createProject(owner, team);
      await service.addDictionaryWord(team.projectId, owner, "Zed");
      const names = ["Anna", "Bela", "Carl", "Dora", "Emil", "Fritz", "Gina", "Hugo"];
      const everyone = await Promise.all([
        service.removeDictionaryWord(team.projectId, owner, "Zed"),
        ...names.map(name => service.addDictionaryWord(team.projectId, owner, name)),
      ]);
      expect(everyone.every(result => result.changed)).toBe(true);
      expect((await service.getDictionary(team.projectId, owner)).words).toEqual(names);
      expect((await service.getDictionary(id, owner)).words).toEqual(["Ada", "Grace"]);
      const duplicate = await Promise.all([
        service.addDictionaryWord(id, owner, "José"),
        service.addDictionaryWord(id, writer, "JOSE\u0301"),
      ]);
      expect(duplicate.map(result => result.changed).sort()).toEqual([false, true]);
      expect(duplicate[0]?.word).toBe(duplicate[1]?.word);
      await server.query("INSERT INTO stt_project_dictionary_words(project_id,word_key,word) " +
        "SELECT $1, 'seed' || chr(97+i/676) || chr(97+(i/26)%26) || chr(97+i%26), " +
        "'seed' || chr(97+i/676) || chr(97+(i/26)%26) || chr(97+i%26) FROM generate_series(0,4995) i", [id]);
      expect((await service.getDictionary(id, owner)).words).toHaveLength(4999);
      const final = await Promise.allSettled([
        service.addDictionaryWord(id, owner, "Final"),
        service.addDictionaryWord(id, writer, "Last"),
      ]);
      expect(final.filter(result => result.status === "fulfilled"))
        .toMatchObject([{ value: { changed: true } }]);
      expect(final.filter(result => result.status === "rejected"))
        .toMatchObject([{ reason: { code: "dictionary_limit_reached", status: 409 } }]);
      const persisted = await new ProjectDocumentService(pool, auth).getDictionary(id, owner);
      expect(persisted.words).toHaveLength(5000);
      expect(persisted.words.includes("Final")).not.toBe(persisted.words.includes("Last"));
      expect(await service.addDictionaryWord(id, writer, "ADA")).toEqual({ projectId: id, word: "Ada", changed: false });
      expect(await service.getDocument(id, owner)).toEqual(before);
      expect((await service.getSettings(id, owner)).settingsRevision).toBe(0);
    } finally { await server.end(); }
  });

  it("serializes first and later settings edits, duplicate delivery and mixed PUT/PATCH", async () => {
    const server = new pg.Pool({ connectionString: scratchUrl, max: 8 });
    const pool: SqlPool = { connect: async (): Promise<SqlClient> => {
      const client = await server.connect();
      return {
        query: async <R>(sql: string, params?: readonly unknown[]) => {
          const result = await client.query(sql, params ? [...params] : []);
          return { rows: result.rows as R[] };
        },
        release: () => { client.release(); },
      };
    } };
    try {
      const db = await pool.connect();
      try {
        await applyProjectAuthorizationMigration(db);
        await applyProjectDocumentsMigration(db);
      } finally { db.release?.(); }
      const auth = new ProjectAuthorizationService(pool);
      const service = new ProjectDocumentService(pool, auth);
      const owner = await auth.resolveActor({ issuer: "https://settings-races.test", subject: randomUUID() });
      const other = await auth.resolveActor({ issuer: "https://settings-races.test", subject: randomUUID() });
      const initial = initialProject();
      const id = initial.projectId;
      await service.createProject(owner, initial);
      await auth.changeMembership(id, owner, other.principalId, "producer");
      const a = { baseSettingsRevision: 0, clientMutationId: randomUUID(),
        setting: "hideEncodedBars" as const, value: false };
      const b = { baseSettingsRevision: 0, clientMutationId: randomUUID(),
        setting: "imageBackground" as const, value: { mode: "blurred_copy" } };
      const first = await Promise.all([
        service.patchSetting(id, owner, a), service.patchSetting(id, other, b),
      ]);
      expect(first.map(r => r.settingsRevision).sort()).toEqual([1, 2]);
      const view = await service.getSettings(id, owner);
      expect(view.settings).toMatchObject({ hideEncodedBars: false, imageBackground: b.value });
      const pace = { baseSettingsRevision: 2, clientMutationId: randomUUID(),
        setting: "narrationPace" as const, value: { source: "manual", manualWordsPerMinute: 180 } };
      const same = await Promise.allSettled([
        service.patchSetting(id, owner, pace),
        service.patchSetting(id, other, { ...pace, clientMutationId: randomUUID(),
          value: { source: "manual", manualWordsPerMinute: 200 } }),
      ]);
      expect(same.filter(r => r.status === "fulfilled")).toHaveLength(1);
      expect(same.filter(r => r.status === "rejected"))
        .toMatchObject([{ reason: { code: "setting_conflict", status: 409 } }]);
      const duplicate = { baseSettingsRevision: 3, clientMutationId: randomUUID(),
        setting: "visualOnlyStillDurationMs" as const, value: 2500 };
      const receipts = await Promise.all([
        service.patchSetting(id, owner, duplicate), service.patchSetting(id, owner, duplicate),
      ]);
      expect(receipts.map(r => r.settingsRevision)).toEqual([4, 4]);
      expect(receipts.map(r => r.duplicateDelivery).sort()).toEqual([false, true]);
      const latest = (await service.getSettings(id, owner)).settings!;
      const mixed = await Promise.allSettled([
        service.putSettings(id, owner, { expectedSettingsRevision: 4, clientMutationId: randomUUID(),
          settings: { ...latest, hideEncodedBars: true } }),
        service.patchSetting(id, other, { baseSettingsRevision: 4, clientMutationId: randomUUID(),
          setting: "imageBackground", value: { mode: "black" } }),
      ]);
      expect(mixed[1]?.status).toBe("fulfilled");
      const head = await service.getSettings(id, owner);
      expect(head.settings).toMatchObject({ imageBackground: { mode: "black" },
        hideEncodedBars: mixed[0]?.status === "fulfilled" });
      expect(head.settingsRevision).toBe(mixed[0]?.status === "fulfilled" ? 6 : 5);
      if (mixed[0]?.status === "rejected") expect(mixed[0].reason).toMatchObject({ code: "version_conflict" });
      const preset = { id: "resolve/render-preset/review", name: "My Review MP4", fingerprint: "sha256:" + "b".repeat(64) };
      const withPresets = new ProjectDocumentService(pool, auth, undefined, undefined, undefined, undefined, undefined,
        () => Promise.resolve({ computerId: randomUUID(), candidates: [{ ...preset, reason: null }],
          absentReason: { code: "missing", message: "Missing from Resolve." } }));
      const renderPresets = { entries: [preset], defaultId: preset.id };
      const disjoint = await Promise.all([
        withPresets.patchSetting(id, owner, { baseSettingsRevision: head.settingsRevision, clientMutationId: randomUUID(),
          setting: "renderPresets", value: renderPresets }),
        service.patchSetting(id, other, { ...pace, baseSettingsRevision: head.settingsRevision, clientMutationId: randomUUID() }),
      ]);
      expect(disjoint.map(result => result.settingsRevision).sort()).toEqual([head.settingsRevision + 1, head.settingsRevision + 2]);
      const latestHead = await service.getSettings(id, owner);
      expect(latestHead.settings).toMatchObject({ narrationPace: pace.value, renderPresets });
      const c = await pool.connect();
      try {
        const rows = await c.query<{ n: number }>(
          "SELECT count(*)::integer AS n FROM stt_settings_revisions WHERE project_id=$1", [id]);
        expect(rows.rows[0]?.n).toBe(latestHead.settingsRevision);
      } finally { c.release?.(); }
    } finally { await server.end(); }
  });

  it("serializes concurrent Extras CAS with another Extras writer and ordinary PUT; revoked sessions cannot replay", async () => {
    const server = new pg.Pool({ connectionString: scratchUrl, max: 8 });
    const pool: SqlPool = { connect: async (): Promise<SqlClient> => {
      const client = await server.connect();
      return {
        query: async <R>(sql: string, params?: readonly unknown[]) => {
          const result = await client.query(sql, params ? [...params] : []);
          return { rows: result.rows as R[] };
        },
        release: () => { client.release(); },
      };
    } };
    try {
      const migrations = await pool.connect();
      try {
        await applyProjectAuthorizationMigration(migrations);
        await applyProjectDocumentsMigration(migrations);
        await applyProjectCommentsMigration(migrations);
        await applyProjectHistoryMigration(migrations);
      } finally { migrations.release?.(); }
      const auth = new ProjectAuthorizationService(pool);
      const documents = new ProjectDocumentService(pool, auth);
      const owner = await auth.resolveActor({ issuer: "https://extras-races.test", subject: randomUUID() });
      const editor = await auth.resolveActor({ issuer: "https://extras-races.test", subject: randomUUID() });
      const projectId = randomUUID();
      const { document, rowId, sectionId, citationId } = extrasDocumentFor(projectId);
      await documents.createProject(owner, {
        projectId, title: "Disposable Extras races", clientRequestId: randomUUID(), document,
      });
      await auth.changeMembership(projectId, owner, editor.principalId, "editor");
      const writeSessionId = await auth.openWriteSession(projectId, editor);
      const parks = [randomUUID(), randomUUID()].map((bundleId) => ({
        expectedRevision: 0, clientMutationId: randomUUID(), writeSessionId,
        operation: { kind: "stash_rows", rowIds: [rowId], bundleId },
      }));
      const competing = await Promise.allSettled(parks.map(async (input) =>
        await documents.applyExtrasOperation(projectId, editor, input)));
      expect(competing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(competing.filter((result) => result.status === "rejected"))
        .toMatchObject([{ status: "rejected", reason: { status: 409 } }]);
      const winnerIndex = competing.findIndex((result) => result.status === "fulfilled");
      const winner = parks[winnerIndex]!;
      const parked = await documents.getDocument(projectId, owner);
      expect(parked.revision).toBe(1);
      expect(parked.document.activeDraft.blocks.map((row) => row.id)).toEqual([sectionId]);
      expect(parked.document.stash?.[0]?.rows[0]?.id).toBe(rowId);
      expect(parked.document.stash?.[0]?.supportingItems[0]?.id).toBe(citationId);
      expect(parked.document.stash?.[0]?.id).toBe(winner.operation.bundleId);
      const ordinaryPut = { expectedRevision: 1, clientMutationId: randomUUID(),
        document: { ...parked.document, title: "Competing ordinary PUT" } };
      const restore = { expectedRevision: 1, clientMutationId: randomUUID(), writeSessionId,
        operation: { kind: "restore_stash", bundleId: winner.operation.bundleId,
          destination: { sectionId, afterRowId: null, beforeRowId: null } } };
      const mixed = await Promise.allSettled([
        documents.applyExtrasOperation(projectId, editor, restore),
        documents.putDocument(projectId, owner, ordinaryPut),
      ]);
      expect(mixed.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(mixed.filter((result) => result.status === "rejected"))
        .toMatchObject([{ status: "rejected", reason: { status: 409 } }]);
      const head = await new ProjectDocumentService(pool, auth).getDocument(projectId, owner);
      expect(head.revision).toBe(2);
      expect(head.document.activeDraft.blocks.some((row) => row.id === rowId))
        .toBe(mixed[0]?.status === "fulfilled");
      expect(head.document.stash?.some((bundle) => bundle.id === winner.operation.bundleId))
        .toBe(mixed[1]?.status === "fulfilled");
      expect(head.digest).toMatch(/^sha256:[a-f\d]{64}$/u);

      await auth.changeMembership(projectId, owner, editor.principalId, null);
      await Promise.all([
        expect(documents.applyExtrasOperation(projectId, editor, winner)).rejects.toMatchObject({ status: 403 }),
        expect(documents.applyExtrasOperation(projectId, editor, {
          ...restore, expectedRevision: 2, clientMutationId: randomUUID(),
        })).rejects.toMatchObject({ status: 403 }),
      ]);
      const afterRevoke = await new ProjectDocumentService(pool, auth).getDocument(projectId, owner);
      expect(afterRevoke).toEqual(head);
      const db = await pool.connect();
      try {
        const counts = await db.query<{ count: number }>(
          "SELECT count(*)::integer AS count FROM stt_document_revisions WHERE project_id=$1", [projectId],
        );
        expect(counts.rows[0]?.count).toBe(3); // creation + exactly two winning revisions
      } finally { db.release?.(); }
    } finally { await server.end(); }
  });

  it("serializes a checkpoint restore against an edit and two competing restores with independent clients", async () => {
    const server = new pg.Pool({ connectionString: scratchUrl, max: 8 });
    const pool: SqlPool = { connect: async (): Promise<SqlClient> => {
      const client = await server.connect();
      return {
        query: async <R>(sql: string, params?: readonly unknown[]) => {
          const result = await client.query(sql, params ? [...params] : []);
          return { rows: result.rows as R[] };
        },
        release: () => { client.release(); },
      };
    } };
    try {
      const migrationClient = await pool.connect();
      try {
        await applyProjectAuthorizationMigration(migrationClient);
        await applyProjectDocumentsMigration(migrationClient);
        await applyProjectCommentsMigration(migrationClient);
        await applyProjectHistoryMigration(migrationClient);
      } finally { migrationClient.release?.(); }
      const auth = new ProjectAuthorizationService(pool);
      const documents = new ProjectDocumentService(pool, auth);
      const owner = await auth.resolveActor({ issuer: "https://integration.test", subject: randomUUID() });
      const initial = initialProject();
      await documents.createProject(owner, initial);
      const checkpointId = randomUUID();
      await documents.createCheckpoint(initial.projectId, owner, {
        checkpointId, clientMutationId: randomUUID(), name: "Concurrent baseline", sourceRevision: 0,
      });
      const race = await Promise.allSettled([
        documents.restoreCheckpoint(initial.projectId, owner, checkpointId, {
          expectedRevision: 0, clientMutationId: randomUUID(),
        }),
        documents.putDocument(initial.projectId, owner, {
          expectedRevision: 0, clientMutationId: randomUUID(),
          document: { ...initial.document, title: "Concurrent edit" },
        }),
      ]);
      expect(race.filter((value) => value.status === "fulfilled")).toHaveLength(1);
      expect(race.filter((value) => value.status === "rejected")).toMatchObject([
        { status: "rejected", reason: { status: 409 } },
      ]);
      expect((await documents.getDocument(initial.projectId, owner)).revision).toBe(1);
      const twoRestores = await Promise.allSettled([
        documents.restoreCheckpoint(initial.projectId, owner, checkpointId, {
          expectedRevision: 1, clientMutationId: randomUUID(),
        }),
        documents.restoreCheckpoint(initial.projectId, owner, checkpointId, {
          expectedRevision: 1, clientMutationId: randomUUID(),
        }),
      ]);
      expect(twoRestores.filter((value) => value.status === "fulfilled")).toHaveLength(1);
      expect(twoRestores.filter((value) => value.status === "rejected")).toMatchObject([
        { status: "rejected", reason: { status: 409 } },
      ]);
      const reopened = new ProjectDocumentService(pool, auth);
      expect((await reopened.getDocument(initial.projectId, owner)).revision).toBe(2);
      expect((await reopened.getDocumentRevision(initial.projectId, owner, 2)).attribution.restoreOrigin)
        .toMatchObject({ checkpointId, sourceRevision: 0 });
      const db = await pool.connect();
      try {
        const count = await db.query<{ revisions: number; restores: number }>(
          "SELECT (SELECT count(*)::integer FROM stt_document_revisions WHERE project_id=$1) AS revisions," +
            "(SELECT count(*)::integer FROM stt_document_restores WHERE project_id=$1) AS restores",
          [initial.projectId],
        );
        expect(count.rows[0]).toMatchObject({
          revisions: 3, restores: race[0]?.status === "fulfilled" ? 2 : 1,
        });
      } finally { db.release?.(); }
    } finally { await server.end(); }
  });

  it("serializes competing document writers and permission revocation", async () => {
    const server = new pg.Pool({ connectionString: scratchUrl, max: 6 });
    const pool: SqlPool = {
      connect: async (): Promise<SqlClient> => {
        const client = await server.connect();
        return {
          query: async <R>(sql: string, params?: readonly unknown[]) => {
            const result = await client.query(sql, params ? [...params] : []);
            return { rows: result.rows as R[] };
          },
          release: () => { client.release(); },
        };
      },
    };
    try {
      const migrationClient = await pool.connect();
      try {
        await applyProjectAuthorizationMigration(migrationClient);
        await applyProjectDocumentsMigration(migrationClient);
        await applyProjectCommentsMigration(migrationClient);
      } finally {
        migrationClient.release?.();
      }
      const auth = new ProjectAuthorizationService(pool);
      const service = new ProjectDocumentService(pool, auth);
      const owner = await auth.resolveActor({ issuer: "https://suite.integration.test", subject: randomUUID() });
      const editor = await auth.resolveActor({ issuer: "https://suite.integration.test", subject: randomUUID() });
      const initial = initialProject();
      await service.createProject(owner, initial);
      const competing = await Promise.allSettled([
        service.putDocument(initial.projectId, owner, {
          expectedRevision: 0, clientMutationId: randomUUID(),
          document: { ...initial.document, title: "Writer one" },
        }),
        service.putDocument(initial.projectId, owner, {
          expectedRevision: 0, clientMutationId: randomUUID(),
          document: { ...initial.document, title: "Writer two" },
        }),
      ]);
      expect(competing.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(competing.filter((result) => result.status === "rejected")).toHaveLength(1);
      expect(competing.find((result) => result.status === "rejected"))
        .toMatchObject({ reason: { status: 409 } });
      expect((await service.getDocument(initial.projectId, owner)).revision).toBe(1);
      await auth.changeMembership(initial.projectId, owner, editor.principalId, "editor");
      const session = await auth.openWriteSession(initial.projectId, editor);
      const mutation = {
        expectedRevision: 1, clientMutationId: randomUUID(), writeSessionId: session,
        document: { ...initial.document, title: "Editor revision" },
      };
      expect((await service.putDocument(initial.projectId, editor, mutation)).revision).toBe(2);
      await auth.changeMembership(initial.projectId, owner, editor.principalId, null);
      await expect(service.putDocument(initial.projectId, editor, mutation))
        .rejects.toMatchObject({ status: 403 });
      // A new service instance/pool connection sees the same durable head.
      const reopened = new ProjectDocumentService(pool, auth);
      expect((await reopened.getDocument(initial.projectId, owner)).revision).toBe(2);
      const db = await pool.connect();
      try {
        const rows = await db.query<{ n: number }>(
          "SELECT count(*)::integer AS n FROM stt_document_revisions WHERE project_id=$1",
          [initial.projectId],
        );
        expect(rows.rows[0]?.n).toBe(3);
      } finally {
        db.release?.();
      }
    } finally {
      await server.end();
    }
  });

  it("serializes competing comment creates, replies and document revisions across real connections", async () => {
    const server = new pg.Pool({ connectionString: scratchUrl, max: 8 });
    const pool: SqlPool = { connect: async (): Promise<SqlClient> => {
      const client = await server.connect();
      return {
        query: async <R>(sql: string, params?: readonly unknown[]) => {
          const result = await client.query(sql, params ? [...params] : []);
          return { rows: result.rows as R[] };
        },
        release: () => { client.release(); },
      };
    } };
    try {
      const db = await pool.connect();
      try {
        await applyProjectAuthorizationMigration(db);
        await applyProjectDocumentsMigration(db);
        await applyProjectCommentsMigration(db);
      } finally { db.release?.(); }
      const auth = new ProjectAuthorizationService(pool);
      const documents = new ProjectDocumentService(pool, auth);
      const comments = new ProjectCommentService(pool, auth);
      const producer = await auth.resolveActor({ issuer: "https://integration.test", subject: randomUUID() });
      const editor = await auth.resolveActor({ issuer: "https://integration.test", subject: randomUUID() });
      const projectId = randomUUID();
      const document = documentFor(projectId);
      const fixture = JSON.parse(readFileSync(new URL(
        "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
      ), "utf8")) as { document: ScriptDocumentV2 };
      document.activeDraft.blocks.push(structuredClone(fixture.document.activeDraft.blocks[0]!));
      await documents.createProject(producer, {
        projectId, title: "Disposable PG comment race", clientRequestId: randomUUID(), document,
      });
      await auth.changeMembership(projectId, producer, editor.principalId, "editor");
      const anchor = { kind: "block" as const, blockId: document.activeDraft.blocks[0]!.id };
      const create = (threadId: string) => ({ expectedCommentRevision: 0,
        clientMutationId: randomUUID(), operation: {
          kind: "create", threadId, messageId: randomUUID(), body: "race synthetic",
          mentionActorIds: [producer.principalId], anchor,
        } });
      const firstId = randomUUID();
      const creates = await Promise.allSettled([
        comments.applyOperation(projectId, editor, create(firstId)),
        comments.applyOperation(projectId, editor, create(randomUUID())),
      ]);
      expect(creates.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(creates.filter((result) => result.status === "rejected"))
        .toMatchObject([{ status: "rejected", reason: { status: 409 } }]);
      const created = await comments.getComments(projectId, producer);
      expect(created).toMatchObject({ documentRevision: 0, commentRevision: 1 });
      expect(created.threads).toHaveLength(1);
      const threadId = created.threads[0]!.id;
      const reply = (expectedCommentRevision: number) => ({ expectedCommentRevision,
        clientMutationId: randomUUID(), operation: {
          kind: "reply", threadId, messageId: randomUUID(), body: "racing reply",
          mentionActorIds: [] as string[],
        } });
      const replies = await Promise.allSettled([
        comments.applyOperation(projectId, producer, reply(1)),
        comments.applyOperation(projectId, editor, reply(1)),
      ]);
      expect(replies.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      expect(replies.filter((result) => result.status === "rejected"))
        .toMatchObject([{ status: "rejected", reason: { status: 409 } }]);
      // A title edit changes the typed document and the comment replay head in one commit.
      const race = await Promise.allSettled([
        documents.putDocument(projectId, producer, {
          expectedRevision: 0, clientMutationId: randomUUID(),
          document: { ...document, title: "a concurrent document write" },
        }),
        comments.applyOperation(projectId, editor, reply(2)),
      ]);
      expect(race[0]?.status).toBe("fulfilled");
      if (race[1]?.status === "rejected") {
        expect(race[1].reason).toMatchObject({ status: 409 });
      }
      const state = await comments.getComments(projectId, producer);
      expect(state.documentRevision).toBe(1);
      expect(state.commentRevision).toBe(race[1]?.status === "fulfilled" ? 4 : 3);
      expect(state.threads[0]?.messages).toHaveLength(race[1]?.status === "fulfilled" ? 3 : 2);
      const c = await pool.connect();
      try {
        const head = await c.query<{ revision: string; n: string; state_json: string; state_digest: string }>(
          "SELECT h.comment_revision::text AS revision," +
            "(SELECT count(*)::text FROM stt_comment_events WHERE project_id=$1) AS n," +
            "h.state_json,h.state_digest FROM stt_comment_heads h WHERE h.project_id=$1", [projectId],
        );
        expect(Number(head.rows[0]?.revision)).toBe(state.commentRevision);
        expect(Number(head.rows[0]?.n)).toBe(race[1]?.status === "fulfilled" ? 3 : 2);
        const { sha256 } = await import("../src/model.js");
        expect(sha256(head.rows[0]!.state_json)).toBe(head.rows[0]!.state_digest);
      } finally { c.release?.(); }
      const replayKey = randomUUID();
      const denied = await comments.applyOperation(projectId, editor, {
        expectedCommentRevision: state.commentRevision, clientMutationId: replayKey,
        operation: { kind: "resolve", threadId },
      });
      await auth.changeMembership(projectId, producer, editor.principalId, null);
      await expect(comments.applyOperation(projectId, editor, {
        expectedCommentRevision: state.commentRevision, clientMutationId: replayKey,
        operation: { kind: "resolve", threadId },
      })).rejects.toMatchObject({ status: 403 });
      expect(denied.commentRevision).toBe(state.commentRevision + 1);
    } finally { await server.end(); }
  });

  it("erases a deleted comment from real PostgreSQL, even when an edit races the deletion", async () => {
    const server = new pg.Pool({ connectionString: scratchUrl, max: 8 });
    const pool: SqlPool = { connect: async (): Promise<SqlClient> => {
      const client = await server.connect();
      return {
        query: async <R>(sql: string, params?: readonly unknown[]) => {
          const result = await client.query(sql, params ? [...params] : []);
          return { rows: result.rows as R[] };
        },
        release: () => { client.release(); },
      };
    } };
    try {
      const db = await pool.connect();
      try {
        await applyProjectAuthorizationMigration(db);
        await applyProjectDocumentsMigration(db);
        await applyProjectCommentsMigration(db);
      } finally { db.release?.(); }
      const auth = new ProjectAuthorizationService(pool);
      const comments = new ProjectCommentService(pool, auth);
      const owner = await auth.resolveActor({ issuer: "https://comment-deletion.test", subject: randomUUID() });
      const initial = initialProject(), projectId = initial.projectId;
      const { document, sectionId } = extrasDocumentFor(projectId);
      await new ProjectDocumentService(pool, auth).createProject(owner, { ...initial, document });
      const apply = async (expectedCommentRevision: number, operation: unknown) =>
        await comments.applyOperation(projectId, owner, { expectedCommentRevision, clientMutationId: randomUUID(), operation });
      for (let round = 0; round < 5; round++) {
        const threadId = randomUUID(), messageId = randomUUID();
        const { commentRevision } = await apply((await comments.getComments(projectId, owner)).commentRevision, { kind: "create", threadId, messageId,
          body: "SECRET posted", mentionActorIds: [], anchor: { kind: "block", blockId: sectionId } });
        const [edit, removal] = await Promise.allSettled([
          apply(commentRevision, { kind: "edit", threadId, messageId, body: "SECRET edited", mentionActorIds: [] }),
          apply(commentRevision, { kind: "delete", threadId, messageId }),
        ]);
        // Exactly one saved against this revision; the other is told to look again.
        expect([edit.status, removal.status].sort()).toEqual(["fulfilled", "rejected"]);
        if (removal.status === "rejected") await apply(commentRevision + 1, { kind: "delete", threadId, messageId });
      }
      const stored = await server.query<{ text: string }>("SELECT operation_json AS text FROM stt_comment_events WHERE project_id=$1 " +
        "UNION ALL SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [projectId]);
      expect(stored.rows.length).toBeGreaterThan(10);
      expect(stored.rows.map(({ text }) => text).join()).not.toContain("SECRET");
      expect((await comments.getComments(projectId, owner)).threads).toEqual([]);
      // Text saved before such characters were refused can still be removed: the guard reads it.
      const legacy = JSON.stringify({ kind: "reply", body: "SECRET \0 \ud83d", mentionActorIds: [] });
      const added = async (json: string) => await server.query("INSERT INTO stt_comment_events SELECT project_id,900,899,document_revision," +
        "actor_id,gen_random_uuid(),request_digest,$2 FROM stt_comment_events WHERE project_id=$1 LIMIT 1", [projectId, json]);
      await added(legacy);
      await server.query("UPDATE stt_comment_events SET operation_json=$2 WHERE project_id=$1 AND comment_revision=900",
        [projectId, JSON.stringify({ kind: "reply", redacted: true })]);
      await expect(server.query("UPDATE stt_comment_events SET operation_json='{}' WHERE project_id=$1", [projectId])).rejects.toThrow(/append-only/u);
      await expect(server.query("DELETE FROM stt_comment_events WHERE project_id=$1", [projectId])).rejects.toThrow(/append-only/u);
    } finally { await server.end(); }
  });
});
