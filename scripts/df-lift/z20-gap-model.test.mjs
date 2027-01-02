import assert from "node:assert/strict";
import { test } from "node:test";
import { rowGaps, transitionClipRow } from "../../packages/project-service-host/browser/rows-editor.js";
import { gapBoundary, captureGap, resolveGap, gapTransitionCommand }
  from "../../packages/project-service-host/browser/next/z20-gap-model.js";

const payload = () => ({ kind: "visual", pictureKind: "clip", audioPolicy: "mute" });
const clip = id => ({ type: "visual_only", id, version: 1, payload: payload() });
const narration = id => ({ type: "narration", id, version: 1, state: "active", overlayEvents: [],
  primaryVisualSequence: { slots: [{ kind: "content", relation: { kind: "base" },
    boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval", payload: payload() }] } });
const section = id => ({ type: "section", id });
const document = (...blocks) => ({ projectId: "p", id: "d", rowEditRevision: 9, activeDraft: { blocks } });
const gap = { sectionId: null, afterRowId: "a", beforeRowId: "b" };
const intent = (id, fromRowId, toRowId, state = "active") =>
  ({ id, fromRowId, toRowId, state, effect: "Cross Dissolve" });
const add = (doc, capture, newId = () => "t") => gapTransitionCommand(doc, capture, "add_row_transition", newId);
const remove = (doc, capture) => gapTransitionCommand(doc, capture, "remove_row_transition",
  () => assert.fail("removal must reuse the saved identity"));

test("exact capture is immutable and resolves fresh versions without changing the model", () => {
  const prior = document(narration("a"), clip("b"));
  const before = structuredClone(prior);
  const requested = { ...gap };
  const capture = captureGap(prior, requested);
  assert.deepEqual(capture, { projectId: "p", documentId: "d", destination: gap,
    fromRowId: "a", toRowId: "b", transitionId: null });
  assert.ok(Object.isFrozen(capture) && Object.isFrozen(capture.destination));
  requested.beforeRowId = "x";
  const latest = document({ ...narration("a"), version: 3 }, { ...clip("b"), version: 4 });
  let allocations = 0;
  assert.deepEqual(add(latest, capture, () => { allocations++; return "t"; }), {
    kind: "add_row_transition", transitionId: "t", fromRowId: "a",
    expectedFromVersion: 3, toRowId: "b", expectedToVersion: 4,
  });
  assert.equal(allocations, 1);
  assert.deepEqual(prior, before);
  assert.deepEqual(resolveGap(latest, capture).gap, gap);
});

test("stale or missing identities refuse instead of choosing another row or document", () => {
  const prior = document(clip("a"), clip("b"));
  const capture = captureGap(prior, gap);
  for (const stale of [
    document(clip("a"), clip("x"), clip("b")), document(clip("b"), clip("a")),
    document(clip("b")), document(clip("a")), document(clip("a"), clip("x")),
    document(clip("a"), section("s"), clip("b")),
    { ...prior, id: "other" }, { ...prior, projectId: "other" }, null,
  ]) {
    assert.equal(resolveGap(stale, capture), null);
    assert.equal(add(stale, capture, () => assert.fail("stale pair allocated an ID")), null);
  }
  assert.equal(captureGap(prior, { ...gap, afterRowId: "x" }), null);
  assert.equal(captureGap(prior, { afterRowId: "a", beforeRowId: "b" }), null);
  assert.equal(captureGap({ ...prior, projectId: null }, gap), null);
  assert.equal(add(document({ ...clip("a"), version: undefined }, clip("b")), capture), null);
  assert.equal(gapTransitionCommand(prior, capture, "edit_row_transition", () => "t"), null);
});

test("headings keep insertion section-local; only the incoming gap owns the cross-heading pair", () => {
  const prior = document(clip("a"), section("empty"), section("s"), clip("b"));
  const destination = { sectionId: "s", afterRowId: null, beforeRowId: "b" };
  const capture = captureGap(prior, destination);
  assert.deepEqual(capture.destination, destination);
  assert.equal(capture.fromRowId, "a");
  assert.equal(capture.toRowId, "b");
  assert.equal(add(prior, capture).fromRowId, "a");
  assert.deepEqual(rowGaps(prior.activeDraft.blocks).filter(g => gapBoundary(prior, g)), [destination]);
  assert.equal(resolveGap(document(clip("a"), clip("x"), section("empty"), section("s"), clip("b")), capture), null);
  assert.equal(resolveGap(document(clip("a"), section("other"), clip("b")), capture), null);
  assert.equal(captureGap(prior, { sectionId: null, afterRowId: "a", beforeRowId: "b" }), null);
});

test("no opening or terminal controls, including empty sections", () => {
  for (const prior of [document(), document(section("empty")), document(section("s"), clip("a"))]) {
    for (const destination of rowGaps(prior.activeDraft.blocks)) {
      assert.equal(captureGap(prior, destination), null);
    }
  }
  const prior = document(clip("a"), clip("b"));
  assert.equal(captureGap(prior, { sectionId: null, afterRowId: null, beforeRowId: "a" }), null);
  assert.equal(captureGap(prior, { sectionId: null, afterRowId: "b", beforeRowId: null }), null);
});

test("all row types permit insertion but direction, note and excluded narration are not skipped for transitions", () => {
  for (const middle of [
    { type: "direction", id: "x", version: 1 },
    { type: "note_draft", id: "x", version: 1, state: "excluded" },
    { ...narration("x"), state: "excluded" },
  ]) {
    const prior = document(clip("a"), middle, clip("b"));
    assert.equal(captureGap(prior, gap), null);
    for (const destination of rowGaps(prior.activeDraft.blocks).filter(g => g.afterRowId && g.beforeRowId)) {
      const capture = captureGap(prior, destination);
      assert.ok(capture);
      assert.equal(resolveGap(prior, capture).canAdd, false);
      assert.equal(add(prior, capture), null);
    }
  }
});

test("structural eligibility matches the classic single full-row clip rule on either side", () => {
  const variants = [
    [narration("x"), true], [clip("x"), true],
    [{ ...narration("x"), state: "excluded" }, false],
    [{ ...narration("x"), plainDirection: true }, false],
    [{ ...narration("x"), overlayEvents: [{}] }, false],
    [{ ...narration("x"), primaryVisualSequence: undefined }, false],
    [{ ...clip("x"), additionalVisuals: [{}] }, false],
    [{ ...clip("x"), payload: { ...payload(), pictureKind: "image" } }, false],
    [{ ...clip("x"), payload: { ...payload(), pictureKind: "wall_of_text" } }, false],
    [{ ...clip("x"), payload: { ...payload(), audioPolicy: "quiet" } }, true],
    [{ ...clip("x"), payload: { ...payload(), audioPolicy: "full" } }, true],
    [{ ...clip("x"), payload: { kind: "on_camera" } }, false],
  ];
  for (const change of [
    slot => { slot.kind = "return"; },
    slot => { slot.relation.kind = "sequential"; },
    slot => { slot.boundaryBefore.kind = "spoken_word"; },
    slot => { slot.playoutPolicy = "complete_logged_clip"; },
    slot => { slot.payload.audioPolicy = "full"; },
    slot => { slot.payload.audioPolicy = "quiet"; },
  ]) {
    const row = narration("x");
    change(row.primaryVisualSequence.slots[0]);
    variants.push([row, false]);
  }
  const multiple = narration("x");
  multiple.primaryVisualSequence.slots.push(structuredClone(multiple.primaryVisualSequence.slots[0]));
  variants.push([multiple, false]);
  for (const [row, eligible] of variants) {
    assert.equal(transitionClipRow(row), eligible);
    for (const prior of [document({ ...row, id: "a" }, clip("b")), document(clip("a"), { ...row, id: "b" })]) {
      const capture = captureGap(prior, gap);
      assert.ok(capture, "shape never prevents row insertion");
      assert.equal(resolveGap(prior, capture).canAdd, eligible);
      assert.equal(!!add(prior, capture), eligible);
    }
  }
});

test("exact and shared-row conflicts mirror classic, including reviewed and opening intents", () => {
  const prior = document(clip("a"), clip("b"), clip("c"), clip("d"));
  const capture = captureGap(prior, gap);
  for (const [from, to, state, canAdd] of [
    ["a", "b", "active", false], ["a", "b", "needs_review", false],
    ["b", "a", "active", false], ["b", "c", "active", false],
    ["c", "a", "active", false], ["c", "b", "active", false],
    ["a", "c", "active", false], ["a", "c", "needs_review", true],
    ["c", "d", "active", true], [undefined, "a", "active", true],
    [undefined, "b", "needs_review", true],
  ]) {
    const latest = { ...prior, rowTransitions: [intent("old", from, to, state)] };
    assert.equal(resolveGap(latest, capture).canAdd, canAdd, JSON.stringify([from, to, state]));
    assert.equal(!!add(latest, capture), canAdd);
  }
  const reviewed = { ...prior, rowTransitions: [intent("review", "a", "b", "needs_review")] };
  assert.equal(resolveGap(reviewed, capture).saved, null);
  assert.equal(remove(reviewed, captureGap(reviewed, gap)), null);
});

test("saved active removal uses exactly the captured intent even after shape changes", () => {
  const prior = { ...document(clip("a"), clip("b")), rowTransitions: [intent("t", "a", "b")] };
  const capture = captureGap(prior, gap);
  const latest = { ...prior, activeDraft: { blocks: [
    { ...clip("a"), version: 2, payload: { kind: "on_camera" } }, clip("b"),
  ] } };
  assert.equal(resolveGap(latest, capture).saved.id, "t");
  assert.deepEqual(remove(latest, capture), {
    kind: "remove_row_transition", transitionId: "t", fromRowId: "a",
    expectedFromVersion: 2, toRowId: "b", expectedToVersion: 1,
  });
  for (const rowTransitions of [[], [intent("u", "a", "b")], [intent("t", "a", "b", "needs_review")]]) {
    const changed = { ...prior, rowTransitions };
    assert.equal(remove(changed, capture), null);
    assert.equal(add(changed, capture), null, "a captured Remove must not become Add");
  }
  assert.equal(remove({ ...prior, activeDraft: { blocks: [clip("a"), clip("x"), clip("b")] } }, capture), null);
});

test("#2557 an On Camera row with words can take a transition, and an empty row can't", () => {
  for (const [tokens, eligible] of [[[{ id: "w" }], true], [[], false], [[{ id: "w", spoken: false }], false]]) {
    const row = { ...narration("a"), tokens };
    row.primaryVisualSequence.slots[0].payload = { kind: "on_camera", presenterChoiceId: null };
    const prior = document(row, clip("b"));
    assert.equal(resolveGap(prior, captureGap(prior, gap)).canAdd, eligible);
  }
});

test("#1854 section titles and menus follow r36 and the old editor", async () => {
  const { mountSectionControls, sectionMenuItems, sectionTitle } =
    await import("../../packages/project-service-host/browser/next/z20-section-controls.js");
  assert.equal(sectionTitle("  Act   two ", ""), "Act two");
  // Nothing to save: no name, or the name it already has, however it was spaced.
  for (const [typed, saved] of [["", ""], ["  ", "Act one"], ["Act one", "Act one"], [" Act one ", "Act one"], ["Act  one", "Act  one"]])
    assert.equal(sectionTitle(typed, saved), null);
  const blocks = [{ id: "h1", type: "section" }, { id: "a", type: "narration" }, { id: "h2", type: "section" }];
  assert.deepEqual(sectionMenuItems(blocks, "h1").map(item => item.label), ["Rename"]);
  assert.deepEqual(sectionMenuItems(blocks, "h2").map(item => item.label), ["Rename", "Delete break"]);
  assert.deepEqual(sectionMenuItems(blocks.slice(1), "h2").map(item => item.key), ["rename", "delete"]);
  // Read-only sessions get no controls, listeners or lookups at all.
  for (const edits of [undefined, { writable: false }]) assert.doesNotThrow(() => mountSectionControls(null, null, edits)());
});

test("Full standalone sound permits an exact transition at either or both endpoints", () => {
  for (const [left, right] of [["full", "mute"], ["mute", "full"], ["full", "full"], ["mute", "mute"]]) {
    const d = document({ ...clip("a"), payload: { ...payload(), audioPolicy: left } },
      { ...clip("b"), payload: { ...payload(), audioPolicy: right } });
    const capture = captureGap(d, gap);
    assert.equal(resolveGap(d, capture).canAdd, true);
    assert.ok(add(d, capture));
  }
});
