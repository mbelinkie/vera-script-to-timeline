import { describe, expect, it } from "vitest";

import {
  applyCommentOperationV2,
  applyRowEditV2,
  applyStageDirectionEditV2,
  createCommentStateV2,
  createRowEditSessionV2,
  deserializeAuthoringDocumentV2,
  deserializeCommentStateV2,
  inspectStageDirectionsV2,
  projectPrimarySequenceV2,
  serializeAuthoringDocumentV2,
  serializeCommentStateV2,
  spliceNarrationTextV2,
  validateScriptDocumentV2,
  type CommentAnchorV2,
  type CommentOperationV2,
  type CommentStateV2,
  type NarrationTextReplacementV2,
  type RowEditCommandV2,
} from "@vera/contracts/authoring-v2";
import type { ContentSlot, NarrationBlockV2, NarratedVisualPayloadV2, PageSpotlightCueV2, ScriptDocumentV2 } from "@vera/contracts/v2";

import { pageSource } from "../src/research-page-records.js";
import { pinNewPlacement } from "../src/page-revision.js";
import { buildBaseHistory, ids } from "./page-revision-scenario.js";
import { pageCueRowPayloads } from "../src/authoring-v2-page.js";

const id = (value: number): string => `00000000-0000-4000-8000-${value.toString(16).padStart(12, "0")}`;
const H = "now the harbor sleeps the harbor wakes";
const U = "cafe\u0301 🌊 שלום end";

function rowOf(text: string): NarrationBlockV2 {
  const tokens = [...text.matchAll(/[^\s[\]]+/gu)].map((match, index) => ({
    id: id(100 + index), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
  }));
  return {
    type: "narration", id: id(10), orderKey: "narration-10", text, tokens,
    primaryVisualSequence: {
      id: id(300), version: 1,
      slots: [{
        id: id(301), kind: "content", relation: { kind: "base" },
        boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
        playoutPolicy: "match_structural_interval", version: 1,
      }],
    },
    overlayEvents: [], timingPolicy: "narration_spine", state: "active", notes: [], version: 1,
  };
}

/** Fixture H/P: one trimmed real clip, one still, and a user-framed camera gap. */
function pictureRow(text: string, second = true): NarrationBlockV2 {
  const row = rowOf(text);
  const anchor = (index: number) => ({
    blockId: row.id, tokenId: row.tokens[index]!.id, affinity: "before" as const,
    quotedWord: row.tokens[index]!.value, anchorVersion: 1,
  });
  const camera = row.primaryVisualSequence!.slots[0] as ContentSlot;
  const first: ContentSlot = {
    id: id(302), kind: "content", relation: { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: anchor(second ? 1 : 2) },
    payload: {
      kind: "visual", payloadId: id(402), pictureKind: "clip",
      source: { kind: "media_reference", mediaReferenceId: id(777) },
      sourceUsage: { sourceInFrame: 48 }, selectedSourceRange: { startFrame: 48, durationFrames: 96 },
      audioPolicy: "quiet", framingPolicy: "cover",
    },
    playoutPolicy: "match_structural_interval", version: 1,
  };
  const still: ContentSlot = {
    id: id(303), kind: "content", relation: { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: anchor(second ? 4 : 2) },
    payload: {
      kind: "visual", payloadId: id(403), pictureKind: "intentional_placeholder",
      source: { kind: "intentional_placeholder", text: "Harbor still" },
      sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
    },
    playoutPolicy: "match_structural_interval", version: 1,
  };
  row.primaryVisualSequence!.slots = [
    { ...camera, payload: { kind: "on_camera", presenterChoiceId: null, framing: "tight" } },
    first,
    ...(second ? [still] : []),
  ];
  return row;
}

function pictureEdit(row: NarrationBlockV2, replacement: NarrationTextReplacementV2): NarrationBlockV2 {
  const session = createRowEditSessionV2(documentOf(row));
  const original = structuredClone(session.document);
  const result = session.apply({ kind: "edit_narration_text", rowId: row.id, ...replacement });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  expect(session.undoDepth).toBe(1);
  expect(session.revision).toBe(1);
  expect(validateScriptDocumentV2(result.document).diagnostics.filter((item) => item.severity !== "warning")).toEqual([]);
  const saved = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(result.document));
  expect(saved.ok).toBe(true);
  if (saved.ok) {
    expect(saved.document).toEqual(result.document);
    expect(projectPrimarySequenceV2(saved.document)).toEqual(projectPrimarySequenceV2(result.document));
  }
  const undone = session.undo();
  expect(undone.ok).toBe(true);
  expect(session.undoDepth).toBe(0);
  expect(session.revision).toBe(2);
  expect({ ...session.document, rowEditRevision: 0 }).toEqual({ ...original, rowEditRevision: 0 });
  expect(validateScriptDocumentV2(undone.document).diagnostics.filter((item) => item.severity !== "warning")).toEqual([]);
  expect(session.undo().ok).toBe(false);
  return editedRow(result.document);
}

function pictureCards(row: NarrationBlockV2): string[] {
  return projectPrimarySequenceV2(documentOf(row)).rows[0]!.cards.map((card) => {
    const label = card.kind === "on_camera" ? `OC ${card.framing}` :
      card.slotId === id(302) ? "S1" : card.slotId === id(303) ? "S2" : card.kind;
    return card.kind === "unattached_visual" ? `${label} unattached` :
      `${label} ${card.startTokenIndex}-${card.endTokenIndexExclusive}`;
  });
}

function documentOf(row: NarrationBlockV2): ScriptDocumentV2 {
  return {
    schemaVersion: "script-document/v2", id: id(1), projectId: id(2), title: "Narration edit",
    activeDraft: { blocks: [row], supportingItems: [] }, ideaOutline: [], extras: [],
    liveHeadSequence: 0, liveStateVector: "", liveContentHash: `sha256:${"a".repeat(64)}`,
  };
}

function edit(startOffset: number, endOffset: number, insertedText: string, seed = 2000): NarrationTextReplacementV2 {
  return { startOffset, endOffset, insertedText, editId: id(seed) };
}

function plan(row: NarrationBlockV2, command: NarrationTextReplacementV2, extraReserved: string[] = []) {
  return spliceNarrationTextV2(row, command, {
    documentId: id(1), revision: 0,
    reservedIds: new Set([...row.tokens.map((token) => token.id), id(1), id(2), id(10), id(300), id(301), ...extraReserved]),
  });
}

function outline(row: NarrationBlockV2): [string, string, number, number][] {
  return row.tokens.map((token) => [token.id, token.value, token.startOffset, token.endOffset]);
}

function editedRow(document: ScriptDocumentV2): NarrationBlockV2 {
  const block = document.activeDraft.blocks[0];
  if (!block || block.type !== "narration") throw new Error("Expected narration row");
  return block;
}

function apply(row: NarrationBlockV2, replacement: NarrationTextReplacementV2) {
  const session = createRowEditSessionV2(documentOf(row));
  const original = session.document;
  const result = session.apply({ kind: "edit_narration_text", rowId: row.id, ...replacement });
  expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
  expect(session.undoDepth).toBe(1);
  expect(session.revision).toBe(1);
  const undo = session.undo();
  expect(undo.ok).toBe(true);
  expect({ ...session.document, rowEditRevision: 0 }).toEqual({ ...original, rowEditRevision: 0 });
  return editedRow(result.document);
}

function commentOperation(state: CommentStateV2, operation: CommentOperationV2): CommentStateV2 {
  const result = applyCommentOperationV2(state, state.revision, operation);
  expect(result.ok, result.ok ? "" : result.error).toBe(true);
  if (!result.ok) throw new Error(result.error);
  return result.state;
}

function commentOn(state: CommentStateV2, anchor: CommentAnchorV2, n: number): CommentStateV2 {
  return commentOperation(state, {
    kind: "create", id: `comment-create-${n}`, actorId: "test-reviewer", threadId: `thread-${n}`,
    messageId: `comment-message-${n}`, body: "Review the exact words or card", mentionActorIds: [], anchor,
  });
}

describe("#580 positional word identities (H matrix)", () => {
  it("H1 replaces only the second harbor, retaining its T6 ID rather than attaching it to old", () => {
    const source = rowOf(H);
    const old = structuredClone(source);
    const planned = plan(source, edit(26, 32, "old harbor"));
    expect(planned.ok).toBe(true);
    if (!planned.ok) return;
    expect(outline(planned.row)).toEqual([
      [id(100), "now", 0, 3], [id(101), "the", 4, 7], [id(102), "harbor", 8, 14],
      [id(103), "sleeps", 15, 21], [id(104), "the", 22, 25],
      [planned.createdTokenIds[0]!, "old", 26, 29], [id(105), "harbor", 30, 36],
      [id(106), "wakes", 37, 42],
    ]);
    expect(planned.createdTokenIds).toHaveLength(1);
    expect(planned.deletedTokenIds).toEqual([]);
    expect(source).toEqual(old);
    expect(outline(apply(source, edit(26, 32, "old harbor")))).toEqual(outline(planned.row));
  });

  it("H2 and H3 produce the same text but preserve the opposite occurrence IDs", () => {
    const source = rowOf(H);
    const h2 = plan(source, edit(4, 4, "the harbor ", 2002));
    const h3 = plan(source, edit(15, 15, "the harbor ", 2003));
    expect(h2.ok && h3.ok).toBe(true);
    if (!h2.ok || !h3.ok) return;
    expect(h2.row.text).toBe(h3.row.text);
    expect(outline(h2.row).map(([, value, start, end]) => [value, start, end])).toEqual(
      outline(h3.row).map(([, value, start, end]) => [value, start, end]),
    );
    expect(outline(h2.row)).toEqual([
      [id(100), "now", 0, 3], [h2.createdTokenIds[0]!, "the", 4, 7],
      [h2.createdTokenIds[1]!, "harbor", 8, 14], [id(101), "the", 15, 18],
      [id(102), "harbor", 19, 25], [id(103), "sleeps", 26, 32],
      [id(104), "the", 33, 36], [id(105), "harbor", 37, 43], [id(106), "wakes", 44, 49],
    ]);
    expect(outline(h3.row)).toEqual([
      [id(100), "now", 0, 3], [id(101), "the", 4, 7], [id(102), "harbor", 8, 14],
      [h3.createdTokenIds[0]!, "the", 15, 18], [h3.createdTokenIds[1]!, "harbor", 19, 25],
      [id(103), "sleeps", 26, 32], [id(104), "the", 33, 36],
      [id(105), "harbor", 37, 43], [id(106), "wakes", 44, 49],
    ]);
    expect(h2.createdTokenIds).toHaveLength(2);
    expect(h3.createdTokenIds).toHaveLength(2);
    expect(h2.createdTokenIds).not.toEqual(h3.createdTokenIds);
    expect(outline(apply(source, edit(4, 4, "the harbor ", 2002)))).toEqual(outline(h2.row));
    expect(outline(apply(source, edit(15, 15, "the harbor ", 2003)))).toEqual(outline(h3.row));
  });

  it.each([
    { name: "H1", replacement: edit(26, 32, "old harbor", 2901),
      cards: ["OC tight 0-1", "S1 1-4", "S2 4-8"], statuses: ["attached", "stale", "attached"] },
    { name: "H2", replacement: edit(4, 4, "the harbor ", 2902),
      cards: ["OC tight 0-3", "S1 3-6", "S2 6-9"], statuses: ["attached", "attached", "attached"] },
    { name: "H3", replacement: edit(15, 15, "the harbor ", 2903),
      cards: ["OC tight 0-1", "S1 1-6", "S2 6-9"], statuses: ["attached", "attached", "attached"] },
  ])("$name preserves the exact visual cues, text comments and saved projection", ({ name, replacement, cards, statuses }) => {
    const source = pictureRow(H);
    const before = structuredClone(source);
    const next = pictureEdit(source, replacement);
    expect(source).toEqual(before);
    expect(pictureCards(next)).toEqual(cards);
    expect(next.primaryVisualSequence!.slots.map((slot) => slot.id)).toEqual(before.primaryVisualSequence!.slots.map((slot) => slot.id));
    expect(next.primaryVisualSequence!.slots.map((slot) => slot.kind === "content" ? slot.payload : null))
      .toEqual(before.primaryVisualSequence!.slots.map((slot) => slot.kind === "content" ? slot.payload : null));
    for (const [index, tokenId] of [[1, id(101)], [4, id(104)]] as const) {
      const slot = next.primaryVisualSequence!.slots[index === 1 ? 1 : 2];
      expect(slot?.kind).toBe("content");
      if (slot?.kind === "content") expect(slot.boundaryBefore).toMatchObject({
        kind: "spoken_word", anchor: { tokenId, quotedWord: "the" },
      });
    }
    let comments = createCommentStateV2(documentOf(source));
    comments = commentOn(comments, { kind: "text", blockId: source.id, startTokenId: id(101), endTokenId: id(102) }, 11);
    comments = commentOn(comments, { kind: "text", blockId: source.id, startTokenId: id(104), endTokenId: id(105) }, 12);
    comments = commentOn(comments, { kind: "card", blockId: source.id, cardId: id(302) }, 13);
    comments = commentOperation(comments, { kind: "replace_document", id: `matrix-${name}`,
      actorId: "test-reviewer", document: documentOf(next) });
    expect(comments.threads.map((thread) => thread.attachment.status)).toEqual(statuses);
    expect(comments.threads[0]!.attachment.anchor).toMatchObject({ startTokenId: id(101) });
    expect(comments.threads[1]!.attachment.anchor).toMatchObject({ startTokenId: id(104) });
    expect(deserializeCommentStateV2(serializeCommentStateV2(comments))).toEqual(comments);
  });
});

describe("#580 picture cue reconciliation (H4/H6, P1/P2)", () => {
  it("H5 edits inside a cued word without moving its picture, stales the old quote, and Undo revives only that comment", () => {
    const initial = documentOf(pictureRow(H));
    const row = editedRow(initial);
    const session = createRowEditSessionV2(initial);
    let comments = commentOn(createCommentStateV2(initial), {
      kind: "text", blockId: row.id, startTokenId: id(101), endTokenId: id(102),
    }, 55);
    const result = session.apply({ kind: "edit_narration_text", rowId: row.id, ...edit(5, 5, "!", 2055) });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    const next = editedRow(result.document);
    expect(next.text).toBe("now t!he harbor sleeps the harbor wakes");
    expect(next.tokens[1]).toMatchObject({ id: id(101), value: "t!he", startOffset: 4, endOffset: 8 });
    expect(next.tokens[4]).toMatchObject({ id: id(104), value: "the", startOffset: 23, endOffset: 26 });
    expect(pictureCards(next)).toEqual(["OC tight 0-1", "S1 1-4", "S2 4-7"]);
    expect((next.primaryVisualSequence!.slots[1] as ContentSlot).boundaryBefore).toMatchObject({
      kind: "spoken_word", anchor: { tokenId: id(101), quotedWord: "t!he" },
    });
    comments = commentOperation(comments, {
      kind: "replace_document", id: "h5-edit", actorId: "test-reviewer", document: result.document,
    });
    expect(comments.threads[0]!.attachment).toMatchObject({
      status: "stale", quotedText: "the harbor", orphanedByDocumentOperationId: "h5-edit",
    });
    expect(deserializeCommentStateV2(serializeCommentStateV2(comments))).toEqual(comments);
    const undone = session.undo();
    expect(undone.ok).toBe(true);
    comments = commentOperation(comments, {
      kind: "undo_document", id: "h5-undo", actorId: "test-reviewer",
      undoOfOperationId: "h5-edit", document: undone.document,
    });
    expect(comments.threads[0]!.attachment).toMatchObject({ status: "attached", quotedText: "the harbor" });
    expect(deserializeCommentStateV2(serializeCommentStateV2(comments))).toEqual(comments);
    expect(session.undoDepth).toBe(0);
  });

  it("H4 parks a deleted-start clip without stealing another harbor, preserving trim, and Undo restores it", () => {
    const source = pictureRow(H);
    const clip = (source.primaryVisualSequence!.slots[1] as ContentSlot).payload;
    const result = pictureEdit(source, edit(4, 8, "", 2084));
    expect(result.tokens.map((token) => token.id)).toEqual([id(100), id(102), id(103), id(104), id(105), id(106)]);
    expect(pictureCards(result)).toEqual(["OC tight 0-3", "S2 3-6", "S1 unattached"]);
    expect(result.primaryVisualSequence!.slots.some((slot) => slot.id === id(302))).toBe(false);
    expect(result.unattachedVisuals).toEqual([{ slotId: id(302), payload: clip, version: 1 }]);
    expect((result.primaryVisualSequence!.slots[1] as ContentSlot).boundaryBefore).toMatchObject({
      kind: "spoken_word", anchor: { tokenId: id(104), quotedWord: "the" },
    });
  });

  it("H6 deleting a word inside S2 does not detach its surviving first word", () => {
    const result = pictureEdit(pictureRow(H), edit(26, 33, "", 2086));
    expect(result.tokens.map((token) => token.id)).toEqual([id(100), id(101), id(102), id(103), id(104), id(106)]);
    expect(pictureCards(result)).toEqual(["OC tight 0-1", "S1 1-4", "S2 4-6"]);
    expect(result.unattachedVisuals).toBeUndefined();
    expect((result.primaryVisualSequence!.slots[2] as ContentSlot).boundaryBefore).toMatchObject({
      kind: "spoken_word", anchor: { tokenId: id(104), quotedWord: "the" },
    });
  });

  it("P1 rewriting a cued word is one edit, retaining its ID and updating the visual quote", () => {
    const source = pictureRow("one two\nthree four", false);
    const result = pictureEdit(source, edit(8, 13, "five", 2101));
    expect(result.text).toBe("one two\nfive four");
    expect(result.tokens.map((token) => [token.id, token.value])).toEqual([
      [id(100), "one"], [id(101), "two"], [id(102), "five"], [id(103), "four"],
    ]);
    expect(pictureCards(result)).toEqual(["OC tight 0-2", "S1 2-4"]);
    expect((result.primaryVisualSequence!.slots[1] as ContentSlot).boundaryBefore).toMatchObject({
      kind: "spoken_word", anchor: { tokenId: id(102), quotedWord: "five" },
    });
  });

  it("P2 erasing every word keeps the same row and trimmed picture in the main sequence", () => {
    const source = pictureRow("one two\nthree four", false);
    const clip = (source.primaryVisualSequence!.slots[1] as ContentSlot).payload;
    const result = pictureEdit(source, edit(0, 18, "", 2102));
    expect(result.id).toBe(source.id);
    expect(result.text).toBe("");
    expect(result.tokens).toEqual([]);
    expect(result.unattachedVisuals).toBeUndefined();
    expect(result.primaryVisualSequence!.slots).toEqual([{
      ...(source.primaryVisualSequence!.slots[1] as ContentSlot),
      relation: { kind: "base" }, boundaryBefore: { kind: "row_start" }, version: 2,
    }]);
    expect((result.primaryVisualSequence!.slots[0] as ContentSlot).payload).toEqual(clip);
    expect(pictureCards(result)).toEqual(["S1 0-0"]);
  });

  it("clears leftover paragraph whitespace and keeps the only waiting picture as the row's picture", () => {
    const source = pictureRow("one two\nthree four\n", false);
    const waiting = pictureEdit(source, edit(8, 14, "", 2103));
    expect(waiting.unattachedVisuals?.map((visual) => visual.slotId)).toEqual([id(302)]);
    const cleared = pictureEdit(waiting, edit(0, waiting.text.length - 1, "", 2104));
    expect(cleared.text).toBe("");
    expect(cleared.tokens).toEqual([]);
    expect(cleared.unattachedVisuals).toBeUndefined();
    expect(pictureCards(cleared)).toEqual(["S1 0-0"]);
    expect(cleared.primaryVisualSequence!.slots[0]).toMatchObject({ payload: waiting.unattachedVisuals![0]!.payload });
  });

  it("a waiting picture can be attached again and retains its trim after another start-word deletion", () => {
    const source = pictureRow(H);
    const clip = (source.primaryVisualSequence!.slots[1] as ContentSlot).payload;
    const session = createRowEditSessionV2(documentOf(source));
    expect(session.apply({ kind: "edit_narration_text", rowId: source.id, ...edit(4, 8, "", 2151) }).ok).toBe(true);
    const attached = session.applyVisualEdit({
      kind: "attach_visual_to_words", blockId: source.id, slotId: id(302),
      startTokenId: id(102), endTokenId: id(103),
    });
    expect(attached.ok, JSON.stringify(attached.diagnostics)).toBe(true);
    expect(editedRow(attached.document).unattachedVisuals).toBeUndefined();
    const placed = editedRow(attached.document).primaryVisualSequence!.slots.find((slot) => slot.id === id(302));
    expect(placed?.kind).toBe("content");
    if (placed?.kind === "content") expect(placed.payload).toEqual(clip);
    const redel = session.apply({ kind: "edit_narration_text", rowId: source.id, ...edit(4, 11, "", 2152) });
    expect(redel.ok, JSON.stringify(redel.diagnostics)).toBe(true);
    expect(editedRow(redel.document).unattachedVisuals).toEqual([{
      slotId: id(302), payload: clip, version: 1,
    }]);
  });

  it("P3 clears the row into ordered wordless pictures and restores the original anchors on Undo", () => {
    const source = pictureRow(H);
    const initial = documentOf(source);
    const session = createRowEditSessionV2(initial);
    let comments = createCommentStateV2(initial);
    comments = commentOn(comments, { kind: "text", blockId: source.id, startTokenId: id(101), endTokenId: id(102) }, 0);
    comments = commentOn(comments, { kind: "card", blockId: source.id, cardId: id(302) }, 1);
    comments = commentOn(comments, { kind: "card", blockId: source.id, cardId: id(303) }, 2);

    const result = session.apply({ kind: "edit_narration_text", rowId: source.id, ...edit(0, H.length, "", 2153) });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(session.undoDepth).toBe(1);
    expect(result.document.activeDraft.blocks).toEqual([{
      id: source.id, orderKey: source.orderKey, type: "visual_only", version: 2,
      payload: {
        kind: "visual", payloadId: id(402), pictureKind: "clip",
        source: { kind: "media_reference", mediaReferenceId: id(777) },
        audioPolicy: "quiet", framingPolicy: "cover",
      },
      visualOnlyTiming: { kind: "visual_only", selectedSourceRange: { startFrame: 48, durationFrames: 96 } },
      additionalVisuals: [{
        payload: {
          kind: "visual", payloadId: id(403), pictureKind: "intentional_placeholder",
          source: { kind: "intentional_placeholder", text: "Harbor still" }, audioPolicy: "mute", framingPolicy: "contain",
        },
        visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
      }],
      clearedNarration: { id: id(300), version: 1, slots: [
        { id: id(302), version: 1, visualId: id(402) },
        { id: id(303), version: 1, visualId: id(403) },
      ] },
    }]);
    const reloaded = deserializeAuthoringDocumentV2(serializeAuthoringDocumentV2(result.document));
    expect(reloaded).toEqual({ ok: true, document: result.document });
    if (!reloaded.ok) throw new Error("Expected cleared narration to reload");
    const afterReload = createRowEditSessionV2(reloaded.document);
    const retyped = afterReload.apply({ kind: "edit_narration_text", rowId: source.id, ...edit(0, 0, "新", 2160) });
    expect(retyped.ok, JSON.stringify(retyped.diagnostics)).toBe(true);
    expect(retyped.document.activeDraft.blocks).toMatchObject([{
      type: "narration", id: source.id, orderKey: source.orderKey, version: 3, text: "新",
      primaryVisualSequence: { id: id(300), slots: [{
        boundaryBefore: { kind: "row_start" }, payload: { kind: "on_camera", presenterChoiceId: null },
      }] },
      unattachedVisuals: [
        { slotId: id(302), payload: { payloadId: id(402), selectedSourceRange: { startFrame: 48, durationFrames: 96 }, audioPolicy: "quiet" } },
        { slotId: id(303), payload: { payloadId: id(403), framingPolicy: "contain" } },
      ],
    }]);
    expect(afterReload.undo().document.activeDraft.blocks).toEqual(reloaded.document.activeDraft.blocks);

    const genuineWordless = structuredClone(result.document);
    const wordlessRow = genuineWordless.activeDraft.blocks[0];
    if (wordlessRow?.type !== "visual_only") throw new Error("Expected a wordless picture row");
    delete wordlessRow.clearedNarration;
    const refusedRetype = createRowEditSessionV2(genuineWordless)
      .apply({ kind: "edit_narration_text", rowId: source.id, ...edit(0, 0, "x", 2161) });
    expect(refusedRetype).toMatchObject({
      ok: false, document: genuineWordless, diagnostics: [{ code: "NARRATION_TEXT_TARGET_INVALID" }],
    });
    comments = commentOperation(comments, { kind: "replace_document", id: "clear", actorId: "test-reviewer", document: result.document });
    expect(comments.threads.map((thread) => thread.attachment.status)).toEqual(["stale", "attached", "attached"]);
    expect(comments.threads.slice(1).map((thread) => thread.attachment.anchor)).toEqual([
      { kind: "card", blockId: source.id, cardId: id(402) }, { kind: "card", blockId: source.id, cardId: id(403) },
    ]);
    expect(deserializeCommentStateV2(serializeCommentStateV2(comments))).toEqual(comments);
    const undo = session.undo();
    expect(undo.ok).toBe(true);
    expect(undo.document.activeDraft.blocks).toEqual(initial.activeDraft.blocks);
    expect(session.undoDepth).toBe(0);
    comments = commentOperation(comments, {
      kind: "undo_document", id: "undo-clear", actorId: "test-reviewer", document: undo.document, undoOfOperationId: "clear",
    });
    expect(comments.threads.map((thread) => thread.attachment.status)).toEqual(["attached", "attached", "attached"]);
    expect(comments.threads.slice(1).map((thread) => thread.attachment.anchor)).toEqual([
      { kind: "card", blockId: source.id, cardId: id(302) }, { kind: "card", blockId: source.id, cardId: id(303) },
    ]);
    expect(deserializeCommentStateV2(serializeCommentStateV2(comments))).toEqual(comments);
  });

  it("clears a cutaway and its return into two pictures in first-appearance order", () => {
    const source = pictureRow(H);
    const slots = source.primaryVisualSequence!.slots;
    const cutaway = slots[2] as ContentSlot;
    const anchor = (index: number) => ({
      blockId: source.id, tokenId: source.tokens[index]!.id, quotedWord: source.tokens[index]!.value,
      anchorVersion: 1, affinity: "before" as const,
    });
    cutaway.relation = { kind: "cutaway", parentSlotId: id(302) };
    cutaway.boundaryBefore = { kind: "spoken_word", anchor: anchor(2) };
    slots.push({ id: id(304), kind: "return", parentSlotId: id(302), inpoint: anchor(3), version: 1 });
    const initial = documentOf(source);
    expect(validateScriptDocumentV2(initial).diagnostics.filter((item) => item.severity !== "warning")).toEqual([]);
    const session = createRowEditSessionV2(initial);
    const result = session.apply({ kind: "edit_narration_text", rowId: source.id, ...edit(0, H.length, "", 2158) });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(result.document.activeDraft.blocks[0]).toMatchObject({
      type: "visual_only", id: source.id, payload: { payloadId: id(402) },
      additionalVisuals: [{ payload: { payloadId: id(403) } }],
    });
    expect(session.undo().document.activeDraft.blocks).toEqual(initial.activeDraft.blocks);
  });

  it("refuses to change the timing of a clip that plays to its own end when clearing multiple pictures", () => {
    const source = pictureRow(H);
    const [, clip, following] = source.primaryVisualSequence!.slots as ContentSlot[];
    clip!.playoutPolicy = "complete_logged_clip";
    following!.boundaryBefore = { kind: "previous_media_end", controllingSlotId: clip!.id };
    const initial = documentOf(source);
    const session = createRowEditSessionV2(initial);
    const result = session.apply({ kind: "edit_narration_text", rowId: source.id, ...edit(0, H.length, "", 2159) });
    expect(result).toMatchObject({ ok: false, diagnostics: [{ code: "RANGE_SEQUENCE_UNRESOLVED" }], document: initial });
    expect(session.undoDepth).toBe(0);
  });

  it("keeps a visual on the first part of its split word and follows a cue from the right of a join", () => {
    const source = pictureRow(H);
    const split = pictureEdit(source, edit(5, 5, " ", 2154));
    expect(pictureCards(split)).toEqual(["OC tight 0-1", "S1 1-5", "S2 5-8"]);
    expect(split.tokens[1]).toMatchObject({ id: id(101), value: "t" });
    const joined = pictureEdit(source, edit(3, 4, "", 2155));
    expect(pictureCards(joined)).toEqual(["S1 0-3", "S2 3-6"]);
    expect(joined.tokens[0]).toMatchObject({ id: id(100), value: "nowthe" });
    expect(joined.primaryVisualSequence!.slots[0]).toMatchObject({ id: id(302), boundaryBefore: { kind: "row_start" } });
  });

  it("keeps both visual IDs when joining adjacent cue words that collapse onto one word", () => {
    const source = pictureRow(H);
    const second = source.primaryVisualSequence!.slots[2] as ContentSlot;
    second.boundaryBefore = { kind: "spoken_word", anchor: {
      blockId: source.id, tokenId: id(102), quotedWord: "harbor", anchorVersion: 1, affinity: "before",
    } };
    const joined = pictureEdit(source, edit(7, 8, "", 2156));
    expect(pictureCards(joined)).toEqual(["OC tight 0-1", "S1 1-2", "OC tight 2-6", "S2 unattached"]);
    expect(joined.unattachedVisuals).toEqual([{ slotId: second.id, version: second.version, payload: second.payload }]);
  });

  it("stales the changed direction quote while keeping a comment on the other occurrence attached", () => {
    const source = pictureRow("now the [harbor] sleeps the harbor wakes");
    source.tokens[2]!.spoken = false;
    const initial = documentOf(source);
    const session = createRowEditSessionV2(initial);
    let comments = createCommentStateV2(initial);
    for (const [index, tokenId] of [id(102), id(105)].entries()) {
      comments = commentOn(comments, { kind: "text", blockId: source.id, startTokenId: tokenId, endTokenId: tokenId }, index);
    }
    const result = session.apply({ kind: "edit_narration_text", rowId: source.id, ...edit(12, 12, " ", 2157) });
    expect(result.ok, JSON.stringify(result.diagnostics)).toBe(true);
    expect(editedRow(result.document).text).toBe("now the [har bor] sleeps the harbor wakes");
    expect(editedRow(result.document).primaryVisualSequence).toEqual(source.primaryVisualSequence);
    comments = commentOperation(comments, {
      kind: "replace_document", id: "split-direction", actorId: "test-reviewer", document: result.document,
    });
    expect(comments.threads.map(({ attachment }) => [attachment.status, attachment.quotedText])).toEqual([
      ["stale", "harbor"], ["attached", "harbor"],
    ]);
    const undo = session.undo();
    expect(undo.ok).toBe(true);
    comments = commentOperation(comments, {
      kind: "undo_document", id: "undo-split-direction", actorId: "test-reviewer",
      document: undo.document, undoOfOperationId: "split-direction",
    });
    expect(comments.threads.map((thread) => thread.attachment.status)).toEqual(["attached", "attached"]);
  });
});

describe("#580 comment C1/C2/C3 attachment and verified narration Undo", () => {
  for (const { name, replacement, orphanedIndex } of [
    { name: "H4", replacement: edit(4, 8, "", 2804), orphanedIndex: 0 },
    { name: "H6", replacement: edit(26, 33, "", 2806), orphanedIndex: 1 },
  ]) {
    it(`${name} retains the card comment, preserves unaffected text, and selectively revives only the orphan on Undo`, () => {
      const initial = documentOf(pictureRow(H));
      const row = editedRow(initial);
      const session = createRowEditSessionV2(initial);
      const c1: CommentAnchorV2 = { kind: "text", blockId: row.id, startTokenId: id(101), endTokenId: id(102) };
      const c2: CommentAnchorV2 = { kind: "text", blockId: row.id, startTokenId: id(104), endTokenId: id(105) };
      const c3: CommentAnchorV2 = { kind: "card", blockId: row.id, cardId: id(302) };
      let comments = createCommentStateV2(initial);
      [c1, c2, c3].forEach((anchor, i) => { comments = commentOn(comments, anchor, i); });
      expect(comments.threads.map((thread) => thread.attachment.status)).toEqual(["attached", "attached", "attached"]);
      expect(comments.threads.slice(0, 2).map((thread) => thread.attachment.quotedText)).toEqual(["the harbor", "the harbor"]);

      const edited = session.apply({ kind: "edit_narration_text", rowId: row.id, ...replacement });
      expect(edited.ok).toBe(true);
      comments = commentOperation(comments, { kind: "replace_document", id: `edit-${name}`,
        actorId: "test-reviewer", document: edited.document });
      expect(comments.threads.map((thread) => thread.attachment.status)).toEqual(
        orphanedIndex === 0 ? ["stale", "attached", "attached"] : ["attached", "stale", "attached"],
      );
      expect(comments.threads[orphanedIndex]!.attachment).toMatchObject({
        anchor: orphanedIndex === 0 ? c1 : c2,
        quotedText: "the harbor", orphanedByDocumentOperationId: `edit-${name}`,
      });
      expect(comments.threads[2]!.attachment.anchor).toEqual(c3);
      if (name === "H4") {
        expect(editedRow(edited.document).unattachedVisuals?.map((visual) => visual.slotId)).toEqual([id(302)]);
      }
      expect(deserializeCommentStateV2(serializeCommentStateV2(comments))).toEqual(comments);

      // A reply may follow the edit in comment history without becoming a new document edit.
      comments = commentOperation(comments, { kind: "reply", id: `reply-${name}`,
        actorId: "test-reviewer", threadId: "thread-2", messageId: `reply-message-${name}`,
        body: "The waiting card still exists", mentionActorIds: [],
      });

      const undone = session.undo();
      expect(undone.ok).toBe(true);
      comments = commentOperation(comments, { kind: "undo_document", id: `undo-${name}`,
        actorId: "test-reviewer", undoOfOperationId: `edit-${name}`, document: undone.document });
      expect(comments.threads.map((thread) => thread.attachment.status)).toEqual(["attached", "attached", "attached"]);
      expect(comments.threads.slice(0, 2).map((thread) => thread.attachment.quotedText)).toEqual(["the harbor", "the harbor"]);
      expect(comments.threads.every((thread) => !Object.hasOwn(thread.attachment, "orphanedByDocumentOperationId"))).toBe(true);
      expect(comments.threads[2]!.messages).toHaveLength(2);
      expect(deserializeCommentStateV2(serializeCommentStateV2(comments))).toEqual(comments);
    });
  }

  it("a waiting card comment follows the same slot ID to another row and back, not its source title", () => {
    const initial = documentOf(pictureRow(H));
    const other = rowOf("other row");
    other.id = id(11);
    other.orderKey = "next-row";
    other.tokens = other.tokens.map((token, index) => ({ ...token, id: id(610 + index) }));
    other.primaryVisualSequence!.id = id(620);
    other.primaryVisualSequence!.slots[0]!.id = id(621);
    initial.activeDraft.blocks.push(other);
    expect(validateScriptDocumentV2(initial).valid).toBe(true);
    const anchor: CommentAnchorV2 = { kind: "card", blockId: id(10), cardId: id(302) };
    let comments = commentOn(createCommentStateV2(initial), anchor, 0);
    const transferred = structuredClone(initial);
    const origin = transferred.activeDraft.blocks[0] as NarrationBlockV2;
    const destination = transferred.activeDraft.blocks[1] as NarrationBlockV2;
    const [slot] = origin.primaryVisualSequence!.slots.splice(1, 1);
    if (!slot || slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected visual slot");
    destination.unattachedVisuals = [{ slotId: slot.id, payload: slot.payload, version: slot.version }];
    expect(validateScriptDocumentV2(transferred).valid).toBe(true);
    comments = commentOperation(comments, { kind: "replace_document", id: "transfer-waiting-card",
      actorId: "test-reviewer", document: transferred });
    expect(comments.threads[0]!.attachment).toMatchObject({
      status: "attached", anchor: { ...anchor, blockId: destination.id },
    });
    comments = commentOperation(comments, { kind: "replace_document", id: "return-placed-card",
      actorId: "test-reviewer", document: initial });
    expect(comments.threads[0]!.attachment).toMatchObject({ status: "attached", anchor });
    expect(deserializeCommentStateV2(serializeCommentStateV2(comments))).toEqual(comments);
  });
});

describe("#580 UTF-16, Unicode and partial-word edits (U matrix)", () => {
  const cases: {
    name: string; replacement: NarrationTextReplacementV2;
    expected: (created: string[]) => [string, string, number, number][];
    deleted?: string[];
  }[] = [
    {
      name: "U1 prepending a word shifts all four original IDs",
      replacement: edit(0, 0, "le ", 2011),
      expected: (ids) => [[ids[0]!, "le", 0, 2], [id(100), "cafe\u0301", 3, 8], [id(101), "🌊", 9, 11], [id(102), "שלום", 12, 16], [id(103), "end", 17, 20]],
    },
    {
      name: "U2 removing combining accent preserves T1, without normalizing",
      replacement: edit(4, 5, "", 2012),
      expected: () => [[id(100), "cafe", 0, 4], [id(101), "🌊", 5, 7], [id(102), "שלום", 8, 12], [id(103), "end", 13, 16]],
    },
    {
      name: "U3 deleting an emoji and space discards T2, retaining the Hebrew cue word",
      replacement: edit(6, 9, "", 2013),
      expected: () => [[id(100), "cafe\u0301", 0, 5], [id(102), "שלום", 6, 10], [id(103), "end", 11, 14]],
      deleted: [id(101)],
    },
    {
      name: "U4 inserting a Hebrew word before T3 does not steal the original ID",
      replacement: edit(9, 9, "עולם ", 2014),
      expected: (ids) => [[id(100), "cafe\u0301", 0, 5], [id(101), "🌊", 6, 8], [ids[0]!, "עולם", 9, 13], [id(102), "שלום", 14, 18], [id(103), "end", 19, 22]],
    },
    {
      name: "U6 replacing decomposed cafe with composed café preserves T1 identity",
      replacement: edit(0, 5, "café", 2016),
      expected: () => [[id(100), "café", 0, 4], [id(101), "🌊", 5, 7], [id(102), "שלום", 8, 12], [id(103), "end", 13, 16]],
    },
  ];

  for (const testCase of cases) {
    it(testCase.name, () => {
      const source = rowOf(U);
      const planned = plan(source, testCase.replacement);
      expect(planned.ok).toBe(true);
      if (!planned.ok) return;
      expect(outline(planned.row)).toEqual(testCase.expected(planned.createdTokenIds));
      expect(planned.deletedTokenIds).toEqual(testCase.deleted ?? []);
      expect(outline(apply(source, testCase.replacement))).toEqual(outline(planned.row));
    });
  }

  it.each([
    { name: "U1", replacement: edit(0, 0, "le ", 3011), cards: ["OC tight 0-3", "S1 3-5"], stale: false },
    { name: "U2", replacement: edit(4, 5, "", 3012), cards: ["OC tight 0-2", "S1 2-4"], stale: true },
    { name: "U3", replacement: edit(6, 9, "", 3013), cards: ["OC tight 0-1", "S1 1-3"], stale: false },
    { name: "U4", replacement: edit(9, 9, "עולם ", 3014), cards: ["OC tight 0-3", "S1 3-5"], stale: false },
    { name: "U6", replacement: edit(0, 5, "café", 3016), cards: ["OC tight 0-2", "S1 2-4"], stale: true },
  ])("$name keeps the RTL visual cue and exact Unicode text through save and one Undo", ({ replacement, cards, stale }) => {
    const source = pictureRow(U, false);
    const originalClip = structuredClone(source.primaryVisualSequence!.slots[1]);
    const after = pictureEdit(source, replacement);
    expect(pictureCards(after)).toEqual(cards);
    expect(after.primaryVisualSequence!.slots[1]).toMatchObject({
      id: id(302), kind: "content", payload: (originalClip as ContentSlot).payload,
      boundaryBefore: { kind: "spoken_word", anchor: { tokenId: id(102), quotedWord: "שלום" } },
    });
    let comments = commentOn(createCommentStateV2(documentOf(source)), {
      kind: "text", blockId: source.id, startTokenId: id(100), endTokenId: id(100),
    }, 24);
    comments = commentOperation(comments, { kind: "replace_document", id: `unicode-${replacement.editId}`,
      actorId: "test-reviewer", document: documentOf(after) });
    expect(comments.threads[0]!.attachment.status).toBe(stale ? "stale" : "attached");
    expect(deserializeCommentStateV2(serializeCommentStateV2(comments))).toEqual(comments);
  });

  it("U5 refuses a half emoji before changing the document or undo history", () => {
    const source = rowOf(U);
    expect(plan(source, edit(6, 7, "", 2015))).toMatchObject({ ok: false, code: "NARRATION_TEXT_SPAN_INVALID" });
    const initial = documentOf(source);
    const session = createRowEditSessionV2(initial);
    const result = session.apply({ kind: "edit_narration_text", rowId: source.id, ...edit(6, 7, "", 2015) });
    expect(result.ok).toBe(false);
    expect(result.document).toEqual(initial);
    expect(session.document).toEqual(initial);
    expect(session.undoDepth).toBe(0);
    expect(session.revision).toBe(0);
    expect(session.undo().ok).toBe(false);
  });

  it("refuses a splice on legacy malformed UTF-16 text without altering the source", () => {
    const malformed = rowOf("bad\ud800 text");
    const original = structuredClone(malformed);
    expect(plan(malformed, edit(0, 0, "new ", 2017)))
      .toMatchObject({ ok: false, code: "NARRATION_TEXT_SPAN_INVALID" });
    expect(malformed).toEqual(original);
  });

  it("retains a rewritten token's identity for an insertion inside a word", () => {
    const planned = plan(rowOf(U), edit(2, 2, "x", 2020));
    expect(planned.ok).toBe(true);
    if (planned.ok) {
      expect(planned.row.tokens[0]).toMatchObject({ id: id(100), value: "caxfe\u0301", startOffset: 0, endOffset: 6 });
      expect(planned.createdTokenIds).toEqual([]);
    }
  });

  it("keeps adjacent punctuation and repeated RTL words local, without Unicode normalization", () => {
    const source = rowOf("שלום, שלום 🌊 שלום");
    const result = plan(source, edit(6, 6, "שלום ", 2021));
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.row.tokens[0]!.value).toBe("שלום,");
      expect(result.row.tokens[1]!.id).not.toBe(id(101));
      expect(result.row.tokens[2]!.id).toBe(id(101));
      expect(result.row.tokens[3]!.id).toBe(id(102));
      expect(result.row.tokens[4]!.id).toBe(id(103));
    }
  });
});

describe("#580 strict atomic command gates", () => {
  it("rejects malformed commands, stale revisions, out-of-range and unpaired UTF-16 without an undo entry", () => {
    const source = rowOf(U);
    const initial = documentOf(source);
    const good = { kind: "edit_narration_text" as const, rowId: source.id, ...edit(0, 0, "new ") };
    const bad: unknown[] = [
      { ...good, surprise: true }, { ...good, editId: "not-a-uuid" },
      { ...good, rowId: 17 }, { ...good, insertedText: 42 },
      { ...good, startOffset: 0.5 }, { ...good, startOffset: -1 },
      { ...good, startOffset: 99 }, { ...good, endOffset: 999 },
      { ...good, startOffset: 8, endOffset: 6 },
      { ...good, insertedText: "\ud83c" },
      { ...good, rowId: id(9999) },
      { ...good, insertedText: "" },
    ];
    for (const command of bad) {
      const session = createRowEditSessionV2(initial);
      const result = session.apply(command as RowEditCommandV2);
      expect(result.ok, JSON.stringify(command)).toBe(false);
      expect(result.document).toEqual(initial);
      expect(session.document).toEqual(initial);
      expect(session.undoDepth).toBe(0);
    }
    const session = createRowEditSessionV2(initial);
    const stale = session.apply(good, 1);
    expect(stale.ok).toBe(false);
    expect(stale.diagnostics[0]?.code).toBe("ROW_REVISION_STALE");
    expect(session.undoDepth).toBe(0);
    expect(applyRowEditV2(initial, 1, good).ok).toBe(false);
  });

  it("refuses ID collisions deterministically and leaves the original row unchanged", () => {
    const row = rowOf(H);
    const replacement = edit(4, 4, "new ", 2022);
    const first = plan(row, replacement);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const second = plan(row, replacement, [first.createdTokenIds[0]!]);
    expect(second).toMatchObject({ ok: false, code: "NARRATION_TEXT_ID_COLLISION" });
    expect(plan(row, replacement)).toEqual(first);
  });

  it("types and deletes within a paired stage direction while preserving speech intent", () => {
    const source = rowOf("listen [soft voice] now");
    source.tokens[1]!.spoken = false;
    source.tokens[2]!.spoken = false;
    const typed = pictureEdit(source, edit(8, 8, " low ", 2023));
    expect(typed.text).toBe("listen [low soft voice] now");
    expect(typed.tokens.map(({ value, spoken }) => [value, spoken !== false])).toEqual([
      ["listen", true], ["low", false], ["soft", false], ["voice", false], ["now", true],
    ]);
    expect(typed.tokens.slice(2).map((token) => token.id)).toEqual(source.tokens.slice(1).map((token) => token.id));
    const deleted = pictureEdit(typed, edit(8, 22, "", 2024));
    expect(deleted.text).toBe("listen  now");
    expect(deleted.tokens.map((token) => token.id)).toEqual([id(100), id(103)]);
    expect(plan(source, edit(7, 8, "", 2025))).toMatchObject({ ok: false, code: "NARRATION_TEXT_DIRECTION_UNSUPPORTED" });
    expect(plan(source, edit(18, 19, "", 2026))).toMatchObject({ ok: false, code: "NARRATION_TEXT_DIRECTION_UNSUPPORTED" });
    const firstDeleted = pictureEdit(source, edit(8, 12, "", 2029));
    expect(firstDeleted.text).toBe("listen [voice] now");
    expect(firstDeleted.tokens[1]).toMatchObject({ id: id(102), spoken: false });
    const lastDeleted = pictureEdit(source, edit(13, 18, "", 2030));
    expect(lastDeleted.text).toBe("listen [soft] now");
    expect(lastDeleted.tokens[1]).toMatchObject({ id: id(101), spoken: false });
  });

  it("saves a lone literal bracket and keeps a completed pair spoken", () => {
    const opened = pictureEdit(rowOf(""), edit(0, 0, "[", 2031));
    expect(opened.text).toBe("[");
    expect(opened.tokens).toMatchObject([{ value: "[", startOffset: 0, endOffset: 1 }]);
    const word = pictureEdit(opened, edit(1, 1, "cue", 2032));
    const closed = pictureEdit(word, edit(4, 4, "]", 2033));
    expect(closed.text).toBe("[cue]");
    expect(closed.tokens).toMatchObject([{ value: "cue", startOffset: 1, endOffset: 4 }]);
    expect(closed.tokens[0]!.id).not.toBe(opened.tokens[0]!.id);
    expect(closed.tokens).toEqual(word.tokens);
    expect(inspectStageDirectionsV2(closed)).toEqual({ runs: [], issues: [] });
    const classified = applyStageDirectionEditV2(documentOf(closed), closed.version, {
      kind: "make_stage_direction", blockId: closed.id, startOffset: 0, endOffset: closed.text.length,
    });
    expect(classified.ok).toBe(true);
    expect(editedRow(classified.document)).toMatchObject({ text: "[cue]", tokens: [{ ...closed.tokens[0], spoken: false }] });
    const erased = pictureEdit(closed, edit(1, 4, "", 2038));
    expect(erased.text).toBe("[]");
    expect(erased.tokens).toMatchObject([{ value: "[]", startOffset: 0, endOffset: 2 }]);
    expect(erased.tokens[0]!.id).not.toBe(closed.tokens[0]!.id);
  });

  it("edits literal brackets beside a direction without moving word anchors or semantic delimiters", () => {
    const source = pictureRow("let the [soft voice] cues stay");
    source.tokens[2]!.spoken = false;
    source.tokens[3]!.spoken = false;
    const wrapped = pictureEdit(source, edit(4, 7, "[the]", 2034));
    expect(wrapped.text).toBe("let [the] [soft voice] cues stay");
    expect(wrapped.tokens.map(({ id, value, spoken }) => ({ id, value, spoken }))).toEqual(
      source.tokens.map(({ id, value, spoken }) => ({ id, value, spoken })),
    );
    expect(inspectStageDirectionsV2(wrapped)).toEqual({
      runs: [{ startTokenIndex: 2, endTokenIndexExclusive: 4, openOffset: 10, closeOffset: 21 }], issues: [],
    });
    expect(wrapped.primaryVisualSequence).toEqual(source.primaryVisualSequence);
    const unmatched = pictureEdit(wrapped, edit(4, 5, "", 2035));
    expect(unmatched.text).toBe("let the] [soft voice] cues stay");
    const unwrapped = pictureEdit(unmatched, edit(7, 8, "", 2036));
    expect(unwrapped.text).toBe(source.text);
    expect(unwrapped.tokens).toEqual(source.tokens);
    expect(unwrapped.primaryVisualSequence).toEqual(source.primaryVisualSequence);
    expect(plan(source, edit(13, 13, "[", 2037))).toMatchObject({ ok: false, code: "NARRATION_TEXT_DIRECTION_UNSUPPORTED" });
  });

  it("preserves the first surviving fragment when splitting or joining a repeated non-Latin word", () => {
    const source = rowOf("שלום שלום");
    const split = plan(source, edit(7, 7, " ", 2027));
    expect(split.ok).toBe(true);
    if (!split.ok) return;
    const [first, left, right] = split.row.tokens;
    expect([first, left, right].map((word) => [word?.id, word?.value])).toEqual([
      [id(100), "שלום"], [id(101), "של"], [split.createdTokenIds[0], "ום"],
    ]);
    expect(split.reshapedTokenIds.get(id(101))).toEqual([left!.id, right!.id]);
    const joined = plan(split.row, edit(7, 8, "", 2028));
    expect(joined.ok).toBe(true);
    if (!joined.ok) return;
    expect(outline(joined.row)).toEqual(outline(source));
    expect(joined.reshapedTokenIds.get(right!.id)).toEqual([left!.id]);
  });
});

describe("YouTube presentation follows the saved Research picture through narration clearing", () => {
  it("preserves exact source word references and immutable pins through clear/restore", async () => {
    const { boundPrimaryFixture, researchId } = await import("./issue-367-fixture.js");
    const { doc, row, slot } = boundPrimaryFixture();
    if (slot.kind !== "content" || slot.payload.kind !== "visual") throw new Error("Expected Research footage");
    const state = { enabled: false, capture: { captureId: researchId(971001), revisionId: researchId(971002), rasterDigest: "sha256:" + "a".repeat(64) },
      template: { projectRevisionId: "revision_" + "a".repeat(24), packageDigest: "sha256:" + "a".repeat(64) },
      frames: [], groups: [] };
    slot.payload.youtubePresentation = state;
    const waiting = row.unattachedVisuals![0]!;
    waiting.payload.youtubePresentation = structuredClone(state);
    const clear = applyRowEditV2(doc, 0, { kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: row.text.length, insertedText: "", editId: researchId(971003) });
    expect(clear.ok, JSON.stringify(clear.diagnostics)).toBe(true);
    const cleared = clear.document.activeDraft.blocks[0];
    if (cleared?.type !== "visual_only") throw new Error("Expected cleared row");
    expect(cleared.payload.youtubePresentation).toEqual(state);
    expect(cleared.additionalVisuals?.[0]?.payload.youtubePresentation).toEqual(state);
    const restore = applyRowEditV2(clear.document, 1, { kind: "edit_narration_text", rowId: row.id, startOffset: 0, endOffset: 0, insertedText: "New narration", editId: researchId(971004) });
    expect(restore.ok, JSON.stringify(restore.diagnostics)).toBe(true);
    const restored = restore.document.activeDraft.blocks[0];
    if (restored?.type !== "narration") throw new Error("Expected restored row");
    expect(restored.unattachedVisuals?.map(visual => visual.payload.youtubePresentation)).toEqual([state, state]);
  });
});

it("prunes only stale exact Page cues, preserving shared off groups and refusing version exhaustion", () => {
  const row = rowOf("one two one three");
  const history = buildBaseHistory();
  const revision = history.revisions.at(-1)!;
  const cues: PageSpotlightCueV2[] = [0, 1, 3].map((index, i) => ({
    id: id(9900 + i), anchor: { blockId: row.id, tokenId: row.tokens[index]!.id, affinity: "before",
      quotedWord: row.tokens[index]!.value, anchorVersion: 1 },
    changes: [{ groupId: index === 3 ? ids.qualification : ids.revenue, direction: index === 0 ? "on" : "off" }],
  }));
  const payload: NarratedVisualPayloadV2 = { kind: "visual", payloadId: id(9905), pictureKind: "capture",
    source: pageSource(id(9910), revision), sourceUsage: null, audioPolicy: "mute", framingPolicy: "contain",
    pageFraming: { startPercent: 0, endPercent: 100, target: { kind: "auto" } },
    pagePin: pinNewPlacement(history, { placementId: id(9905), cuedGroupIds: [ids.revenue, ids.qualification] }),
    pageCues: cues };
  (row.primaryVisualSequence!.slots[0] as ContentSlot).payload = payload;
  const session = createRowEditSessionV2(documentOf(row));
  const current = () => pageCueRowPayloads(editedRow(session.document))[0]!.payload;
  const change = (startOffset: number, endOffset: number, insertedText: string) =>
    session.apply({ kind: "edit_narration_text", rowId: row.id, ...edit(startOffset, endOffset, insertedText, 9911 + session.revision) });
  const first = change(0, 3, "new");
  expect(first.ok, JSON.stringify(first.diagnostics)).toBe(true);
  expect(current()).toEqual({ ...payload, pageCues: cues.slice(1), pagePin: { ...payload.pagePin, placementVersion: 2 } });
  expect(editedRow(session.document).tokens[0]!.id).toBe(row.tokens[0]!.id);
  expect(editedRow(session.document).tokens[2]!.value).toBe("one");
  expect(change(4, 8, "").ok).toBe(true);
  expect(current()).toEqual({ ...payload, pageCues: cues.slice(2), pagePin: { ...payload.pagePin,
    cuedGroupIds: [ids.qualification], placementVersion: 3 } });
  expect(change(0, 3, "old").ok).toBe(true);
  expect(current().pagePin?.placementVersion).toBe(3);
  expect(current().pageCues).toEqual(cues.slice(2));
  expect(session.undo().ok).toBe(true);
  expect(session.undo().ok).toBe(true);
  expect(current().pageCues).toEqual(cues.slice(1));
  expect(session.redo().ok).toBe(true);
  expect(current().pageCues).toEqual(cues.slice(2));
  const exhausted = structuredClone(documentOf(row));
  const exhaustedPayload = pageCueRowPayloads(editedRow(exhausted))[0]!.payload;
  exhaustedPayload.pagePin!.placementVersion = Number.MAX_SAFE_INTEGER;
  expect(applyRowEditV2(exhausted, 0, { kind: "edit_narration_text", rowId: row.id, ...edit(0, 3, "new", 9999) }))
    .toMatchObject({ ok: false, document: exhausted, diagnostics: [{ code: "PAGE_CUE_VERSION_EXHAUSTED" }] });
});
