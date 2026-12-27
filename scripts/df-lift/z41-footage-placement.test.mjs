import assert from "node:assert/strict";
import test from "node:test";
import { footageChoices, footageUseChoices } from "../../packages/project-service-host/browser/next/z41-footage-placement.js";
import { captureWordDrop, resolveLibraryPlacement, resolveLibraryCard, preparedLibraryUse } from "../../packages/project-service-host/browser/next/z53-card-drag-model.js";
import { resolveScriptUse } from "../../packages/project-service-host/browser/next/saved-research-uses.js";

const id = n => "aaaaaaaa-bbbb-4ccc-8ddd-" + String(n).padStart(12, "0");
const card = { projectId: id(10), clipId: id(11), clipVersion: 3, title: "Harbor" };
const catalog = { status: "available", projectId: card.projectId, cards: [card] };
const pin = (project = card.projectId, version = card.clipVersion) => ({ researchProjectId: project, clipId: card.clipId, clipVersion: version });
const payload = (n, p = pin()) => ({ kind: "visual", pictureKind: "clip", payloadId: id(n), researchClip: p });
const row = { id: id(1), type: "narration", state: "active", version: 2, text: "same same",
  tokens: [{ id: id(3), value: "same", startOffset: 0, endOffset: 4 }, { id: id(4), value: "same", startOffset: 5, endOffset: 9 }],
  primaryVisualSequence: { id: id(2), version: 4, slots: [] } };
const doc = () => ({ id: id(20), projectId: id(21), rowEditRevision: 6,
  activeDraft: { blocks: [structuredClone(row), { type: "section", id: id(6), title: "Empty section" }] } });
test("picker captures first, terminal and empty-section gaps, waiting rows and exact selected words", () => {
  const model = doc(), selected = captureWordDrop(model, { kind: "selected_words", rowId: row.id,
    expectedRowVersion: 2, expectedSequenceVersion: 4, startTokenId: id(4), endTokenId: id(4) });
  const chooser = footageChoices(model, catalog, card, selected);
  assert.deepEqual(chooser.choices.map(c => c.intent.kind), ["library-gap", "library-gap", "library-gap", "library-unattached", "library-selected"]);
  assert.equal(chooser.source, "Footage “Harbor”");
  assert.equal(chooser.choices[0].previewLabel, "Places 1 Footage row with no narration, using the logged range.");
  assert.equal(chooser.choices[3].label, "In “same same”, waiting for words");
  assert.notEqual(chooser.choices[3].previewLabel, chooser.choices[0].previewLabel);
  assert.notEqual(chooser.choices[4].previewLabel, chooser.choices[3].previewLabel);
  const [first, terminal, empty, waiting, words] = chooser.choices.map(c => c.intent);
  assert.deepEqual(resolveLibraryPlacement(model, empty), { kind: "gap", destination: { sectionId: id(6), afterRowId: null, beforeRowId: null } });
  assert.equal(resolveLibraryPlacement(model, words).startTokenId, id(4));
  assert.equal(resolveLibraryPlacement(model, waiting).rowId, row.id);
  assert.equal(resolveLibraryCard(model, catalog, first.source).clipVersion, 3);
  const changed = doc(); changed.activeDraft.blocks[0].version++;
  assert.equal(resolveLibraryPlacement(changed, words), null);
  assert.equal(resolveLibraryPlacement(changed, waiting), null);
  assert.ok(resolveLibraryPlacement(changed, terminal));
  changed.activeDraft.blocks.splice(1, 0, { type: "visual_only", id: id(30) });
  assert.equal(resolveLibraryPlacement(changed, terminal), null);
  assert.equal(resolveLibraryPlacement({ ...model, id: id(99) }, empty), null);
  assert.equal(footageChoices(model, { ...catalog, cards: [{ ...card, clipVersion: 4 }] }, card), null);
});
test("destinations beside visuals-only rows are named by their visual, and never read alike", () => {
  const model = doc(), wordless = (n, title) => ({ type: "visual_only", id: id(n), payload: { ...payload(n + 100), displayName: title } });
  model.activeDraft.blocks.splice(1, 0, wordless(60, "Fog bank"), wordless(61, "Harbor mouth"), wordless(62, "Harbor mouth"));
  const labels = footageChoices(model, catalog, card).choices.map(choice => choice.label);
  assert.ok(labels.includes("After “Fog bank”"));
  assert.ok(labels.includes("After “Harbor mouth” · row 3") && labels.includes("After “Harbor mouth” · row 4"));
  assert.equal(new Set(labels).size, labels.length);
});
test("gap preparation proves the exact new occurrence and refuses another gap or version", () => {
  const model = doc(), intent = footageChoices(model, catalog, card).choices[0].intent;
  const identity = resolveLibraryCard(model, catalog, intent.source), destination = resolveLibraryPlacement(model, intent);
  const next = doc(); next.rowEditRevision++;
  const newRow = { type: "visual_only", id: id(30), payload: payload(31), researchClip: pin() };
  next.activeDraft.blocks.unshift(newRow);
  assert.equal(preparedLibraryUse(model, next, identity, destination).rowId, newRow.id);
  const wrong = structuredClone(next); wrong.activeDraft.blocks.reverse();
  assert.equal(preparedLibraryUse(model, wrong, identity, destination), null);
  newRow.researchClip = pin(card.projectId, 4);
  assert.equal(preparedLibraryUse(model, next, identity, destination), null);
});
test("preparation proves selected word coverage rather than merely the correct row", () => {
  const before = doc(), identity = { researchProjectId: card.projectId, clipId: card.clipId, clipVersion: card.clipVersion };
  const selected = { kind: "selected_words", rowId: row.id, startTokenId: id(4), endTokenId: id(4) };
  const waiting = { kind: "unattached", rowId: row.id };
  const next = doc(); next.rowEditRevision++;
  const target = next.activeDraft.blocks[0];
  target.unattachedVisuals = [{ slotId: id(40), payload: payload(50) }];
  assert.equal(preparedLibraryUse(before, next, identity, waiting)?.placementId, id(40));
  assert.equal(preparedLibraryUse(before, next, identity, selected), null);
  delete target.unattachedVisuals;
  target.overlayEvents = [{ id: id(40), payload: payload(50) }];
  assert.equal(preparedLibraryUse(before, next, identity, waiting), null);
  assert.equal(preparedLibraryUse(before, next, identity, selected), null);
  delete target.overlayEvents;
  const base = { kind: "content", id: id(41), relation: { kind: "base" }, boundaryBefore: { kind: "row_start" }, playoutPolicy: "match_structural_interval", payload: { kind: "on_camera" } };
  const visual = { kind: "content", id: id(40), relation: { kind: "sequential" }, boundaryBefore: { kind: "spoken_word", anchor: { blockId: row.id, tokenId: id(4), affinity: "before", quotedWord: "same" } }, playoutPolicy: "match_structural_interval", payload: payload(50) };
  target.primaryVisualSequence.slots = [base, visual];
  assert.equal(preparedLibraryUse(before, next, identity, selected)?.placementId, id(40));
  assert.equal(preparedLibraryUse(before, next, identity, waiting), null);
  assert.equal(preparedLibraryUse(before, next, identity, { ...selected, startTokenId: id(3) }), null);
  target.primaryVisualSequence.slots = [{ ...visual, relation: { kind: "base" }, boundaryBefore: { kind: "row_start" } }];
  assert.equal(preparedLibraryUse(before, next, identity, selected), null);
  assert.equal(preparedLibraryUse(before, next, identity, { ...selected, startTokenId: id(3), endTokenId: id(3) }), null);
});
test("usage menu includes exact historical versions, repeated same-row uses and audio; no foreign or stash use", () => {
  const model = doc();
  model.activeDraft.blocks[0].primaryVisualSequence.slots = [
    { kind: "content", id: id(40), payload: payload(50, pin(card.projectId, 1)) },
    { kind: "content", id: id(41), payload: payload(51) },
    { kind: "content", id: id(42), payload: payload(52, pin(id(99))) },
  ];
  model.activeDraft.blocks[0].unattachedVisuals = [{ slotId: id(43), payload: payload(53) }];
  model.rowAudioSpans = [{ id: id(44), startRowId: row.id, source: { researchClipAudio: { snapshot: pin() } } }];
  model.stash = [{ rows: [{ type: "visual_only", id: id(45), payload: payload(54) }] }];
  const choices = footageUseChoices(model, card);
  assert.deepEqual(choices.map(c => c.use.placementId), [40,41,43,44].map(id));
  assert.equal(choices[0].use.version, 1);
  assert.equal(new Set(choices.map(c => c.label)).size, 4);
  assert.deepEqual(resolveScriptUse(model, choices[1].use), choices[1].use);
  model.activeDraft.blocks[0].primaryVisualSequence.slots.splice(1, 1);
  assert.equal(resolveScriptUse(model, choices[1].use), null);
  assert.ok(resolveScriptUse(model, choices[3].use));
});

test("usage labels count rows through section headings and name visual-only rows", () => {
  const model = doc();
  model.activeDraft.blocks[0].primaryVisualSequence.slots = [
    { kind: "content", id: id(40), payload: payload(50) },
  ];
  model.activeDraft.blocks.push({ type: "visual_only", id: id(30), payload: payload(31), researchClip: pin() });
  const choices = footageUseChoices(model, card);
  assert.deepEqual(choices.map(({label, excerpt}) => [label, excerpt]), [
    ["Use 1 · row 1", "same same"], ["Use 2 · row 2", "Visuals-only row"],
  ]);
});
