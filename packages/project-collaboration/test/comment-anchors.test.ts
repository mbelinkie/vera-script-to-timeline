import { randomUUID } from "node:crypto";

import { applyRowEditV2, commentOperationCountV2, compactCommentStateV2, deserializeCommentStateV2, serializeCommentStateV2, type CommentAnchorCaptureV2, type CommentAnchorV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectCommentService, sha256 } from "@vera/project-documents";
import { afterEach, expect, it, vi } from "vitest";

import { CollaborationClient } from "../src/client.js";
import { liveCommentAnchorResolver } from "../src/comment-anchors.js";
import { captureLiveCommentAnchor, commentDocument } from "../src/comment-selection.js";
import { ContributionEvidenceReader } from "../src/contribution-evidence.js";
import { findDraftRowText } from "../src/tree.js";
import { editRow, harness, link, narrationRow, rowText, settle } from "./helpers.js";

vi.setConfig({ testTimeout: 30_000 });

type Scope = Awaited<ReturnType<typeof harness>>;
type TextAnchor = Extract<CommentAnchorV2, { kind: "text" }>;
const clients: CollaborationClient[] = [];
afterEach(() => { for (const client of clients.splice(0)) client.destroy(); });

async function connect(h: Scope, actor: Scope["owner"]) {
  const client = new CollaborationClient({ undoCaptureMs: 0 });
  clients.push(client);
  const connection = await link(h.hub, h.projectId, actor, client);
  await settle(connection);
  return { client, connection };
}

async function capture(client: CollaborationClient, anchor: CommentAnchorV2) {
  const result = await captureLiveCommentAnchor(client.doc, client.status!, anchor);
  if (!result) throw new Error("Expected a real selection in the accepted tree.");
  return result;
}

function words(client: CollaborationClient, rowId: string, start: string, end: string): TextAnchor {
  const row = commentDocument(client.doc).activeDraft.blocks.find((block) => block.id === rowId);
  if (row?.type !== "narration") throw new Error("Expected a narration row.");
  return { kind: "text", blockId: rowId,
    startTokenId: row.tokens.find(({ value }) => value === start)!.id,
    endTokenId: row.tokens.find(({ value }) => value === end)!.id };
}

function create(selection: CommentAnchorCaptureV2) {
  return { kind: "create", threadId: randomUUID(), messageId: randomUUID(), body: "Synthetic review",
    mentionActorIds: [] as string[], anchor: selection.anchor, anchorCapture: selection };
}

function request(expectedCommentRevision: number, operation: unknown, writeSessionId?: string) {
  return { expectedCommentRevision, operation, clientMutationId: randomUUID(),
    ...(writeSessionId !== undefined && { writeSessionId }) };
}

function service(h: Scope) {
  return new ProjectCommentService(h.pool, h.auth, liveCommentAnchorResolver);
}

it("binds a Viewer create to the exact project, sequence, text node, token boundaries and quote", async () => {
  const h = await harness(["hello blue world", "hello blue world"]);
  const { client } = await connect(h, h.viewer);
  expect(client.canEdit).toBe(false);
  const comments = service(h);
  const anchor = words(client, h.rowIds[0]!, "blue", "world");
  const selected = await capture(client, anchor);
  const otherRow = await capture(client, words(client, h.rowIds[1]!, "blue", "world"));
  const base = create(selected);
  for (const anchorCapture of [
    { ...selected, projectId: randomUUID() },
    { ...selected, documentRevision: selected.documentRevision + 1 },
    { ...selected, liveSequence: selected.liveSequence! + 1 },
    { ...selected, liveText: otherRow.liveText },
    { ...selected, liveText: { ...selected.liveText!, startRelative: selected.liveText!.endRelative } },
    { ...selected, liveText: { ...selected.liveText!, quote: "blue  world" } },
    { ...selected, liveText: { ...selected.liveText!, characterDigest: "0".repeat(64) } },
  ]) {
    await expect(comments.applyOperation(h.projectId, h.viewer, request(0, { ...base, anchorCapture })))
      .rejects.toMatchObject({ status: 409, metadata: { commentAnchor: "selection_changed" } });
  }
  await expect(comments.applyOperation(h.projectId, h.viewer, request(0, {
    kind: "create", anchor, threadId: base.threadId, messageId: base.messageId, body: base.body, mentionActorIds: [],
  }))).rejects.toMatchObject({ status: 409 });
  // A structural capture must also match the sequence, without invoking the text resolver.
  const block = await capture(client, { kind: "block", blockId: anchor.blockId });
  await expect(comments.applyOperation(h.projectId, h.viewer, request(0,
    create({ ...block, liveSequence: block.liveSequence! + 1 }),
  ))).rejects.toMatchObject({ status: 409, metadata: { commentAnchor: "selection_changed" } });
  const outsider = await h.auth.resolveActor({ issuer: "https://other.test", subject: "outsider" });
  const input = request(0, { ...base, mentionActorIds: [h.editor.principalId] });
  await expect(comments.applyOperation(h.projectId, outsider, input)).rejects.toMatchObject({ status: 403 });
  const saved = await h.documents.getDocument(h.projectId, h.viewer);
  const viewer = { ...h.viewer, principalId: h.viewer.principalId.toUpperCase() };
  const committing = comments.applyOperation(h.projectId, viewer, input);
  input.operation = { kind: "resolve", threadId: base.threadId };
  await expect(committing).resolves.toMatchObject({ commentRevision: 1 });
  await expect(comments.applyOperation(h.projectId, h.viewer, request(1,
    { kind: "reply", threadId: base.threadId, messageId: randomUUID(), body: "Viewer reply", mentionActorIds: [] },
  ))).resolves.toMatchObject({ commentRevision: 2 });
  expect(await h.documents.getDocument(h.projectId, h.viewer)).toEqual(saved);
  const thread = (await service(h).getComments(h.projectId, h.viewer)).threads[0]!;
  expect(thread.attachment).toEqual({
    anchor, status: "attached", quotedText: "blue world",
    tokens: [{ id: anchor.startTokenId, value: "blue" }, { id: anchor.endTokenId, value: "world" }],
  });
  expect(thread.messages.map(({ actorId }) => actorId)).toEqual([h.viewer.principalId, h.viewer.principalId]);
  expect((await h.db.query("SELECT id FROM vera_project_write_sessions WHERE project_id=$1 AND actor_id=$2",
    [h.projectId, h.viewer.principalId])).rows).toEqual([]);
});

it("detects concurrent deletion and replacement before save, and reattaches only an explicit valid selection", async () => {
  const h = await harness(["hello blue world", "another blue world"], { materializeDelayMs: 60_000 });
  const owner = await connect(h, h.owner);
  const editor = await connect(h, h.editor);
  const rowId = h.rowIds[0]!;
  const comments = service(h);
  const anchor = words(owner.client, rowId, "blue", "world");
  const initial = await capture(owner.client, anchor);
  const original = create(initial);
  const originalInput = request(0, original);
  const receipt = await comments.applyOperation(h.projectId, h.viewer, originalInput);

  // Two editors mutate from the same basis before either receives the other update.
  editRow(owner.client, rowId, (text) => text.replace("blue", "red"));
  editRow(editor.client, rowId, (text) => text.replace(" world", ""));
  await settle(owner.connection, editor.connection);
  expect(owner.client.status?.materialization).toBe("pending");
  const pending = await comments.getComments(h.projectId, h.viewer);
  expect(pending.documentRevision).toBe(initial.documentRevision);
  expect(pending.commentRevision).toBe(receipt.commentRevision);
  expect(pending.threads[0]?.attachment).toMatchObject({ status: "stale", anchor, quotedText: "blue world" });
  await expect(comments.applyOperation(h.projectId, h.viewer, request(pending.commentRevision, create(initial))))
    .rejects.toMatchObject({ status: 409, metadata: { commentAnchor: "selection_changed" } });
  const unrelated = await capture(owner.client, { kind: "block", blockId: h.rowIds[1]! });
  await expect(comments.applyOperation(h.projectId, h.viewer, request(pending.commentRevision, create(unrelated))))
    .rejects.toMatchObject({ status: 409, metadata: { commentAnchor: "selection_changed" } });
  await expect(comments.applyOperation(h.projectId, h.viewer, originalInput))
    .resolves.toEqual({ ...receipt, duplicateDelivery: true });
  await expect(comments.applyOperation(h.projectId, h.viewer, {
    ...originalInput, operation: { ...original, anchorCapture: { ...initial, liveSequence: initial.liveSequence! + 1 } },
  })).rejects.toMatchObject({ code: "idempotency_conflict" });

  await h.collaboration.flush(h.projectId);
  await settle(owner.connection, editor.connection);
  expect(findDraftRowText(owner.client.doc, rowId)?.toJSON()).toBe("hello red");
  const snapshot = await comments.getComments(h.projectId, h.viewer);
  const current = await capture(owner.client, words(owner.client, rowId, "red", "red"));
  const lease = await h.auth.openWriteSession(h.projectId, h.editor);
  const reattach = { kind: "reattach", threadId: original.threadId, anchor: current.anchor, anchorCapture: current };
  const input = request(snapshot.commentRevision, reattach, lease);
  await expect(comments.applyOperation(h.projectId, h.viewer, input)).rejects.toMatchObject({ status: 403 });
  await expect(comments.applyOperation(h.projectId, h.editor, request(snapshot.commentRevision, reattach)))
    .rejects.toMatchObject({ status: 403 });
  await expect(comments.applyOperation(h.projectId, h.editor, request(snapshot.commentRevision,
    { ...reattach, anchor: initial.anchor, anchorCapture: initial }, lease)))
    .rejects.toMatchObject({ status: 409 });
  // Index 0 is a section; blocks[1] is the original row, not the other narration row.
  const rows = commentDocument(owner.client.doc).activeDraft.blocks;
  const otherRow = rows.find((block): block is NarrationBlockV2 =>
    block.id === h.rowIds[1] && block.type === "narration")!;
  const originalRow = rows.find((block): block is NarrationBlockV2 =>
    block.id === rowId && block.type === "narration")!;
  const cardId = otherRow.primaryVisualSequence!.slots[0]!.id;
  expect(otherRow.id).not.toBe(rowId);
  expect(originalRow.primaryVisualSequence!.slots.map(({ id }) => id)).not.toContain(cardId);
  const card = await capture(owner.client, { kind: "card", blockId: rowId, cardId });
  await expect(comments.applyOperation(h.projectId, h.editor, request(snapshot.commentRevision,
    { ...reattach, anchor: card.anchor, anchorCapture: card }, lease))).rejects.toMatchObject({ status: 409 });
  expect(await comments.getComments(h.projectId, h.viewer)).toEqual(snapshot);
  const reattached = await comments.applyOperation(h.projectId, h.editor, input);
  expect((await service(h).getComments(h.projectId, h.viewer)).threads[0]?.attachment)
    .toMatchObject({ status: "attached", anchor: current.anchor, quotedText: "red" });
  await expect(comments.applyOperation(h.projectId, h.editor, request(reattached.commentRevision, reattach, lease)))
    .rejects.toMatchObject({ status: 400 });
  await expect(comments.applyOperation(h.projectId, h.editor, input))
    .resolves.toEqual({ ...reattached, duplicateDelivery: true });
  await h.hub.close();
});

it("holds an exact word selection across offset shifts and Stash return, but never follows an identical copy", async () => {
  const h = await harness(["hello blue world"]);
  const { client, connection } = await connect(h, h.owner);
  const comments = service(h);
  const rowId = h.rowIds[0]!;
  const anchor = words(client, rowId, "blue", "world");
  const selected = await capture(client, anchor);
  await comments.applyOperation(h.projectId, h.viewer, request(0, create(selected)));

  editRow(client, rowId, (text) => "prefix " + text);
  await settle(connection);
  expect((await comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment.status).toBe("attached");

  const sectionId = h.document.activeDraft.blocks[0]!.id;
  const bundleId = randomUUID();
  const saved = await h.documents.getDocument(h.projectId, h.owner);
  await h.documents.applyExtrasOperation(h.projectId, h.owner, {
    expectedRevision: saved.revision, clientMutationId: randomUUID(), operation: { kind: "stash_rows", rowIds: [rowId], bundleId },
  });
  await h.collaboration.flush(h.projectId);
  await settle(connection);
  const parked = await comments.getComments(h.projectId, h.viewer);
  expect(parked.threads[0]?.attachment.status).toBe("stale");

  const copy = narrationRow("prefix hello blue world");
  expect(copy.id).not.toBe(anchor.blockId);
  expect(copy.tokens.map(({ id }) => id)).not.toContain(anchor.startTokenId);
  client.change((root) => {
    const { document } = root as unknown as { document: typeof h.document };
    document.activeDraft.blocks.push(copy);
  });
  await settle(connection);
  const withCopy = await comments.getComments(h.projectId, h.viewer);
  expect(withCopy.threads[0]?.attachment).toMatchObject({ status: "stale", anchor });
  await h.documents.applyExtrasOperation(h.projectId, h.owner, {
    expectedRevision: withCopy.documentRevision, clientMutationId: randomUUID(), operation: {
      kind: "restore_stash", bundleId, destination: { sectionId, afterRowId: null, beforeRowId: copy.id },
    },
  });
  await h.collaboration.flush(h.projectId);
  await settle(connection);
  expect((await comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment)
    .toMatchObject({ status: "attached", anchor });
});

it("keeps the original attachment during another row's pending edit", async () => {
  const h = await harness(["hello blue world", "elsewhere"], { materializeDelayMs: 60_000 });
  const { client, connection } = await connect(h, h.owner);
  const comments = service(h);
  const anchor = words(client, h.rowIds[0]!, "blue", "blue");
  await comments.applyOperation(h.projectId, h.viewer, request(0, create(await capture(client, anchor))));
  editRow(client, h.rowIds[1]!, text => text + " now");
  await settle(connection);
  expect(client.status?.materialization).toBe("pending");
  expect((await comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment)
    .toMatchObject({ status: "attached", anchor });
  await h.collaboration.flush(h.projectId);
});

it("captures a restored row while an unrelated edit still needs saving", async () => {
  const h = await harness(["hello blue world", "elsewhere"], { materializeDelayMs: 60_000 });
  const { client, connection } = await connect(h, h.owner);
  const comments = service(h);
  const anchor = words(client, h.rowIds[0]!, "blue", "blue");
  await comments.applyOperation(h.projectId, h.viewer, request(0, create(await capture(client, anchor))));
  const bundleId = randomUUID();
  await h.documents.applyExtrasOperation(h.projectId, h.owner, {
    expectedRevision: 0, clientMutationId: randomUUID(),
    operation: { kind: "stash_rows", rowIds: [anchor.blockId], bundleId },
  });
  await h.collaboration.flush(h.projectId);
  await settle(connection);
  editRow(client, h.rowIds[1]!, text => text + " now");
  await settle(connection);
  expect(client.status?.materialization).toBe("pending");
  await h.documents.applyExtrasOperation(h.projectId, h.owner, {
    expectedRevision: 1, clientMutationId: randomUUID(), operation: {
      kind: "restore_stash", bundleId,
      destination: { sectionId: h.document.activeDraft.blocks[0]!.id, afterRowId: null, beforeRowId: h.rowIds[1]! },
    },
  });
  await h.collaboration.flush(h.projectId);
  await settle(connection);
  expect(findDraftRowText(client.doc, h.rowIds[1]!)?.toJSON()).toBe("elsewhere now");
  expect((await comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment)
    .toMatchObject({ status: "attached", anchor });
});

it.each([
  "immediate", "delayed", "typing", "50k", "citation", "restash", "live-restash", "later-no-op", "later-title", "full-history",
])("returns a real cut-word live comment through compact note placement (%s)", async (mode) => {
  const delay = mode === "immediate" ? 0 : 60_000;
  const h = await harness(["hello blue world"], { materializeDelayMs: delay });
  const initial = await h.documents.getDocument(h.projectId, h.owner);
  const originalRow = initial.document.activeDraft.blocks.find((item) => item.id === h.rowIds[0]) as NarrationBlockV2;
  // The stock collaboration fixture has footage, so explicitly use a default
  // camera row before connecting to exercise the compact-note branch.
  originalRow.primaryVisualSequence!.slots = [{
    id: randomUUID(), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
    payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
  }];
  await h.documents.putDocument(h.projectId, h.owner, {
    expectedRevision: initial.revision, clientMutationId: randomUUID(), document: initial.document,
  });
  if (mode === "50k") {
    await connect(h, h.viewer);
    // Pad the log with empty Yjs updates so the head stays byte-identical.
    await h.db.query("INSERT INTO stt_live_updates(project_id,live_sequence,actor_id,origin,update_base64) " +
      "SELECT project_id,n,actor_id,'client','AAA=' FROM stt_live_updates CROSS JOIN generate_series(2,50000) n " +
      "WHERE project_id=$1 AND live_sequence=1", [h.projectId]);
    await h.db.query("UPDATE stt_live_heads SET live_sequence=50000,materialized_sequence=50000 WHERE project_id=$1",
      [h.projectId]);
  }
  const { client, connection } = await connect(h, h.owner);
  const comments = service(h);
  const rowId = h.rowIds[0]!;
  const anchor = words(client, rowId, "blue", "blue");
  const type = mode === "citation" ? "citation" : "ordinary";
  const original = { ...create(await capture(client, anchor)), type };
  const created = await comments.applyOperation(h.projectId, h.viewer, request(0, original));
  const readState = async () => deserializeCommentStateV2((await h.db.query<{ state_json: string }>(
    "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId])).rows[0]!.state_json);
  if (mode === "full-history") {
    // Seed a valid compacted 5,000-operation history without 5,000 API calls.
    const state = await readState();
    const createOperation = state.history[0];
    if (createOperation?.kind !== "create") throw new Error("Expected the original comment operation");
    const operations: NonNullable<typeof state.compacted>["operations"] = [
      { revision: 1, digest: created.digest, operation: createOperation },
    ];
    for (let revision = 2; revision <= 5_000; revision++) {
      const operation = { id: randomUUID(), actorId: h.viewer.principalId,
        kind: revision % 2 === 0 ? "resolve" : "reopen", threadId: original.threadId } as const;
      operations.push({ revision, digest: sha256(String(revision)), operation });
    }
    state.threads[0]!.resolved = true;
    const json = serializeCommentStateV2({ ...state, revision: 5_000, history: [],
      compacted: { revision: 5_000, threads: state.threads, operations } });
    await h.db.query("UPDATE stt_comment_heads SET comment_revision=5000,state_json=$2,state_digest=$3 WHERE project_id=$1",
      [h.projectId, json, sha256(json)]);
  }
  const basis = commentDocument(client.doc);
  const row = basis.activeDraft.blocks.find((item) => item.id === rowId) as NarrationBlockV2;
  const noteRowId = randomUUID();
  const cut = applyRowEditV2(basis, basis.rowEditRevision ?? 0, {
    kind: "stash_selected_words", rowId, bundleId: randomUUID(), stashRowId: noteRowId,
    words: { startTokenId: anchor.startTokenId, endTokenId: anchor.endTokenId },
  });
  expect(cut.ok, JSON.stringify(cut.diagnostics)).toBe(true);
  expect(cut.document.stashOutline).toContainEqual(expect.objectContaining({ rowId: noteRowId, kind: "note" }));
  const queries = vi.spyOn(h.db, "query");
  if (mode === "50k") expect(client.status?.liveSequence).toBe(50_000);
  client.change((root) => { (root as unknown as { document: typeof basis }).document = cut.document; });
  await settle(connection);
  if (mode === "typing") {
    editRow(client, rowId, text => text + " again");
    await settle(connection);
  }
  await h.collaboration.flush(h.projectId);
  await settle(connection);
  const replay = queries.mock.calls.some(([sql]) => /FROM\s+stt_live_updates/i.test(sql));
  queries.mockRestore();
  expect(replay).toBe(false);
  const parked = await comments.getComments(h.projectId, h.viewer);
  expect(parked.threads[0]).toMatchObject({ type, attachment: { status: "stale", anchor } });
  expect((await readState()).threads[0]?.attachment.parkedStashRangeV1)
    .toMatchObject({ rowId: noteRowId, raw: "blue" });
  const sectionId = basis.activeDraft.blocks[0]!.id;
  const place = (expectedRevision: number) => h.documents.applyExtrasOperation(h.projectId, h.owner, {
    expectedRevision, clientMutationId: randomUUID(),
    operation: { kind: "place_stash_rows", rowIds: [noteRowId], includeDescendants: false,
      destination: { sectionId, afterRowId: row.id, beforeRowId: null } },
  });
  let placeRevision = parked.documentRevision;
  const read = () => h.documents.getDocument(h.projectId, h.owner);
  if (mode === "live-restash") {
    // A manually checked source stays checked when a placed copy is removed,
    // so this Stash action changes Draft without a change to Stash itself.
    const current = await read();
    const note = current.document.stash?.flatMap(bundle => bundle.rows).find(item => item.id === noteRowId);
    if (note?.type !== "narration") throw new Error("Missing original note");
    note.stashChecklist = { completed: true, manualRevision: 1 };
    const checked = await h.documents.putDocument(h.projectId, h.owner, {
      expectedRevision: current.revision, document: current.document, clientMutationId: randomUUID(),
    });
    placeRevision = checked.revision;
    await h.collaboration.flush(h.projectId);
  }
  const placed = await place(placeRevision);
  if (mode === "later-no-op" || mode === "later-title") {
    const saved = await h.documents.getDocument(h.projectId, h.editor);
    expect(saved.revision).toBe(placed.revision);
    const heading = saved.document.activeDraft.blocks[0];
    if (mode === "later-title" && heading?.type === "section") heading.title = "A collaborator renamed the section";
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: saved.revision, document: saved.document, clientMutationId: randomUUID(),
    });
  }
  await h.collaboration.flush(h.projectId);
  await settle(connection);
  const returned = commentDocument(client.doc).activeDraft.blocks.find((item) =>
    item.type === "narration" && item.stashOrigin?.sourceNoteRowId === noteRowId);
  if (returned?.type !== "narration") throw new Error("Missing placed note");
  const fresh = words(client, returned.id, "blue", "blue");
  expect(fresh.startTokenId).not.toBe(anchor.startTokenId);
  const view = await comments.getComments(h.projectId, h.viewer);
  expect(view.threads[0]).toMatchObject({ id: original.threadId, type, attachment: { status: "attached", anchor: fresh } });
  const state = await readState();
  expect(state.history).toContainEqual(expect.objectContaining({ kind: "complete_stash_return", threadId: original.threadId }));
  const currentCapture = await capture(client, fresh);
  expect(state.threads[0]?.attachment.anchorCapture).toMatchObject({ documentRevision: placed.revision,
    anchor: fresh, liveText: currentCapture.liveText });
  if (mode === "restash" || mode === "live-restash") {
    const operation = { kind: "stash_rows" as const, rowIds: [returned.id], bundleId: randomUUID() };
    if (mode === "live-restash") {
      const saved = await read();
      const result = applyRowEditV2(saved.document, saved.document.rowEditRevision ?? 0, operation);
      expect(result.ok).toBe(true);
      expect(result.document.stash).toEqual(saved.document.stash);
      await h.documents.prepareStashWordPlacements(h.projectId, h.owner, undefined, result.stashWordPlacements ?? []);
      client.change(root => { (root as unknown as { document: typeof basis }).document = result.document; });
      await settle(connection);
      // The pre-removal live proof must be captured before a later flush.
      expect((await read()).revision).toBe(placed.revision + 1);
    } else {
      await h.documents.applyExtrasOperation(h.projectId, h.owner, {
        expectedRevision: placed.revision, clientMutationId: randomUUID(), operation,
      });
    }
    await h.collaboration.flush(h.projectId);
    expect((await comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment.status).toBe("stale");
    await place((await read()).revision);
    await h.collaboration.flush(h.projectId);
    await settle(connection);
    const second = commentDocument(client.doc).activeDraft.blocks.find((item) =>
      item.type === "narration" && item.stashOrigin?.sourceNoteRowId === noteRowId);
    expect(second?.id).not.toBe(returned.id);
    expect((await comments.getComments(h.projectId, h.viewer)).threads[0]).toMatchObject({
      id: original.threadId, attachment: { status: "attached", anchor: words(client, second!.id, "blue", "blue") },
    });
    return;
  }
  if (mode === "full-history") {
    expect(commentOperationCountV2(state)).toBe(5_000);
    const folded = compactCommentStateV2(state, false, new Map());
    expect(folded.compacted?.operations).toHaveLength(5_000);
    expect(deserializeCommentStateV2(serializeCommentStateV2(folded)).threads).toEqual(state.threads);
  }
  if (mode === "citation") {
    const reader = new ContributionEvidenceReader(h.auth, new Uint8Array(32).fill(9));
    const { boundaryToken, cutoff } = await reader.capture(h.projectId, h.viewer);
    const history = await reader.readPage(h.projectId, h.viewer, {
      boundaryToken, after: { ...cutoff, commentRevision: null },
    });
    expect(history).toMatchObject({ coverage: "complete", gaps: [] });
    expect(history.records.map(({ changeKind, semanticId }) => ({ changeKind, semanticId })))
      .toEqual([{ changeKind: "create", semanticId: original.threadId }]);
  }
  const text = findDraftRowText(client.doc, returned.id)!;
  client.doc.transact(() => { text.delete(1, 1); text.insert(1, "l"); });
  await settle(connection);
  await h.collaboration.flush(h.projectId);
  await settle(connection);
  expect((await comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment.status).toBe("stale");
  expect((await readState()).threads[0]?.attachment.anchorCapture).toEqual(state.threads[0]?.attachment.anchorCapture);
});

it("restores an anchor when accepted Undo removes an insertion and leaves the exact original identities", async () => {
  const h = await harness(["hello blue world"]);
  const { client, connection } = await connect(h, h.owner);
  const rowId = h.rowIds[0]!;
  const anchor = words(client, rowId, "blue", "world");
  const comments = service(h);
  await comments.applyOperation(h.projectId, h.viewer, request(0, create(await capture(client, anchor))));
  editRow(client, rowId, (text) => text.replace("blue world", "blue big world"));
  await settle(connection);
  expect((await comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment.status).toBe("stale");
  client.undo();
  await settle(connection);
  expect((await comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment)
    .toMatchObject({ status: "attached", anchor, quotedText: "blue world" });
});

it("stales a range after a same-text interior CRDT replacement with the original endpoint IDs intact", async () => {
  const h = await harness(["hello blue world"]);
  const { client, connection } = await connect(h, h.owner);
  const rowId = h.rowIds[0]!;
  const comments = service(h);
  const anchor = words(client, rowId, "blue", "world");
  const selected = await capture(client, anchor);
  await comments.applyOperation(h.projectId, h.owner, request(0, create(selected)));
  const text = findDraftRowText(client.doc, rowId)!;
  client.doc.transact(() => {
    text.delete(7, 1);
    text.insert(7, "l");
  });
  await settle(connection);
  const replacement = await capture(client, anchor);
  expect(replacement.liveText).toMatchObject({
    startRelative: selected.liveText!.startRelative, endRelative: selected.liveText!.endRelative,
    quote: selected.liveText!.quote,
  });
  expect(replacement.liveText!.characterDigest).not.toBe(selected.liveText!.characterDigest);
  expect((await comments.getComments(h.projectId, h.viewer)).threads[0]?.attachment.status).toBe("stale");
});

it("checks editing sessions before resolving, reopening or returning a replay receipt after demotion and regrant", async () => {
  const h = await harness();
  const { client } = await connect(h, h.viewer);
  const comments = service(h);
  const anchor = words(client, h.rowIds[0]!, "hello", "world");
  const original = create(await capture(client, anchor));
  await comments.applyOperation(h.projectId, h.viewer, request(0, original));
  const lease = await h.auth.openWriteSession(h.projectId, h.editor);
  const resolve = request(1, { kind: "resolve", threadId: original.threadId }, lease);
  await expect(comments.applyOperation(h.projectId, h.viewer, resolve)).rejects.toMatchObject({ status: 403 });
  await comments.applyOperation(h.projectId, h.editor, resolve);
  const reopen = request(2, { kind: "reopen", threadId: original.threadId }, lease);
  await expect(comments.applyOperation(h.projectId, h.viewer, reopen)).rejects.toMatchObject({ status: 403 });
  await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, "viewer");
  await expect(comments.applyOperation(h.projectId, h.editor, resolve)).rejects.toMatchObject({ status: 403 });
  await h.auth.changeMembership(h.projectId, h.owner, h.editor.principalId, "editor");
  await expect(comments.applyOperation(h.projectId, h.editor, resolve)).rejects.toMatchObject({ status: 403 });
  await expect(comments.applyOperation(h.projectId, h.editor, reopen)).rejects.toMatchObject({ status: 403 });
  const freshLease = await h.auth.openWriteSession(h.projectId, h.editor);
  await comments.applyOperation(h.projectId, h.editor, request(2, reopen.operation, freshLease));
  expect((await comments.getComments(h.projectId, h.viewer)).threads[0]?.resolved).toBe(false);
});

it("supports saved and live block, card and gap captures and preserves prior saved threads", async () => {
  const h = await harness();
  const comments = service(h);
  const oldService = new ProjectCommentService(h.pool, h.auth);
  const [section, row] = h.document.activeDraft.blocks;
  if (row?.type !== "narration") throw new Error("Expected narration.");
  const anchors: CommentAnchorV2[] = [
    { kind: "block", blockId: section!.id },
    { kind: "card", blockId: row.id, cardId: row.primaryVisualSequence!.slots[0]!.id },
    { kind: "between_blocks", afterBlockId: section!.id, beforeBlockId: row.id },
  ];
  const legacy = create({ projectId: h.projectId, documentRevision: 0, anchor: anchors[0]! });
  await oldService.applyOperation(h.projectId, h.owner, request(0,
    { kind: legacy.kind, anchor: legacy.anchor, threadId: legacy.threadId, messageId: legacy.messageId,
      body: legacy.body, mentionActorIds: legacy.mentionActorIds },
  ));
  for (const [index, anchor] of anchors.entries()) {
    await comments.applyOperation(h.projectId, h.viewer, request(index + 1,
      create({ anchor, projectId: h.projectId, documentRevision: 0 })));
  }
  const { client } = await connect(h, h.viewer);
  for (const [index, anchor] of anchors.entries()) {
    await comments.applyOperation(h.projectId, h.viewer, request(index + 4, create(await capture(client, anchor))));
  }
  const view = await comments.getComments(h.projectId, h.viewer);
  expect(view.threads.map(({ attachment }) => attachment.anchor)).toEqual([anchors[0], ...anchors, ...anchors]);
  expect(view.threads.every(({ attachment }) => attachment.status === "attached")).toBe(true);
});

it("#1199 captures a deleted row's words again when Undo returns it before anything else was saved", async () => {
  const h = await harness(["hello blue world", "elsewhere"], { materializeDelayMs: 60_000 });
  const owner = await connect(h, h.owner), editor = await connect(h, h.editor);
  const comments = service(h), rowId = h.rowIds[0]!;
  const anchor = words(owner.client, rowId, "blue", "world");
  await comments.applyOperation(h.projectId, h.viewer, request(0, create(await capture(owner.client, anchor))));
  // A comment that the other person's edit has already detached stays detached.
  const lost = words(owner.client, rowId, "hello", "hello");
  await comments.applyOperation(h.projectId, h.viewer, request(1, create(await capture(owner.client, lost))));
  const text = findDraftRowText(owner.client.doc, rowId)!;
  owner.client.doc.transact(() => { text.delete(1, 1); text.insert(1, "e"); });
  await settle(owner.connection, editor.connection);
  const attachments = async () => (await comments.getComments(h.projectId, h.viewer)).threads.map(({ attachment }) => attachment);
  expect((await attachments()).map(({ status }) => status)).toEqual(["attached", "stale"]);

  editor.client.change(root => {
    const { activeDraft } = (root as unknown as { document: ScriptDocumentV2 }).document;
    activeDraft.blocks = activeDraft.blocks.filter(row => row.id !== rowId);
  });
  await settle(owner.connection, editor.connection);
  editRow(owner.client, h.rowIds[1]!, value => value + " now");
  await settle(owner.connection, editor.connection);
  expect((await attachments()).map(({ status }) => status)).toEqual(["stale", "stale"]);
  editor.client.undo();
  await settle(owner.connection, editor.connection);
  await h.collaboration.flush(h.projectId);
  const returned = await attachments();
  expect(returned.map(({ status }) => status)).toEqual(["attached", "stale"]);
  expect(returned[0]).toEqual({ status: "attached", anchor, quotedText: "blue world", tokens: [
    { id: anchor.startTokenId, value: "blue" }, { id: anchor.endTokenId, value: "world" }] });
  expect(rowText(owner.client, h.rowIds[1]!)).toBe("elsewhere now");
});
