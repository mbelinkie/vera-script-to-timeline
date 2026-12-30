import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import { sha256CanonicalJson } from "@vera/contracts/compiler-core";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { applyProjectAuthorizationMigration } from "@vera/project-authorization";
import {
  applyProjectCommentsMigration,
  applyProjectDocumentsMigration,
  applyProjectHistoryMigration,
  applyProjectIdeasMigration,
  checkedDocument,
  sha256,
} from "@vera/project-documents";
import { expect, it, vi } from "vitest";

import { CollaborationClient } from "../src/client.js";
import { applyProjectCollaborationMigration } from "../src/migration.js";
import type { LiveHistoryEntry } from "../src/service.js";
import { sameJson } from "../src/tree.js";
import { editRow, link, rowText, scriptFor, server, settle } from "./helpers.js";

async function migrate(db: PGlite): Promise<void> {
  await applyProjectAuthorizationMigration(db);
  await applyProjectDocumentsMigration(db);
  await applyProjectCommentsMigration(db);
  await applyProjectHistoryMigration(db);
  await applyProjectIdeasMigration(db);
  await applyProjectCollaborationMigration(db);
}

async function withDatabase<T>(path: string, action: (db: PGlite) => Promise<T>): Promise<T> {
  const db = new PGlite(path);
  try {
    await db.waitReady;
    return await action(db);
  } finally {
    await db.close();
  }
}

/** Read persisted evidence without opening a room or invoking a flushing document route. */
async function snapshot(db: PGlite, projectId: string) {
  const live = (await db.query<{
    live_sequence: string; materialized_sequence: string; document_revision: string;
    ideas_revision: string; materialization: string; state_base64: string; last_actor_id: string;
  }>(
    "SELECT live_sequence::text,materialized_sequence::text,document_revision::text," +
      "ideas_revision::text,materialization,state_base64,last_actor_id,diagnostics_json,updated_at::text" +
      " FROM stt_live_heads WHERE project_id=$1", [projectId],
  )).rows;
  const saved = (await db.query<{
    revision: string; document_id: string; document_json: string; content_digest: string; updated_by: string;
  }>(
    "SELECT revision::text,document_id,document_json,content_digest,updated_by,updated_at::text" +
      " FROM stt_document_heads WHERE project_id=$1", [projectId],
  )).rows;
  const revisions = (await db.query<{
    revision: string; document_id: string; expected_revision: string; actor_id: string;
    content_digest: string; document_json: string;
  }>(
    "SELECT revision::text,document_id,expected_revision::text,actor_id,client_mutation_id," +
      "request_digest,content_digest,document_json,created_at::text" +
      " FROM stt_document_revisions WHERE project_id=$1 ORDER BY revision", [projectId],
  )).rows;
  const updates = (await db.query<{
    live_sequence: string; actor_id: string; origin: LiveHistoryEntry["origin"];
    update_base64: string; created_at: string;
  }>(
    "SELECT live_sequence::text,actor_id,origin,update_base64,created_at::text" +
      " FROM stt_live_updates WHERE project_id=$1 ORDER BY live_sequence", [projectId],
  )).rows;
  const clients = (await db.query<{
    yjs_client_id: string; actor_id: string; origin: LiveHistoryEntry["origin"];
    first_live_sequence: string;
  }>(
    "SELECT yjs_client_id::text,actor_id,origin,first_live_sequence::text" +
      " FROM stt_live_clients WHERE project_id=$1 ORDER BY yjs_client_id", [projectId],
  )).rows;
  const materializations = (await db.query(
    "SELECT live_sequence::text,document_revision::text,ideas_revision::text,created_at::text" +
      " FROM stt_live_materializations WHERE project_id=$1 ORDER BY live_sequence", [projectId],
  )).rows;
  return { live, saved, revisions, updates, clients, materializations };
}

async function acknowledgeEdits(
  db: PGlite, running: ReturnType<typeof server>, a: CollaborationClient, b: CollaborationClient,
) {
  const owner = await running.auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "owner" });
  const editor = await running.auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "editor" });
  expect(owner.principalId).not.toBe(editor.principalId);
  const projectId = randomUUID();
  const document = scriptFor(projectId, ["hello world"]);
  const rowId = document.activeDraft.blocks[1]!.id;
  await running.documents.createProject(owner, {
    projectId, title: "Persistence fixture", clientRequestId: randomUUID(), document,
  });
  await running.auth.changeMembership(projectId, owner, editor.principalId, "editor");

  const la = await link(running.hub, projectId, owner, a);
  const lb = await link(running.hub, projectId, editor, b);
  await settle(la, lb);
  const original = await running.documents.getDocument(projectId, owner);
  const initial = await snapshot(db, projectId);
  expect(original.revision).toBe(0);
  expect((original.document.activeDraft.blocks[1] as NarrationBlockV2).text).toBe("hello world");
  expect(initial.live).toEqual([expect.objectContaining({
    live_sequence: "1", materialized_sequence: "1", document_revision: "0", materialization: "current",
  })]);
  expect(initial.saved).toEqual([expect.objectContaining({ revision: "0", content_digest: original.digest })]);
  expect(initial.revisions).toHaveLength(1);
  expect(initial.updates).toEqual([expect.objectContaining({
    live_sequence: "1", origin: "seed", actor_id: owner.principalId,
  })]);
  expect(initial.materializations).toEqual([]);
  expect([a.actorId, b.actorId]).toEqual([owner.principalId, editor.principalId]);
  for (const client of [a, b]) {
    expect(client.canEdit).toBe(true);
    expect(client.hasAcknowledgedDocument).toBe(true);
    expect(rowText(client, rowId)).toBe("hello world");
  }

  // Both transactions happen before either client receives the other's update.
  editRow(a, rowId, (text) => "Well, " + text);
  editRow(b, rowId, (text) => text + " again");
  expect([a.hasUnsyncedChanges, b.hasUnsyncedChanges]).toEqual([true, true]);
  await settle(la, lb);

  for (const client of [a, b]) {
    expect(client.state).toBe("synced");
    expect(client.hasAcknowledgedDocument).toBe(true);
    expect(client.hasUnsyncedChanges).toBe(false);
    expect(client.status).toMatchObject({
      projectId, liveSequence: 3, documentRevision: 0, documentDigest: original.digest,
      materialization: "pending", buildable: false,
    });
    expect(rowText(client, rowId)).toBe("Well, hello world again");
  }
  expect(a.status).toEqual(b.status);
  expect(a.status!.stateVector).not.toBe("");
  expect(sameJson(a.read(), b.read())).toBe(true);
  const merged = (a.read() as unknown as { document: ScriptDocumentV2 }).document;

  const pending = await snapshot(db, projectId);
  expect(pending.live).toEqual([expect.objectContaining({
    live_sequence: "3", materialized_sequence: "1", document_revision: "0", materialization: "pending",
    ideas_revision: initial.live[0]!.ideas_revision,
  })]);
  expect(pending.live[0]!.state_base64).not.toBe("");
  expect(pending.live[0]!.state_base64).not.toBe(initial.live[0]!.state_base64);
  expect(pending.saved).toEqual(initial.saved);
  expect(pending.revisions).toEqual(initial.revisions);
  expect(pending.materializations).toEqual([]);
  expect(await running.documents.getDocument(projectId, owner)).toEqual(original);

  const history = await running.collaboration.history(projectId, owner);
  expect(history.map((entry) => entry.liveSequence)).toEqual([1, 2, 3]);
  expect(history.map((entry) => entry.origin)).toEqual(["seed", "client", "client"]);
  expect(history[0]!.actorId).toBe(owner.principalId);
  expect(history.slice(1).map((entry) => entry.actorId).sort()).toEqual(
    [owner.principalId, editor.principalId].sort(),
  );
  expect(pending.updates[0]).toEqual(initial.updates[0]);
  expect(pending.live[0]!.last_actor_id).toBe(history[2]!.actorId);
  expect(history).toEqual(pending.updates.map((entry) => ({
    liveSequence: Number(entry.live_sequence), actorId: entry.actor_id, origin: entry.origin,
    createdAt: new Date(entry.created_at).toISOString(),
  })));
  for (const entry of pending.updates) expect(entry.update_base64).not.toBe("");
  expect(pending.clients).toHaveLength(3);
  const byFirstSequence = (
    left: { first_live_sequence: string }, right: { first_live_sequence: string },
  ) => left.first_live_sequence.localeCompare(right.first_live_sequence);
  const expectedClientOwnership = [
    { actor_id: owner.principalId, origin: "seed", first_live_sequence: "1" },
    ...history.slice(1).map((entry) => ({
      actor_id: entry.actorId, origin: "client", first_live_sequence: String(entry.liveSequence),
    })),
  ].sort(byFirstSequence);
  const actualClientOwnership = pending.clients.map(({ actor_id, origin, first_live_sequence }) => ({
    actor_id, origin, first_live_sequence,
  })).sort(byFirstSequence);
  expect(actualClientOwnership).toEqual(expectedClientOwnership);

  const authorship = await running.collaboration.authorship(projectId, owner, rowId);
  expect(authorship).toEqual([
    { actorId: owner.principalId, text: "Well, hello world" },
    { actorId: editor.principalId, text: " again" },
  ]);
  return { projectId, rowId, owner, editor, original, merged, pending, history, authorship, status: a.status! };
}

/** Leave real acknowledged updates pending at the disk-close boundary, not gracefully materialized. */
async function preparePending(db: PGlite) {
  const running = server(db, { materializeDelayMs: 60 * 60_000 });
  const a = new CollaborationClient({ undoCaptureMs: 0 });
  const b = new CollaborationClient({ undoCaptureMs: 0 });
  let evidence: Awaited<ReturnType<typeof acknowledgeEdits>>;
  let flushAttempts: string[][];
  try {
    evidence = await acknowledgeEdits(db, running, a, b);
  } finally {
    // Only the OLD shutdown write-back is refused. All acceptance and storage
    // above ran normally; both hub.left and service.close can attempt a flush.
    const flush = vi.spyOn(running.collaboration, "flush").mockRejectedValue(new Error("Interrupted write-back"));
    try {
      await running.hub.close();
      flushAttempts = flush.mock.calls.slice();
    } finally {
      flush.mockRestore();
      a.destroy();
      b.destroy();
    }
  }
  expect(flushAttempts).toContainEqual([evidence.projectId]);
  expect([a.state, b.state]).toEqual(["offline", "offline"]);
  expect(running.collaboration.isActive(evidence.projectId)).toBe(false);
  expect(await snapshot(db, evidence.projectId)).toEqual(evidence.pending);
  return evidence;
}

async function recoverPending(db: PGlite, before: Awaited<ReturnType<typeof preparePending>>) {
  const { projectId, rowId, owner, editor, original, merged, pending, history, authorship, status } = before;
  // Before constructing the new service, prove the pending bytes, old revision,
  // accepted log and attribution survived the actual engine close/reopen.
  expect(await snapshot(db, projectId)).toEqual(pending);

  // The expected document comes from the acknowledged clients, not the recovered
  // head. The canonical live hash excludes itself; the saved digest covers JSON.
  const content: Partial<ScriptDocumentV2> = { ...merged };
  delete content.liveHeadSequence;
  delete content.liveStateVector;
  delete content.liveContentHash;
  const stamped = {
    ...content, liveHeadSequence: status.liveSequence, liveStateVector: status.stateVector,
  };
  const expected = checkedDocument({ ...stamped, liveContentHash: sha256CanonicalJson(stamped) },
    projectId, original.document.id);
  expect(expected.digest).not.toBe(original.digest);

  const restarted = server(db);
  try {
    // Same startup entry point as the host. No new editor, replay or manual flush.
    expect(restarted.collaboration.isActive(projectId)).toBe(false);
    await restarted.collaboration.recover();
    const after = await snapshot(db, projectId);
    expect(after.live).toEqual([expect.objectContaining({
      live_sequence: "3", materialized_sequence: "3", document_revision: "1",
      materialization: "current", ideas_revision: pending.live[0]!.ideas_revision,
      last_actor_id: history[2]!.actorId,
    })]);
    const saved = await restarted.documents.getDocument(projectId, editor);
    expect(saved).toEqual({
      projectId, revision: original.revision + 1, digest: expected.digest, document: expected.document,
    });
    expect(saved.document.activeDraft.blocks.find((block) => block.id === rowId)).toMatchObject({
      id: rowId, text: "Well, hello world again",
    });
    expect(saved.document.liveHeadSequence).toBe(status.liveSequence);
    expect(saved.document.liveStateVector).toBe(status.stateVector);
    expect(saved.document.liveContentHash).toBe(expected.document.liveContentHash);
    expect(after.saved).toEqual([expect.objectContaining({
      revision: "1", document_id: original.document.id, document_json: expected.documentJson,
      content_digest: expected.digest, updated_by: history[2]!.actorId,
    })]);
    expect(sha256(after.saved[0]!.document_json)).toBe(saved.digest);
    expect(after.revisions).toHaveLength(2);
    expect(after.revisions[0]).toEqual(pending.revisions[0]);
    expect(after.revisions[1]).toMatchObject({
      revision: "1", expected_revision: "0", document_id: original.document.id,
      actor_id: history[2]!.actorId, content_digest: saved.digest, document_json: expected.documentJson,
    });
    expect(after.updates).toEqual(pending.updates);
    expect(after.clients).toEqual(pending.clients);
    expect(after.materializations).toEqual([expect.objectContaining({
      live_sequence: "3", document_revision: "1", ideas_revision: null,
    })]);
    expect(await restarted.collaboration.history(projectId, owner)).toEqual(history);
    expect(await restarted.collaboration.authorship(projectId, editor, rowId)).toEqual(authorship);

    // A second startup recovery must not append a revision or mutate any of
    // the persisted rows (including their exact timestamps and binary log).
    await restarted.collaboration.recover();
    expect(await snapshot(db, projectId)).toEqual(after);
    expect(await restarted.documents.getDocument(projectId, owner)).toEqual(saved);
    expect(await restarted.collaboration.history(projectId, editor)).toEqual(history);
    expect(await restarted.collaboration.authorship(projectId, owner, rowId)).toEqual(authorship);
  } finally {
    await restarted.hub.close();
  }
}

it("recovers both acknowledged pending edits and their attribution after a disk-backed restart", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vera-collaboration-persistence-"));
  try {
    const path = join(directory, "database");
    const before = await withDatabase(path, async (db) => {
      await migrate(db);
      return await preparePending(db);
    });
    await withDatabase(path, async (db) => {
      await recoverPending(db, before);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);

it("retries a failed startup write-back without another editor or recovery call", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vera-collaboration-persistence-"));
  try {
    const path = join(directory, "database");
    const before = await withDatabase(path, async (db) => {
      await migrate(db);
      return await preparePending(db);
    });
    await withDatabase(path, async (db) => {
      const { projectId, rowId, owner, pending } = before;
      expect(await snapshot(db, projectId)).toEqual(pending);
      const restarted = server(db);
      const connect = vi.spyOn(restarted.pool, "connect")
        .mockResolvedValueOnce(db)
        .mockRejectedValueOnce(new Error("Temporary startup connection failure"));
      try {
        expect(restarted.collaboration.isActive(projectId)).toBe(false);
        await restarted.collaboration.recover();
        expect(connect).toHaveBeenCalledTimes(2);
        expect(restarted.collaboration.hasPending(projectId)).toBe(true);
        // Wait only on the in-memory flag: reading the document must not trigger a flush.
        await vi.waitFor(() => {
          expect(restarted.collaboration.hasPending(projectId)).toBe(false);
        }, { timeout: 10_000 });
        const saved = await restarted.documents.getDocument(projectId, owner);
        expect(saved.revision).toBe(1);
        expect(saved.document.activeDraft.blocks.find((block) => block.id === rowId)).toMatchObject({
          id: rowId, text: "Well, hello world again",
        });
        expect(restarted.collaboration.isActive(projectId)).toBe(false);
      } finally {
        connect.mockRestore();
        await restarted.hub.close();
      }
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);

it("recovers other pending projects and cancels the failed project's retry timer on close", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vera-collaboration-persistence-"));
  try {
    const path = join(directory, "database");
    const projects = await withDatabase(path, async (db) => {
      await migrate(db);
      return [await preparePending(db), await preparePending(db)];
    });
    await withDatabase(path, async (db) => {
      const restarted = server(db, { materializeDelayMs: 60 * 60_000 });
      const connect = vi.spyOn(restarted.pool, "connect")
        .mockResolvedValueOnce(db)
        .mockRejectedValueOnce(new Error("Temporary startup connection failure"));
      const clear = vi.spyOn(globalThis, "clearTimeout");
      try {
        await restarted.collaboration.recover();
        // SQL does not promise a particular order for the pending projects.
        const waiting = projects.filter(({ projectId }) => restarted.collaboration.hasPending(projectId));
        expect(waiting).toHaveLength(1);
        const failed = waiting[0]!;
        const other = projects.find(({ projectId }) => projectId !== failed.projectId)!;
        expect((await snapshot(db, failed.projectId)).saved).toEqual(failed.pending.saved);
        expect((await restarted.documents.getDocument(other.projectId, other.owner)).revision).toBe(1);
        const timer = restarted.collaboration["timers"].get(failed.projectId);
        expect(timer).toBeDefined();
        await restarted.hub.close();
        expect(clear).toHaveBeenCalledWith(timer);
        expect(restarted.collaboration["timers"].size).toBe(0);
        expect(restarted.collaboration.hasPending(failed.projectId)).toBe(false);
        expect((await restarted.documents.getDocument(failed.projectId, failed.owner)).revision).toBe(1);
      } finally {
        clear.mockRestore();
        connect.mockRestore();
        await restarted.hub.close();
      }
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 120_000);

it("strict maintenance refuses failed durable write-back, then can drain from the surviving log", async () => {
  const directory = await mkdtemp(join(tmpdir(), "vera-maintenance-persistence-"));
  try {
    const path = join(directory, "database");
    const before = await withDatabase(path, async db => {
      await migrate(db);
      return await preparePending(db);
    });
    await withDatabase(path, async db => {
      const restarted = server(db);
      const flush = vi.spyOn(restarted.collaboration, "flush").mockRejectedValue(new Error("Synthetic write-back failure"));
      try {
        await expect(restarted.hub.close(true)).rejects.toThrow("Synthetic write-back failure");
        expect(await snapshot(db, before.projectId)).toEqual(before.pending);
      } finally { flush.mockRestore(); }
      const next = server(db);
      await next.hub.close(true);
      expect((await snapshot(db, before.projectId)).live[0]?.materialization).toBe("current");
    });
  } finally { await rm(directory, { recursive: true, force: true }); }
}, 120_000);
