import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  MAX_COMMENT_BODY_BYTES, MAX_COMMENT_MENTIONS, trustedCommentOperation,
} from "../src/comment-input.js";
import { ProjectDocumentInputError } from "../src/model.js";

const ids = () => ({ actor: randomUUID(), mutation: randomUUID(), thread: randomUUID(), message: randomUUID() });
const anchors = () => [
  { kind: "text", blockId: randomUUID(), startTokenId: randomUUID(), endTokenId: randomUUID() },
  { kind: "card", blockId: randomUUID(), cardId: randomUUID() },
  { kind: "block", blockId: randomUUID() },
  { kind: "between_blocks", afterBlockId: randomUUID(), beforeBlockId: randomUUID() },
] as const;

describe("trusted client comment operations", () => {
  it("stamps trusted identity and only accepts five exact public operation shapes", () => {
    const { actor, mutation, thread, message } = ids();
    for (const anchor of anchors()) {
      const op = trustedCommentOperation(actor, mutation, {
        kind: "create", threadId: thread, messageId: message, body: "unchanged \n body",
        mentionActorIds: [actor], anchor,
      });
      expect(op).toEqual({ kind: "create", id: mutation, actorId: actor,
        threadId: thread, messageId: message, body: "unchanged \n body", mentionActorIds: [actor], anchor });
      const reattach = trustedCommentOperation(actor, mutation, { kind: "reattach", threadId: thread, anchor });
      expect(reattach).toEqual({ kind: "reattach", id: mutation, actorId: actor, threadId: thread, anchor });
    }
    expect(trustedCommentOperation(actor, mutation, {
      kind: "reply", threadId: thread, messageId: message, body: "answer", mentionActorIds: [],
    })).toEqual({ kind: "reply", id: mutation, actorId: actor,
      threadId: thread, messageId: message, body: "answer", mentionActorIds: [] });
    for (const kind of ["resolve", "reopen"]) {
      expect(trustedCommentOperation(actor, mutation, { kind, threadId: thread })).toEqual({
        kind, id: mutation, actorId: actor, threadId: thread,
      });
    }
  });

  it("accepts a known type on create only and stores ordinary as the untyped legacy shape", () => {
    const { actor, mutation, thread, message } = ids();
    const input = { threadId: thread, messageId: message, body: "x", mentionActorIds: [] };
    const create = { ...input, kind: "create", anchor: anchors()[2] };
    for (const type of ["citation", "productionNote"]) {
      expect(trustedCommentOperation(actor, mutation, { ...create, type }))
        .toEqual({ ...create, id: mutation, actorId: actor, type });
    }
    expect(JSON.stringify(trustedCommentOperation(actor, mutation, { ...create, type: "ordinary" })))
      .toBe(JSON.stringify(trustedCommentOperation(actor, mutation, create)));
    expect(trustedCommentOperation(actor, mutation, create)).not.toHaveProperty("type");
    for (const raw of [
      ...["note", "CITATION", "", null, undefined, 1, ["citation"]].map((type) => ({ ...create, type })),
      { ...input, kind: "reply", type: "citation" },
      { kind: "resolve", threadId: thread, type: "citation" },
      { kind: "reopen", threadId: thread, type: "citation" },
      { kind: "reattach", threadId: thread, anchor: anchors()[2], type: "citation" },
    ]) expect(() => trustedCommentOperation(actor, mutation, raw)).toThrow(ProjectDocumentInputError);
  });

  it("rejects forged attribution, internal replacements, missing and extra fields", () => {
    const { actor, mutation, thread, message } = ids();
    const reply = { kind: "reply", threadId: thread, messageId: message, body: "x", mentionActorIds: [] };
    for (const raw of [
      { ...reply, actorId: randomUUID() }, { ...reply, id: mutation },
      { ...reply, clientMutationId: mutation }, { ...reply, role: "producer" },
      { ...reply, document: {} }, { ...reply, messageId: undefined },
      { kind: "replace_document", document: {} },
      { kind: "resolve", threadId: thread, body: "not allowed" },
      { kind: "reattach", threadId: thread },
      { kind: "delete", threadId: thread }, null, [], "reply",
    ]) {
      expect(() => trustedCommentOperation(actor, mutation, raw)).toThrow();
    }
    expect(() => trustedCommentOperation("actor-from-header", mutation, reply)).toThrow();
    expect(() => trustedCommentOperation(actor, "mutation-not-uuid", reply)).toThrow();
    expect(() => trustedCommentOperation(actor, mutation, { ...reply, threadId: "not-a-uuid" })).toThrow();
  });

  it("validates exact anchor fields and UUID identities without guessing targets", () => {
    const { actor, mutation, thread, message } = ids();
    const base = { kind: "create", threadId: thread, messageId: message, body: "x", mentionActorIds: [] };
    const [text, card, block, between] = anchors();
    const invalid = [
      { ...text, unexpected: "field" }, { ...card, cardId: "invalid" },
      { ...block, blockId: "" }, { ...between, afterBlockId: null },
      { kind: "text", blockId: randomUUID(), startTokenId: randomUUID() },
      { kind: "unknown", blockId: randomUUID() }, [], null,
    ];
    for (const anchor of invalid) {
      expect(() => trustedCommentOperation(actor, mutation, { ...base, anchor })).toThrow();
      expect(() => trustedCommentOperation(actor, mutation, { kind: "reattach", threadId: thread, anchor })).toThrow();
    }
  });

  it("accepts only an exact, normalized capture for create and reattach", () => {
    const { actor, mutation, thread, message } = ids();
    const [anchor, card] = anchors();
    const projectId = randomUUID();
    const liveText = { startRelative: "AA==", endRelative: "AQ==", quote: "blue world",
      characterDigest: "a".repeat(64) };
    const anchorCapture = { anchor, projectId, documentRevision: 1, liveSequence: 2, liveText };
    const base = { kind: "create", threadId: thread, messageId: message, body: "x", mentionActorIds: [], anchor };
    expect(trustedCommentOperation(actor, mutation, {
      ...base, anchorCapture: { ...anchorCapture, projectId: projectId.toUpperCase() },
    })).toMatchObject({ anchorCapture });
    expect(trustedCommentOperation(actor, mutation, {
      kind: "reattach", threadId: thread, anchor, anchorCapture,
    })).toMatchObject({ anchorCapture });
    expect(() => trustedCommentOperation(actor, mutation, {
      kind: "reply", threadId: thread, messageId: message, body: "x", mentionActorIds: [], anchorCapture,
    })).toThrow();
    for (const capture of [
      { ...anchorCapture, actorId: actor }, { ...anchorCapture, anchor: card },
      { ...anchorCapture, projectId: "bad" }, { ...anchorCapture, documentRevision: -1 },
      { ...anchorCapture, liveSequence: 0 }, { ...anchorCapture, liveSequence: undefined },
      { ...anchorCapture, liveText: { ...liveText, startRelative: "not base64" } },
      { ...anchorCapture, liveText: { ...liveText, quote: "x".repeat(4097) } },
      { ...anchorCapture, liveText: { ...liveText, characterDigest: "0" } },
    ]) {
      expect(() => trustedCommentOperation(actor, mutation, { ...base, anchorCapture: capture })).toThrow();
    }
    expect(() => trustedCommentOperation(actor, mutation, {
      ...base, anchor: card, anchorCapture: { ...anchorCapture, anchor: card },
    })).toThrow();
    expect(() => trustedCommentOperation(actor, mutation, {
      ...base, anchorCapture: { projectId, documentRevision: 1, liveSequence: 2, anchor },
    })).toThrow();
  });

  it("bounds UTF-8 body size, nonblank text, and normalized distinct mention IDs", () => {
    const { actor, mutation, thread, message } = ids();
    const base = { kind: "reply", threadId: thread, messageId: message, body: "hello", mentionActorIds: [] };
    expect(trustedCommentOperation(actor, mutation, { ...base, body: "x".repeat(MAX_COMMENT_BODY_BYTES) }).kind).toBe("reply");
    const validMention = randomUUID();
    const normalized = trustedCommentOperation(actor.toUpperCase(), mutation.toUpperCase(), {
      ...base, mentionActorIds: [validMention.toUpperCase()],
    });
    expect(normalized.actorId).toBe(actor);
    expect(normalized.id).toBe(mutation);
    expect(normalized).toMatchObject({ mentionActorIds: [validMention] });
    for (const raw of [
      { ...base, body: "  \t" }, { ...base, body: "" },
      { ...base, body: "🌿".repeat(5_001) },
      { ...base, mentionActorIds: [validMention, validMention.toUpperCase()] },
      { ...base, mentionActorIds: ["not-a-uuid"] },
      { ...base, mentionActorIds: Array.from({ length: MAX_COMMENT_MENTIONS + 1 }, randomUUID) },
      { ...base, mentionActorIds: [null] }, { ...base, mentionActorIds: "actor" },
      { ...base, mentionActorIds: Array<string>(1) },
    ]) {
      expect(() => trustedCommentOperation(actor, mutation, raw)).toThrow();
    }
  });
});

it("admits only a directional original-event reference, never an attachment preimage", () => {
  const { actor, mutation, thread } = ids();
  const input = { kind: "reattach_history", threadId: thread, originalOperationId: randomUUID(), direction: "undo" };
  expect(trustedCommentOperation(actor, mutation, input)).toEqual({ ...input, id: mutation, actorId: actor });
  for (const forged of [{ ...input, direction: "replace" }, { ...input, originalOperationId: "not-uuid" },
    { ...input, actorId: randomUUID() }, { ...input, anchor: anchors()[0] }, { ...input, reattachHistory: {} },
    { kind: "reattach", threadId: thread, anchor: anchors()[0], reattachHistory: {} }]) {
    expect(() => trustedCommentOperation(actor, mutation, forged)).toThrow(ProjectDocumentInputError);
  }
});
