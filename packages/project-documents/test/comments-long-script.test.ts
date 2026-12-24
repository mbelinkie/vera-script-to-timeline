import { randomUUID } from "node:crypto";

import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";
import { deserializeCommentStateV2 } from "@vera/contracts/authoring-v2";
import { afterEach, expect, it } from "vitest";

import { ProjectCommentService } from "../src/comments.js";
import { sha256 } from "../src/model.js";
import { documentFor, harness } from "./helpers.js";

// #2033: the comment state holds the script again for every save. A long script with one
// comment reached the 8 MiB limit after a few saves, and then no save was ever accepted.
const id = () => randomUUID();
const limit = 8 * 1024 * 1024;
const closers: (() => Promise<void>)[] = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

function longRow(words: number): NarrationBlockV2 {
  let at = 0;
  const tokens = Array.from({ length: words }, (_, i) => {
    const value = "word" + i, startOffset = at;
    at += value.length + 1;
    return { id: id(), value, startOffset, endOffset: at - 1 };
  });
  return { type: "narration", id: id(), orderKey: "row", text: tokens.map(token => token.value).join(" "), tokens,
    primaryVisualSequence: { id: id(), version: 1, slots: [{ id: id(), kind: "content", relation: { kind: "base" },
      boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      playoutPolicy: "match_structural_interval", version: 1 }] },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1 };
}

async function setup(words: number) {
  const h = await harness();
  closers.push(async () => { await h.db.close(); });
  const projectId = id(), document = documentFor(projectId), row = longRow(words), threadId = id();
  document.activeDraft.blocks.push(row);
  await h.service.createProject(h.owner, { projectId, title: "Long", clientRequestId: id(), document });
  const comments = new ProjectCommentService(h.pool, h.auth);
  const create = { expectedCommentRevision: 0, clientMutationId: id(), operation: { kind: "create", threadId, messageId: id(),
    body: "Keep me", mentionActorIds: [] as string[],
    anchor: { kind: "text", blockId: row.id, startTokenId: row.tokens[1]!.id, endTokenId: row.tokens[2]!.id } } };
  const receipt = await comments.applyOperation(projectId, h.owner, create);
  const put = (expectedRevision: number, next: ScriptDocumentV2) =>
    h.service.putDocument(projectId, h.owner, { expectedRevision, clientMutationId: id(), document: next });
  const stored = async () => (await h.db.query<{ state_json: string; revision: string }>(
    "SELECT state_json,comment_revision::text AS revision FROM stt_comment_heads WHERE project_id=$1", [projectId])).rows[0]!;
  return { h, projectId, document, row, threadId, comments, create, receipt, put, stored };
}

it("keeps saving a long script that has a comment, and loses no comment, receipt or Undo", async () => {
  const s = await setup(25_000);
  const size = JSON.stringify(s.document).length, saves = Math.ceil(limit / size) + 2;
  expect(saves).toBeLessThan(10);
  for (let n = 0; n < saves; n++) {
    await s.put(n, { ...s.document, title: "Save " + n, rowEditRevision: n + 1 });
    expect(Buffer.byteLength((await s.stored()).state_json)).toBeLessThanOrEqual(limit);
  }
  const { state_json, revision } = await s.stored();
  const state = deserializeCommentStateV2(state_json);
  expect(state.compacted?.operations).toHaveLength(1);
  expect(Number(revision)).toBe(saves + 1);

  // The first comment is answered exactly as it was the first time, and is still there.
  expect(await s.comments.applyOperation(s.projectId, s.h.owner, s.create)).toEqual({ ...s.receipt, duplicateDelivery: true });
  const reply = { expectedCommentRevision: saves + 1, clientMutationId: id(),
    operation: { kind: "reply", threadId: s.threadId, messageId: id(), body: "Me too", mentionActorIds: [] as string[] } };
  const replied = await s.comments.applyOperation(s.projectId, s.h.owner, reply);
  expect(await s.comments.applyOperation(s.projectId, s.h.owner, reply)).toEqual({ ...replied, duplicateDelivery: true });

  // Deleting the commented row and undoing that still brings the comment back.
  const last = { ...s.document, title: "Save " + (saves - 1) };
  await s.put(saves, { ...last, activeDraft: { ...last.activeDraft, blocks: [] }, rowEditRevision: saves + 1 });
  const thread = async () => (await s.comments.getComments(s.projectId, s.h.owner)).threads[0]!;
  expect((await thread()).attachment.status).toBe("stale");
  await s.put(saves + 1, { ...last, rowEditRevision: saves + 2 });
  expect(await thread()).toMatchObject({ attachment: { status: "attached", quotedText: "word1 word2" }, resolved: false,
    messages: [{ body: "Keep me" }, { body: "Me too" }], history: [{ kind: "create" }, { kind: "reply" }] });
}, 100_000);

/** A script the service before #2033 left behind: every past save's whole script, just under the limit. */
async function stuck() {
  const s = await setup(3_000);
  const saved = JSON.parse((await s.stored()).state_json) as { operations: unknown[] };
  let document = s.document, bytes = JSON.stringify(saved).length, revision = 0;
  const revisions: string[] = [];
  for (;;) {
    const next = { ...document, title: "Old " + (revision + 1) };
    const operation = { id: `document-revision:${revision + 1}`, actorId: s.h.owner.principalId, document: next, kind: "replace_document" };
    bytes += JSON.stringify(operation).length + 1;
    if (bytes > limit) break;
    saved.operations.push(operation);
    revisions.push(JSON.stringify(next));
    document = next;
    revision++;
  }
  const json = JSON.stringify(saved), documentJson = revisions.at(-1)!;
  await s.h.db.query("UPDATE stt_document_heads SET revision=$2,document_json=$3,content_digest=$4 WHERE project_id=$1",
    [s.projectId, revision, documentJson, sha256(documentJson)]);
  await s.h.db.query("UPDATE stt_comment_heads SET document_revision=$2,comment_revision=$3,state_json=$4,state_digest=$5 WHERE project_id=$1",
    [s.projectId, revision, revision + 1, json, sha256(json)]);
  return { ...s, document, revision };
}

it("saves a script again that was already stuck at the limit", async () => {
  const { document, revision, ...s } = await stuck();
  await expect(s.put(revision, { ...document, title: "Unstuck" })).resolves.toMatchObject({ revision: revision + 1 });
  expect((await s.comments.getComments(s.projectId, s.h.owner)).threads[0]).toMatchObject({ messages: [{ body: "Keep me" }] });
  expect(Buffer.byteLength((await s.stored()).state_json)).toBeLessThan(limit / 4);
}, 100_000);

it("accepts comments at the limit too, and repeats every receipt exactly", async () => {
  const s = await stuck();
  const answered: { input: Parameters<ProjectCommentService["applyOperation"]>[2]; receipt: unknown }[] = [];
  const folds = async () => !!deserializeCommentStateV2((await s.stored()).state_json).compacted;
  const reply = async () => {
    const input = { expectedCommentRevision: Number((await s.stored()).revision), clientMutationId: id(),
      operation: { kind: "reply", threadId: s.threadId, messageId: id(), body: "x".repeat(9_000), mentionActorIds: [] as string[] } };
    answered.push({ input, receipt: await s.comments.applyOperation(s.projectId, s.h.owner, input) });
  };
  while (!await folds()) await reply();
  await reply();
  for (const { input, receipt } of [{ input: s.create, receipt: s.receipt }, answered[0]!, ...answered.slice(-3)]) {
    expect(await s.comments.applyOperation(s.projectId, s.h.owner, input)).toEqual({ ...receipt as object, duplicateDelivery: true });
  }
  expect((await s.comments.getComments(s.projectId, s.h.owner)).threads[0]!.messages).toHaveLength(answered.length + 1);
}, 100_000);

// #1075 lets people edit a comment. Folding keeps that edit, its earlier text and every saved time.
it("keeps an edited, resolved comment and its times when older history is folded", async () => {
  const s = await setup(25_000);
  const messageId = s.create.operation.messageId;
  const apply = async (operation: Record<string, unknown>) => {
    const input = { expectedCommentRevision: Number((await s.stored()).revision), clientMutationId: id(), operation };
    return { input, receipt: await s.comments.applyOperation(s.projectId, s.h.owner, input) };
  };
  const edit = (body: string) => apply({ kind: "edit", threadId: s.threadId, messageId, body, mentionActorIds: [] });
  const thread = async () => (await s.comments.getComments(s.projectId, s.h.owner)).threads[0]!;
  await s.put(0, { ...s.document, title: "First", rowEditRevision: 1 });
  await apply({ kind: "resolve", threadId: s.threadId });
  const edited = await edit("Keep me too");
  const replied = await apply({ kind: "reply", threadId: s.threadId, messageId: id(), body: "Reply", mentionActorIds: [] });
  const before = await thread(), first = before.messages[0]!, second = before.messages[1]!;
  expect(before).toMatchObject({ resolved: true, messages: [
    { body: "Keep me too", versions: [{ body: "Keep me", postedAt: first.postedAt }] }, { body: "Reply" }] });
  // Three separate saves, so a time taken from the wrong one would show.
  const times = [first.postedAt!, first.editedAt!, second.postedAt!];
  expect(new Set(times).size).toBe(3);
  expect([...times].sort()).toEqual(times);

  const folded = async () => deserializeCommentStateV2((await s.stored()).state_json).compacted;
  let revision = 1;
  while (!await folded()) {
    expect(revision).toBeLessThan(10);
    await s.put(revision, { ...s.document, title: "Save " + revision, rowEditRevision: ++revision });
  }
  expect((await folded())!.operations.map(entry => entry.operation.kind)).toEqual(["create", "resolve", "edit", "reply"]);
  const after = await thread();
  expect({ ...after, attachment: undefined }).toEqual({ ...before, attachment: undefined });
  for (const { input, receipt } of [edited, replied]) {
    expect(await s.comments.applyOperation(s.projectId, s.h.owner, input)).toEqual({ ...receipt, duplicateDelivery: true });
  }
  await edit("Third");
  expect((await thread()).messages[0]).toMatchObject({ body: "Third", postedAt: first.postedAt, versions: [
    { body: "Keep me too", postedAt: first.editedAt }, { body: "Keep me", postedAt: first.postedAt }] });
  await expect(s.put(revision, { ...s.document, title: "After", rowEditRevision: revision + 1 })).resolves.toMatchObject({ revision: revision + 1 });
}, 100_000);

/** Every comment text with the time its own saved event carries, read past the service. */
async function eventTimes(s: Awaited<ReturnType<typeof setup>>) {
  const { rows } = await s.h.db.query<{ at: Date | string; operation_json: string }>(
    "SELECT created_at AS at,operation_json FROM stt_comment_events WHERE project_id=$1 ORDER BY comment_revision", [s.projectId]);
  return rows.map(row => ({ at: new Date(row.at).toISOString(), ...JSON.parse(row.operation_json) as { messageId?: string; body?: string } }))
    .filter(({ messageId }) => messageId).map(({ at, messageId, body }) => [messageId, body, at]);
}
/** The same list as the comment view gives it, from a service that has just started. */
async function shownTimes(s: Awaited<ReturnType<typeof setup>>) {
  const { threads } = await new ProjectCommentService(s.h.pool, s.h.auth).getComments(s.projectId, s.h.owner);
  return threads.flatMap(thread => thread.messages.flatMap(message => [
    ...[...message.versions ?? []].reverse().map(version => [message.id, version.body, version.postedAt]),
    [message.id, message.body, message.versions ? message.editedAt : message.postedAt],
  ]));
}
/** Posts one comment operation, a little later than the last so no two share a time. */
async function post(s: Awaited<ReturnType<typeof setup>>, operation: Record<string, unknown>) {
  await new Promise(resolve => setTimeout(resolve, 5));
  const input = { expectedCommentRevision: Number((await s.stored()).revision), clientMutationId: id(),
    operation: { threadId: s.threadId, ...operation } };
  return { input, receipt: await s.comments.applyOperation(s.projectId, s.h.owner, input) };
}
const words = (body: string) => ({ kind: "reply", messageId: id(), body, mentionActorIds: [] });
const byText = (rows: unknown[][]) => rows.map(row => row.join(" ")).sort();
const compacted = async (s: Awaited<ReturnType<typeof setup>>) => deserializeCommentStateV2((await s.stored()).state_json).compacted;

it("shows every comment and reply at the time it was posted, before and after its history folds", async () => {
  const s = await setup(20_000);
  let saves = 0;
  const save = () => s.put(saves, { ...s.document, title: "Save " + saves, rowEditRevision: ++saves });
  await save();
  await post(s, words("Before the fold"));
  await save();
  const before = await shownTimes(s);
  expect(await compacted(s)).toBeUndefined();
  expect(new Set(before.map(([, , at]) => at)).size).toBe(2);
  expect(byText(before)).toEqual(byText(await eventTimes(s)));

  while (!await compacted(s)) await save();
  expect(await shownTimes(s)).toEqual(before);
  await post(s, words("After the fold"));
  await save();
  await post(s, words("After another save"));
  const after = await shownTimes(s);
  expect(after.slice(0, 2)).toEqual(before);
  expect(new Set(after.map(([, , at]) => at)).size).toBe(4);
  expect(byText(after)).toEqual(byText(await eventTimes(s)));

  // Fold a second time, with comments on both sides of the first fold.
  const first = (await compacted(s))!.revision;
  while ((await compacted(s))!.revision === first) await save();
  expect(await shownTimes(s)).toEqual(after);
}, 100_000);

it("reads a history saved before folding existed the same after it folds", async () => {
  const s = await stuck();
  expect(JSON.parse((await s.stored()).state_json)).toMatchObject({ schemaVersion: "authoring-comments/v1" });
  const read = async () => (await new ProjectCommentService(s.h.pool, s.h.auth).getComments(s.projectId, s.h.owner)).threads;
  const before = await read();
  expect(byText(await shownTimes(s))).toEqual(byText(await eventTimes(s)));
  await s.put(s.revision, { ...s.document, title: "Unstuck" });
  expect(await compacted(s)).toBeDefined();
  expect(await read()).toEqual(before);
}, 100_000);

// #1351: a fold keeps comment operations and the threads they made, so a deletion must reach both.
it("removes a deleted comment's words from folded history, and keeps the script saving", async () => {
  const s = await setup(25_000);
  const messageId = s.create.operation.messageId, answer = words("SECRET reply"), kept = words("Kept");
  const edited = await post(s, { kind: "edit", messageId, body: "SECRET edit", mentionActorIds: [] });
  await post(s, answer);
  await post(s, kept);
  let saves = 0;
  const save = () => s.put(saves, { ...s.document, title: "Save " + saves, rowEditRevision: ++saves });
  while (!await compacted(s)) { expect(saves).toBeLessThan(10); await save(); }
  const stored = async () => JSON.stringify([(await s.stored()).state_json,
    (await s.h.db.query("SELECT operation_json FROM stt_comment_events WHERE project_id=$1", [s.projectId])).rows]);
  expect(await stored()).toMatch(/SECRET edit.*SECRET reply/u);

  await post(s, { kind: "delete", messageId: answer.messageId });
  expect(await stored()).not.toContain("SECRET reply");
  const removed = await post(s, { kind: "delete", messageId });
  expect(await stored()).not.toMatch(/SECRET|Keep me/u);
  const check = async () => {
    const { threads } = await new ProjectCommentService(s.h.pool, s.h.auth).getComments(s.projectId, s.h.owner);
    expect(threads).toMatchObject([{ messages: [{ id: messageId, body: "", deleted: true }, { body: "Kept" }], history: [{ kind: "create" }, { kind: "reply" }] }]);
    // Folded receipts repeat exactly, without bringing the words back.
    for (const { input, receipt } of [{ input: s.create, receipt: s.receipt }, edited, removed]) {
      expect(await s.comments.applyOperation(s.projectId, s.h.owner, input)).toEqual({ ...receipt, duplicateDelivery: true });
    }
  };
  await check();
  // The deletions are folded in turn, and the words do not come back.
  const first = (await compacted(s))!.revision;
  while ((await compacted(s))!.revision === first) { expect(saves).toBeLessThan(20); await save(); }
  await check();
  expect(await stored()).not.toMatch(/SECRET|Keep me/u);
}, 100_000);
