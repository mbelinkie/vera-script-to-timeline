import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { applyRowEditV2, compactCommentStateV2, deserializeCommentStateV2, serializeCommentStateV2,
  type CommentAnchorCaptureV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthorizationService, type SqlClient, type SqlPool } from "@vera/project-authorization";
import { afterEach, describe, expect, it, vi } from "vitest";

import { completeStashReturns, ProjectCommentService, type CommentAnchorResolver } from "../src/comments.js";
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

  it.each(["normal", "folded", "folded-later-no-op"] as const)("checks the authorized compact-note return (%s)", async (mode) => {
    const foldHistory = mode !== "normal";
    const h = await setup();
    if (!h.block.primaryVisualSequence) throw new Error("Expected the default camera sequence");
    h.block.primaryVisualSequence.slots = [{
      id: id(), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
    }];
    const anchor = { kind: "text" as const, blockId: h.block.id,
      startTokenId: h.block.tokens[1]!.id, endTokenId: h.block.tokens[1]!.id };
    let liveRevision = 0;
    let liveSequence = 1;
    let liveAnchorBlockId: string | null = h.block.id;
    const resolve: CommentAnchorResolver = async () => ({
      documentRevision: liveRevision, liveSequence, materialized: true,
      matches: async (capture) => capture.anchor.kind === "text" &&
        capture.anchor.blockId === liveAnchorBlockId && capture.liveText?.quote === "blue",
      capture: async (currentAnchor) => currentAnchor.kind === "text" &&
        currentAnchor.blockId === liveAnchorBlockId
        ? { projectId: h.projectId, documentRevision: liveRevision, liveSequence, anchor: currentAnchor,
          liveText: { startRelative: "AA==", endRelative: "AQ==", quote: "blue", characterDigest: "c".repeat(64) } }
        : null,
    });
    const comments = new ProjectCommentService(h.pool, h.auth, resolve);
    const documents = new ProjectDocumentService(h.pool, h.auth, undefined, undefined, undefined, undefined, undefined, resolve);
    const anchorCapture: CommentAnchorCaptureV2 = { projectId: h.projectId, documentRevision: 0,
      liveSequence: 1, anchor, liveText: { startRelative: "AA==", endRelative: "AQ==",
        quote: "blue", characterDigest: "a".repeat(64) } };
    const created = await comments.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: 0, clientMutationId: id(), operation: { ...h.create, anchor, anchorCapture },
    });
    const bundleId = id();
    const stashRowId = id();
    const cut = applyRowEditV2(h.document, 0, { kind: "stash_selected_words", rowId: h.block.id,
      bundleId, stashRowId, words: { startTokenId: h.block.tokens[1]!.id, endTokenId: h.block.tokens[1]!.id } });
    expect(cut.ok, JSON.stringify(cut.diagnostics)).toBe(true);
    const parked = await documents.putDocument(h.projectId, h.owner, {
      expectedRevision: 0, clientMutationId: id(), document: cut.document,
    });
    expect(parked).toMatchObject({ revision: 1, duplicateDelivery: false });
    liveRevision = 1;
    liveSequence = 2;
    liveAnchorBlockId = null;
    expect((await comments.getComments(h.projectId, h.owner)).threads[0]?.attachment)
      .toMatchObject({ status: "stale", quotedText: "blue" });

    const placedReceipt = await documents.applyExtrasOperation(h.projectId, h.owner, {
      expectedRevision: 1, clientMutationId: id(), operation: { kind: "place_stash_rows", rowIds: [stashRowId],
        includeDescendants: false, destination: { sectionId: null, afterRowId: h.block.id, beforeRowId: null } },
    });
    expect(placedReceipt).toMatchObject({ revision: 2, duplicateDelivery: false });
    const placedDocument = await documents.getDocument(h.projectId, h.owner);
    const placed = placedDocument.document.activeDraft.blocks.find(row =>
      row.type === "narration" && row.stashOrigin?.sourceNoteRowId === stashRowId);
    if (!placed || placed.type !== "narration") throw new Error("Expected the placed spoken note copy");
    expect(placed.id).not.toBe(stashRowId);
    expect(placed.tokens[0]!.id).not.toBe(h.block.tokens[1]!.id);
    liveRevision = 2;
    liveSequence = 3;
    liveAnchorBlockId = placed.id;
    const actor = (await h.db.query<{ updated_by: string }>(
      "SELECT updated_by FROM stt_comment_heads WHERE project_id=$1", [h.projectId])).rows[0]!.updated_by;
    const beforeCapture = await comments.getComments(h.projectId, h.owner);
    expect(beforeCapture.threads[0]?.attachment.status).toBe("stale");
    if (foldHistory) {
      const saved = (await h.db.query<{ state_json: string }>(
        "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId])).rows[0]!;
      const folded = compactCommentStateV2(deserializeCommentStateV2(saved.state_json), false,
        new Map([[created.commentRevision, created.digest]]));
      expect(folded.history).toEqual([]);
      expect(folded.threads[0]!.attachment.pendingStashReturnV1).toMatchObject({ returnOperationId: "document-revision:2" });
      const json = serializeCommentStateV2(folded);
      await h.db.query("UPDATE stt_comment_heads SET state_json=$2,state_digest=$3 WHERE project_id=$1",
        [h.projectId, json, sha256(json)]);
    }
    if (mode === "folded-later-no-op") {
      // An identical saved document still has a new storage revision. The
      // folded proof cannot authorize a capture at that later revision.
      await documents.putDocument(h.projectId, h.owner, {
        expectedRevision: 2, clientMutationId: id(), document: placedDocument.document,
      });
      liveRevision = 3;
      liveSequence = 4;
      await completeStashReturns(h.db, h.projectId, actor, (await resolve(h.db, h.projectId))!);
      expect(await comments.getComments(h.projectId, h.owner)).toMatchObject({
        documentRevision: 3, threads: [{ attachment: { status: "stale" } }],
      });
      const saved = (await h.db.query<{ state_json: string }>(
        "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId])).rows[0]!;
      const state = deserializeCommentStateV2(saved.state_json);
      expect(state.threads[0]!.attachment.pendingStashReturnV1).toBeUndefined();
      expect(state.threads[0]!.attachment.anchorCapture).toBeUndefined();
      return;
    }
    await completeStashReturns(h.db, h.projectId, actor, (await resolve(h.db, h.projectId))!);
    const view = await comments.getComments(h.projectId, h.owner);
    expect(view).toMatchObject({ documentRevision: 2, commentRevision: 4, threads: [{
      id: h.threadId, attachment: { status: "attached", quotedText: "blue", anchor: {
        kind: "text", blockId: placed.id, startTokenId: placed.tokens[0]!.id, endTokenId: placed.tokens[0]!.id,
      }, tokens: [{ id: placed.tokens[0]!.id, value: "blue" }] },
    }] });
    expect(view.threads[0]!.attachment).not.toHaveProperty("anchorCapture");
    const persisted = await h.db.query<{ state_json: string }>(
      "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId]);
    const state = deserializeCommentStateV2(persisted.rows[0]!.state_json);
    if (foldHistory) expect(state.compacted?.revision).toBe(3);
    else expect(state.history.at(-2)).toMatchObject({ kind: "replace_document", stashNoteReturnsV1: [stashRowId] });
    expect(state.history.at(-1)).toMatchObject({ kind: "complete_stash_return", threadId: h.threadId });
    expect(state.threads[0]!.attachment.anchor).toEqual(view.threads[0]!.attachment.anchor);
    expect(state.threads[0]!.attachment.anchorCapture).toMatchObject({
      anchor: view.threads[0]!.attachment.anchor, liveText: { quote: "blue", characterDigest: "c".repeat(64) },
    });
    expect(state.threads[0]!.attachment.pendingStashReturnV1).toBeUndefined();
    expect((await h.db.query<{ n: number }>(
      "SELECT count(*)::integer AS n FROM stt_comment_events")).rows[0]?.n).toBe(1);

    // Once the new relative-position proof is durable, a later CRDT edit of
    // that exact occurrence stales the thread rather than recapturing by text.
    liveSequence = 4;
    liveAnchorBlockId = null;
    expect((await comments.getComments(h.projectId, h.owner)).threads[0]?.attachment.status).toBe("stale");
  });

  it("does not park a live comment whose original CRDT selection was already stale before word Stash", async () => {
    const h = await setup();
    if (!h.block.primaryVisualSequence) throw new Error("Expected the default camera sequence");
    h.block.primaryVisualSequence.slots = [{
      id: id(), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
    }];
    const anchor = { kind: "text" as const, blockId: h.block.id,
      startTokenId: h.block.tokens[1]!.id, endTokenId: h.block.tokens[1]!.id };
    let liveMatches = true;
    let liveMaterialized = true;
    let liveSequence = 1;
    const resolve: CommentAnchorResolver = async (db, projectId) => {
      const head = await db.query<{ revision: string }>(
        "SELECT revision::text FROM stt_document_heads WHERE project_id=$1", [projectId]);
      const documentRevision = Number(head.rows[0]?.revision ?? 0);
      return {
        documentRevision, liveSequence, materialized: liveMaterialized,
        matches: async () => liveMatches,
        matchesLockedRange: async () => liveMatches,
        capture: async (currentAnchor) => ({ projectId, documentRevision, liveSequence: 1, anchor: currentAnchor,
          liveText: { startRelative: "AA==", endRelative: "AQ==", quote: "blue", characterDigest: "b".repeat(64) } }),
      };
    };
    const comments = new ProjectCommentService(h.pool, h.auth, resolve);
    const documents = new ProjectDocumentService(h.pool, h.auth, undefined, undefined, undefined, undefined, undefined, resolve);
    const anchorCapture: CommentAnchorCaptureV2 = { projectId: h.projectId, documentRevision: 0,
      liveSequence: 1, anchor, liveText: { startRelative: "AA==", endRelative: "AQ==",
        quote: "blue", characterDigest: "a".repeat(64) } };
    await comments.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: 0, clientMutationId: id(), operation: { ...h.create, anchor, anchorCapture },
    });
    liveMatches = false;
    liveMaterialized = false;
    liveSequence = 2;
    const bundleId = id();
    const stashRowId = id();
    const cut = applyRowEditV2(h.document, 0, { kind: "stash_selected_words", rowId: h.block.id,
      bundleId, stashRowId, words: { startTokenId: h.block.tokens[1]!.id, endTokenId: h.block.tokens[1]!.id } });
    expect(cut.ok, JSON.stringify(cut.diagnostics)).toBe(true);
    await documents.putDocument(h.projectId, h.owner, {
      expectedRevision: 0, clientMutationId: id(), document: cut.document,
    });
    expect((await comments.getComments(h.projectId, h.owner)).threads[0]?.attachment.status).toBe("stale");
    const afterCut = await h.db.query<{ state_json: string }>(
      "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId]);
    expect(deserializeCommentStateV2(afterCut.rows[0]!.state_json).threads[0]!.attachment.parkedStashRangeV1)
      .toBeUndefined();

    await documents.applyExtrasOperation(h.projectId, h.owner, {
      expectedRevision: 1, clientMutationId: id(), operation: { kind: "place_stash_rows", rowIds: [stashRowId],
        includeDescendants: false, destination: { sectionId: null, afterRowId: h.block.id, beforeRowId: null } },
    });
    expect((await comments.getComments(h.projectId, h.owner)).threads[0]?.attachment.status).toBe("stale");
    const afterPlace = await h.db.query<{ state_json: string }>(
      "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId]);
    const state = deserializeCommentStateV2(afterPlace.rows[0]!.state_json);
    expect(state.threads[0]!.attachment.pendingStashReturnV1).toBeUndefined();
    expect(state.threads[0]!.attachment.parkedStashRangeV1).toBeUndefined();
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

  it("#792 Restore keeps a retained passage's thread attached and stales a removed one", async () => {
    const h = await setup();
    const checkpointId = id();
    await h.service.createCheckpoint(h.projectId, h.owner, {
      checkpointId, clientMutationId: id(), sourceRevision: 0, name: "Before the added word",
    });
    // A later revision appends one word; the second thread anchors only to it.
    const later = structuredClone(h.document);
    const row = later.activeDraft.blocks[0] as NarrationBlockV2;
    const added = id();
    row.text = "hello blue world again";
    row.tokens.push({ id: added, value: "again", startOffset: 17, endOffset: 22 });
    row.version++;
    await put(h, later);
    await comment(h);
    const removedThread = id();
    await h.comments.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: 1, clientMutationId: id(), operation: {
        kind: "create", threadId: removedThread, messageId: id(), body: "Comment on the added word",
        mentionActorIds: [], anchor: { kind: "text", blockId: h.block.id, startTokenId: added, endTokenId: added },
      },
    });
    const restored = await h.service.restoreCheckpoint(h.projectId, h.owner, checkpointId,
      { expectedRevision: 1, clientMutationId: id() });
    expect(restored.revision).toBe(2);
    const view = await h.comments.getComments(h.projectId, h.owner);
    expect(view.documentRevision).toBe(2);
    const thread = (threadId: string) => view.threads.find(item => item.id === threadId);
    expect(thread(h.threadId)?.attachment).toMatchObject({ status: "attached", quotedText: "blue world" });
    expect(thread(h.threadId)?.messages[0]?.body).toBe("Comment sentinel 385");
    expect(thread(removedThread)?.attachment).toMatchObject({ status: "stale", quotedText: "again" });
    expect(thread(removedThread)?.messages[0]?.body).toBe("Comment on the added word");
  });
});
