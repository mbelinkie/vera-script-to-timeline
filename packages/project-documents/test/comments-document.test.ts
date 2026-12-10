import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { deserializeCommentStateV2, serializeCommentStateV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthorizationService, type SqlClient, type SqlPool } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProjectCommentService } from "../src/comments.js";
import { ProjectDocumentService } from "../src/service.js";
import { sha256 } from "../src/model.js";
import { documentFor, harness } from "./helpers.js";

/* eslint-disable @typescript-eslint/require-await -- Test-only SQL proxy mimics asynchronous pool. */
vi.setConfig({ testTimeout: 90_000 });
const id = () => randomUUID();
const closers: Array<() => Promise<void>> = [];

function synthetic(projectId: string) {
  const original = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
  ), "utf8")) as { document: ScriptDocumentV2 };
  const document = documentFor(projectId);
  const block = structuredClone(original.document.activeDraft.blocks[0]) as NarrationBlockV2;
  block.text = "hello blue world";
  block.tokens = [
    { id: id(), value: "hello", startOffset: 0, endOffset: 5 },
    { id: id(), value: "blue", startOffset: 6, endOffset: 10 },
    { id: id(), value: "world", startOffset: 11, endOffset: 16 },
  ];
  document.activeDraft.blocks.push(block);
  return { document, block, anchor: { kind: "text" as const,
    blockId: block.id, startTokenId: block.tokens[1]!.id, endTokenId: block.tokens[2]!.id } };
}

async function setup() {
  const h = await harness();
  closers.push(async () => { await h.db.close(); });
  const projectId = id();
  const { document, block, anchor } = synthetic(projectId);
  await h.service.createProject(h.owner, { projectId, title: "Atomic comment test", clientRequestId: id(), document });
  await h.auth.changeMembership(projectId, h.owner, h.editor.principalId, "editor");
  const comments = new ProjectCommentService(h.pool, h.auth);
  const threadId = id();
  const create = { kind: "create", threadId, messageId: id(), body: "Comment sentinel 385",
    mentionActorIds: [] as string[], anchor };
  return { ...h, comments, projectId, document, block, anchor, create, threadId };
}

type H = Awaited<ReturnType<typeof setup>>;
async function comment(h: H, clientMutationId = id()) {
  return await h.comments.applyOperation(h.projectId, h.editor, {
    expectedCommentRevision: 0, clientMutationId, operation: h.create,
  });
}
function edited(h: H): ScriptDocumentV2 {
  const changed = structuredClone(h.document);
  const block = changed.activeDraft.blocks[0] as NarrationBlockV2;
  block.text = "hello green world";
  block.tokens[1]!.value = "green";
  block.tokens[1]!.endOffset = 11;
  block.tokens[2]!.startOffset = 12;
  block.tokens[2]!.endOffset = 17;
  block.version++;
  return changed;
}
async function put(h: H, doc: ScriptDocumentV2, expectedRevision = 0, mutationId = id()) {
  return await h.service.putDocument(h.projectId, h.owner, {
    expectedRevision, clientMutationId: mutationId, document: doc,
  });
}

afterEach(async () => { for (const close of closers.splice(0)) await close(); });

describe("atomic document PUT / anchored comment bridge", () => {
  it("does not create comment storage for projects without a comment head", async () => {
    const h = await setup();
    await put(h, edited(h));
    expect(await h.comments.getComments(h.projectId, h.owner)).toMatchObject({
      documentRevision: 1, commentRevision: 0, threads: [],
    });
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_comment_heads")).rows[0]?.n).toBe(0);
  });

  it("stales exactly once with a document edit; replay and subsequent explicit reattach are safe", async () => {
    const h = await setup();
    await comment(h);
    const mutationId = id();
    const newDocument = edited(h);
    const changed = await put(h, newDocument, 0, mutationId);
    expect(changed).toMatchObject({ revision: 1, duplicateDelivery: false });
    const stale = await h.comments.getComments(h.projectId, h.owner);
    expect(stale).toMatchObject({ documentRevision: 1, commentRevision: 2 });
    expect(stale.threads[0]?.attachment).toMatchObject({ status: "stale", quotedText: "blue world" });
    expect(stale.threads[0]?.messages[0]?.body).toBe("Comment sentinel 385");
    expect(await put(h, newDocument, 0, mutationId)).toEqual({ ...changed, duplicateDelivery: true });
    expect((await h.comments.getComments(h.projectId, h.owner)).commentRevision).toBe(2);
    await expect(h.comments.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: 1, clientMutationId: id(), operation: { kind: "resolve", threadId: h.threadId },
    })).rejects.toMatchObject({ status: 409, metadata: { currentCommentRevision: 2 } });
    await h.comments.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: 2, clientMutationId: id(), operation: {
        kind: "reattach", threadId: h.threadId, anchor: h.anchor,
      },
    });
    expect((await h.comments.getComments(h.projectId, h.owner)).threads[0]?.attachment)
      .toMatchObject({ status: "attached", quotedText: "green world" });
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_comment_events")).rows[0]?.n).toBe(2);
    expect((await h.service.getDocument(h.projectId, h.owner)).document).toEqual(newDocument);
  });

  it("restores an original saved text comment atomically after Stash and a fresh-ID duplicate", async () => {
    const h = await setup();
    const createId = id();
    const created = await comment(h, createId);
    const original = (await h.comments.getComments(h.projectId, h.owner)).threads[0]!;
    const bundleId = id();
    const park = { expectedRevision: 0, clientMutationId: id(),
      operation: { kind: "stash_rows", rowIds: [h.block.id], bundleId } };
    const parked = await h.service.applyExtrasOperation(h.projectId, h.owner, park);
    expect(parked).toMatchObject({ revision: 1, duplicateDelivery: false });
    const stale = await h.comments.getComments(h.projectId, h.owner);
    expect(stale).toMatchObject({ documentRevision: 1, commentRevision: 2 });
    expect(stale.threads[0]?.attachment).toMatchObject({ status: "stale", anchor: h.anchor });
    expect(stale.threads[0]?.attachment).not.toHaveProperty("parkedStashRangeV1");
    expect(await h.service.applyExtrasOperation(h.projectId, h.owner, park))
      .toEqual({ ...parked, duplicateDelivery: true });

    await h.service.applyExtrasOperation(h.projectId, h.owner, {
      expectedRevision: 1, clientMutationId: id(), operation: {
        kind: "duplicate_stash_rows", rowIds: [h.block.id],
        destination: { sectionId: null, afterRowId: null, beforeRowId: null },
      },
    });
    const copied = await h.service.getDocument(h.projectId, h.owner);
    const copy = copied.document.activeDraft.blocks[0] as NarrationBlockV2;
    expect(copy.id).not.toBe(h.block.id);
    expect(copy.tokens.map(({ id }) => id)).not.toContain(h.anchor.startTokenId);
    expect((await h.comments.getComments(h.projectId, h.owner)).threads[0]?.attachment.status).toBe("stale");
    const restore = { expectedRevision: 2, clientMutationId: id(), operation: {
      kind: "restore_stash_rows", rowIds: [h.block.id],
      destination: { sectionId: null, afterRowId: copy.id, beforeRowId: null },
    } };
    await expect(h.service.applyExtrasOperation(h.projectId, h.owner, { ...restore, expectedRevision: 1 }))
      .rejects.toMatchObject({ status: 409 });
    const restored = await h.service.applyExtrasOperation(h.projectId, h.owner, restore);
    expect(restored).toMatchObject({ revision: 3, duplicateDelivery: false });
    expect(await h.service.applyExtrasOperation(h.projectId, h.owner, restore))
      .toEqual({ ...restored, duplicateDelivery: true });
    const fresh = new ProjectCommentService(h.pool, h.auth);
    const view = await fresh.getComments(h.projectId, h.owner);
    expect(view).toMatchObject({ documentRevision: 3, commentRevision: 4, threads: [original] });
    expect(view.threads).toEqual([original]);
    expect(await comment(h, createId)).toEqual({ ...created, duplicateDelivery: true });
    await expect(fresh.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: 3, clientMutationId: id(),
      operation: { kind: "resolve", threadId: h.threadId },
    })).rejects.toMatchObject({ status: 409, metadata: { currentCommentRevision: 4 } });
    const head = await h.db.query<{ state_json: string; state_digest: string }>(
      "SELECT state_json,state_digest FROM stt_comment_heads WHERE project_id=$1", [h.projectId]);
    const stored = head.rows[0]!;
    const state = deserializeCommentStateV2(stored.state_json);
    expect(sha256(stored.state_json)).toBe(stored.state_digest);
    expect(state.history.slice(1)).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: "replace_document", stashReturnV1: true, id: "document-revision:1" }),
      expect.objectContaining({ kind: "replace_document", stashReturnV1: true, id: "document-revision:3" }),
    ]));
    expect(state.document.activeDraft.blocks[1]?.id).toBe(h.block.id);
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_comment_events")).rows[0]?.n).toBe(1);
  });

  it("reads a pre-opt-in Stash/Restore history with manual Reattach and preserves original receipts", async () => {
    const h = await setup();
    const createId = id();
    const created = await comment(h, createId);
    const bundleId = id();
    await h.service.applyExtrasOperation(h.projectId, h.owner, {
      expectedRevision: 0, clientMutationId: id(), operation: { kind: "stash_rows", rowIds: [h.block.id], bundleId },
    });
    await h.service.applyExtrasOperation(h.projectId, h.owner, {
      expectedRevision: 1, clientMutationId: id(), operation: { kind: "duplicate_stash_rows", rowIds: [h.block.id],
        destination: { sectionId: null, afterRowId: null, beforeRowId: null } },
    });
    const copyId = (await h.service.getDocument(h.projectId, h.owner)).document.activeDraft.blocks[0]!.id;
    await h.service.applyExtrasOperation(h.projectId, h.owner, {
      expectedRevision: 2, clientMutationId: id(), operation: { kind: "restore_stash", bundleId,
        destination: { sectionId: null, afterRowId: copyId, beforeRowId: null } },
    });
    const row = (await h.db.query<{ state_json: string }>(
      "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId])).rows[0]!;
    // Model bytes persisted by the old server: the same document operations
    // without the opt-in field, with their original digest and event rows.
    const state = deserializeCommentStateV2(row.state_json);
    const legacy = JSON.stringify({ schemaVersion: "authoring-comments/v1", initialDocument: state.initialDocument,
      operations: state.history.map(op => {
        if (op.kind !== "replace_document") return op;
        const old = { ...op };
        delete old.stashReturnV1;
        return old;
      }) });
    await h.db.query("UPDATE stt_comment_heads SET state_json=$2,state_digest=$3 WHERE project_id=$1",
      [h.projectId, legacy, sha256(legacy)]);
    const fresh = new ProjectCommentService(h.pool, h.auth);
    expect((await fresh.getComments(h.projectId, h.owner)).threads[0]?.attachment.status).toBe("stale");
    const manual = { expectedCommentRevision: 4, clientMutationId: id(),
      operation: { kind: "reattach", threadId: h.threadId, anchor: h.anchor } };
    const receipt = await fresh.applyOperation(h.projectId, h.editor, manual);
    const reloaded = new ProjectCommentService(h.pool, h.auth);
    expect((await reloaded.getComments(h.projectId, h.owner)).threads[0]?.attachment)
      .toMatchObject({ status: "attached", anchor: h.anchor });
    expect(await reloaded.applyOperation(h.projectId, h.editor, manual))
      .toEqual({ ...receipt, duplicateDelivery: true });
    expect(await comment(h, createId)).toEqual({ ...created, duplicateDelivery: true });
    const saved = (await h.db.query<{ state_json: string; state_digest: string }>(
      "SELECT state_json,state_digest FROM stt_comment_heads WHERE project_id=$1", [h.projectId])).rows[0]!;
    expect(serializeCommentStateV2(deserializeCommentStateV2(saved.state_json))).toBe(saved.state_json);
    expect(saved.state_digest).toBe(receipt.digest);
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_comment_events")).rows[0]?.n).toBe(2);
  });

  it("advances a byte-identical document revision without rewriting comment history/digest", async () => {
    const h = await setup();
    await comment(h);
    const before = await h.db.query<{ state_digest: string; state_json: string }>(
      "SELECT state_digest,state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId]);
    await put(h, h.document);
    const after = await h.db.query<{ state_digest: string; state_json: string; document_revision: string }>(
      "SELECT state_digest,state_json,document_revision::text FROM stt_comment_heads WHERE project_id=$1", [h.projectId]);
    expect(after.rows[0]).toMatchObject({ ...before.rows[0], document_revision: "1" });
    expect(await h.comments.getComments(h.projectId, h.owner)).toMatchObject({
      documentRevision: 1, commentRevision: 1,
    });
  });

  it("rolls back document revision and digest when comment state is corrupt", async () => {
    const h = await setup();
    await comment(h);
    const previous = await h.service.getDocument(h.projectId, h.owner);
    await h.db.query("UPDATE stt_comment_heads SET state_digest=$2 WHERE project_id=$1",
      [h.projectId, sha256("corrupt")]);
    await expect(put(h, edited(h))).rejects.toMatchObject({ status: 503 });
    expect(await h.service.getDocument(h.projectId, h.owner)).toEqual(previous);
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions")).rows[0]?.n).toBe(1);
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_comment_events")).rows[0]?.n).toBe(1);
  });

  it("rolls back a document PUT if the late comment head write fails", async () => {
    const h = await setup();
    await comment(h);
    const brokenPool: SqlPool = { connect: async () => ({
      query: async <T>(sql: string, params?: readonly unknown[]) => {
        if (sql.startsWith("UPDATE stt_comment_heads")) throw new Error("synthetic write failure");
        return await h.db.query<T>(sql, params === undefined ? undefined : [...params]);
      },
    } satisfies SqlClient) };
    const broken = new ProjectDocumentService(brokenPool, new ProjectAuthorizationService(brokenPool));
    await expect(broken.putDocument(h.projectId, h.owner, {
      expectedRevision: 0, clientMutationId: id(), document: edited(h),
    })).rejects.toMatchObject({ status: 503 });
    expect((await h.service.getDocument(h.projectId, h.owner)).revision).toBe(0);
    expect((await h.comments.getComments(h.projectId, h.owner)).commentRevision).toBe(1);
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_document_revisions")).rows[0]?.n).toBe(1);
  });

  it("serial orders comment creation and edit, rejecting the losing stale CAS", async () => {
    const h = await setup();
    await comment(h); // Comment wins first and must be invalidated in the following PUT.
    await put(h, edited(h));
    await expect(h.comments.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: 1, clientMutationId: id(), operation: {
        kind: "reply", threadId: h.threadId, messageId: id(), body: "late reply", mentionActorIds: [],
      },
    })).rejects.toMatchObject({ status: 409 });
    await h.comments.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: 2, clientMutationId: id(), operation: {
        kind: "reply", threadId: h.threadId, messageId: id(), body: "fresh reply", mentionActorIds: [],
      },
    });
    expect(await h.comments.getComments(h.projectId, h.owner)).toMatchObject({
      documentRevision: 1, commentRevision: 3,
    });
  });
});
