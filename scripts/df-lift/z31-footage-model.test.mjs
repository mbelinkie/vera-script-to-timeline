import assert from "node:assert/strict";
import { test } from "node:test";
import { footageOccurrences, standaloneSoundModel } from "../../packages/project-service-host/browser/next/z31-footage-model.js";

const pin = (clipId = "clip", researchProjectId = "research") => ({
  researchProjectId, clipId, clipVersion: 2, video: { title: "Saved footage" },
  englishText: "Saved transcript", loggedSelection: { text: "Original transcript", exportStartMs: 1000, exportEndMs: 8000 },
});
const binding = (snapshot = pin()) => ({
  clipId: snapshot.clipId, clipVersion: snapshot.clipVersion, mediaReferenceId: "media", loggedStartFrame: 5, loggedEndFrame: 100,
});
const payload = (id, range = { startFrame: 10, durationFrames: 20 }, snapshot = pin()) => ({
  kind: "visual", pictureKind: "clip", payloadId: id, source: { kind: "media_reference", mediaReferenceId: "media" },
  audioPolicy: "quiet", researchClip: snapshot, frameBinding: binding(snapshot), selectedSourceRange: range,
});
function wordless(id, p = payload(id + "-payload"), extra = []) {
  const { researchClip, frameBinding, selectedSourceRange, ...standalone } = p;
  return { id, type: "visual_only", payload: standalone, researchClip, frameBinding,
    visualOnlyTiming: { selectedSourceRange }, additionalVisuals: extra };
}
const anchor = (tokenId, quotedWord, affinity = "before") => ({ blockId: "n", tokenId, quotedWord, affinity });
const word = (id, value, startOffset, spoken = true) => ({ id, value, startOffset, endOffset: startOffset + value.length, spoken });
const slot = (id, p, b = { kind: "row_start" }) => ({ id, kind: "content", payload: p, boundaryBefore: b });
const after = a => ({ kind: "audible_word_end", anchor: a });
const before = a => ({ kind: "spoken_word", anchor: a });
const saved = (...blocks) => ({ activeDraft: { blocks }, stash: [{ rows: [wordless("parked")] }] });

function fixture() {
  const n = {
    id: "n", type: "narration", text: "one two three four", state: "active",
    tokens: [word("a", "one", 0), word("b", "two", 4), word("c", "three", 8, false), word("d", "four", 14)],
    primaryVisualSequence: { slots: [
      slot("oc", { kind: "on_camera" }),
      slot("later", payload("p-later", { startFrame: 20, durationFrames: 30 }), before(anchor("d", "four"))),
      slot("first", payload("p-first"), after(anchor("a", "one", "after"))),
      { id: "return", kind: "return", parentSlotId: "first" },
      slot("still", { kind: "visual", pictureKind: "image", payloadId: "still" }, before(anchor("b", "two"))),
    ] },
    overlayEvents: [{ id: "overlay", payload: payload("p-overlay", { startFrame: 8, durationFrames: 12 }),
      timing: { start: { kind: "word", anchor: anchor("a", "one") } } }],
    unattachedVisuals: [{ slotId: "waiting", payload: payload("p-wait") }],
    attachedFootage: { clip: wordless("hidden") },
  };
  const additional = wordless("ignored", payload("extra", { startFrame: 50, durationFrames: 5 }));
  return saved(n, wordless("w", payload("p-w", { startFrame: 5, durationFrames: 15 }), [additional]),
    wordless("other", payload("p-other", undefined, pin("clip", "other-research"))));
}

test("saved card identities, cue ordering, ordinal, trim and repeat grouping are occurrence-local", () => {
  const document = fixture();
  const snapshot = globalThis.structuredClone(document);
  const cards = footageOccurrences(document);
  assert.deepEqual(cards.map(c => [c.rowId, c.placementId, c.payloadId, c.kind, c.ordinal, c.selected?.startFrame, c.selected?.endFrame]), [
    ["n", "overlay", "p-overlay", "overlay", 1, 8, 20],
    ["n", "first", "p-first", "primary", 2, 10, 30],
    ["n", "later", "p-later", "primary", 4, 20, 50],
    ["n", "waiting", "p-wait", "unattached", null, 10, 30],
    ["w", "w", "p-w", "visual_only", null, 5, 20],
    ["w", "extra", "extra", "visual_only", null, 50, 55],
    ["other", "other", "p-other", "visual_only", null, 10, 30],
  ]);
  assert.deepEqual(cards.map(c => [c.repeatCount, c.repeatIndex]), [[6,1],[6,2],[6,3],[6,4],[6,5],[6,6],[1,1]]);
  assert.ok(cards.every(c => c.mediaUnavailable && c.commentCount === 0));
  assert.equal(cards[3].waiting, true);
  assert.equal(cards[0].title, "Saved footage");
  assert.equal(cards[0].transcript, "Saved transcript");
  assert.deepEqual(document, snapshot);
});

test("invalid range and binding evidence never presents a selected trim or remote media", () => {
  for (const range of [null, { startFrame: -1, durationFrames: 1 }, { startFrame: 4, durationFrames: 1 },
    { startFrame: 20, durationFrames: 0 }, { startFrame: 99, durationFrames: 2 },
    { startFrame: 20.5, durationFrames: 1 }, { startFrame: Number.MAX_SAFE_INTEGER, durationFrames: 2 }]) {
    const card = footageOccurrences(saved(wordless("w", payload("p", range))))[0];
    assert.equal(card.selected, null);
    assert.equal(card.mediaUnavailable, true);
  }
  for (const mutation of [p => { delete p.frameBinding; }, p => { p.frameBinding.clipVersion = 1; },
    p => { p.frameBinding.mediaReferenceId = "wrong"; }, p => { p.frameBinding.clipId = "wrong"; },
    p => { p.source = { kind: "url", url: "https://example.invalid/video" }; }]) {
    const p = payload("p"); mutation(p);
    assert.equal(footageOccurrences(saved(wordless("w", p)))[0].selected, null);
  }
});

test("only supported saved card occurrences can carry a comment thread count", () => {
  const document = fixture();
  const cards = footageOccurrences(document);
  const counts = new Map(cards.map((card, index) => [card.key, index + 1]));
  const counted = footageOccurrences(document, counts);
  // The two cards in row "w" share a Research clip but remain separate saved
  // occurrences; a count keyed to one must not leak to the other.
  assert.deepEqual(counted.map(card => card.commentCount), [0, 2, 3, 4, 5, 6, 7]);
  for (const invalid of [-1, 0, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "2"]) {
    assert.ok(footageOccurrences(document, new Map(cards.map(c => [c.key, invalid])))
      .every(c => c.commentCount === 0));
  }
});

test("pinned unresolved footage, missing pin and unselected visual types have distinct ownership", () => {
  const unresolved = payload("p");
  unresolved.pictureKind = "unresolved_visual";
  unresolved.source = { kind: "unresolved_visual", wantedPictureKind: "clip", description: "Waiting for footage" };
  const empty = { ...unresolved, payloadId: "empty", researchClip: undefined };
  const still = { ...payload("still"), pictureKind: "image" };
  const local = { ...payload("local"), researchClip: undefined, frameBinding: undefined };
  const cards = footageOccurrences(saved(wordless("u", unresolved), wordless("empty", empty),
    wordless("still", still), wordless("local", local)));
  assert.deepEqual(cards.map(c => [c.rowId, c.selected?.durationFrames ?? null, c.repeatCount]), [["u", null, 1], ["local", 20, null]]);
  assert.equal(cards[0].mediaUnavailable, true);
  assert.equal(cards[1].mediaUnavailable, true);
});

test("duplicate row or footage placement identities fail closed; stale cue uses structural fallback", () => {
  const d = fixture();
  assert.throws(() => footageOccurrences(saved(d.activeDraft.blocks[0], d.activeDraft.blocks[0])), /duplicate active block identity/);
  d.activeDraft.blocks[0].primaryVisualSequence.slots[1].id = "first";
  assert.throws(() => footageOccurrences(d), /Duplicate footage placement/);
  const stale = fixture();
  stale.activeDraft.blocks[0].primaryVisualSequence.slots[1].boundaryBefore.anchor.quotedWord = "stale";
  assert.deepEqual(footageOccurrences(stale).slice(0,4).map(c => c.placementId), ["later","first","overlay","waiting"]);
  // The shared r36 numbering puts a visual with no resolved start after every resolved one.
  assert.equal(footageOccurrences(stale)[0].ordinal, 4);
  assert.deepEqual(footageOccurrences(saved()), []);
});

test("the real Footage entry resolves card row, placement and payload independently of repeated clip", async () => {
  const { footageCardForNode, footageSelector, footageTrimSelector, summaryText } = await import("../../packages/project-service-host/browser/next/youtube-footage-entry.js");
  const document = fixture();
  const cards = footageOccurrences(document);
  const node = card => ({ getAttribute: name => ({ "data-z31-row": card.rowId,
    "data-z31-placement": card.placementId, "data-z31-payload": card.payloadId })[name] });
  assert.deepEqual(footageSelector(footageCardForNode(document, node(cards[1]))), { payloadId: "p-first" });
  assert.deepEqual(footageSelector(footageCardForNode(document, node(cards[2]))), { payloadId: "p-later" });
  assert.deepEqual(footageSelector(footageCardForNode(document, node(cards[4]))), { clipRowId: "w" });
  assert.equal(footageSelector(footageCardForNode(document, node(cards[0]))), null);
  assert.deepEqual(footageSelector(footageCardForNode(document, node(cards[5]))), { additionalPayloadId: "extra" });
  assert.equal(footageTrimSelector(cards[5]), null);
  assert.deepEqual(footageTrimSelector(cards[4]), { clipRowId: "w" });
  const plainRow = { ...cards[4], transcriptEvidence: "none", plain: { hasLocalPreview: true } };
  assert.deepEqual(footageSelector(plainRow), { clipRowId: "w" });
  assert.equal(footageTrimSelector(plainRow), null);
  assert.equal(footageSelector({ ...plainRow, plain: { hasLocalPreview: false } }), null);
  assert.equal(footageSelector({ ...cards[5], clipId: null }), null);
  assert.equal(footageSelector({ ...cards[5], transcriptEvidence: "none" }), null);
  assert.deepEqual(footageSelector({ ...cards[5], transcriptEvidence: "none", plain: { hasLocalPreview: true } }),
    { additionalPayloadId: "extra" });
  assert.equal(footageSelector({ ...cards[5], placementId: "wrong" }), null);
  assert.equal(footageSelector(footageCardForNode(document, node({ ...cards[5], rowId: "other" }))), null);
  assert.equal(footageCardForNode(document, node({ ...cards[1], payloadId: cards[2].payloadId })), null);
  assert.equal(summaryText({ saved: { enabled: false, frames: [{}], groups: [{}] }, durationSeconds: 4 }), "Kept · 2 items · 4.0 s");
});

test("#2570 sound eligibility follows the exact single bound Draft occurrence", () => {
  const row = { ...wordless("clip"), version: 2 };
  const doc = saved(row);
  const model = (document = doc, slot = row.id, id = row.payload.payloadId) => standaloneSoundModel(document, row.id, slot, id);
  assert.equal(model().policy, "quiet");
  assert.equal(model().canCheck, true);
  assert.equal(model().fullRefusal, "Verified clip audio is unavailable.");
  assert.equal(model(doc, "other"), null);
  assert.equal(model(doc, row.id, "other"), null);
  for (const change of [
    { frameBinding: undefined }, { frameBinding: { ...row.frameBinding, clipVersion: 999 } },
    { researchGapAudioDefaultPending: true }, { clearedNarration: {} }, { additionalVisuals: [wordless("extra")] },
    { visualOnlyTiming: { ...row.visualOnlyTiming, matchAudioDuration: {} } },
    { visualOnlyTiming: { selectedSourceRange: { startFrame: 999, durationFrames: 2 } } },
    { payload: { ...row.payload, pictureKind: "image" } }, { version: Number.MAX_SAFE_INTEGER },
  ]) assert.equal(model(saved({ ...row, ...change })), null, JSON.stringify(change));
  assert.equal(model({ ...doc, stashGroups: [{ rowIds: [row.id] }] }), null);
  assert.equal(model(saved(row, row)), null);
  assert.equal(model(saved({ ...row, type: "narration" })), null);
  for (const edge of ["fromRowId", "toRowId"]) {
    const transition = model({ ...doc, rowTransitions: [{ [edge]: row.id, state: "needs_review" }] });
    assert.equal(transition.fullRefusal, "Verified clip audio is unavailable.");
    assert.equal(transition.canCheck, true);
  }
  const local = model(saved({ ...row, researchClip: undefined, frameBinding: undefined }));
  assert.equal(local.canCheck, false);
  assert.equal(local.fullRefusal, "Verified clip audio is unavailable.");
});
