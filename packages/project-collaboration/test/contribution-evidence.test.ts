import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

import type { PrincipalRef } from "@vera/contracts";
import { applyRowEditV2, captureResearchStashItemV2, compactCommentStateV2, deserializeCommentStateV2, serializeCommentStateV2 } from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { ProjectAuthorizationService, type SqlPool } from "@vera/project-authorization";
import { ProjectCommentService, ProjectDocumentService, sha256 } from "@vera/project-documents";
import { afterEach, describe, expect, it } from "vitest";
import * as Y from "yjs";

import {
  applyProjectCollaborationMigration, ContributionCursorError, ContributionEvidenceReader, findDraftRowText, ProjectCollaborationService,
  type ContributionBoundary, type ContributionCutoff, type ContributionPage,
} from "../src/index.js";
import { projectContributions } from "../src/contribution-projection.js";
import { harness, server } from "./helpers.js";

const key = new Uint8Array(32).fill(9);
type Fixture = Awaited<ReturnType<typeof harness>>;
const documents: Y.Doc[] = [];
const services: Fixture["collaboration"][] = [];

afterEach(async () => {
  for (const doc of documents.splice(0)) doc.destroy();
  for (const service of services.splice(0)) await service.close();
});

async function project(texts = ["hello world"]) {
  const h = await harness(texts, { materializeDelayMs: 60_000 });
  // PGlite has one connection. Lease it across each whole transaction so
  // overlapping service requests cannot share each other's BEGIN/COMMIT.
  let tail = Promise.resolve();
  const pool: SqlPool = { async connect() {
    const previous = tail;
    let release!: () => void;
    tail = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    return { query: <R>(sql: string, parameters?: readonly unknown[]) => h.db.query<R>(sql, parameters?.slice()),
      release };
  } };
  const auth = new ProjectAuthorizationService(pool);
  const documents = new ProjectDocumentService(pool, auth);
  const collaboration = new ProjectCollaborationService(pool, auth, documents, { materializeDelayMs: 60_000 });
  services.push(collaboration);
  return { ...h, pool, auth, documents, collaboration, reader: new ContributionEvidenceReader(auth, key),
    comments: new ProjectCommentService(pool, auth) };
}

async function writer(h: Fixture, principal: PrincipalRef) {
  const { writeSessionId, status } = await h.collaboration.open(h.projectId, principal);
  const doc = new Y.Doc();
  documents.push(doc);
  Y.applyUpdate(doc, await h.collaboration.encodeState(h.projectId));
  return {
    async change(edit: (text: Y.Text) => void) {
      const before = Y.encodeStateVector(doc);
      doc.transact(() => { edit(findDraftRowText(doc, h.rowIds[0]!)!); });
      return await h.collaboration.applyUpdate(h.projectId, principal, writeSessionId!,
        Y.encodeStateAsUpdate(doc, before), status.restoreRevision ?? 0);
    },
    async refresh() {
      Y.applyUpdate(doc, await h.collaboration.encodeState(h.projectId, Y.encodeStateVector(doc)));
    },
  };
}

async function allPages(
  h: Fixture & { reader: ContributionEvidenceReader }, boundary: ContributionBoundary,
  after?: ContributionCutoff, limit = 1,
): Promise<{ pages: ContributionPage[]; records: ContributionPage["records"]; final: ContributionPage }> {
  const pages: ContributionPage[] = [];
  let token: string | null = null;
  do {
    if (pages.length === 30) throw new Error("Pagination did not finish.");
    const page: ContributionPage = await h.reader.readPage(h.projectId, h.viewer, {
      boundaryToken: boundary.boundaryToken, limit, ...(after !== undefined && { after }),
      ...(token !== null && { pageToken: token }),
    });
    expect(page.boundaryToken).toBe(boundary.boundaryToken);
    expect(page.cutoff).toEqual(boundary.cutoff);
    pages.push(page);
    token = page.nextPageToken;
  } while (token !== null);
  return { pages, records: pages.flatMap(({ records }) => records), final: pages.at(-1)! };
}

function typedText(document: ScriptDocumentV2, text: string): void {
  const row = document.activeDraft.blocks[1] as NarrationBlockV2;
  row.text = text;
  row.tokens = [...text.matchAll(/\S+/gu)].map((part) => ({
    id: randomUUID(), startOffset: part.index, endOffset: part.index + part[0].length, value: part[0],
  }));
}

describe("authorized contribution evidence", () => {
  it("reads accepted edits from both writers within one materialization and retains overwritten words", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    const b = await writer(h, h.editor);
    await a.change((text) => { text.insert(6, "wet "); });
    await b.refresh();
    const live = await b.change((text) => { text.delete(6, 3); text.insert(6, "dry"); });
    expect(live).toMatchObject({ liveSequence: 3, documentRevision: 0, materialization: "pending" });
    await h.collaboration.flush(h.projectId);

    const boundary = await h.reader.capture(h.projectId, h.viewer);
    expect(boundary.cutoff).toEqual({ liveSequence: 3, documentRevision: 1, commentRevision: null });
    const { records, final } = await allPages(h, boundary);
    expect(final).toMatchObject({ coverage: "complete", gaps: [] });
    expect(records.map(({ actorId, sourceCursor, origin, changeKind }) => ({ actorId, sourceCursor, origin, changeKind })))
      .toEqual([
        { actorId: null, sourceCursor: { stream: "live", position: 1, ordinal: 0 }, origin: "system", changeKind: "seed" },
        { actorId: h.owner.principalId, sourceCursor: { stream: "live", position: 2, ordinal: 0 },
          origin: "user", changeKind: "modified" },
        { actorId: h.editor.principalId, sourceCursor: { stream: "live", position: 3, ordinal: 0 },
          origin: "user", changeKind: "modified" },
      ]);
    expect(records[1]).toMatchObject({ targetKind: "script", semanticId: h.rowIds[0], evidence: {
      beforeText: { value: "hello world" }, afterText: { value: "hello wet world" },
    } });
    expect(records[2]).toMatchObject({ evidence: { beforeText: {
      value: "hello wet world", tokens: [{ startOffset: 0, endOffset: 5 }, { startOffset: 6, endOffset: 9 },
        { startOffset: 10, endOffset: 15 }],
    }, afterText: { value: "hello dry world" } } });
    const before = records[2]?.evidence;
    const inserted = records[1]?.evidence;
    expect(before?.kind === "entity" && before.beforeText?.tokens[1]?.id)
      .toBe(inserted?.kind === "entity" && inserted.afterText?.tokens[1]?.id);

    const { pages } = await allPages(h, boundary);
    const coldReader = new ContributionEvidenceReader(h.auth, key);
    const resumed = await coldReader.readPage(h.projectId, h.viewer, {
      boundaryToken: boundary.boundaryToken, pageToken: pages[1]!.nextPageToken!, limit: 1,
    });
    expect(resumed.records).toEqual([records[2]]);
  });

  it("resolves requested targets at the signed live cutoff, not the later room head", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change(text => { text.insert(6, "wet "); });
    const frozen = await h.reader.capture(h.projectId, h.viewer);
    await a.change(text => { text.delete(6, 4); text.insert(6, "dry "); });
    const requested = [{ collection: "row", semanticId: h.rowIds[0]! },
      { collection: "row", semanticId: randomUUID() }, { collection: "unknown", semanticId: randomUUID() }];
    const result = await h.reader.readTargets(h.projectId, h.viewer, frozen.boundaryToken, requested);
    expect(result.gaps).toEqual([]);
    expect(result.targets).toMatchObject([{ state: "present", text: { value: "hello wet world" } },
      { state: "absent" }, { state: "unknown" }]);
    await expect(h.reader.readTargets(h.projectId, h.editor, frozen.boundaryToken, requested)).rejects.toThrow();
  });

  it("uses a verified replay base for targets beyond 512 live rows", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change(text => { text.insert(6, "wet "); });
    // Extend the disposable log with valid empty Yjs updates; the state is
    // unchanged, but the ordinary replay distance is now over its row budget.
    const empty = new Y.Doc();
    const update = Buffer.from(Y.encodeStateAsUpdate(empty)).toString("base64");
    empty.destroy();
    await h.db.query("INSERT INTO stt_live_updates(project_id,live_sequence,actor_id,origin,update_base64,document_basis) " +
      "SELECT $1,n,$2,'client',$3,0 FROM generate_series(3,514) n", [h.projectId, h.owner.principalId, update]);
    await h.db.query("UPDATE stt_live_heads SET live_sequence=514 WHERE project_id=$1", [h.projectId]);
    const boundary = await h.reader.capture(h.projectId, h.viewer);
    const request = [{ collection: "row", semanticId: h.rowIds[0]! }];
    let token: string | null = null;
    do {
      const page: ContributionPage = await h.reader.readPage(h.projectId, h.viewer, { ...boundary,
        ...(token !== null && { pageToken: token }) });
      expect(page.gaps).toEqual([]);
      token = page.nextPageToken;
    } while (token !== null);
    expect(await h.reader.readTargets(h.projectId, h.viewer, boundary.boundaryToken, request)).toMatchObject({
      targets: [{ state: "present", text: { value: "hello wet world" } }], gaps: [],
    });
  }, 90_000);

  it("reads the newest live edit after a long log that nothing has replayed yet", async () => {
    const h = await project();
    await h.collaboration.open(h.projectId, h.owner);
    const doc = new Y.Doc();
    documents.push(doc);
    Y.applyUpdate(doc, await h.collaboration.encodeState(h.projectId));
    const empty = new Y.Doc();
    const update = Buffer.from(Y.encodeStateAsUpdate(empty)).toString("base64");
    empty.destroy();
    const { rows } = await h.db.query<{ head: string }>(
      "SELECT live_sequence::text AS head FROM stt_live_heads WHERE project_id=$1", [h.projectId]);
    await h.db.query("INSERT INTO stt_live_updates(project_id,live_sequence,actor_id,origin,update_base64,document_basis) " +
      "SELECT $1,n,$2,'client',$3,0 FROM generate_series($4::int,1100) n", [h.projectId, h.owner.principalId, update, Number(rows[0]!.head) + 1]);
    const before = Y.encodeStateVector(doc);
    doc.transact(() => { findDraftRowText(doc, h.rowIds[0]!)!.insert(6, "wet "); });
    await h.db.query("INSERT INTO stt_live_updates(project_id,live_sequence,actor_id,origin,update_base64,document_basis) " +
      "VALUES($1,1101,$2,'client',$3,0)", [h.projectId, h.owner.principalId, Buffer.from(Y.encodeStateAsUpdate(doc, before)).toString("base64")]);
    await h.db.query("UPDATE stt_live_heads SET live_sequence=1101 WHERE project_id=$1", [h.projectId]);
    const boundary = await h.reader.capture(h.projectId, h.viewer);
    const request = [{ collection: "row", semanticId: h.rowIds[0]! }];
    // Each reader starts with no replay base, as after a restart.
    const page = await new ContributionEvidenceReader(h.auth, key).readPage(h.projectId, h.viewer, { ...boundary,
      after: { ...boundary.cutoff, liveSequence: 1100 } });
    expect(page.gaps).toEqual([]);
    expect(page.records).toMatchObject([{ origin: "user", semanticId: h.rowIds[0], sourceCursor: { stream: "live", position: 1101 } }]);
    expect(await new ContributionEvidenceReader(h.auth, key).readTargets(h.projectId, h.viewer, boundary.boundaryToken, request))
      .toMatchObject({ targets: [{ state: "present", text: { value: "hello wet world" } }], gaps: [] });
  }, 90_000);

  it("locates folded comment threads at earlier and current frozen cutoffs", async () => {
    const h = await project();
    const first = randomUUID(), second = randomUUID();
    let earlier: ContributionBoundary | undefined;
    for (const [index, threadId] of [first, second].entries()) {
      await h.comments.applyOperation(h.projectId, h.viewer, { expectedCommentRevision: index, clientMutationId: randomUUID(),
        operation: { kind: "create", threadId, messageId: randomUUID(), body: "Comment", mentionActorIds: [],
          anchor: { kind: "block", blockId: h.rowIds[0] } } });
      if (index === 0) earlier = await h.reader.capture(h.projectId, h.viewer);
    }
    const latest = await h.reader.capture(h.projectId, h.viewer);
    const { state_json } = (await h.db.query<{ state_json: string }>(
      "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId])).rows[0]!;
    const folded = serializeCommentStateV2(compactCommentStateV2(deserializeCommentStateV2(state_json), false,
      new Map([[1, "digest-1"], [2, "digest-2"]])));
    await h.db.query("UPDATE stt_comment_heads SET state_json=$2,state_digest=$3 WHERE project_id=$1",
      [h.projectId, folded, sha256(folded)]);
    const request = [first, second].map(semanticId => ({ collection: "comment", semanticId }));
    expect(await h.reader.readTargets(h.projectId, h.viewer, latest.boundaryToken, request)).toMatchObject({
      targets: [{ state: "present", location: { index: 0 } }, { state: "present", location: { index: 1 } }], gaps: [],
    });
    expect(await h.reader.readTargets(h.projectId, h.viewer, earlier!.boundaryToken, request)).toMatchObject({
      targets: [{ state: "present", location: { index: 0 } }, { state: "absent", location: null }], gaps: [],
    });
  }, 90_000);

  it("counts direct saved Script and Stash changes exactly once and flags ambiguous reconciliations", async () => {
    const h = await project();
    const rowId = h.rowIds[0]!;
    const sectionId = h.document.activeDraft.blocks[0]!.id;
    const bundleId = randomUUID();
    await h.collaboration.open(h.projectId, h.owner);
    const stashed = await h.documents.applyExtrasOperation(h.projectId, h.editor, {
      expectedRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "stash_rows", rowIds: [rowId], bundleId },
    });
    await h.collaboration.flush(h.projectId);

    const saved = await h.documents.getDocument(h.projectId, h.owner);
    const identical = await h.documents.putDocument(h.projectId, h.owner, {
      expectedRevision: saved.revision, clientMutationId: randomUUID(), document: saved.document,
    });
    const section = randomUUID();
    const sectioned = applyRowEditV2(saved.document, saved.document.rowEditRevision ?? 0,
      { kind: "create_stash_section", sectionId: section, title: "Later" });
    const moved = applyRowEditV2(sectioned.document, sectioned.document.rowEditRevision!,
      { kind: "move_stash_rows", rowIds: [rowId], sectionId: section });
    expect(moved.ok, JSON.stringify(moved.diagnostics)).toBe(true);
    const edited = await h.documents.putDocument(h.projectId, h.owner, {
      expectedRevision: identical.revision, clientMutationId: randomUUID(), document: moved.document,
    });
    const returned = await h.documents.applyExtrasOperation(h.projectId, h.editor, {
      expectedRevision: edited.revision, clientMutationId: randomUUID(),
      operation: { kind: "restore_stash", bundleId, destination: { sectionId, afterRowId: null, beforeRowId: null } },
    });
    await h.collaboration.flush(h.projectId);

    const { records, final } = await allPages(h, await h.reader.capture(h.projectId, h.viewer));
    expect(final).toMatchObject({ coverage: "partial", gaps: [
      { stream: "live", position: 2, reason: "unlinked_reconciliation" },
    ] });
    expect(records.filter(({ origin }) => origin === "unknown")).not.toHaveLength(0);
    expect(records.filter(({ origin }) => origin === "unknown").every(({ actorId }) => actorId === null)).toBe(true);
    const moves = records.filter(({ semanticId }) => semanticId === rowId);
    expect(moves).toMatchObject([
      { actorId: h.editor.principalId, targetKind: "stash", changeKind: "moved",
        sourceCursor: { stream: "document", position: stashed.revision },
        evidence: { before: { surface: "script" }, after: { surface: "stash" } } },
      { actorId: h.owner.principalId, targetKind: "stash", changeKind: "moved",
        sourceCursor: { stream: "document", position: edited.revision }, evidence: { after: { sectionId: section } } },
      { actorId: h.editor.principalId, targetKind: "script", changeKind: "moved",
        sourceCursor: { stream: "document", position: returned.revision },
        evidence: { before: { surface: "stash" }, after: { surface: "script" } } },
    ]);
    expect(records.some(({ sourceCursor }) => sourceCursor.stream === "document" &&
      sourceCursor.position === identical.revision)).toBe(false);
    expect(records.filter(({ origin }) => origin === "user").every(({ sourceCursor }) =>
      sourceCursor.stream === "document")).toBe(true);
  });

  it("freezes all three stream positions and authenticates each paged read and transactional verification", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change((text) => { text.insert(11, " one"); });
    const thread = randomUUID();
    const rootMessage = randomUUID();
    const first = await h.comments.applyOperation(h.projectId, h.viewer, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId: thread, messageId: rootMessage, body: "First comment",
        mentionActorIds: [], anchor: { kind: "block", blockId: h.rowIds[0] } },
    });
    await h.collaboration.flush(h.projectId); // This adds a comment revision with no application event.
    const commentHead = await h.comments.getComments(h.projectId, h.viewer);
    expect(commentHead.commentRevision).toBe(first.commentRevision + 1);
    const replyMessage = randomUUID();
    const reply = await h.comments.applyOperation(h.projectId, h.editor, {
      expectedCommentRevision: commentHead.commentRevision, clientMutationId: randomUUID(),
      operation: { kind: "reply", threadId: thread, messageId: replyMessage, body: "Second comment",
        mentionActorIds: [] },
    });
    const resolved = await h.comments.applyOperation(h.projectId, h.owner, {
      expectedCommentRevision: reply.commentRevision, clientMutationId: randomUUID(),
      operation: { kind: "resolve", threadId: thread },
    });
    const boundary = await h.reader.capture(h.projectId, h.viewer);
    expect(boundary.cutoff).toEqual({ liveSequence: 2, documentRevision: 1, commentRevision: 4 });
    const firstPage = await h.reader.readPage(h.projectId, h.viewer, { ...boundary, limit: 1 });

    // Both requests overlap and use the same already-captured boundary.
    const raced = await Promise.all([
      h.reader.readPage(h.projectId, h.viewer, { ...boundary, pageToken: firstPage.nextPageToken!, limit: 1 }),
      (async () => {
        await a.change((text) => { text.insert(15, " two"); });
        await h.collaboration.flush(h.projectId);
        const head = await h.comments.getComments(h.projectId, h.viewer);
        await h.comments.applyOperation(h.projectId, h.owner, {
          expectedCommentRevision: head.commentRevision, clientMutationId: randomUUID(),
          operation: { kind: "reopen", threadId: thread },
        });
      })(),
    ]);
    expect(raced[0].cutoff).toEqual(boundary.cutoff);
    const fresh = await h.reader.capture(h.projectId, h.viewer);
    expect(fresh.cutoff).toEqual({ liveSequence: 3, documentRevision: 2, commentRevision: 6 });
    const readback = await h.auth.withAuthorizedMutation(h.projectId, h.viewer, "view_document",
      async (db) => await h.reader.verifyBoundaryInTransaction(db, h.projectId, h.viewer, boundary.boundaryToken));
    expect(readback).toEqual(boundary.cutoff);

    const { records, final } = await allPages(h, boundary, { liveSequence: 1, documentRevision: 0, commentRevision: null });
    expect(final).toMatchObject({ coverage: "complete", gaps: [] });
    // #2033: a long script's older history is folded in storage. The evidence read from it is the same.
    const { state_json } = (await h.db.query<{ state_json: string }>(
      "SELECT state_json FROM stt_comment_heads WHERE project_id=$1", [h.projectId])).rows[0]!;
    const foldedJson = serializeCommentStateV2(compactCommentStateV2(deserializeCommentStateV2(state_json), false,
      new Map([1, 3, 4, 6].map(position => [position, "digest"]))));
    await h.db.query("UPDATE stt_comment_heads SET state_json=$2,state_digest=$3 WHERE project_id=$1",
      [h.projectId, foldedJson, sha256(foldedJson)]);
    expect(await allPages(h, boundary, { liveSequence: 1, documentRevision: 0, commentRevision: null }))
      .toMatchObject({ records, final: { coverage: "complete", gaps: [] } });
    expect(records.map(({ sourceCursor, changeKind }) => [sourceCursor.stream, sourceCursor.position, changeKind]))
      .toEqual([["live", 2, "modified"], ["comment", 1, "create"], ["comment", 3, "reply"], ["comment", 4, "resolve"]]);
    // Comment facts are independent of document edits. In particular, resolve
    // and reopen carry no synthetic message or anchor.
    expect(records.filter(({ sourceCursor }) => sourceCursor.stream === "comment")
      .map(({ occurredAt, ...record }) => {
        expect(new Date(occurredAt).toISOString()).toBe(occurredAt);
        return record;
      })).toEqual([
      { actorId: h.viewer.principalId, origin: "user", semanticId: thread, targetKind: "comment",
        changeKind: "create", sourceCursor: { stream: "comment", position: 1, ordinal: 0 },
        evidence: { kind: "comment", documentRevision: 0,
          message: { id: rootMessage, body: "First comment", mentionActorIds: [] },
          anchor: { kind: "block", blockId: h.rowIds[0] } } },
      { actorId: h.editor.principalId, origin: "user", semanticId: thread, targetKind: "comment",
        changeKind: "reply", sourceCursor: { stream: "comment", position: 3, ordinal: 0 },
        evidence: { kind: "comment", documentRevision: 1,
          message: { id: replyMessage, body: "Second comment", mentionActorIds: [] } } },
      { actorId: h.owner.principalId, origin: "user", semanticId: thread, targetKind: "comment",
        changeKind: "resolve", sourceCursor: { stream: "comment", position: 4, ordinal: 0 },
        evidence: { kind: "comment", documentRevision: 1 } },
    ]);
    const reopened = await allPages(h, fresh, boundary.cutoff);
    expect(reopened.records.map(({ changeKind }) => changeKind)).toEqual(["modified", "reopen"]);
    expect(reopened.records.filter(({ sourceCursor }) => sourceCursor.stream === "comment")
      .map(({ occurredAt, ...record }) => {
        expect(new Date(occurredAt).toISOString()).toBe(occurredAt);
        return record;
      })).toEqual([
      { actorId: h.owner.principalId, origin: "user", semanticId: thread, targetKind: "comment",
        changeKind: "reopen", sourceCursor: { stream: "comment", position: 6, ordinal: 0 },
        evidence: { kind: "comment", documentRevision: 2 } },
    ]);

    await expect(h.reader.readPage(h.projectId, h.viewer, { ...fresh, pageToken: firstPage.nextPageToken! }))
      .rejects.toBeInstanceOf(ContributionCursorError);
    await expect(h.reader.readPage(h.projectId, h.owner, boundary)).rejects.toBeInstanceOf(ContributionCursorError);
    await expect(h.reader.readPage(h.projectId, h.viewer, {
      ...boundary, boundaryToken: boundary.boundaryToken + "a",
    })).rejects.toBeInstanceOf(ContributionCursorError);
    await expect(h.reader.readPage(h.projectId, h.viewer, { ...boundary, limit: 17 }))
      .rejects.toBeInstanceOf(ContributionCursorError);
    const other = await project();
    await expect(h.reader.readPage(other.projectId, h.viewer, boundary)).rejects.toBeInstanceOf(ContributionCursorError);
    await expect(h.reader.capture(randomUUID(), h.viewer)).rejects.toMatchObject({ status: 403 });
    await h.auth.changeMembership(h.projectId, h.owner, h.viewer.principalId, null);
    await expect(h.reader.readPage(h.projectId, h.viewer, { ...boundary, pageToken: firstPage.nextPageToken! }))
      .rejects.toMatchObject({ status: 403 });
    await expect(h.auth.withAuthorizedMutation(h.projectId, h.owner, "view_document", async (db) =>
      await h.reader.verifyBoundaryInTransaction(db, h.projectId, h.viewer, boundary.boundaryToken)))
      .rejects.toMatchObject({ status: 403 });
    await h.auth.changeMembership(h.projectId, h.owner, h.viewer.principalId, "viewer");
    await expect(h.reader.readPage(h.projectId, h.viewer, boundary)).rejects.toBeInstanceOf(ContributionCursorError);
    await expect(h.reader.capture(h.projectId, h.viewer)).resolves.toMatchObject({ cutoff: fresh.cutoff });
    expect(resolved.commentRevision).toBe(boundary.cutoff.commentRevision);
  });

  it("reads older projects with absent streams and reports missing revision bases as unavailable", async () => {
    const h = await project();
    const baseline = await h.reader.capture(h.projectId, h.viewer);
    expect(baseline.cutoff).toEqual({ liveSequence: null, documentRevision: 0, commentRevision: null });
    const rowTarget = { collection: "row", semanticId: h.rowIds[0]! };
    const firstThread = randomUUID();
    const secondThread = randomUUID();
    const commentTargets = [firstThread, secondThread].map(semanticId => ({ collection: "comment", semanticId }));
    expect((await h.reader.readTargets(h.projectId, h.viewer, baseline.boundaryToken, commentTargets)).targets)
      .toMatchObject([{ state: "absent" }, { state: "absent" }]);
    expect(await h.reader.readPage(h.projectId, h.viewer, baseline)).toMatchObject({
      records: [], coverage: "complete", nextPageToken: null,
    });

    const document = structuredClone(h.document);
    typedText(document, "direct saved prose");
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: 0, clientMutationId: randomUUID(), document,
    });
    const saved = await h.reader.capture(h.projectId, h.viewer);
    expect((await h.reader.readTargets(h.projectId, h.viewer, baseline.boundaryToken, [rowTarget])).targets)
      .toMatchObject([{ state: "present", text: { value: "hello world" } }]);
    expect((await allPages(h, saved, baseline.cutoff)).records).toMatchObject([{
      actorId: h.editor.principalId, origin: "user", sourceCursor: { stream: "document", position: 1 },
      evidence: { beforeText: { value: "hello world" }, afterText: { value: "direct saved prose" } },
    }]);

    // A save with no live stamp carries no live basis.
    expect((await allPages(h, saved, baseline.cutoff)).records[0]).not.toHaveProperty("liveBasis");

    const comment = await h.comments.applyOperation(h.projectId, h.viewer, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId: firstThread, messageId: randomUUID(), body: "First",
        mentionActorIds: [], anchor: { kind: "block", blockId: h.rowIds[0] } },
    });
    const commentBoundary = await h.reader.capture(h.projectId, h.viewer);
    await h.comments.applyOperation(h.projectId, h.viewer, {
      expectedCommentRevision: comment.commentRevision, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId: secondThread, messageId: randomUUID(), body: "Second",
        mentionActorIds: [], anchor: { kind: "block", blockId: h.rowIds[0] } },
    });
    expect((await h.reader.readTargets(h.projectId, h.viewer, commentBoundary.boundaryToken, commentTargets)).targets)
      .toMatchObject([{ state: "present" }, { state: "absent" }]);

    // Model unavailable history on the disposable fixture, preserving the captured head.
    await h.db.exec("ALTER TABLE stt_document_revisions DISABLE TRIGGER tr_stt_document_revision_immutable");
    try {
      await h.db.query("DELETE FROM stt_document_revisions WHERE project_id=$1 AND revision=0", [h.projectId]);
    } finally {
      await h.db.exec("ALTER TABLE stt_document_revisions ENABLE TRIGGER tr_stt_document_revision_immutable");
    }
    expect(await h.reader.readPage(h.projectId, h.viewer, saved)).toMatchObject({
      records: [], coverage: "unavailable", nextPageToken: null,
      gaps: [{ stream: "document", position: 1, reason: "missing_history" }],
    });
    expect(await h.reader.readTargets(h.projectId, h.viewer, baseline.boundaryToken, [rowTarget])).toMatchObject({
      targets: [{ state: "unknown" }], gaps: [{ stream: "document", position: 0, reason: "missing_history" }],
    });
  });

  it("does not credit either duplicate when a retired ID conflicts with inferred fold retention", async () => {
    const h = await project();
    const first = structuredClone(h.document);
    typedText(first, "hello wet world");
    await h.documents.putDocument(h.projectId, h.owner, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: first,
    });
    await h.collaboration.open(h.projectId, h.editor);
    const row = first.activeDraft.blocks[1] as NarrationBlockV2;
    const retired = row.tokens[1]!.id;
    typedText(first, "hello wet world wet");
    row.tokens[3]!.id = retired;
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: 1, clientMutationId: randomUUID(), document: first,
    });
    await h.collaboration.flush(h.projectId);
    const { pages } = await allPages(h, await h.reader.capture(h.projectId, h.viewer));
    const projected = projectContributions({ pages, reviewed: { liveSequence: 0, documentRevision: 0, commentRevision: 0 },
      window: { includeSelf: false }, selfActorId: h.viewer.principalId, showRemoved: true,
      current: [{ semanticId: row.id, collection: "row", state: "present",
        location: { surface: "script", collection: "row", parentId: null, sectionId: null, index: 1 },
        text: { value: row.text, tokens: row.tokens } }] });
    const credits = projected.visibleReferences.flatMap(r => r.parts.filter(p => p.state === "current" && p.interval)
      .map(p => [r.actorId, p.interval?.startOffset]));
    // A saved snapshot can place the old ID on either equal occurrence; the
    // synthesized Yjs span cannot prove which position represents the edit.
    expect(credits).toEqual([]);
  });

  it("does not invent credit when the retained span conflicts with a surviving duplicate ID", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change(text => text.insert(6, "wet "));
    await h.collaboration.flush(h.projectId);
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    const priorWordId = (saved.document.activeDraft.blocks[1] as NarrationBlockV2).tokens[1]!.id;
    typedText(saved.document, "hello wet wet world");
    (saved.document.activeDraft.blocks[1] as NarrationBlockV2).tokens[2]!.id = priorWordId;
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: saved.revision, clientMutationId: randomUUID(), document: saved.document,
    });
    await h.collaboration.flush(h.projectId);
    const reloaded = await h.documents.getDocument(h.projectId, h.owner);
    const row = reloaded.document.activeDraft.blocks[1] as NarrationBlockV2;
    const reader = new ContributionEvidenceReader(h.auth, key);
    const { pages } = await allPages({ ...h, reader }, await reader.capture(h.projectId, h.viewer));
    const projected = projectContributions({ pages, reviewed: { liveSequence: 0, documentRevision: 0, commentRevision: 0 },
      window: { includeSelf: false }, selfActorId: h.viewer.principalId, showRemoved: true,
      current: [{ semanticId: row.id, collection: "row", state: "present",
        location: { surface: "script", collection: "row", parentId: null, sectionId: null, index: 1 },
        text: { value: row.text, tokens: row.tokens } }] });
    const ownerIntervals = projected.visibleReferences.filter(r => r.actorId === h.owner.principalId)
      .flatMap(r => r.parts.filter(p => p.state === "current" && p.interval));
    expect(ownerIntervals).toEqual([]);
  });

  it("preserves a matching retained token ID when a duplicate is appended", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change(text => text.insert(6, "wet "));
    await h.collaboration.flush(h.projectId);
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    const priorWordId = (saved.document.activeDraft.blocks[1] as NarrationBlockV2).tokens[1]!.id;
    typedText(saved.document, "hello wet world wet");
    (saved.document.activeDraft.blocks[1] as NarrationBlockV2).tokens[1]!.id = priorWordId;
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: saved.revision, clientMutationId: randomUUID(), document: saved.document,
    });
    await h.collaboration.flush(h.projectId);
    const reloaded = await h.documents.getDocument(h.projectId, h.owner);
    const row = reloaded.document.activeDraft.blocks[1] as NarrationBlockV2;
    const reader = new ContributionEvidenceReader(h.auth, key);
    const { pages } = await allPages({ ...h, reader }, await reader.capture(h.projectId, h.viewer));
    const projected = projectContributions({ pages, reviewed: { liveSequence: 0, documentRevision: 0, commentRevision: 0 },
      window: { includeSelf: false }, selfActorId: h.viewer.principalId, showRemoved: true,
      current: [{ semanticId: row.id, collection: "row", state: "present",
        location: { surface: "script", collection: "row", parentId: null, sectionId: null, index: 1 },
        text: { value: row.text, tokens: row.tokens } }] });
    const ownerIntervals = projected.visibleReferences.filter(r => r.actorId === h.owner.principalId)
      .flatMap(r => r.parts.filter(p => p.state === "current" && p.interval));
    expect(ownerIntervals.map(part => part.interval)).toEqual([{ startOffset: 6, endOffset: 9 }]);
  });

  it.each(["prepend", "append"])("does not credit an ambiguous repeated word after a %s direct save", async (placement) => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change(text => text.insert(6, "wet "));
    await h.collaboration.flush(h.projectId);
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    typedText(saved.document, placement === "prepend" ? "hello wet wet world" : "hello wet world wet");
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: saved.revision, clientMutationId: randomUUID(), document: saved.document,
    });
    await h.collaboration.flush(h.projectId);
    const reloaded = await h.documents.getDocument(h.projectId, h.owner);
    const row = reloaded.document.activeDraft.blocks[1] as NarrationBlockV2;
    const reader = new ContributionEvidenceReader(h.auth, key);
    const { pages } = await allPages({ ...h, reader }, await reader.capture(h.projectId, h.viewer));
    const projected = projectContributions({ pages, reviewed: { liveSequence: 0, documentRevision: 0, commentRevision: 0 },
      window: { includeSelf: false }, selfActorId: h.viewer.principalId, showRemoved: true,
      current: [{ semanticId: row.id, collection: "row", state: "present",
        location: { surface: "script", collection: "row", parentId: null, sectionId: null, index: 1 },
        text: { value: row.text, tokens: row.tokens } }] });
    const ownerIntervals = projected.visibleReferences.filter(r => r.actorId === h.owner.principalId)
      .flatMap(r => r.parts.filter(p => p.state === "current" && p.interval));
    expect(ownerIntervals).toEqual([]);
  });

  it("follows the surviving Yjs word and its spacing through a folded save and retired ID reuse", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change(text => text.insert(6, "wet "));
    await a.change(text => text.insert(6, " "));
    await h.collaboration.flush(h.projectId);
    const saved = await h.documents.getDocument(h.projectId, h.owner);
    const row = saved.document.activeDraft.blocks[1] as NarrationBlockV2;
    const retired = row.tokens[1]!.id;
    typedText(saved.document, "hello  wet world today");
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: saved.revision, clientMutationId: randomUUID(), document: saved.document,
    });
    await h.collaboration.flush(h.projectId);
    const next = await h.documents.getDocument(h.projectId, h.owner);
    const current = next.document.activeDraft.blocks[1] as NarrationBlockV2;
    current.text += " wet";
    current.tokens.push({ id: retired, value: "wet", startOffset: 23, endOffset: 26 });
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: next.revision, clientMutationId: randomUUID(), document: next.document,
    });
    await h.collaboration.flush(h.projectId);
    const { pages } = await allPages(h, await h.reader.capture(h.projectId, h.viewer));
    const result = projectContributions({ pages, reviewed: { liveSequence: 0, documentRevision: 0, commentRevision: 0 },
      window: { includeSelf: false }, selfActorId: h.viewer.principalId, showRemoved: true,
      current: [{ semanticId: current.id, collection: "row", state: "present",
        location: { surface: "script", collection: "row", parentId: null, sectionId: null, index: 1 },
        text: { value: current.text, tokens: current.tokens } }] });
    const credits = result.visibleReferences.filter(r => r.actorId === h.owner.principalId).flatMap(r => r.parts);
    expect(credits).toEqual(expect.arrayContaining([
      expect.objectContaining({ part: "word:" + retired, state: "current", interval: { startOffset: 7, endOffset: 10 } }),
      expect.objectContaining({ part: "field:text", state: "current" }),
    ]));
    expect(result.overwrittenSummaries.map(r => r.actorId)).not.toContain(h.owner.principalId);
  });

  it("orders accepted typing after the saved revision the room incorporated, including after restart", async () => {
    const h = await project();
    await h.collaboration.open(h.projectId, h.owner);
    const document = structuredClone(h.document);
    typedText(document, "hello wet world");
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: 0, clientMutationId: randomUUID(), document,
    });
    await h.collaboration.flush(h.projectId);
    const a = await writer(h, h.owner);
    await a.change(text => text.delete(6, 4));
    await h.collaboration.flush(h.projectId);
    const boundary = await h.reader.capture(h.projectId, h.viewer);
    const restarted = new ContributionEvidenceReader(h.auth, key);
    const { records } = await allPages({ ...h, reader: restarted }, boundary);
    const client = records.find(r => r.origin === "user" && r.sourceCursor.stream === "live");
    expect(client).toMatchObject({ documentBasis: 1, actorId: h.owner.principalId });
    expect(records.filter(r => r.sourceCursor.stream === "document").every(r => !("documentBasis" in r))).toBe(true);
  });

  it("rolls back and reapplies the basis column without inventing an order for legacy updates", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change(text => text.insert(0, "new "));
    await h.collaboration.flush(h.projectId);
    const history = () => h.db.query("SELECT live_sequence,update_base64 FROM stt_live_updates ORDER BY live_sequence");
    const before = await history();
    await h.db.exec(readFileSync(new URL("../migrations/002_document_basis.down.sql", import.meta.url), "utf8"));
    expect((await h.db.query("SELECT column_name FROM information_schema.columns WHERE table_name='stt_live_updates' " +
      "AND column_name='document_basis'")).rows).toEqual([]);
    await applyProjectCollaborationMigration(h.db);
    await applyProjectCollaborationMigration(h.db);
    expect((await history()).rows).toEqual(before.rows);
    expect((await h.db.query("SELECT document_basis FROM stt_live_updates WHERE document_basis IS NOT NULL")).rows).toEqual([]);
    const { records } = await allPages(h, await h.reader.capture(h.projectId, h.viewer));
    expect(records.some(record => "documentBasis" in record)).toBe(false);
  });

  it("stamps a direct save after a materialization with the live position it was saved from", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change((text) => { text.insert(6, "wet "); });
    await h.collaboration.flush(h.projectId);
    const materialized = await h.documents.getDocument(h.projectId, h.owner);
    const document = structuredClone(materialized.document);
    typedText(document, "direct saved prose");
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: materialized.revision, clientMutationId: randomUUID(), document,
    });
    const boundary = await h.reader.capture(h.projectId, h.viewer);
    const { records, final } = await allPages(h, boundary);
    expect(final).toMatchObject({ coverage: "complete", gaps: [] });
    const direct = records.filter((record) => record.sourceCursor.stream === "document");
    expect(direct).toMatchObject([{ actorId: h.editor.principalId, sourceCursor: { position: 2 }, liveBasis: 2 }]);
    // Live records never carry a basis.
    expect(records.filter((record) => record.sourceCursor.stream === "live").some((record) => "liveBasis" in record)).toBe(false);
  });

  it("carries no live basis when the revision it was saved from has no verified materialization", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change((text) => { text.insert(6, "wet "); });
    await h.collaboration.flush(h.projectId);
    const materialized = await h.documents.getDocument(h.projectId, h.owner);
    // Model a stamp whose materialization link cannot be verified.
    await h.db.exec("ALTER TABLE stt_live_materializations DISABLE TRIGGER tr_stt_live_materialization_immutable");
    try {
      await h.db.query("DELETE FROM stt_live_materializations WHERE project_id=$1", [h.projectId]);
    } finally {
      await h.db.exec("ALTER TABLE stt_live_materializations ENABLE TRIGGER tr_stt_live_materialization_immutable");
    }
    const document = structuredClone(materialized.document);
    typedText(document, "direct saved prose");
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: materialized.revision, clientMutationId: randomUUID(), document,
    });
    const boundary = await h.reader.capture(h.projectId, h.viewer);
    const { records } = await allPages(h, boundary);
    const direct = records.filter((record) => record.sourceCursor.stream === "document" && record.actorId === h.editor.principalId);
    expect(direct.length).toBeGreaterThan(0);
    expect(direct.some((record) => "liveBasis" in record)).toBe(false);
  });

  it("retains other streams when live evidence is oversized and detects a missing application comment event", async () => {
    const h = await project();
    const a = await writer(h, h.owner);
    await a.change((text) => { text.insert(0, "live "); });
    await h.comments.applyOperation(h.projectId, h.owner, {
      expectedCommentRevision: 0, clientMutationId: randomUUID(),
      operation: { kind: "create", threadId: randomUUID(), messageId: randomUUID(), body: "Missing event",
        mentionActorIds: [], anchor: { kind: "block", blockId: h.rowIds[0] } },
    });
    const saved = structuredClone(h.document);
    saved.title = "Saved while live is pending";
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: saved,
    });
    const frozen = await h.reader.capture(h.projectId, h.viewer);
    await h.db.exec("ALTER TABLE stt_live_updates DISABLE TRIGGER tr_stt_live_update_immutable");
    await h.db.exec("ALTER TABLE stt_comment_events DISABLE TRIGGER tr_stt_comment_event_immutable");
    try {
      await h.db.query("UPDATE stt_live_updates SET update_base64=repeat('A', 2097156) WHERE project_id=$1 AND live_sequence=2",
        [h.projectId]);
      await h.db.query("DELETE FROM stt_comment_events WHERE project_id=$1 AND comment_revision=1", [h.projectId]);
    } finally {
      await h.db.exec("ALTER TABLE stt_live_updates ENABLE TRIGGER tr_stt_live_update_immutable");
      await h.db.exec("ALTER TABLE stt_comment_events ENABLE TRIGGER tr_stt_comment_event_immutable");
    }
    const { records, final } = await allPages(h, frozen, { liveSequence: 1, documentRevision: 0, commentRevision: null });
    expect(final).toMatchObject({ coverage: "partial", gaps: [
      { stream: "live", position: 2, reason: "payload_limit" },
      { stream: "comment", position: 1, reason: "missing_history" },
    ] });
    expect(records).toMatchObject([{ targetKind: "script", actorId: h.editor.principalId,
      sourceCursor: { stream: "document", position: 1 } }]);
  });

  it("ignores legacy row housekeeping and same-content revision saves", async () => {
    const h = await project();
    await h.collaboration.open(h.projectId, h.owner);
    const doc = new Y.Doc();
    documents.push(doc);
    Y.applyUpdate(doc, await h.collaboration.encodeState(h.projectId));
    const root = doc.getMap<Y.Map<unknown>>("vera");
    root.get("document")!.delete("\u0000stashPresent");
    const legacy = Buffer.from(Y.encodeStateAsUpdate(doc)).toString("base64");
    await h.db.exec("ALTER TABLE stt_live_updates DISABLE TRIGGER tr_stt_live_update_immutable");
    try {
      await h.db.query("UPDATE stt_live_updates SET update_base64=$2 WHERE project_id=$1 AND live_sequence=1", [h.projectId, legacy]);
    } finally {
      await h.db.exec("ALTER TABLE stt_live_updates ENABLE TRIGGER tr_stt_live_update_immutable");
    }
    await h.db.query("UPDATE stt_live_heads SET state_base64=$2 WHERE project_id=$1", [h.projectId, legacy]);
    const restarted = server(h.db);
    services.push(restarted.collaboration);
    await restarted.collaboration.flush(h.projectId);
    expect(await restarted.collaboration.history(h.projectId, h.owner)).toMatchObject([
      { origin: "seed" }, { origin: "document_save" },
    ]);
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: h.document,
    });
    await restarted.collaboration.flush(h.projectId);
    const { records, final } = await allPages(h, await h.reader.capture(h.projectId, h.viewer));
    expect(records).toMatchObject([{ origin: "system", actorId: null, changeKind: "seed" }]);
    expect(final).toMatchObject({ coverage: "complete", gaps: [] });
  });

  it("reports a saved Research occurrence without exposing its linked project or source snapshot", async () => {
    const h = await project();
    const occurrenceId = randomUUID();
    const researchProjectId = randomUUID();
    const title = "Synthetic title visible only in the stored Research snapshot";
    const captured = captureResearchStashItemV2(h.document, 0, {
      id: occurrenceId, kind: "still", sectionId: null, noteRowId: null,
      still: { researchProjectId, itemId: randomUUID(), itemVersion: 1, sourceId: randomUUID(), title,
        provenance: { kind: "url", sourceUrl: "https://research.invalid/private", inputSha256: "a".repeat(64) },
        original: { versionId: "original-v1", sha256: "b".repeat(64), byteCount: 4096,
          mimeType: "image/png", width: 640, height: 480 } },
    });
    expect(captured.ok, JSON.stringify(captured.diagnostics)).toBe(true);
    await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: captured.document,
    });
    const { records, final } = await allPages(h, await h.reader.capture(h.projectId, h.viewer));
    expect(final.coverage).toBe("complete");
    expect(records).toMatchObject([{ targetKind: "stash", semanticId: occurrenceId, changeKind: "added",
      evidence: { kind: "entity", after: { collection: "research_item" }, afterText: null } }]);
    expect(JSON.stringify(records)).not.toContain(researchProjectId);
    expect(JSON.stringify(records)).not.toContain(title);
    expect(JSON.stringify(records)).not.toContain("research.invalid");
  });

  it("distinguishes a card property edit from replacement at the same semantic slot", async () => {
    const h = await project();
    const next = structuredClone(h.document);
    const row = next.activeDraft.blocks[1] as NarrationBlockV2;
    const slot = row.primaryVisualSequence?.slots[0];
    if (slot?.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected a Footage card fixture.");
    const originalId = slot.payload.payloadId;
    slot.payload.framingPolicy = "cover";
    const edited = await h.documents.putDocument(h.projectId, h.editor, {
      expectedRevision: 0, clientMutationId: randomUUID(), document: next,
    });
    const replacementId = randomUUID();
    slot.payload.payloadId = replacementId;
    await h.documents.putDocument(h.projectId, h.owner, {
      expectedRevision: edited.revision, clientMutationId: randomUUID(), document: next,
    });
    const { records, final } = await allPages(h, await h.reader.capture(h.projectId, h.viewer));
    expect(final.coverage).toBe("complete");
    expect(records).toMatchObject([
      { semanticId: slot.id, actorId: h.editor.principalId, evidence: { fields: ["payload.framingPolicy"],
        beforeContentId: originalId, afterContentId: originalId, after: { parentId: row.id } } },
      { semanticId: slot.id, actorId: h.owner.principalId, evidence: { fields: ["payload.payloadId"],
        beforeContentId: originalId, afterContentId: replacementId, after: { parentId: row.id } } },
    ]);
  });

  it("reports a malformed live interval without delivering it as attributed text", async () => {
    const h = await project();
    const { writeSessionId, status } = await h.collaboration.open(h.projectId, h.editor);
    const doc = new Y.Doc();
    documents.push(doc);
    Y.applyUpdate(doc, await h.collaboration.encodeState(h.projectId));
    const basis = Y.encodeStateVector(doc);
    const script = doc.getMap("vera").get("document") as Y.Map<unknown>;
    const draft = script.get("activeDraft") as Y.Map<unknown>;
    const blocks = draft.get("blocks") as Y.Map<unknown>;
    const row = blocks.get(h.rowIds[0]!) as Y.Map<unknown>;
    doc.transact(() => {
      row.set("state", "excluded");
      row.set("\u0000pin", { text: "hello world", tokens: [{ id: randomUUID(), startOffset: 0, endOffset: 500 }] });
    });
    await h.collaboration.applyUpdate(h.projectId, h.editor, writeSessionId!,
      Y.encodeStateAsUpdate(doc, basis), status.restoreRevision ?? 0);
    const { records, final } = await allPages(h, await h.reader.capture(h.projectId, h.viewer));
    expect(records).toMatchObject([{ origin: "system", changeKind: "seed" }]);
    expect(final).toMatchObject({ coverage: "partial", gaps: [
      { stream: "live", position: 2, reason: "invalid_history" },
    ] });
  });

  it("records an edit as its author's own contribution (#1075)", async () => {
    const h = await project();
    const threadId = randomUUID(), messageId = randomUUID();
    const apply = async (expectedCommentRevision: number, operation: unknown) => await h.comments.applyOperation(h.projectId, h.viewer,
      { expectedCommentRevision, clientMutationId: randomUUID(), operation });
    await apply(0, { kind: "create", threadId, messageId, body: "First", mentionActorIds: [], anchor: { kind: "block", blockId: h.rowIds[0] } });
    await apply(1, { kind: "edit", threadId, messageId, body: "Better", mentionActorIds: [] });
    const { records, final } = await allPages(h, await h.reader.capture(h.projectId, h.viewer));
    expect(final).toMatchObject({ coverage: "complete", gaps: [] });
    expect(records.at(-1)).toMatchObject({ actorId: h.viewer.principalId, semanticId: threadId, changeKind: "edit",
      evidence: { kind: "comment", message: { id: messageId, body: "Better" } } });
  });

  it("reads nothing of a deleted comment, even from a position captured before it was deleted (#1351)", async () => {
    const h = await project();
    const threadId = randomUUID(), messageId = randomUUID(), kept = randomUUID();
    const apply = async (expectedCommentRevision: number, principal: PrincipalRef, operation: unknown) => await h.comments.applyOperation(
      h.projectId, principal, { expectedCommentRevision, clientMutationId: randomUUID(), operation });
    await apply(0, h.viewer, { kind: "create", threadId, messageId, body: "SECRET one", mentionActorIds: [], anchor: { kind: "block", blockId: h.rowIds[0] } });
    await apply(1, h.viewer, { kind: "edit", threadId, messageId, body: "SECRET two", mentionActorIds: [] });
    await apply(2, h.owner, { kind: "reply", threadId, messageId: kept, body: "Kept", mentionActorIds: [] });
    const earlier = await h.reader.capture(h.projectId, h.viewer);
    expect(JSON.stringify((await allPages(h, earlier)).records)).toContain("SECRET");
    await apply(3, h.viewer, { kind: "delete", threadId, messageId });
    for (const boundary of [earlier, await h.reader.capture(h.projectId, h.viewer)]) {
      const { records, pages, final } = await allPages(h, boundary);
      expect(JSON.stringify(pages)).not.toContain("SECRET");
      expect(final).toMatchObject({ coverage: "complete", gaps: [] });
      expect(records.filter(({ targetKind }) => targetKind === "comment").map(({ changeKind }) => changeKind)).toEqual(["reply"]);
    }
  });

  it("still finds the other comments once one is deleted, and never a thread that is gone (#1351)", async () => {
    const h = await project();
    const [gone, kept, late] = [randomUUID(), randomUUID(), randomUUID()], first = randomUUID(), message = randomUUID();
    let revision = 0;
    const apply = async (operation: Record<string, unknown>) => await h.comments.applyOperation(h.projectId, h.viewer,
      { expectedCommentRevision: revision++, clientMutationId: randomUUID(), operation });
    const create = async (threadId: string, messageId: string) => await apply({ kind: "create", threadId, messageId, body: "SECRET",
      mentionActorIds: [], anchor: { kind: "block", blockId: h.rowIds[0] } });
    await create(gone, first);
    await create(kept, message);
    await apply({ kind: "reply", threadId: kept, messageId: randomUUID(), body: "Stays", mentionActorIds: [] });
    const earlier = await h.reader.capture(h.projectId, h.viewer);
    await create(late, randomUUID());
    const read = async (boundary: { boundaryToken: string }) => await h.reader.readTargets(h.projectId, h.viewer, boundary.boundaryToken,
      [gone, kept, late].map(semanticId => ({ collection: "comment", semanticId })));
    const [there, absent] = [(index: number) => ({ state: "present", location: { index } }), { state: "absent" }];
    expect(await read(earlier)).toMatchObject({ gaps: [], targets: [there(0), there(1), absent] });
    // The whole first thread goes. The second keeps its reply under a placeholder.
    await apply({ kind: "delete", threadId: gone, messageId: first });
    await apply({ kind: "delete", threadId: kept, messageId: message });
    expect(await read(earlier)).toMatchObject({ gaps: [], targets: [absent, there(0), absent] });
    expect(await read(await h.reader.capture(h.projectId, h.viewer))).toMatchObject({ gaps: [], targets: [absent, there(0), there(1)] });
  });
});
