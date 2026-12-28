import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { CommentAnchorV2 } from "@vera/contracts/authoring-v2";
import {
  compactCommentStateV2, createRowEditSessionV2, deserializeCommentStateV2, serializeCommentStateV2, validateScriptDocumentV2,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthorizationService, type SqlClient, type SqlPool } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  MAX_COMMENT_OPERATIONS, ProjectCommentService, reconcileCommentsForDocumentRevision,
  type CommentMutationInput,
} from "../src/comments.js";
import { checkedDocument, sha256 } from "../src/model.js";
import { documentFor, harness } from "./helpers.js";

/* eslint-disable @typescript-eslint/require-await -- Test-only pool wrappers implement async SQL. */
vi.setConfig({ testTimeout: 90_000 });
const cleanup: Array<() => Promise<void>> = [];
const id = () => randomUUID();

function fixture(projectId: string): { document: ScriptDocumentV2; anchors: CommentAnchorV2[] } {
  const original = JSON.parse(readFileSync(new URL(
    "../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url,
  ), "utf8")) as { document: ScriptDocumentV2 };
  const document = documentFor(projectId);
  const first = structuredClone(original.document.activeDraft.blocks[0]) as NarrationBlockV2;
  first.text = "hello blue world";
  first.tokens = [
    { id: id(), value: "hello", startOffset: 0, endOffset: 5 },
    { id: id(), value: "blue", startOffset: 6, endOffset: 10 },
    { id: id(), value: "world", startOffset: 11, endOffset: 16 },
  ];
  const second: NarrationBlockV2 = {
    ...structuredClone(first), id: id(), orderKey: "b0", text: "other row",
    tokens: [{ id: id(), value: "other", startOffset: 0, endOffset: 5 },
      { id: id(), value: "row", startOffset: 6, endOffset: 9 }],
    primaryVisualSequence: { id: id(), version: 1, slots: [{
      id: id(), kind: "content", version: 1, relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval",
    }] },
  };
  document.activeDraft.blocks.push(first, second);
  expect(validateScriptDocumentV2(document).valid).toBe(true);
  return { document, anchors: [
    { kind: "text", blockId: first.id, startTokenId: first.tokens[1]!.id, endTokenId: first.tokens[2]!.id },
    { kind: "card", blockId: first.id, cardId: first.primaryVisualSequence!.slots[0]!.id },
    { kind: "block", blockId: second.id },
    { kind: "between_blocks", afterBlockId: first.id, beforeBlockId: second.id },
  ] };
}

async function setup() {
  const h = await harness();
  cleanup.push(async () => { await h.db.close(); });
  const projectId = id();
  const { document, anchors } = fixture(projectId);
  await h.service.createProject(h.owner, { projectId, title: "Synthetic", clientRequestId: id(), document });
  await h.auth.changeMembership(projectId, h.owner, h.editor.principalId, "editor");
  await h.auth.changeMembership(projectId, h.owner, h.viewer.principalId, "viewer");
  return { ...h, projectId, document, anchors,
    comments: new ProjectCommentService(h.pool, h.auth) };
}

const create = (anchor: CommentAnchorV2, threadId = id(), messageId = id(), mentionActorIds: string[] = []) => ({
  kind: "create", threadId, messageId, body: "Unique comment sentinel: A41", mentionActorIds, anchor,
});
const reply = (threadId: string, mentionActorIds: string[] = []) => ({
  kind: "reply", threadId, messageId: id(), body: "Second message", mentionActorIds,
});
async function operation(
  ctx: Awaited<ReturnType<typeof setup>>, principal: typeof ctx.owner,
  expectedCommentRevision: number, raw: unknown, clientMutationId: string = id(),
) {
  return await ctx.comments.applyOperation(ctx.projectId, principal,
    { expectedCommentRevision, clientMutationId, operation: raw });
}

afterEach(async () => {
  for (const close of cleanup.splice(0)) await close();
});

describe("durable anchored comments", () => {
  it("starts with read-only empty state, persists four anchors, attribution, replies and resolution", async () => {
    const h = await setup();
    expect(await h.comments.getComments(h.projectId, h.viewer)).toEqual({
      projectId: h.projectId, documentRevision: 0, commentRevision: 0, threads: [],
    });
    expect((await h.db.query<{ n: number }>("SELECT count(*)::integer AS n FROM stt_comment_heads")).rows[0]?.n)
      .toBe(0);
    const threads = h.anchors.map(() => id());
    for (const [index, anchor] of h.anchors.entries()) {
      const receipt = await operation(h, h.editor, index, create(anchor, threads[index], id(), [h.owner.principalId]));
      expect(receipt).toMatchObject({ commentRevision: index + 1, duplicateDelivery: false });
    }
    await operation(h, h.owner, 4, reply(threads[0]!, [h.editor.principalId]));
    await operation(h, h.editor, 5, { kind: "resolve", threadId: threads[0] });
    await operation(h, h.owner, 6, { kind: "reopen", threadId: threads[0] });
    const reopened = new ProjectCommentService(h.pool, h.auth);
    const current = await reopened.getComments(h.projectId, h.viewer);
    expect(current).toMatchObject({ commentRevision: 7, documentRevision: 0 });
    expect(current.threads.map((thread) => thread.attachment.status)).toEqual([
      "attached", "attached", "attached", "attached",
    ]);
    expect(current.threads[0]?.attachment.quotedText).toBe("blue world");
    expect(current.threads[0]?.resolved).toBe(false);
    expect(current.threads[0]?.messages.map((msg) => [msg.actorId, msg.mentionActorIds])).toEqual([
      [h.editor.principalId, [h.owner.principalId]], [h.owner.principalId, [h.editor.principalId]],
    ]);
    expect(current.threads).toMatchObject([
      { history: [
        { kind: "create", actorId: h.editor.principalId },
        { kind: "reply", actorId: h.owner.principalId },
        { kind: "resolve", actorId: h.editor.principalId },
        { kind: "reopen", actorId: h.owner.principalId },
      ] },
      ...threads.slice(1).map(() => ({ history: [{ kind: "create", actorId: h.editor.principalId }] })),
    ]);
    const count = await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_comment_events WHERE project_id=$1", [h.projectId]);
    expect(count.rows[0]?.n).toBe(7);
    await expect(h.db.query("UPDATE stt_comment_events SET operation_json='{}' WHERE project_id=$1", [h.projectId]))
      .rejects.toThrow(/append-only/u);
    await expect(h.db.query("DELETE FROM stt_comment_events WHERE project_id=$1", [h.projectId]))
      .rejects.toThrow(/append-only/u);
  });

  it("persists comment types, refuses citation replies without an event and keeps the type through stale and reattach", async () => {
    const h = await setup();
    const types = ["ordinary", "citation", "productionNote"] as const;
    const created = types.map((type) => ({ ...create(h.anchors[0]!), type }));
    const receipts = [];
    for (const [n, op] of created.entries()) receipts.push(await operation(h, h.editor, n, op));
    const read = async () => await new ProjectCommentService(h.pool, h.auth).getComments(h.projectId, h.viewer);
    expect((await read()).threads.map((thread) => thread.type)).toEqual(types);
    await expect(operation(h, h.owner, 3, reply(created[1]!.threadId))).rejects.toMatchObject({ status: 400 });
    expect((await read()).commentRevision).toBe(3);
    await operation(h, h.owner, 3, reply(created[0]!.threadId));
    await operation(h, h.owner, 4, reply(created[2]!.threadId));
    // A retry is the same request, type included.
    expect(await operation(h, h.editor, 1, created[1], receipts[1]!.clientMutationId))
      .toEqual({ ...receipts[1], duplicateDelivery: true });
    await expect(operation(h, h.editor, 1, { ...created[1], type: "productionNote" }, receipts[1]!.clientMutationId))
      .rejects.toMatchObject({ status: 409, code: "idempotency_conflict" });

    const [first, second] = h.document.activeDraft.blocks as [NarrationBlockV2, NarrationBlockV2];
    const stashed = createRowEditSessionV2(h.document).apply({ kind: "stash_rows", rowIds: [first.id], bundleId: id() });
    expect(stashed.ok).toBe(true);
    await h.service.putDocument(h.projectId, h.owner, { expectedRevision: 0, clientMutationId: id(), document: stashed.document });
    expect((await read()).threads.map((thread) => [thread.type, thread.attachment.status]))
      .toEqual(types.map((type) => [type, "stale"]));
    await operation(h, h.editor, 6, { kind: "reattach", threadId: created[1]!.threadId, anchor: {
      kind: "text", blockId: second.id, startTokenId: second.tokens[0]!.id, endTokenId: second.tokens[1]!.id } });
    expect((await read()).threads[1]).toMatchObject({ type: "citation", attachment: { status: "attached", quotedText: "other row" } });
  });

  it("replays the original receipt after later revisions and refuses different request, stale CAS and duplicate IDs", async () => {
    const h = await setup();
    const first = create(h.anchors[0]!);
    const clientMutationId = id();
    const a = await operation(h, h.editor, 0, first, clientMutationId);
    await operation(h, h.owner, 1, reply(first.threadId));
    expect(await operation(h, h.editor, 0, first, clientMutationId))
      .toEqual({ ...a, duplicateDelivery: true });
    await expect(operation(h, h.editor, 0, { ...first, body: "different" }, clientMutationId))
      .rejects.toMatchObject({ status: 409, code: "idempotency_conflict" });
    await expect(operation(h, h.editor, 0, create(h.anchors[1]!)))
      .rejects.toMatchObject({ status: 409, code: "version_conflict", metadata: { currentCommentRevision: 2 } });
    await expect(operation(h, h.editor, 2, create(h.anchors[1]!, first.threadId)))
      .rejects.toMatchObject({ status: 400 });
    await expect(operation(h, h.editor, 2, { ...reply(first.threadId), messageId: first.messageId }))
      .rejects.toMatchObject({ status: 400 });
    await expect(operation(h, h.editor, 2, { kind: "create", threadId: id(), messageId: id(),
      body: "bad anchor", mentionActorIds: [], anchor: { kind: "block", blockId: id() } }))
      .rejects.toMatchObject({ status: 400 });
    expect((await h.comments.getComments(h.projectId, h.owner)).commentRevision).toBe(2);
  });

  it("refuses Viewer resolution and cross-project reads/writes, and rechecks revoked actors before replay", async () => {
    const h = await setup();
    const saved = create(h.anchors[0]!);
    const clientMutationId = id();
    await expect(operation(h, h.viewer, 0, { kind: "resolve", threadId: saved.threadId })).rejects.toMatchObject({ status: 403 });
    await expect(h.comments.getComments(id(), h.owner)).rejects.toMatchObject({ status: 403 });
    const other = await setup();
    await expect(h.comments.getComments(other.projectId, h.editor)).rejects.toMatchObject({ status: 403 });
    await expect(h.comments.applyOperation(other.projectId, h.editor,
      { expectedCommentRevision: 0, clientMutationId: id(), operation: saved }))
      .rejects.toMatchObject({ status: 403 });
    await operation(h, h.editor, 0, saved, clientMutationId);
    await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, null);
    await expect(h.comments.getComments(h.projectId, h.editor)).rejects.toMatchObject({ status: 403 });
    await expect(operation(h, h.editor, 0, saved, clientMutationId)).rejects.toMatchObject({ status: 403 });
    expect((await h.comments.getComments(h.projectId, h.viewer)).commentRevision).toBe(1);
  });

  it("refuses forged operation actor and invalid/foreign/disabled mentions without an existence oracle", async () => {
    const h = await setup();
    const other = await setup();
    const base = create(h.anchors[0]!);
    for (const operationInput of [
      { ...base, actorId: h.owner.principalId },
      { ...base, id: id() },
      { ...base, mentionActorIds: [id()] },
      { ...base, mentionActorIds: [other.owner.principalId] },
    ]) {
      await expect(operation(h, h.editor, 0, operationInput)).rejects.toMatchObject({ status: 400 });
    }
    await h.db.query("UPDATE vera_identity_actors SET disabled_at=now() WHERE id=$1", [h.viewer.principalId]);
    await expect(operation(h, h.editor, 0, { ...base, mentionActorIds: [h.viewer.principalId] }))
      .rejects.toMatchObject({ status: 400 });
    expect((await h.comments.getComments(h.projectId, h.owner)).commentRevision).toBe(0);
    expect((await h.db.query<{ n: number }>("SELECT count(*)::integer AS n FROM stt_comment_events")).rows[0]?.n)
      .toBe(0);
  });

  it("refuses an inactive same-project mention even when the actor identity remains enabled", async () => {
    const h = await setup();
    await h.auth.changeMembership(h.projectId, h.owner, h.viewer.principalId, null);
    await expect(operation(h, h.editor, 0,
      create(h.anchors[0]!, id(), id(), [h.viewer.principalId])))
      .rejects.toMatchObject({ status: 400 });
    expect((await h.comments.getComments(h.projectId, h.owner)).commentRevision).toBe(0);
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_comment_events WHERE project_id=$1", [h.projectId],
    )).rows[0]?.n).toBe(0);
  });

  it("pages only the current project's enabled mention actors and reveals no identity metadata", async () => {
    const h = await setup();
    const stranger = await h.auth.resolveActor({ issuer: "https://foreign.test", subject: "foreign-only" });
    const disabled = await h.auth.resolveActor({ issuer: "https://foreign.test", subject: "disabled" });
    const removed = await h.auth.resolveActor({ issuer: "https://foreign.test", subject: "removed" });
    const foreign = id();
    await h.service.createProject(stranger, { projectId: foreign, title: "Other", clientRequestId: id(),
      document: documentFor(foreign) });
    await h.auth.changeMembership(h.projectId, h.owner, disabled.principalId, "viewer");
    await h.db.query("UPDATE vera_identity_actors SET disabled_at=now() WHERE id=$1", [disabled.principalId]);
    await h.auth.changeMembership(h.projectId, h.owner, removed.principalId, "editor");
    await h.auth.changeMembership(h.projectId, h.owner, removed.principalId, null);

    const actorIds = [h.owner, h.editor, h.viewer].map(({ principalId }) => principalId).sort();
    const first = await h.comments.getMentionTargets(h.projectId, h.viewer, { limit: 2 });
    expect(first).toEqual({ targets: actorIds.slice(0, 2).map((actorId) => ({ actorId })),
      nextAfterActorId: actorIds[1] });
    const last = await h.comments.getMentionTargets(h.projectId, h.viewer, { limit: 2, afterActorId: first.nextAfterActorId! });
    expect(last).toEqual({ targets: [{ actorId: actorIds[2] }], nextAfterActorId: null });
    await expect(h.comments.getMentionTargets(h.projectId, stranger)).rejects.toMatchObject({ status: 403 });
    await expect(h.comments.getMentionTargets(foreign, h.viewer)).rejects.toMatchObject({ status: 403 });
    await expect(h.comments.getMentionTargets(h.projectId, h.viewer, { limit: 101 })).rejects.toMatchObject({ status: 400 });
    await h.auth.changeMembership(h.projectId, h.owner, h.viewer.principalId, null);
    await expect(h.comments.getMentionTargets(h.projectId, h.viewer, { afterActorId: first.nextAfterActorId! }))
      .rejects.toMatchObject({ status: 403 });
  });

  it("cannot reattach an already-attached thread or invent a new event", async () => {
    const h = await setup();
    const first = create(h.anchors[0]!);
    await operation(h, h.editor, 0, first);
    await expect(operation(h, h.editor, 1, {
      kind: "reattach", threadId: first.threadId, anchor: h.anchors[1],
    })).rejects.toMatchObject({ status: 400 });
    expect((await h.comments.getComments(h.projectId, h.owner)).threads[0]?.attachment)
      .toMatchObject({ status: "attached", anchor: h.anchors[0] });
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_comment_events WHERE project_id=$1", [h.projectId],
    )).rows[0]?.n).toBe(1);
  });

  it("rejects corrupt checksums, replay corruption and mismatched document bindings instead of resetting", async () => {
    const h = await setup();
    await operation(h, h.owner, 0, create(h.anchors[0]!));
    const saved = await h.db.query<{ state_digest: string }>(
      "SELECT state_digest FROM stt_comment_heads WHERE project_id=$1", [h.projectId]);
    await h.db.query("UPDATE stt_comment_heads SET state_digest=$2 WHERE project_id=$1",
      [h.projectId, `sha256:${"0".repeat(64)}`]);
    await expect(h.comments.getComments(h.projectId, h.owner)).rejects.toMatchObject({ status: 503 });
    await h.db.query("UPDATE stt_comment_heads SET state_digest=$2 WHERE project_id=$1",
      [h.projectId, saved.rows[0]!.state_digest]);
    await h.db.query("UPDATE stt_comment_heads SET state_json='{}' WHERE project_id=$1", [h.projectId]);
    await expect(h.comments.getComments(h.projectId, h.owner)).rejects.toMatchObject({ status: 503 });
    await h.db.query("UPDATE stt_comment_heads SET state_digest=$2 WHERE project_id=$1",
      [h.projectId, sha256("{}")]);
    await expect(operation(h, h.owner, 1, create(h.anchors[1]!))).rejects.toMatchObject({ status: 503 });
    const other = await setup();
    await operation(other, other.owner, 0, create(other.anchors[0]!));
    await other.db.query("UPDATE stt_comment_heads SET document_revision=2 WHERE project_id=$1", [other.projectId]);
    await expect(other.comments.getComments(other.projectId, other.owner)).rejects.toMatchObject({ status: 503 });
  });

  it("rolls back head creation and event when a late SQL write fails", async () => {
    const h = await setup();
    const brokenPool: SqlPool = { connect: async () => ({
      query: async <T>(sql: string, params?: readonly unknown[]) => {
        if (sql.startsWith("INSERT INTO stt_comment_events")) throw new Error("synthetic storage failure");
        return await h.db.query<T>(sql, params === undefined ? undefined : [...params]);
      },
    } satisfies SqlClient) };
    const broken = new ProjectCommentService(brokenPool, new ProjectAuthorizationService(brokenPool));
    await expect(broken.applyOperation(h.projectId, h.owner, {
      expectedCommentRevision: 0, clientMutationId: id(), operation: create(h.anchors[0]!),
    } satisfies CommentMutationInput)).rejects.toMatchObject({ status: 503 });
    const rows = await h.db.query<{ heads: number; events: number }>(
      "SELECT (SELECT count(*)::integer FROM stt_comment_heads) AS heads," +
      "(SELECT count(*)::integer FROM stt_comment_events) AS events",
    );
    expect(rows.rows[0]).toEqual({ heads: 0, events: 0 });
  });

  it("stales anchors only through trusted document reconciliation, then permits explicit reattach", async () => {
    const h = await setup();
    const first = create(h.anchors[0]!);
    const initial = await operation(h, h.editor, 0, first);
    const revised = structuredClone(h.document);
    const narration = revised.activeDraft.blocks[0] as NarrationBlockV2;
    narration.text = "hello green world";
    narration.tokens[1]!.value = "green";
    narration.tokens[1]!.endOffset = 11;
    narration.tokens[2]!.startOffset = 12;
    narration.tokens[2]!.endOffset = 17;
    narration.version++;
    const changed = checkedDocument(revised, h.projectId);
    await h.db.query("BEGIN");
    try {
      await h.db.query("UPDATE stt_document_heads SET revision=1,document_json=$2,content_digest=$3 " +
        "WHERE project_id=$1", [h.projectId, changed.documentJson, changed.digest]);
      await reconcileCommentsForDocumentRevision(h.db, h.projectId, h.document, 0, revised, 1,
        h.owner.principalId);
      await h.db.query("COMMIT");
    } catch (error) {
      await h.db.query("ROLLBACK");
      throw error;
    }
    const stale = await h.comments.getComments(h.projectId, h.viewer);
    expect(stale.commentRevision).toBe(2);
    expect(stale.documentRevision).toBe(1);
    expect(stale.threads[0]?.attachment).toMatchObject({ status: "stale", quotedText: "blue world" });
    await expect(operation(h, h.editor, 2, { kind: "reattach", threadId: first.threadId,
      anchor: { kind: "block", blockId: id() } })).rejects.toMatchObject({ status: 400 });
    const reattach = { kind: "reattach", threadId: first.threadId, anchor: h.anchors[0] };
    const repaired = await operation(h, h.editor, 2, { ...reattach, targetLabel: "Forged target" });
    expect(await operation(h, h.editor, 2, reattach, repaired.clientMutationId)).toEqual({ ...repaired, duplicateDelivery: true });
    expect((await h.comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment.status).toBe("attached");
    expect(await operation(h, h.editor, 0, first, initial.clientMutationId))
      .toEqual({ ...initial, duplicateDelivery: true });
    const reopened = new ProjectCommentService(h.pool, h.auth);
    expect((await reopened.getComments(h.projectId, h.viewer)).threads[0]).toMatchObject({
      history: [
        { kind: "create", actorId: h.editor.principalId },
        { kind: "reattach", actorId: h.editor.principalId, targetLabel: "“green world” in “hello green world”",
          actedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/u) as unknown },
      ],
    });
    const events = await h.db.query<{ revision: string }>(
      "SELECT comment_revision::text AS revision FROM stt_comment_events ORDER BY comment_revision",
    );
    expect(events.rows.map(({ revision }) => revision)).toEqual(["1", "3"]);
    const attached = await h.comments.getComments(h.projectId, h.viewer);
    const undo = { kind: "reattach_history", threadId: first.threadId, originalOperationId: repaired.clientMutationId, direction: "undo" };
    await expect(operation(h, h.owner, 3, undo)).rejects.toMatchObject({ status: 409 });
    await expect(operation(h, h.viewer, 3, undo)).rejects.toMatchObject({ status: 403 });
    await expect(operation(h, h.editor, 2, undo)).rejects.toMatchObject({ status: 409 });
    await expect(operation(h, h.editor, 3, { ...undo, reattachHistory: {} })).rejects.toMatchObject({ status: 400 });
    expect(await h.comments.getComments(h.projectId, h.viewer)).toEqual(attached);
    const undone = await operation(h, h.editor, 3, undo);
    expect(await operation(h, h.editor, 3, undo, undone.clientMutationId)).toEqual({ ...undone, duplicateDelivery: true });
    const restored = await h.comments.getComments(h.projectId, h.viewer);
    expect(restored.threads[0]?.attachment).toEqual(stale.threads[0]?.attachment);
    expect(restored.threads[0]?.messages).toEqual(attached.threads[0]?.messages);
    expect(restored.threads[0]?.history.slice(0, 2)).toEqual(attached.threads[0]?.history);
    expect(restored.documentRevision).toBe(attached.documentRevision);
    await expect(operation(h, h.editor, 4, undo)).rejects.toMatchObject({ status: 409 });
    const redo = { ...undo, direction: "redo" };
    const redone = await operation(h, h.editor, 4, redo);
    expect(await operation(h, h.editor, 4, redo, redone.clientMutationId)).toEqual({ ...redone, duplicateDelivery: true });
    const final = await reopened.getComments(h.projectId, h.viewer);
    expect(final.threads[0]?.attachment).toEqual(attached.threads[0]?.attachment);
    expect(final.threads[0]?.messages).toEqual(attached.threads[0]?.messages);
    expect(final.threads[0]?.history.filter(step => step.kind === "reattach")).toEqual(attached.threads[0]?.history.slice(1));
    expect(final.documentRevision).toBe(attached.documentRevision);
    expect(final.commentRevision).toBe(5);
    await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, null);
    await expect(operation(h, h.editor, 4, redo, redone.clientMutationId)).rejects.toMatchObject({ status: 403 });
    expect(await h.comments.getComments(h.projectId, h.viewer)).toEqual(final);

  });

  it("distinguishes saved rows that share the same opening when reattaching to words", async () => {
    const h = await setup();
    const orphan = create(h.anchors[0]!);
    await operation(h, h.editor, 0, orphan);
    const document = structuredClone(h.document);
    const second = document.activeDraft.blocks[1] as NarrationBlockV2;
    const targets = ["When the harbor bell sounded at dawn.", "When the harbor bell sounded after dark."]
      .map((line, index) => {
        const row = structuredClone(second);
        row.primaryVisualSequence!.id = id();
        row.primaryVisualSequence!.slots[0]!.id = id();
        let offset = 0;
        return { ...row, id: id(), orderKey: "c" + index, text: line, tokens: line.split(" ").map(value => {
          const token = { id: id(), value, startOffset: offset, endOffset: offset + value.length };
          offset = token.endOffset + 1;
          return token;
        }) };
      });
    document.activeDraft.blocks = targets;
    await h.service.putDocument(h.projectId, h.owner, { expectedRevision: 0, clientMutationId: id(), document });
    const target = targets[0]!;
    const tokenId = target.tokens[0]!.id;
    await operation(h, h.editor, 2, { kind: "reattach", threadId: orphan.threadId,
      anchor: { kind: "text", blockId: target.id, startTokenId: tokenId, endTokenId: tokenId } });
    const saved = await h.comments.getComments(h.projectId, h.viewer);
    expect(saved.threads[0]?.history[1]?.targetLabel).toBe("“When” in “When the harbor… at dawn”");
  });

  it.each(["Harbor repair footage", "On Camera · Tight"])("retains %s through edits, deletion, reattachment and a folded reload", async cardTitle => {
    const h = await setup();
    const [first, second] = h.document.activeDraft.blocks as NarrationBlockV2[];
    const orphan = create(h.anchors[0]!);
    const created = await operation(h, h.editor, 0, orphan);
    const save = (expectedRevision: number, blocks: NarrationBlockV2[]) => h.service.putDocument(h.projectId, h.owner, {
      expectedRevision, clientMutationId: id(), document: { ...h.document, activeDraft: { ...h.document.activeDraft, blocks } },
    });
    const row = structuredClone(second!);
    row.text = "x".repeat(92) + "😀" + "x".repeat(24);
    row.tokens = [{ ...row.tokens[0]!, value: row.text, startOffset: 0, endOffset: row.text.length }];
    await save(0, [row]);
    const wholeRow = { kind: "reattach", threadId: orphan.threadId, anchor: h.anchors[2] };
    const attachedRow = await operation(h, h.editor, 2, wholeRow);
    const reopened = new ProjectCommentService(h.pool, h.auth);
    const history = async () => (await reopened.getComments(h.projectId, h.viewer)).threads[0]!.history;
    const savedRow = (await history())[1]!;
    expect(savedRow.targetLabel).toBe("the whole row “" + "x".repeat(92) + "…”");
    await save(1, [first!, second!]);
    expect((await history())[1]).toEqual(savedRow);
    const visualRow = structuredClone(first!);
    const visual = visualRow.primaryVisualSequence!.slots[0]!;
    if (visual.kind !== "content" || visual.payload.kind !== "visual") throw new Error("Expected a visual fixture.");
    if (cardTitle === "On Camera · Tight") {
      visual.payload = { kind: "on_camera", presenterChoiceId: null, framing: "tight" };
    } else {
      visual.payload.displayName = cardTitle;
    }
    await save(2, [visualRow]);
    const card = { kind: "reattach", threadId: orphan.threadId, anchor: h.anchors[1] };
    const attachedCard = await operation(h, h.editor, 5, card);
    const originalHistory = await history();
    expect(originalHistory.map(step => step.targetLabel)).toEqual([undefined, savedRow.targetLabel, "“" + cardTitle + "”"]);
    const { rows: [head] } = await h.db.query<{ state_json: string }>("SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId]);
    const receipts = new Map([created, attachedRow, attachedCard].map(({ commentRevision, digest }) => [commentRevision, digest]));
    const folded = compactCommentStateV2(deserializeCommentStateV2(head!.state_json), false, receipts);
    const install = async () => {
      const json = serializeCommentStateV2(folded);
      await h.db.query("UPDATE stt_comment_heads SET state_json=$2,state_digest=$3 WHERE project_id=$1", [h.projectId, json, sha256(json)]);
    };
    expect(folded.compacted?.operations).toHaveLength(3);
    await install();
    expect(await history()).toEqual(originalHistory);
    expect(await operation(h, h.editor, 2, wholeRow, attachedRow.clientMutationId))
      .toEqual({ ...attachedRow, duplicateDelivery: true });
    const older = folded.compacted?.operations[1]?.operation;
    if (older?.kind !== "reattach") throw new Error("Expected folded reattachment.");
    delete older.targetLabel;
    await install();
    expect(await history()).toEqual([originalHistory[0], {
      kind: "reattach", actorId: h.editor.principalId, actedAt: savedRow.actedAt,
    }, originalHistory[2]]);
  });

  it.each(["stash_rows", "delete_rows"] as const)("reattaches only newly orphaned row and card comments after saved %s Undo", async (kind) => {
    const h = await setup();
    const cardAnchor = h.anchors[1]!;
    if (cardAnchor.kind !== "card") throw new Error("Expected a card fixture.");
    const rowIds = [cardAnchor.blockId];
    const save = (document: ScriptDocumentV2, expectedRevision: number) => h.service.putDocument(h.projectId, h.owner, {
      expectedRevision, clientMutationId: id(), document,
    });

    // An earlier removal followed by a non-identical restoration must leave its
    // comment stale, even though the original card identity is back in Draft.
    const earlier = createRowEditSessionV2(h.document);
    await operation(h, h.editor, 0, create(cardAnchor));
    const firstRemoval = earlier.apply({ kind: "stash_rows", rowIds, bundleId: id() });
    expect(firstRemoval.ok).toBe(true);
    await save(firstRemoval.document, 0);
    const ordinaryRestore = earlier.undo();
    expect(ordinaryRestore.ok).toBe(true);
    (ordinaryRestore.document.activeDraft.blocks[0] as NarrationBlockV2).notes.push("Not the exact preimage");
    await save(ordinaryRestore.document, 1);
    expect((await h.comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment)
      .toMatchObject({ status: "stale", anchor: cardAnchor });

    const rowComment = create({ kind: "block", blockId: cardAnchor.blockId });
    const cardComment = create(cardAnchor);
    await operation(h, h.editor, 3, rowComment);
    await operation(h, h.editor, 4, cardComment);
    await operation(h, h.owner, 5, reply(cardComment.threadId));
    const before = await h.comments.getComments(h.projectId, h.viewer);
    expect(before.threads.map((thread) => thread.attachment.status)).toEqual(["stale", "attached", "attached"]);

    const session = createRowEditSessionV2(ordinaryRestore.document);
    const removed = session.apply(kind === "stash_rows" ? { kind, rowIds, bundleId: id() } : { kind, rowIds });
    expect(removed.ok).toBe(true);
    await save(removed.document, 2);
    expect((await h.comments.getComments(h.projectId, h.viewer)).threads.map((thread) => thread.attachment.status))
      .toEqual(["stale", "stale", "stale"]);

    const undone = session.undo();
    expect(undone.ok).toBe(true);
    await save(undone.document, 3);
    const reopened = new ProjectCommentService(h.pool, h.auth);
    const after = await reopened.getComments(h.projectId, h.viewer);
    expect(after).toMatchObject({ documentRevision: 4, commentRevision: 8 });
    expect(after.threads).toEqual(before.threads);
    expect((await h.service.getDocument(h.projectId, h.viewer)).document).toEqual(undone.document);
  });

  it("keeps a failed trusted replacement and head write in one rollback boundary", async () => {
    const h = await setup();
    await operation(h, h.owner, 0, create(h.anchors[0]!));
    const revised = { ...h.document, title: "Revision without matching prior state" };
    const checked = checkedDocument(revised, h.projectId);
    await h.db.query("BEGIN");
    try {
      await h.db.query("UPDATE stt_document_heads SET revision=1,document_json=$2,content_digest=$3 " +
        "WHERE project_id=$1", [h.projectId, checked.documentJson, checked.digest]);
      await expect(reconcileCommentsForDocumentRevision(h.db, h.projectId, h.document, 99, revised, 100,
        h.owner.principalId)).rejects.toMatchObject({ status: 503 });
    } finally {
      await h.db.query("ROLLBACK");
    }
    expect((await h.service.getDocument(h.projectId, h.owner)).revision).toBe(0);
    expect((await h.comments.getComments(h.projectId, h.owner)).commentRevision).toBe(1);
  });

  it("advances a byte-identical document revision without inventing comment history", async () => {
    const h = await setup();
    const first = create(h.anchors[0]!);
    const receipt = await operation(h, h.editor, 0, first);
    const before = await h.db.query<{ state_digest: string }>(
      "SELECT state_digest FROM stt_comment_heads WHERE project_id=$1", [h.projectId]);
    await h.db.query("BEGIN");
    try {
      await h.db.query("UPDATE stt_document_heads SET revision=1 WHERE project_id=$1", [h.projectId]);
      await reconcileCommentsForDocumentRevision(h.db, h.projectId, h.document, 0, h.document, 1,
        h.owner.principalId);
      await h.db.query("COMMIT");
    } catch (error) {
      await h.db.query("ROLLBACK");
      throw error;
    }
    const after = await h.db.query<{ state_digest: string }>(
      "SELECT state_digest FROM stt_comment_heads WHERE project_id=$1", [h.projectId]);
    expect(after.rows[0]).toEqual(before.rows[0]);
    expect(await h.comments.getComments(h.projectId, h.editor)).toMatchObject({
      documentRevision: 1, commentRevision: 1,
    });
    expect(await operation(h, h.editor, 0, first, receipt.clientMutationId))
      .toEqual({ ...receipt, duplicateDelivery: true });
    await operation(h, h.owner, 1, reply(first.threadId));
    expect((await h.comments.getComments(h.projectId, h.owner)).commentRevision).toBe(2);
  });
});


it("lets a Viewer create and reply, but only editing roles resolve/reopen/reattach", async () => {
  const h = await setup();
  const comment = create(h.anchors[0]!);
  await operation(h, h.viewer, 0, comment);
  await operation(h, h.viewer, 1, reply(comment.threadId));
  for (const op of [{ kind: "resolve", threadId: comment.threadId },
    { kind: "reopen", threadId: comment.threadId },
    { kind: "reattach", threadId: comment.threadId, anchor: h.anchors[1] }]) {
    await expect(operation(h, h.viewer, 2, op)).rejects.toMatchObject({ status: 403 });
  }
  const current = await h.comments.getComments(h.projectId, h.owner);
  expect(current.commentRevision).toBe(2);
  expect(current.threads[0]?.messages.map((m) => m.actorId)).toEqual([h.viewer.principalId, h.viewer.principalId]);
});

const roles = ["owner", "editor", "researcher", "viewer"] as const;
async function withResearcher() {
  const h = await setup();
  const researcher = await h.auth.resolveActor({ issuer: "https://trusted.suite.test", subject: "researcher" });
  await h.auth.changeMembership(h.projectId, h.owner, researcher.principalId, "researcher");
  return { ...h, researcher };
}
describe("editing your own comments (#1075)", () => {
  const edit = (threadId: string, messageId: string, body: string, mentionActorIds: string[] = []) =>
    ({ kind: "edit", threadId, messageId, body, mentionActorIds });
  const contents = async (h: Awaited<ReturnType<typeof setup>>) => {
    const tables = await h.db.query<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY 1");
    const all: Record<string, string[]> = {};
    for (const { name } of tables.rows) {
      all[name] = (await h.db.query<{ row: string }>(`SELECT row_to_json(t)::text AS row FROM "${name}" t`)).rows.map(({ row }) => row).sort();
    }
    return all;
  };

  it("lets every role edit its own words, and refuses everyone else, Producers included", async () => {
    const h = await withResearcher();
    let revision = 0;
    for (const author of roles) {
      const comment = { ...create(h.anchors[2]!), body: "Written by " + author };
      await operation(h, h[author], revision++, comment);
      const before = await h.comments.getComments(h.projectId, h.owner);
      for (const other of roles.filter(role => role !== author)) {
        const change = edit(comment.threadId, comment.messageId, "Changed by " + other);
        await expect(operation(h, h[other], revision, change)).rejects.toMatchObject({ status: 403, code: "action_not_allowed" });
        // A stale page learns nothing else either.
        await expect(operation(h, h[other], 0, change)).rejects.toMatchObject({ status: 403 });
      }
      expect(await h.comments.getComments(h.projectId, h.owner)).toEqual(before);
      await operation(h, h[author], revision++, edit(comment.threadId, comment.messageId, "Edited by " + author));
      const message = (await h.comments.getComments(h.projectId, h.viewer)).threads.at(-1)!.messages[0]!;
      expect(message).toMatchObject({ actorId: h[author].principalId, body: "Edited by " + author, versions: [{ body: "Written by " + author }] });
    }
    // The author cannot be supplied by the client.
    const thread = (await h.comments.getComments(h.projectId, h.owner)).threads.at(-1)!;
    await expect(operation(h, h.owner, revision, { ...edit(thread.id, thread.messages[0]!.id, "Forged"), actorId: h.viewer.principalId }))
      .rejects.toMatchObject({ status: 400 });
    // Losing membership ends the right to edit.
    await h.auth.changeMembership(h.projectId, h.owner, h.viewer.principalId, null);
    await expect(operation(h, h.viewer, revision, edit(thread.id, thread.messages[0]!.id, "After leaving"))).rejects.toMatchObject({ status: 403 });
  });

  it("keeps every earlier version with its time, newest first, in any thread state, through reload and script edits", async () => {
    const h = await setup();
    const comment = { ...create(h.anchors[0]!), type: "citation", body: "One" };
    await operation(h, h.viewer, 0, comment);
    await operation(h, h.viewer, 1, edit(comment.threadId, comment.messageId, "Two"));
    await operation(h, h.editor, 2, { kind: "resolve", threadId: comment.threadId });
    await operation(h, h.viewer, 3, edit(comment.threadId, comment.messageId, "Three"));
    const changed = structuredClone(h.document);
    (changed.activeDraft.blocks[0] as NarrationBlockV2).tokens.splice(1, 2);
    (changed.activeDraft.blocks[0] as NarrationBlockV2).text = "hello";
    await h.service.putDocument(h.projectId, h.owner, { expectedRevision: 0, clientMutationId: id(), document: changed });
    await operation(h, h.viewer, 5, edit(comment.threadId, comment.messageId, "Four"));
    const view = await new ProjectCommentService(h.pool, h.auth).getComments(h.projectId, h.owner);
    const thread = view.threads[0]!, message = thread.messages[0]!;
    expect(thread).toMatchObject({ type: "citation", resolved: true, attachment: { status: "stale" } });
    expect(message).toMatchObject({ body: "Four", versions: [{ body: "Three" }, { body: "Two" }, { body: "One" }] });
    const times = [...message.versions!].reverse().map(version => version.postedAt).concat(message.editedAt);
    expect(times.every(time => /^\d{4}-.*Z$/u.test(time ?? ""))).toBe(true);
    expect(times).toEqual([...times].sort());
    expect(message.versions!.at(-1)!.postedAt).toBe(message.postedAt);
    // The thread's own history stays its actions; the versions carry the edits.
    expect(thread.history.map(({ kind }) => kind)).toEqual(["create", "resolve"]);
  });

  it("notifies nobody: an edit changes only the comment tables, even when it adds a mention", async () => {
    const h = await setup();
    const comment = create(h.anchors[0]!, id(), id(), [h.owner.principalId]);
    await operation(h, h.editor, 0, comment);
    const before = await contents(h);
    await operation(h, h.editor, 1, edit(comment.threadId, comment.messageId, "Now for both", [h.owner.principalId, h.viewer.principalId]));
    const after = await contents(h);
    expect(Object.keys(after).filter(name => JSON.stringify(after[name]) !== JSON.stringify(before[name])))
      .toEqual(["stt_comment_events", "stt_comment_heads"]);
    // Mention rules are posting's: a new one must be an active member. One already there may have left since.
    await expect(operation(h, h.editor, 2, edit(comment.threadId, comment.messageId, "Outsider", [id()]))).rejects.toMatchObject({ status: 400 });
    await h.auth.changeMembership(h.projectId, h.owner, h.viewer.principalId, null);
    await operation(h, h.editor, 2, edit(comment.threadId, comment.messageId, "Viewer has left", [h.viewer.principalId]));
  });

  it("saves a retried edit once, and refuses empty, unchanged, oversized and unknown edits", async () => {
    const h = await setup();
    const comment = create(h.anchors[0]!);
    await operation(h, h.editor, 0, comment);
    const mutation = id(), change = edit(comment.threadId, comment.messageId, "Once");
    const receipt = await operation(h, h.editor, 1, change, mutation);
    await operation(h, h.owner, 2, reply(comment.threadId));
    expect(await operation(h, h.editor, 1, change, mutation)).toEqual({ ...receipt, duplicateDelivery: true });
    await expect(operation(h, h.editor, 1, { ...change, body: "Other" }, mutation)).rejects.toMatchObject({ code: "idempotency_conflict" });
    await expect(operation(h, h.editor, 1, edit(comment.threadId, comment.messageId, "Stale page")))
      .rejects.toMatchObject({ code: "version_conflict", metadata: { currentCommentRevision: 3 } });
    for (const refused of [{ ...change, body: "   " }, change, { ...change, body: "x".repeat(20_001) }, { ...change, messageId: id() }, { ...change, threadId: id() }]) {
      await expect(operation(h, h.editor, 3, refused)).rejects.toMatchObject({ status: 400 });
    }
    expect((await h.comments.getComments(h.projectId, h.owner)).threads[0]!.messages[0]!.versions).toHaveLength(1);
  });
});

describe("deleting your own comments (#1351)", () => {
  const remove = (threadId: string, messageId: string) => ({ kind: "delete", threadId, messageId });
  const edit = (threadId: string, messageId: string, body: string) => ({ kind: "edit", threadId, messageId, body, mentionActorIds: [] });
  /** Every stored value in the database, as text. */
  const everything = async (h: Awaited<ReturnType<typeof setup>>) => {
    const tables = await h.db.query<{ name: string }>(
      "SELECT table_name AS name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE'");
    let all = "";
    for (const { name } of tables.rows) {
      all += (await h.db.query<{ row: string }>(`SELECT row_to_json(t)::text AS row FROM "${name}" t`)).rows.map(({ row }) => row).join("\n");
    }
    return all;
  };

  it("lets every role delete only its own message, and refuses everyone else, Producers included", async () => {
    const h = await withResearcher();
    let revision = 0;
    for (const author of roles) {
      const comment = create(h.anchors[2]!);
      await operation(h, h[author], revision++, comment);
      const before = await h.comments.getComments(h.projectId, h.owner);
      for (const other of roles.filter(role => role !== author)) {
        for (const at of [revision, 0]) {
          await expect(operation(h, h[other], at, remove(comment.threadId, comment.messageId))).rejects.toMatchObject({ status: 403, code: "action_not_allowed" });
        }
      }
      expect(await h.comments.getComments(h.projectId, h.owner)).toEqual(before);
      await operation(h, h[author], revision++, remove(comment.threadId, comment.messageId));
      expect((await h.comments.getComments(h.projectId, h.owner)).threads).toEqual([]);
    }
  });

  it("removes a message's text and earlier versions from every table, and from every read", async () => {
    const h = await setup();
    const comment = { ...create(h.anchors[0]!), type: "productionNote", body: "SECRET-first" }, answer = { ...reply(comment.threadId), body: "SECRET-reply" };
    await operation(h, h.editor, 0, { ...comment, mentionActorIds: [h.viewer.principalId] });
    await operation(h, h.editor, 1, edit(comment.threadId, comment.messageId, "SECRET-second"));
    await operation(h, h.viewer, 2, answer);
    await operation(h, h.viewer, 3, edit(comment.threadId, answer.messageId, "SECRET-reply-edited"));
    const kept = reply(comment.threadId);
    await operation(h, h.owner, 4, kept);
    // Four texts, each in the saved state and in the event log.
    expect((await everything(h)).match(/SECRET/gu)).toHaveLength(8);

    // A reply disappears.
    await operation(h, h.viewer, 5, remove(comment.threadId, answer.messageId));
    expect(await everything(h)).not.toMatch(/SECRET-reply/u);
    // The first message leaves "Comment deleted" in its place; the thread keeps its type, its words and its replies.
    await operation(h, h.editor, 6, remove(comment.threadId, comment.messageId));
    expect(await everything(h)).not.toMatch(/SECRET/u);
    const view = await new ProjectCommentService(h.pool, h.auth).getComments(h.projectId, h.viewer);
    expect(view.threads).toMatchObject([{ id: comment.threadId, type: "productionNote", resolved: false,
      attachment: { status: "attached", quotedText: "blue world" },
      messages: [{ id: comment.messageId, deleted: true, body: "", mentionActorIds: [] }, { id: kept.messageId, body: "Second message" }],
      history: [{ kind: "create" }, { kind: "reply", actorId: h.owner.principalId }] }]);
    expect(view.threads[0]!.messages[0]).not.toHaveProperty("versions");
    expect(view.threads[0]!.messages[0]).not.toHaveProperty("postedAt");

    // It cannot be edited, deleted again or have its ID taken; the thread goes on.
    for (const refused of [edit(comment.threadId, comment.messageId, "Back"), remove(comment.threadId, comment.messageId),
      { ...reply(comment.threadId), messageId: answer.messageId }, { ...create(h.anchors[0]!), threadId: id(), messageId: comment.messageId }]) {
      await expect(operation(h, h.editor, 7, refused)).rejects.toMatchObject({ status: 400 });
    }
    await operation(h, h.viewer, 7, reply(comment.threadId));

    // The saved state still loads after the script changes, and the text has not come back.
    const changed = structuredClone(h.document);
    changed.title = "Changed later";
    await h.service.putDocument(h.projectId, h.owner, { expectedRevision: 0, clientMutationId: id(), document: changed });
    expect((await h.comments.getComments(h.projectId, h.owner)).threads[0]!.messages).toHaveLength(3);
    expect(await everything(h)).not.toMatch(/SECRET/u);
  });

  it("takes the whole thread with its last message, in any state, and leaves nothing behind", async () => {
    const h = await setup();
    const comment = { ...create(h.anchors[0]!), type: "citation" };
    await operation(h, h.viewer, 0, comment);
    await operation(h, h.editor, 1, { kind: "resolve", threadId: comment.threadId });
    await operation(h, h.viewer, 2, remove(comment.threadId, comment.messageId));
    expect(await h.comments.getComments(h.projectId, h.owner)).toMatchObject({ commentRevision: 3, threads: [] });
    await expect(operation(h, h.editor, 3, { kind: "reopen", threadId: comment.threadId })).rejects.toMatchObject({ status: 400 });
    await expect(operation(h, h.viewer, 3, { ...create(h.anchors[0]!), threadId: comment.threadId })).rejects.toMatchObject({ status: 400 });
    // Changing a type is deleting and adding again.
    const again = create(h.anchors[0]!);
    await operation(h, h.viewer, 3, again);
    const answer = reply(again.threadId);
    await operation(h, h.owner, 4, answer);
    await operation(h, h.viewer, 5, remove(again.threadId, again.messageId));
    // Only "Comment deleted" would be left, so the thread goes with its last reply.
    await operation(h, h.owner, 6, remove(again.threadId, answer.messageId));
    expect((await h.comments.getComments(h.projectId, h.owner)).threads).toEqual([]);
    expect(await everything(h)).not.toMatch(/Unique comment sentinel|Second message/u);
  });

  it("answers a repeated delivery of the delete, and of what it deleted, without bringing the text back", async () => {
    const h = await setup();
    const comment = create(h.anchors[0]!), posted = id(), edited = id(), deleted = id();
    const change = edit(comment.threadId, comment.messageId, "Edited text"), removal = remove(comment.threadId, comment.messageId);
    await operation(h, h.viewer, 0, comment, posted);
    await operation(h, h.viewer, 1, change, edited);
    const receipt = await operation(h, h.viewer, 2, removal, deleted);
    expect(await operation(h, h.viewer, 2, removal, deleted)).toEqual({ ...receipt, duplicateDelivery: true });
    expect(await operation(h, h.viewer, 0, comment, posted)).toMatchObject({ commentRevision: 1, duplicateDelivery: true });
    expect(await operation(h, h.viewer, 1, change, edited)).toMatchObject({ commentRevision: 2, duplicateDelivery: true });
    await expect(operation(h, h.viewer, 0, { ...comment, body: "Guess" }, posted)).rejects.toMatchObject({ code: "idempotency_conflict" });
    expect(await everything(h)).not.toMatch(/Unique comment sentinel|Edited text/u);
  });

  it("keeps the event log append-only except for that one removal", async () => {
    const h = await setup();
    const comment = create(h.anchors[0]!);
    await operation(h, h.viewer, 0, comment);
    await operation(h, h.viewer, 1, reply(comment.threadId));
    const refuse = async (sql: string) => await expect(h.db.query(sql)).rejects.toThrow(/append-only/u);
    const gone = "((operation_json::jsonb - 'body' - 'mentionActorIds') || '{\"redacted\": true}')::text";
    await refuse("DELETE FROM stt_comment_events");
    await refuse("UPDATE stt_comment_events SET created_at=now() + interval '1 day'");
    await refuse("UPDATE stt_comment_events SET operation_json=(operation_json::jsonb || '{\"body\": \"Rewritten\"}')::text");
    await refuse("UPDATE stt_comment_events SET operation_json=(operation_json::jsonb - 'body')::text");
    await refuse(`UPDATE stt_comment_events SET operation_json=${gone}, document_revision=9`);
    await operation(h, h.viewer, 2, remove(comment.threadId, comment.messageId));
    await refuse("UPDATE stt_comment_events SET operation_json=operation_json WHERE comment_revision=1");
    await refuse("UPDATE stt_comment_events SET operation_json=(operation_json::jsonb || '{\"body\": \"Back\"}')::text WHERE comment_revision=1");
  });

  it("refuses a redacted operation from a client", async () => {
    const h = await setup();
    const { kind, threadId, messageId, anchor } = create(h.anchors[0]!);
    await expect(operation(h, h.owner, 0, { kind, threadId, messageId, anchor, redacted: true })).rejects.toMatchObject({ status: 400 });
    await expect(operation(h, h.owner, 0, { ...create(h.anchors[0]!), redacted: true })).rejects.toMatchObject({ status: 400 });
  });

  it("can always delete: text jsonb cannot read, and a history already at its limit", async () => {
    const h = await setup();
    for (const body of ["a\0b", "half \ud83d"]) {
      await expect(operation(h, h.editor, 0, { ...create(h.anchors[0]!), body })).rejects.toMatchObject({ status: 400 });
    }
    // Saved before that check existed, in a project that has used up its whole history.
    const threadId = id(), messageId = id(), mutation = id();
    const first = { kind: "create" as const, id: mutation, actorId: h.editor.principalId, threadId, messageId,
      body: "SECRET \0 half \ud83d", mentionActorIds: [], anchor: h.anchors[0]! };
    const operations = [first, ...Array.from({ length: MAX_COMMENT_OPERATIONS - 1 }, (_, n) =>
      ({ kind: n % 2 ? "reopen" : "resolve", id: "op-" + n, actorId: h.owner.principalId, threadId }))];
    const state = JSON.stringify({ schemaVersion: "authoring-comments/v1", initialDocument: h.document, operations });
    await h.db.query("INSERT INTO stt_comment_heads(project_id,document_id,document_revision,comment_revision,state_json,state_digest,updated_by) " +
      "VALUES($1,$2,0,$3,$4,$5,$6)", [h.projectId, h.document.id, MAX_COMMENT_OPERATIONS, state, sha256(state), h.owner.principalId]);
    await h.db.query("INSERT INTO stt_comment_events(project_id,comment_revision,expected_comment_revision,document_revision,actor_id," +
      "client_mutation_id,request_digest,operation_json) VALUES($1,1,0,0,$2,$3,$4,$5)",
    [h.projectId, h.editor.principalId, mutation, "sha256:" + "a".repeat(64), JSON.stringify(first)]);
    await expect(operation(h, h.owner, MAX_COMMENT_OPERATIONS, reply(threadId))).rejects.toMatchObject({ status: 400 });
    await operation(h, h.editor, MAX_COMMENT_OPERATIONS, remove(threadId, messageId));
    expect((await h.comments.getComments(h.projectId, h.owner)).threads).toEqual([]);
    expect(await everything(h)).not.toMatch(/SECRET/u);
    // The deletion does not use up the history that saving the script needs.
    await h.service.putDocument(h.projectId, h.owner, { expectedRevision: 0, clientMutationId: id(), document: { ...h.document, title: "Still saving" } });
    expect(await h.comments.getComments(h.projectId, h.owner)).toMatchObject({ documentRevision: 1, threads: [] });
  });
});

it("persists a graphic event comment and reattachment label without granting Viewer editing authority", async () => {
  const h = await setup();
  const document = structuredClone(h.document);
  const row = document.activeDraft.blocks[0] as NarrationBlockV2;
  const event: NarrationBlockV2["overlayEvents"][number] = {
    id: id(), version: 1,
    payload: { kind: "visual", payloadId: id(), pictureKind: "graphic", displayName: "Synthetic lower third",
      source: { kind: "graphic_revision", graphicId: id(), revisionId: id() },
      sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain" },
    timing: { kind: "timed", durationMs: 1000, start: { kind: "word", anchor: {
      blockId: row.id, tokenId: row.tokens[0]!.id, affinity: "before",
      quotedWord: row.tokens[0]!.value, anchorVersion: row.version } } },
  };
  row.overlayEvents.push(event);
  const save = (document: ScriptDocumentV2, expectedRevision: number) => h.service.putDocument(h.projectId, h.owner, {
    expectedRevision, clientMutationId: id(), document,
  });
  await save(document, 0);
  const anchor: CommentAnchorV2 = { kind: "card", blockId: row.id, cardId: event.id };
  const original = create(anchor);
  await operation(h, h.viewer, 0, original);
  if (event.payload.kind !== "visual") throw new Error("Expected graphic payload");
  await expect(operation(h, h.viewer, 1, create({ ...anchor, cardId: event.payload.payloadId }))).rejects.toMatchObject({ status: 400 });
  const session = createRowEditSessionV2(document);
  const removed = session.apply({ kind: "edit_row", rowId: row.id, row: { ...row, overlayEvents: [] } });
  expect(removed.ok).toBe(true);
  await save(removed.document, 1);
  const read = () => new ProjectCommentService(h.pool, h.auth).getComments(h.projectId, h.viewer);
  expect((await read()).threads[0]!.attachment).toMatchObject({ anchor, status: "stale" });
  const restored = session.undo();
  expect(restored.ok).toBe(true);
  // A deliberately non-identical restore leaves the old discussion orphaned.
  (restored.document.activeDraft.blocks[0] as NarrationBlockV2).notes.push("Independent edit");
  await save(restored.document, 2);
  const before = await read();
  expect(before.threads[0]!.attachment.status).toBe("stale");
  const reattach = { kind: "reattach", threadId: original.threadId, anchor };
  await expect(operation(h, h.viewer, before.commentRevision, reattach)).rejects.toMatchObject({ status: 403 });
  await operation(h, h.editor, before.commentRevision, reattach);
  const after = await read();
  expect(after.threads[0]!.attachment).toMatchObject({ anchor, status: "attached" });
  expect(after.threads[0]!.history.at(-1)).toMatchObject({ targetLabel: "“Synthetic lower third”" });
  expect(after.threads[0]!.messages).toEqual(before.threads[0]!.messages);
});
