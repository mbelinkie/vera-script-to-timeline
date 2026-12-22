import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  applyCommentOperationV2, createCommentStateV2, serializeCommentStateV2, deserializeCommentStateV2,
  applyRowEditV2, createRowEditSessionV2, validateScriptDocumentV2,
  type CommentAnchorV2, type CommentOperationV2, type CommentStateV2,
} from "@vera/contracts/authoring-v2";
import type { NarrationBlockV2, ScriptDocumentV2 } from "@vera/contracts/v2";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const actorId = "synthetic-actor-matthew";
function fixture() {
  const { document } = JSON.parse(readFileSync(new URL("../../../tests/data/authoring_v2/issue_173/compiler/flat.input.golden.json", import.meta.url), "utf8")) as { document: ScriptDocumentV2 };
  const first = document.activeDraft.blocks[0] as NarrationBlockV2;
  first.text = "hello blue world";
  first.tokens = [
    { id: id(101), value: "hello", startOffset: 0, endOffset: 5 },
    { id: id(102), value: "blue", startOffset: 6, endOffset: 10 },
    { id: id(103), value: "world", startOffset: 11, endOffset: 16 },
  ];
  const second: NarrationBlockV2 = { ...structuredClone(first), id: id(200), orderKey: "b0", primaryVisualSequence: { id: id(203), version: 1, slots: [{
    id: id(204), kind: "content", version: 1, relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
    payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval",
  }] },
    text: "other row", tokens: [
      { id: id(201), value: "other", startOffset: 0, endOffset: 5 },
      { id: id(202), value: "row", startOffset: 6, endOffset: 9 },
    ] };
  document.activeDraft.blocks.push(second);
  expect(validateScriptDocumentV2(document).valid).toBe(true);
  const anchors: CommentAnchorV2[] = [
    { kind: "text", blockId: first.id, startTokenId: id(102), endTokenId: id(103) },
    { kind: "card", blockId: first.id, cardId: first.primaryVisualSequence!.slots[0]!.id },
    { kind: "block", blockId: second.id },
    { kind: "between_blocks", afterBlockId: first.id, beforeBlockId: second.id },
  ];
  return { document, first, second, anchors };
}
function apply(state: CommentStateV2, op: CommentOperationV2) {
  const result = applyCommentOperationV2(state, state.revision, op);
  if (!result.ok) throw new Error(result.error);
  return result.state;
}
const create = (anchor: CommentAnchorV2, n: number): Extract<CommentOperationV2, { kind: "create" }> => ({
  id: `create-${n}`, actorId, kind: "create", threadId: `thread-${n}`, messageId: `message-${n}`,
  body: "Review this synthetic wording", mentionActorIds: [actorId], anchor,
});

function replace(state: CommentStateV2, operationId: string, document: ScriptDocumentV2,
  stashNoteReturnsV1?: string[], liveStashParkThreadsV1?: string[]) {
  return apply(state, { id: operationId, actorId, kind: "replace_document", document, stashReturnV1: true,
    ...(stashNoteReturnsV1 ? { stashNoteReturnsV1 } : {}),
    ...(liveStashParkThreadsV1 ? { liveStashParkThreadsV1 } : {}) });
}

function stashedFixture() {
  const data = fixture();
  const { document, first, second } = data;
  const parked = applyRowEditV2(document, 0, { kind: "stash_rows", rowIds: [first.id], bundleId: id(500) });
  expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
  const returned = applyRowEditV2(parked.document, 1, {
    kind: "restore_stash_rows", rowIds: [first.id],
    destination: { sectionId: null, afterRowId: second.id, beforeRowId: null },
  });
  expect(returned.ok, JSON.stringify(returned.diagnostics)).toBe(true);
  return { ...data, parked: parked.document, returned: returned.document };
}

describe("bounded sequential S03 comments", () => {
  it("attributes create/reply/resolve/reopen on all four anchor kinds and round trips exact history", () => {
    const { document, anchors } = fixture();
    let state = createCommentStateV2(document);
    anchors.forEach((anchor, n) => { state = apply(state, create(anchor, n)); });
    state = apply(state, { id: "reply", actorId, kind: "reply", threadId: "thread-0", messageId: "reply-0", body: "Reply", mentionActorIds: [actorId] });
    state = apply(state, { id: "resolve", actorId, kind: "resolve", threadId: "thread-0" });
    expect(state.threads[0]!.resolved).toBe(true);
    state = apply(state, { id: "reopen", actorId, kind: "reopen", threadId: "thread-0" });
    expect(state.threads[0]!.resolved).toBe(false);
    expect(state.threads[0]!.messages.map((message) => [message.id, message.actorId, message.mentionActorIds])).toEqual([
      ["message-0", actorId, [actorId]], ["reply-0", actorId, [actorId]],
    ]);
    expect(state.threads.map((thread) => thread.attachment.status)).toEqual(Array<string>(4).fill("attached"));
    expect(state.history.every((op) => op.actorId === actorId)).toBe(true);
    expect(state.document).toEqual(document);
    expect(deserializeCommentStateV2(serializeCommentStateV2(state))).toEqual(state);
    expect(document).toEqual(createCommentStateV2(document).document);
  });

  it("creates ordinary, citation and production-note comments and refuses replies only on citations", () => {
    const { document, anchors } = fixture();
    let state = createCommentStateV2(document);
    state = apply(state, create(anchors[0]!, 0));
    state = apply(state, { ...create(anchors[0]!, 1), type: "ordinary" });
    state = apply(state, { ...create(anchors[1]!, 2), type: "citation" });
    state = apply(state, { ...create(anchors[2]!, 3), type: "productionNote" });
    expect(state.threads.map((thread) => thread.type)).toEqual(["ordinary", "ordinary", "citation", "productionNote"]);
    const reply = (n: number): CommentOperationV2 => ({ id: `reply-${n}`, actorId, kind: "reply", threadId: `thread-${n}`,
      messageId: `reply-message-${n}`, body: "Reply", mentionActorIds: [] });
    for (const n of [0, 1, 3]) state = apply(state, reply(n));
    expect(applyCommentOperationV2(state, state.revision, reply(2)))
      .toEqual({ ok: false, state, error: "Citation comments do not accept replies." });
    state = apply(state, { id: "resolve", actorId, kind: "resolve", threadId: "thread-2" });
    state = apply(state, { id: "reopen", actorId, kind: "reopen", threadId: "thread-2" });
    expect(applyCommentOperationV2(state, state.revision, reply(2)).ok).toBe(false);
    expect(state.threads.map((thread) => thread.messages.length)).toEqual([2, 2, 1, 2]);
    expect(deserializeCommentStateV2(serializeCommentStateV2(state))).toEqual(state);
  });

  it("refuses unknown types and a type on any operation except create", () => {
    const { document, anchors } = fixture();
    const initial = createCommentStateV2(document);
    for (const type of ["note", "production note", "Citation", "", null, undefined, 1, ["citation"]]) {
      expect(applyCommentOperationV2(initial, 0, { ...create(anchors[0]!, 0), type } as unknown as CommentOperationV2))
        .toMatchObject({ ok: false, state: initial });
    }
    const state = apply(initial, create(anchors[0]!, 0));
    const base = { id: "next", actorId, threadId: "thread-0", type: "citation" };
    for (const op of [
      { ...base, kind: "reply", messageId: "reply", body: "Reply", mentionActorIds: [] },
      { ...base, kind: "resolve" },
      { ...base, kind: "reattach", anchor: anchors[0] },
    ]) {
      expect(applyCommentOperationV2(state, 1, op as unknown as CommentOperationV2))
        .toMatchObject({ ok: false, error: "Unsupported operation fields." });
    }
  });

  it("loads comments saved before types existed as ordinary and saves them back byte-identically", () => {
    const { document, anchors } = fixture();
    const saved = JSON.stringify({ schemaVersion: "authoring-comments/v1", initialDocument: document, operations: [
      { id: "create-0", actorId, kind: "create", threadId: "thread-0", messageId: "message-0", body: "Old comment",
        mentionActorIds: [], anchor: anchors[0] },
      { id: "reply-0", actorId, kind: "reply", threadId: "thread-0", messageId: "reply-0", body: "Old reply", mentionActorIds: [] },
    ] });
    const state = deserializeCommentStateV2(saved);
    expect(state.threads).toMatchObject([{ id: "thread-0", type: "ordinary", messages: [{}, {}] }]);
    expect(serializeCommentStateV2(state)).toBe(saved);
  });

  it.each(["citation", "productionNote"] as const)("stales and reattaches a %s without changing its type", (type) => {
    const { document, first, second, anchors } = fixture();
    let state = apply(createCommentStateV2(document), { ...create(anchors[0]!, 0), type });
    const stashed = applyRowEditV2(document, 0, { kind: "stash_rows", rowIds: [first.id], bundleId: id(500) });
    expect(stashed.ok).toBe(true);
    state = apply(state, { id: "stash", actorId, kind: "replace_document", document: stashed.document });
    expect(state.threads[0]).toMatchObject({ type, attachment: { status: "stale" } });
    state = apply(state, { id: "reattach", actorId, kind: "reattach", threadId: "thread-0", anchor: {
      kind: "text", blockId: second.id, startTokenId: id(201), endTokenId: id(202) } });
    expect(state.threads[0]).toMatchObject({ type, attachment: { status: "attached", quotedText: "other row" } });
    expect(deserializeCommentStateV2(serializeCommentStateV2(state))).toEqual(state);
  });

  it("round-trips live selection evidence without using a saved snapshot to infer CRDT identity", () => {
    const { document, first, anchors } = fixture();
    const anchor = anchors[0]!;
    const anchorCapture = { projectId: document.projectId, documentRevision: 1, liveSequence: 2, anchor,
      liveText: { startRelative: "AA==", endRelative: "AQ==", quote: "blue world", characterDigest: "a".repeat(64) } };
    const initial = createCommentStateV2(document);
    let state = apply(initial, { ...create(anchor, 0), anchorCapture });
    const moved = applyRowEditV2(document, 0, { kind: "stash_rows", rowIds: [first.id], bundleId: id(500) });
    expect(moved.ok).toBe(true);
    state = apply(state, { id: "stash", actorId, kind: "replace_document", stashReturnV1: true, document: moved.document });
    expect(state.threads[0]?.attachment.anchorCapture).toEqual(anchorCapture);
    expect(deserializeCommentStateV2(serializeCommentStateV2(state))).toEqual(state);
    const invalid = applyCommentOperationV2(initial, 0, {
      ...create(anchor, 0), anchorCapture: { ...anchorCapture, projectId: id(501) },
    });
    expect(invalid).toMatchObject({ ok: false, state: initial });
  });

  it("keeps stable range/card/block IDs through text edits and a real whole-row move, but stales a broken gap", () => {
    const { document, first, second, anchors } = fixture();
    let state = createCommentStateV2(document);
    anchors.forEach((anchor, n) => { state = apply(state, create(anchor, n)); });
    const edited = structuredClone(state.document);
    const row = edited.activeDraft.blocks[0] as NarrationBlockV2;
    row.text = "Greetings blue world";
    row.tokens[0]!.value = "Greetings";
    row.tokens[0]!.endOffset = 9;
    row.tokens[1]!.startOffset += 4;
    row.tokens[1]!.endOffset += 4;
    row.tokens[2]!.startOffset += 4;
    row.tokens[2]!.endOffset += 4;
    row.version++;
    state = apply(state, { id: "text-edit", actorId, kind: "replace_document", document: edited });
    expect(state.threads[0]!.attachment.quotedText).toBe("blue world");
    expect(state.threads.every((thread) => thread.attachment.status === "attached")).toBe(true);
    const moved = applyRowEditV2(state.document, 0, { kind: "move_rows", rowIds: [first.id], destination: { sectionId: null, afterRowId: second.id, beforeRowId: null } });
    expect(moved.ok).toBe(true);
    state = apply(state, { id: "row-move", actorId, kind: "replace_document", document: moved.document });
    expect(state.document.activeDraft.blocks.map((row) => row.id)).toEqual([second.id, first.id]);
    expect(state.threads.map((thread) => [thread.id, thread.attachment.status])).toEqual([
      ["thread-0", "attached"], ["thread-1", "attached"], ["thread-2", "attached"], ["thread-3", "stale"],
    ]);
    expect(state.threads.map((thread) => thread.attachment.anchor)).toEqual(anchors);
    const restored = applyRowEditV2(state.document, 1, { kind: "move_rows", rowIds: [second.id], destination: { sectionId: null, afterRowId: first.id, beforeRowId: null } });
    expect(restored.ok).toBe(true);
    state = apply(state, { id: "row-move-back", actorId, kind: "replace_document", document: restored.document });
    expect(state.threads[3]!.attachment.status).toBe("stale");
    state = apply(state, { id: "gap-reattach", actorId, kind: "reattach", threadId: "thread-3", anchor: anchors[3]! });
    expect(state.threads[3]!.attachment.status).toBe("attached");
    expect(deserializeCommentStateV2(serializeCommentStateV2(state))).toEqual(state);
  });

  it("reattaches the original discussion after real Stash restore", () => {
    const { document, first, second, anchors } = fixture();
    let state = apply(createCommentStateV2(document), create(anchors[0]!, 0));
    state = apply(state, { id: "resolve", actorId, kind: "resolve", threadId: "thread-0" });
    const original = structuredClone(state.threads[0]!);
    const parked = applyRowEditV2(document, 0, { kind: "stash_rows", rowIds: [first.id], bundleId: id(500) });
    expect(parked.ok, JSON.stringify(parked.diagnostics)).toBe(true);
    state = replace(state, "park", parked.document);
    expect(state.threads[0]!.attachment.status).toBe("stale");
    const unrelated = structuredClone(parked.document);
    (unrelated.activeDraft.blocks[0] as NarrationBlockV2).notes.push("Unrelated authoring change");
    state = replace(state, "unrelated", unrelated);
    state = deserializeCommentStateV2(serializeCommentStateV2(state));
    const returned = applyRowEditV2(unrelated, 1, {
      kind: "restore_stash_rows", rowIds: [first.id],
      destination: { sectionId: null, afterRowId: second.id, beforeRowId: null },
    });
    expect(returned.ok, JSON.stringify(returned.diagnostics)).toBe(true);
    state = replace(state, "return", returned.document);
    expect(state.threads[0]).toEqual(original);
    expect(deserializeCommentStateV2(serializeCommentStateV2(state))).toEqual(state);
  });

  it("replays legacy Stash/Restore/manual Reattach byte-for-byte and permits a new-mode return of a legacy park", () => {
    const { document, anchors, parked, returned } = stashedFixture();
    const initial = apply(createCommentStateV2(document), create(anchors[0]!, 0));
    const oldPark = { id: "legacy-park", actorId, kind: "replace_document" as const, document: parked };
    const oldReturn = { id: "legacy-return", actorId, kind: "replace_document" as const, document: returned };
    const legacyParked = apply(initial, oldPark);
    const parkedReplay = deserializeCommentStateV2(serializeCommentStateV2(legacyParked));
    const legacyReturned = apply(parkedReplay, oldReturn);
    expect(legacyReturned.threads[0]!.attachment.status).toBe("stale");
    expect(legacyReturned.threads[0]!.attachment.parkedStashRangeV1).toBeUndefined();
    const explicit = { id: "manual", actorId, kind: "reattach" as const, threadId: "thread-0", anchor: anchors[0]! };
    const originalJson = JSON.stringify({ schemaVersion: "authoring-comments/v1", initialDocument: initial.initialDocument,
      operations: [...initial.history, oldPark, oldReturn, explicit] });
    const legacyReplay = deserializeCommentStateV2(originalJson);
    expect(serializeCommentStateV2(legacyReplay)).toBe(originalJson);
    expect(legacyReplay.threads).toEqual(initial.threads);
    const newReturn = replace(parkedReplay, "new-return", returned);
    expect(newReturn.threads).toEqual(initial.threads);
    expect(deserializeCommentStateV2(serializeCommentStateV2(newReturn))).toEqual(newReturn);
    for (const invalid of [false, null, 1, undefined]) {
      const operation = { ...oldReturn, stashReturnV1: invalid } as unknown as CommentOperationV2;
      expect(applyCommentOperationV2(parkedReplay, parkedReplay.revision, operation)).toMatchObject({
        ok: false, state: parkedReplay,
      });
    }
    const invalidKind = { ...explicit, stashReturnV1: true };
    expect(applyCommentOperationV2(legacyReturned, legacyReturned.revision, invalidKind)).toMatchObject({
      ok: false, state: legacyReturned,
    });
  });

  it.each(["fresh interior ID", "edited word", "partial span", "raw delimiters"] as const)(
    "never reattaches a parked range returned with %s, even if later reverted", (change) => {
      const { document, first, parked, returned } = stashedFixture();
      const anchor: CommentAnchorV2 = { kind: "text", blockId: first.id, startTokenId: id(101), endTokenId: id(103) };
      const initial = apply(createCommentStateV2(document), create(anchor, 0));
      let state = replace(initial, "park", parked);
      const changed = structuredClone(returned);
      const row = changed.activeDraft.blocks.find((block) => block.id === first.id) as NarrationBlockV2;
      if (change === "fresh interior ID") row.tokens[1]!.id = id(900);
      if (change === "edited word") {
        row.text = "hello pink world";
        row.tokens[1]!.value = "pink";
      }
      if (change === "partial span") {
        row.text = "hello world";
        row.tokens.splice(1, 1);
        row.tokens[1]!.startOffset = 6;
        row.tokens[1]!.endOffset = 11;
      }
      if (change === "raw delimiters") {
        // Same ordered IDs, token values and semantic quote; only raw span differs.
        row.text = "hello [blue] world";
        row.tokens[1]!.spoken = false;
        row.tokens[1]!.startOffset = 7;
        row.tokens[1]!.endOffset = 11;
        row.tokens[2]!.startOffset = 13;
        row.tokens[2]!.endOffset = 18;
      }
      row.version++;
      expect(validateScriptDocumentV2(changed).valid).toBe(true);
      state = replace(state, "changed-return", changed);
      expect(state.threads[0]!.attachment.status).toBe("stale");
      expect(state.threads[0]!.attachment.parkedStashRangeV1).toBeUndefined();
      state = replace(state, "revert", returned);
      expect(state.threads[0]!.attachment.status).toBe("stale");
      expect(deserializeCommentStateV2(serializeCommentStateV2(state))).toEqual(state);
    },
  );

  it("loses parking proof on a parked edit even if reverted before the actual restore", () => {
    const { document, anchors, parked, returned } = stashedFixture();
    let state = replace(apply(createCommentStateV2(document), create(anchors[0]!, 0)), "park", parked);
    const changed = structuredClone(parked);
    const row = changed.stash![0]!.rows[0] as NarrationBlockV2;
    row.text = "hello pink world";
    row.tokens[1]!.value = "pink";
    row.version++;
    state = replace(state, "edit-parked", changed);
    expect(state.threads[0]!.attachment.parkedStashRangeV1).toBeUndefined();
    state = replace(state, "revert-parked", parked);
    state = replace(state, "return", returned);
    expect(state.threads[0]!.attachment.status).toBe("stale");
  });

  it("does not grant a previously stale thread parking proof from a later move", () => {
    const { document, first, anchors, parked, returned } = stashedFixture();
    let state = apply(createCommentStateV2(document), create(anchors[0]!, 0));
    const changed = structuredClone(document);
    (changed.activeDraft.blocks.find((row) => row.id === first.id) as NarrationBlockV2).tokens[1]!.id = id(900);
    state = replace(state, "delete-identity", changed);
    state = replace(state, "same-id-return", document);
    expect(state.threads[0]!.attachment.status).toBe("stale");
    state = replace(state, "park", parked);
    expect(state.threads[0]!.attachment.parkedStashRangeV1).toBeUndefined();
    state = replace(state, "return", returned);
    expect(state.threads[0]!.attachment.status).toBe("stale");
  });

  it("reattaches a cut-word comment only to the exact authorized spoken copy of its Stash note", () => {
    const { document, first, second } = fixture();
    // A default camera without a word-start authored visual becomes a compact note.
    first.primaryVisualSequence!.slots = [{
      id: id(400), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
    }];
    const anchor: CommentAnchorV2 = { kind: "text", blockId: first.id, startTokenId: id(102), endTokenId: id(102) };
    let state = apply(createCommentStateV2(document), create(anchor, 0));
    const cut = applyRowEditV2(document, 0, { kind: "stash_selected_words", rowId: first.id,
      bundleId: id(500), stashRowId: id(501), words: { startTokenId: id(102), endTokenId: id(102) } });
    expect(cut.ok, JSON.stringify(cut.diagnostics)).toBe(true);
    expect(cut.document.stashOutline).toContainEqual({ rowId: id(501), kind: "note", sectionId: null, parentRowId: null });
    state = replace(state, "cut", cut.document);
    expect(state.threads[0]!.attachment.status).toBe("stale");
    // Editing the rest of the note must break continuity even if "blue" keeps its ID.
    const extended = structuredClone(cut.document);
    const note = extended.stash![0]!.rows[0] as NarrationBlockV2;
    note.text += " sky";
    note.tokens.push({ ...note.tokens[0]!, id: id(502), value: "sky", startOffset: 5, endOffset: 8 });
    const changed = replace(state, "extend-note", extended);
    const reverted = replace(changed, "revert-note", cut.document);
    const copied = applyRowEditV2(cut.document, 1, {
      kind: "place_stash_rows", rowIds: [id(501)], includeDescendants: false,
      destination: { sectionId: null, afterRowId: second.id, beforeRowId: null },
    });
    expect(copied.ok, JSON.stringify(copied.diagnostics)).toBe(true);
    expect(replace(reverted, "place-edited-note", copied.document, [id(501)]).threads[0]!.attachment.status)
      .toBe("stale");
    const placed = copied.document.activeDraft.blocks.at(-1) as NarrationBlockV2;
    expect(placed.text).toBe("blue");
    expect(placed.tokens[0]!.id).not.toBe(id(102));
    expect(placed.stashOrigin).toMatchObject({ kind: "note", sourceNoteRowId: id(501), returnEligible: true });

    // The same new text is not enough: only the internal marker emitted by
    // the real place_stash_rows command may authorize this source note.
    const untrusted = replace(state, "copy-without-note-authority", copied.document);
    expect(untrusted.threads[0]!.attachment.status).toBe("stale");
    expect(untrusted.threads[0]!.attachment.anchor).toEqual(anchor);
    const wrongRawState = structuredClone(state);
    wrongRawState.threads[0]!.attachment.parkedStashRangeV1!.raw = "blue!";
    const wrongRaw = replace(wrongRawState, "copy-with-wrong-raw", copied.document, [id(501)]);
    expect(wrongRaw.threads[0]!.attachment.status).toBe("stale");
    expect(wrongRaw.threads[0]!.attachment.anchor).toEqual(anchor);

    state = replace(state, "copy", copied.document, [id(501)]);
    expect(state.threads[0]).toMatchObject({ id: "thread-0", resolved: false, messages: [{ id: "message-0" }],
      attachment: { status: "attached", quotedText: "blue", anchor: {
        kind: "text", blockId: placed.id, startTokenId: placed.tokens[0]!.id, endTokenId: placed.tokens[0]!.id,
      }, tokens: [{ id: placed.tokens[0]!.id, value: "blue" }] } });
    expect(state.threads[0]!.attachment).not.toHaveProperty("parkedStashRangeV1");
    expect(deserializeCommentStateV2(serializeCommentStateV2(state))).toEqual(state);
  });

  it("keeps live captures stale while parked and requires a verified live park before note-copy return", () => {
    const { document, first, second } = fixture();
    first.primaryVisualSequence!.slots = [{
      id: id(400), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
    }];
    const anchor: CommentAnchorV2 = { kind: "text", blockId: first.id, startTokenId: id(102), endTokenId: id(102) };
    const capture = { projectId: document.projectId, documentRevision: 1, liveSequence: 2, anchor,
      liveText: { startRelative: "AA==", endRelative: "AQ==", quote: "blue", characterDigest: "b".repeat(64) } };
    const initial = apply(createCommentStateV2(document), { ...create(anchor, 0), anchorCapture: capture });
    const cut = applyRowEditV2(document, 0, { kind: "stash_selected_words", rowId: first.id,
      bundleId: id(500), stashRowId: id(501), words: { startTokenId: id(102), endTokenId: id(102) } });
    expect(cut.ok, JSON.stringify(cut.diagnostics)).toBe(true);
    const withoutLiveProof = replace(initial, "cut-unverified", cut.document);
    expect(withoutLiveProof.threads[0]!.attachment.parkedStashRangeV1).toBeUndefined();

    const parked = replace(initial, "cut", cut.document, undefined, ["thread-0"]);
    expect(parked.threads[0]!.attachment).toMatchObject({ status: "stale",
      anchorCapture: capture, parkedStashRangeV1: { rowId: id(501), raw: "blue" } });
    const copied = applyRowEditV2(cut.document, 1, {
      kind: "place_stash_rows", rowIds: [id(501)], includeDescendants: false,
      destination: { sectionId: null, afterRowId: second.id, beforeRowId: null },
    });
    expect(copied.ok, JSON.stringify(copied.diagnostics)).toBe(true);
    const placed = copied.document.activeDraft.blocks.at(-1) as NarrationBlockV2;
    const returned = replace(parked, "copy", copied.document, [id(501)]);
    expect(returned.threads[0]!.attachment).toMatchObject({ status: "stale", anchor: {
      kind: "text", blockId: placed.id, startTokenId: placed.tokens[0]!.id, endTokenId: placed.tokens[0]!.id,
    }, pendingStashReturnV1: { noteRowId: id(501), copyRowId: placed.id, raw: "blue" } });
    expect(returned.threads[0]!.attachment).not.toHaveProperty("anchorCapture");
    expect(deserializeCommentStateV2(serializeCommentStateV2(returned))).toEqual(returned);
  });

  it("follows a cut word with authored camera intent only to its exact returned saved row", () => {
    const { document, first, second } = fixture();
    first.primaryVisualSequence!.slots = [{
      id: id(400), kind: "content", relation: { kind: "base" }, boundaryBefore: { kind: "row_start" },
      payload: { kind: "on_camera", presenterChoiceId: null }, playoutPolicy: "match_structural_interval", version: 1,
    }, {
      id: id(401), kind: "content", relation: { kind: "sequential" },
      boundaryBefore: { kind: "spoken_word", anchor: {
        blockId: first.id, tokenId: id(102), quotedWord: "blue", affinity: "before", anchorVersion: 1,
      } },
      payload: { kind: "on_camera", presenterChoiceId: null, framing: "tight" },
      playoutPolicy: "match_structural_interval", version: 1,
    }];
    const anchor: CommentAnchorV2 = { kind: "text", blockId: first.id, startTokenId: id(102), endTokenId: id(102) };
    const initial = apply(createCommentStateV2(document), create(anchor, 0));
    const cut = applyRowEditV2(document, 0, { kind: "stash_selected_words", rowId: first.id,
      bundleId: id(500), stashRowId: id(501), words: { startTokenId: id(102), endTokenId: id(102) } });
    expect(cut.ok, JSON.stringify(cut.diagnostics)).toBe(true);
    expect(cut.document.stashOutline).toContainEqual({ rowId: id(501), kind: "row", sectionId: null, parentRowId: null });
    const parked = replace(initial, "cut", cut.document);
    expect(parked.threads[0]!.attachment.status).toBe("stale");
    const returned = applyRowEditV2(cut.document, 1, {
      kind: "restore_stash_rows", rowIds: [id(501)],
      destination: { sectionId: null, afterRowId: second.id, beforeRowId: null },
    });
    expect(returned.ok, JSON.stringify(returned.diagnostics)).toBe(true);
    const state = replace(parked, "return", returned.document);
    expect(state.threads[0]).toEqual({
      ...initial.threads[0],
      attachment: { ...initial.threads[0]!.attachment, anchor: { ...anchor, blockId: id(501) } },
    });
    expect(deserializeCommentStateV2(serializeCommentStateV2(state))).toEqual(state);
  });

  it("preserves verified Undo of Stash without requiring the new replacement mode", () => {
    const { document, first, anchors } = fixture();
    const session = createRowEditSessionV2(document);
    const initial = apply(createCommentStateV2(document), create(anchors[0]!, 0));
    const parked = session.apply({ kind: "stash_rows", rowIds: [first.id], bundleId: id(500) });
    expect(parked.ok).toBe(true);
    const state = replace(initial, "park", parked.document);
    const undone = session.undo();
    expect(undone.ok).toBe(true);
    const restored = apply(state, { id: "undo", actorId, kind: "undo_document", undoOfOperationId: "park",
      document: undone.document });
    expect(restored.threads).toEqual(initial.threads);
    expect(deserializeCommentStateV2(serializeCommentStateV2(restored))).toEqual(restored);
  });

  it("never guesses after deletion or token replacement even when identical quoted words return", () => {
    const { document, first, anchors } = fixture();
    let state = apply(createCommentStateV2(document), create(anchors[0]!, 0));
    const deleted = structuredClone(document);
    const row = deleted.activeDraft.blocks[0] as NarrationBlockV2;
    row.text = "hello world";
    row.tokens.splice(1, 1);
    row.tokens[1]!.startOffset = 6;
    row.tokens[1]!.endOffset = 11;
    row.version++;
    state = apply(state, { id: "delete", actorId, kind: "replace_document", stashReturnV1: true, document: deleted });
    expect(state.threads[0]!.attachment.status).toBe("stale");
    expect(state.threads[0]!.attachment.quotedText).toBe("blue world");
    state = deserializeCommentStateV2(serializeCommentStateV2(state));
    state = apply(state, { id: "restore-identities", actorId, kind: "replace_document", stashReturnV1: true, document });
    expect(state.threads[0]!.attachment.status).toBe("stale");
    const restored = structuredClone(document);
    const restoredRow = restored.activeDraft.blocks[0] as NarrationBlockV2;
    restoredRow.tokens[1]!.id = id(999);
    state = apply(state, { id: "restore-words", actorId, kind: "replace_document", stashReturnV1: true, document: restored });
    expect(state.threads[0]!.attachment.status).toBe("stale");
    state = apply(state, { id: "explicit", actorId, kind: "reattach", threadId: "thread-0", anchor: { kind: "text", blockId: first.id, startTokenId: id(999), endTokenId: id(103) } });
    expect(state.threads[0]!.attachment.status).toBe("attached");
    expect(state.threads[0]!.id).toBe("thread-0");
    expect(state.threads[0]!.messages[0]!.id).toBe("message-0");
  });

  it("explicit Undo restores only newly orphaned comments, never an already stale lookalike", () => {
    const { document, first, anchors } = fixture();
    const session = createRowEditSessionV2(document);
    let state = apply(createCommentStateV2(document), create(anchors[0]!, 0));
    const deletion = (editId: string) => session.apply({
      kind: "edit_narration_text", rowId: first.id,
      startOffset: 6, endOffset: 11, insertedText: "", editId,
    });
    const deletedBefore = deletion(id(700));
    expect(deletedBefore.ok).toBe(true);
    state = apply(state, { id: "earlier-delete", actorId, kind: "replace_document", document: deletedBefore.document });
    expect(state.threads[0]!.attachment).toMatchObject({ status: "stale", orphanedByDocumentOperationId: "earlier-delete" });

    const restoredBefore = session.undo();
    expect(restoredBefore.ok).toBe(true);
    state = apply(state, { id: "ordinary-restore", actorId, kind: "replace_document", document: restoredBefore.document });
    expect(state.threads[0]!.attachment.status).toBe("stale");
    expect(state.threads[0]!.attachment.orphanedByDocumentOperationId).toBeUndefined();
    state = apply(state, create(anchors[0]!, 1));

    const deletedAgain = deletion(id(701));
    expect(deletedAgain.ok).toBe(true);
    state = apply(state, { id: "latest-delete", actorId, kind: "replace_document", document: deletedAgain.document });
    expect(state.threads.map((thread) => thread.attachment.status)).toEqual(["stale", "stale"]);
    expect(state.threads[1]!.attachment.orphanedByDocumentOperationId).toBe("latest-delete");
    const originalEvidence = structuredClone(state.threads[1]!.attachment);
    const savedAfterDelete = deserializeCommentStateV2(serializeCommentStateV2(state));
    expect(savedAfterDelete).toEqual(state);

    const undone = session.undo();
    expect(undone.ok).toBe(true);
    const undo = { id: "verified-undo", actorId, kind: "undo_document" as const,
      undoOfOperationId: "latest-delete", document: undone.document };
    expect(applyCommentOperationV2(state, state.revision,
      { ...undo, undoOfOperationId: "earlier-delete" }).state).toBe(state);
    state = apply(state, undo);
    expect(state.threads[0]!.attachment.status).toBe("stale");
    expect(state.threads[1]!.attachment).toMatchObject({
      status: "attached", anchor: originalEvidence.anchor,
      tokens: originalEvidence.tokens, quotedText: originalEvidence.quotedText,
    });
    expect(state.threads[1]!.attachment).not.toHaveProperty("orphanedByDocumentOperationId");
    expect(state.threads[1]!.messages).toEqual(savedAfterDelete.threads[1]!.messages);
    expect(deserializeCommentStateV2(serializeCommentStateV2(state))).toEqual(state);
  });

  it("refuses forged, stale and replayed Undo claims without changing any comment history", () => {
    const { document, first, anchors } = fixture();
    const session = createRowEditSessionV2(document);
    let state = apply(createCommentStateV2(document), create(anchors[0]!, 0));
    const edited = session.apply({ kind: "edit_narration_text", rowId: first.id,
      startOffset: 6, endOffset: 11, insertedText: "", editId: id(710) });
    expect(edited.ok).toBe(true);
    state = apply(state, { id: "edit-to-undo", actorId, kind: "replace_document", document: edited.document });
    const restored = session.undo();
    expect(restored.ok).toBe(true);
    const correct = { id: "undo", actorId, kind: "undo_document" as const,
      undoOfOperationId: "edit-to-undo", document: restored.document };
    const alteredText = structuredClone(restored.document);
    (alteredText.activeDraft.blocks[0] as NarrationBlockV2).notes.push("forged modification");
    const wrongRevision = { ...restored.document, rowEditRevision: edited.document.rowEditRevision };
    const invalid = [
      { ...correct, undoOfOperationId: "unrelated" },
      { ...correct, undoOfOperationId: "" },
      { ...correct, document: alteredText },
      { ...correct, document: wrongRevision },
      { ...correct, actorId: "" },
      { ...correct, extra: true },
    ];
    for (const forged of invalid) {
      const result = applyCommentOperationV2(state, state.revision, forged as typeof correct);
      expect(result).toMatchObject({ ok: false, state });
      expect(result.state).toBe(state);
    }
    expect(applyCommentOperationV2(state, state.revision - 1, correct).ok).toBe(false);
    const snapshot = structuredClone(state);
    expect(state).toEqual(snapshot);
    const successful = apply(state, correct);
    expect(successful.threads[0]!.attachment.status).toBe("attached");
    expect(applyCommentOperationV2(successful, successful.revision, { ...correct, id: "second-undo" }).state).toBe(successful);
    const serialized = JSON.parse(serializeCommentStateV2(successful)) as { operations: CommentOperationV2[] };
    const last = serialized.operations.at(-1)!;
    if (last.kind !== "undo_document") throw new Error("Expected Undo record");
    last.undoOfOperationId = "forged";
    expect(() => deserializeCommentStateV2(JSON.stringify(serialized))).toThrow(/Undo does not match/);
    expect(deserializeCommentStateV2(serializeCommentStateV2(successful))).toEqual(successful);
  });

  it("stales rewritten interior tokens, missing cards and missing blocks, preserving their old evidence", () => {
    const { document, first, anchors } = fixture();
    let state = createCommentStateV2(document);
    const range: CommentAnchorV2 = { kind: "text", blockId: first.id, startTokenId: id(101), endTokenId: id(103) };
    [range, anchors[1]!, anchors[2]!].forEach((anchor, n) => { state = apply(state, create(anchor, n)); });
    const changed = structuredClone(document);
    const row = changed.activeDraft.blocks[0] as NarrationBlockV2;
    row.text = "hello pink world";
    row.tokens[1]!.value = "pink";
    row.primaryVisualSequence!.slots[0]!.id = id(998);
    changed.activeDraft.blocks.pop();
    state = apply(state, { id: "rewrite", actorId, kind: "replace_document", document: changed });
    expect(state.threads.map((thread) => thread.attachment.status)).toEqual(["stale", "stale", "stale"]);
    expect(state.threads[0]!.attachment.quotedText).toBe("hello blue world");
  });

  it("refuses stale, duplicate, repeated and missing-target operations without touching content or history", () => {
    const { document, first, anchors } = fixture();
    const state = apply(createCommentStateV2(document), create(anchors[0]!, 0));
    const snapshot = structuredClone(state);
    const reply: CommentOperationV2 = { id: "reply", actorId, kind: "reply", threadId: "thread-0", messageId: "reply", body: "Reply", mentionActorIds: [] };
    const invalid: CommentOperationV2[] = [
      create(anchors[0]!, 0),
      { ...create(anchors[0]!, 0), id: "duplicate-thread", messageId: "new" },
      { ...reply, messageId: "message-0" },
      { ...reply, threadId: "absent" },
      create({ kind: "block", blockId: id(9999) }, 1),
      create({ kind: "card", blockId: first.id, cardId: id(9999) }, 1),
      create({ kind: "text", blockId: first.id, startTokenId: id(103), endTokenId: id(102) }, 1),
      create({ kind: "between_blocks", afterBlockId: first.id, beforeBlockId: first.id }, 1),
      { id: "reopen", actorId, kind: "reopen", threadId: "thread-0" },
      { id: "reattach", actorId, kind: "reattach", threadId: "thread-0", anchor: anchors[0]! },
      { id: "no-change", actorId, kind: "replace_document", document },
      { id: "wrong-document", actorId, kind: "replace_document", document: { ...document, id: id(9999) } },
      { ...reply, mentionActorIds: [actorId, actorId] },
      { ...reply, mentionActorIds: Array<string>(1) },
      { ...reply, actorId: "" },
    ];
    invalid.forEach((operation) => {
      const result = applyCommentOperationV2(state, state.revision, operation);
      expect(result.ok).toBe(false);
      expect(result.state).toBe(state);
      expect(state).toEqual(snapshot);
    });
    expect(applyCommentOperationV2(state, 0, reply)).toMatchObject({ ok: false, state });
    let next = apply(state, reply);
    expect(applyCommentOperationV2(next, next.revision, reply).ok).toBe(false);
    next = apply(next, { id: "resolved", actorId, kind: "resolve", threadId: "thread-0" });
    expect(applyCommentOperationV2(next, next.revision, { id: "resolved-again", actorId, kind: "resolve", threadId: "thread-0" }).state).toBe(next);
    const missing = structuredClone(document);
    (missing.activeDraft.blocks[0] as NarrationBlockV2).tokens[1]!.id = id(999);
    next = apply(next, { id: "stale-target", actorId, kind: "replace_document", document: missing });
    const reattach = applyCommentOperationV2(next, next.revision, { id: "missing-reattach", actorId, kind: "reattach", threadId: "thread-0", anchor: anchors[0]! });
    expect(reattach.ok).toBe(false);
    expect(reattach.state).toBe(next);
  });

  it("rejects malformed or tampered save data rather than accepting partial history", () => {
    const { document, anchors } = fixture();
    const state = apply(createCommentStateV2(document), create(anchors[0]!, 0));
    const saved = serializeCommentStateV2(state);
    expect(() => deserializeCommentStateV2(saved.replace('"kind":"create"', '"kind":"unknown"'))).toThrow();
    expect(() => deserializeCommentStateV2(saved.replace('"actorId":"synthetic-actor-matthew"', '"actorId":""'))).toThrow();
    expect(() => serializeCommentStateV2({ ...state, revision: 99 })).toThrow();
    expect(() => deserializeCommentStateV2("null")).toThrow();
  });
});
