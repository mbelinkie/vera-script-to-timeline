import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { bracketEndpoints, joinedBracketSlots, matchingCommentView, textAttachmentRange, commentRanges } from "../../packages/project-service-host/browser/next/z22-data.js";

const row = { id: "r", type: "narration", text: "a  🌊 z", tokens: [
  { id: "a", value: "a", startOffset: 0, endOffset: 1 },
  { id: "b", value: "🌊", startOffset: 3, endOffset: 5 },
  { id: "c", value: "z", startOffset: 6, endOffset: 7 },
] };
const thread = { id: "t", resolved: false, attachment: { status: "attached",
  anchor: { kind: "text", blockId: "r", startTokenId: "a", endTokenId: "b" },
  tokens: [{ id: "a", value: "a" }, { id: "b", value: "🌊" }] } };
const head = { projectId: "p", revision: 4 };
const view = { projectId: "p", documentRevision: 4, commentRevision: 9, threads: [thread] };
const range = { threadId: "t", start: 0, end: 5, tokenIds: ["a", "b"] };

test("exact UTF-16 range and ordered evidence survive gaps; no fuzzy repair", () => {
  assert.deepEqual(textAttachmentRange(row, thread), range);
  for (const changed of [
    { ...thread, resolved: true },
    { ...thread, attachment: { ...thread.attachment, status: "stale" } },
    { ...thread, attachment: { ...thread.attachment, tokens: [...thread.attachment.tokens].reverse() } },
    { ...thread, attachment: { ...thread.attachment, tokens: [{ id: "a", value: "a" }, { id: "b", value: "x" }] } },
    { ...thread, attachment: { ...thread.attachment, tokens: [{ id: "wrong", value: "a" }, thread.attachment.tokens[1]] } },
    { ...thread, attachment: { ...thread.attachment, anchor: { ...thread.attachment.anchor, blockId: "else" } } },
    { ...thread, attachment: { ...thread.attachment, anchor: { ...thread.attachment.anchor, endTokenId: "missing" } } },
  ]) assert.equal(textAttachmentRange(row, changed), null);
  assert.equal(textAttachmentRange({ ...row, tokens: [...row.tokens, row.tokens[0]] }, thread), null);
  assert.equal(textAttachmentRange({ ...row, text: "a  XX z" }, thread), null);
});
test("matching comment view is sanitized and exact project/revision evidence is required", () => {
  assert.deepEqual(matchingCommentView({ ...view, threads: [{ ...thread, messages: [{ body: "private" }] }] }, head), view);
  assert.deepEqual(commentRanges(row, view, head), [range]);
  for (const changed of [
    { ...view, projectId: "q" }, { ...view, documentRevision: 3 }, { ...view, documentRevision: 5 },
    { ...view, commentRevision: -1 }, { ...view, threads: [thread, thread] },
    { ...view, threads: [null] }, { ...view, threads: [{ ...thread, attachment: { ...thread.attachment, tokens: null } }] },
  ]) {
    assert.equal(matchingCommentView(changed, head), null);
    assert.deepEqual(commentRanges(row, changed, head), []);
  }
  assert.deepEqual(commentRanges(row, { ...view, threads: [thread, { ...thread, id: "other" }] }, head),
    [range, { ...range, threadId: "other" }]);
});

test("saved bracket identity spans the root return, excludes camera and fails closed for stale evidence", () => {
  const { document } = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8"));
  const saved = document.activeDraft.blocks[0];
  const [root, child, returned] = saved.primaryVisualSequence.slots;
  const before = JSON.stringify(saved);
  assert.deepEqual(bracketEndpoints(saved), [{ slotId: root.id, payloadId: root.payload.payloadId,
    startTokenIndex: 0, endTokenIndexExclusive: 3, startTokenId: saved.tokens[0].id, lastTokenId: saved.tokens[2].id }]);
  assert.equal(JSON.stringify(saved), before);
  [root.payload, child.payload] = [child.payload, root.payload];
  assert.equal(bracketEndpoints(saved)[0].slotId, child.id);
  returned.inpoint = null;
  assert.deepEqual(bracketEndpoints(saved), []);
});

test("a visual straight after another of its type joins it (r36 sameTypeJoin); camera, returns and other types do not", () => {
  const { document } = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8"));
  const saved = document.activeDraft.blocks[0];
  // Clip, then On Camera, then the clip returns: nothing follows a visual of its own type.
  assert.deepEqual([...joinedBracketSlots(saved)], []);
  const [root, camera] = saved.primaryVisualSequence.slots;
  const next = (slot, n, pictureKind, token) => ({ ...slot, id: "00000000-0000-4000-8000-0000000001" + n,
    relation: { kind: "sequential" }, boundaryBefore: camera.boundaryBefore.kind === "spoken_word" &&
      { ...camera.boundaryBefore, anchor: { ...camera.boundaryBefore.anchor, tokenId: saved.tokens[token].id, quotedWord: saved.tokens[token].value } },
    payload: { ...root.payload, payloadId: "00000000-0000-4000-8000-0000000002" + n, pictureKind } });
  saved.primaryVisualSequence.slots = [root, next(root, "01", "clip", 1), next(root, "02", "still", 2)];
  assert.deepEqual(bracketEndpoints(saved).map(bracket => bracket.startTokenIndex), [0, 1, 2]);
  assert.deepEqual([...joinedBracketSlots(saved)], [saved.primaryVisualSequence.slots[1].id]);
});
