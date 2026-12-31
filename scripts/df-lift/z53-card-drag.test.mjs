import assert from "node:assert/strict";
import { test } from "node:test";
import {
  captureMoveRow, resolveMoveRow, captureNarratedCard, captureWordlessCard, resolveMoveCard,
  planCardMove, captureWordDrop, resolveWordDrop, resolveUnattachedDrop, captureLibraryCard, resolveLibraryCard,
  captureGapTarget, captureStillCard,
} from "../../packages/project-service-host/browser/next/z53-card-drag-model.js";
import { planVisualOnlyReorder } from "../../packages/project-service-host/browser/visual-only-actions.js";

const picture = payloadId => ({ kind: "visual", payloadId, pictureKind: "image", source: { kind: "test" } });
const slot = (id, payloadId) => ({ id, kind: "content", version: 2, payload: picture(payloadId) });
const tokens = [
  { id: "first", startOffset: 0, endOffset: 5 },
  { id: "direction", startOffset: 7, endOffset: 12, spoken: false },
  { id: "second", startOffset: 14, endOffset: 19 },
];
const narration = (id, slots = []) => ({
  id, type: "narration", state: "active", version: 4, text: "alpha [quiet] alpha", tokens,
  primaryVisualSequence: { id: "sequence-" + id, version: 7, slots },
});
const wordless = (id, ids) => ({
  id, type: "visual_only", version: 8, payload: picture(ids[0]),
  additionalVisuals: ids.slice(1).map(payloadId => ({ payload: picture(payloadId) })),
});
const doc = () => ({
  id: "document", projectId: "project", activeDraft: { blocks: [
    { ...narration("a", [slot("slot-1", "p1"), slot("slot-2", "p1")]),
      unattachedVisuals: [{ slotId: "waiting", version: 3, payload: picture("waiting-picture") }] },
    narration("b"), wordless("w", ["first-picture", "last-picture"]), wordless("single", ["sole-picture"]),
  ] },
});
const row = (model, id) => model.activeDraft.blocks.find(item => item.id === id);
const fresh = i => "aaaaaaaa-bbbb-cccc-dddd-" + String(i).padStart(12, "0");

test("narrated moves retain exact slot identity, including repeated payload and waiting occurrence", () => {
  const model = doc(), before = structuredClone(model);
  const from = captureNarratedCard(model, "a", "slot-2", "p1");
  const to = captureMoveRow(model, "b");
  assert.ok(Object.isFrozen(from) && Object.isFrozen(to));
  assert.deepEqual(planCardMove(model, from, to), {
    kind: "move_visual_to_row", blockId: "a", slotId: "slot-2", destinationBlockId: "b",
  });
  assert.deepEqual(planCardMove(model, captureNarratedCard(model, "a", "waiting", "waiting-picture"), captureMoveRow(model, "w")), {
    kind: "move_visual_to_row", blockId: "a", slotId: "waiting", destinationBlockId: "w",
    expectedDestinationRowVersion: 8,
  });
  assert.equal(planCardMove(model, from, captureMoveRow(model, "a")), null);
  assert.equal(planCardMove(model, from, null), null);
  assert.equal(captureNarratedCard(model, "a", "slot-2", "wrong"), null);
  assert.deepEqual(model, before);
});

test("both captured bases and the specific occurrence are revalidated before planning", () => {
  const model = doc(), from = captureNarratedCard(model, "a", "slot-2", "p1"), to = captureMoveRow(model, "b");
  for (const edit of [
    m => { m.projectId = "another"; }, m => { m.id = "another"; },
    m => { row(m, "a").version++; }, m => { row(m, "b").version++; },
    m => { row(m, "a").primaryVisualSequence.version++; }, m => { row(m, "b").primaryVisualSequence.version++; },
    m => { row(m, "b").primaryVisualSequence.id = "other-sequence"; },
    m => { row(m, "a").primaryVisualSequence.slots[1].version++; },
    m => { row(m, "a").primaryVisualSequence.slots[1].payload = picture("other"); },
    m => { row(m, "a").primaryVisualSequence.slots.pop(); },
    m => { row(m, "a").unattachedVisuals.push({ slotId: "slot-2", payload: picture("p1"), version: 2 }); },
    m => { row(m, "b").state = "excluded"; }, m => { row(m, "b").plainDirection = true; },
    m => { m.activeDraft.blocks.splice(1, 1); }, m => { m.activeDraft.blocks.push(structuredClone(row(m, "b"))); },
  ]) {
    const changed = structuredClone(model); edit(changed);
    assert.equal(planCardMove(changed, from, to), null, edit.toString());
  }
  assert.ok(resolveMoveCard(structuredClone(model), from));
  assert.ok(resolveMoveRow(structuredClone(model), to));
});

test("non-movable cards, rows and ambiguous source identities refuse", () => {
  const model = doc(), a = row(model, "a");
  a.primaryVisualSequence.slots.push({ ...slot("camera", "camera"), payload: { kind: "on_camera", payloadId: "camera" } },
    { ...slot("undefined", "undefined"), payload: { kind: "undefined", payloadId: "undefined" } },
    { ...slot("return", "return"), kind: "return" });
  a.overlayEvents = [{ id: "overlay", payload: picture("overlay") }];
  for (const key of ["camera", "undefined", "return", "overlay"]) assert.equal(captureNarratedCard(model, "a", key, key), null);
  row(model, "w").additionalVisuals[0].payload.pictureKind = "wall_of_text";
  assert.equal(captureMoveRow(model, "w"), null);
  row(model, "single").payload.source.kind = "wall_of_text";
  assert.equal(captureWordlessCard(model, "single", "sole-picture"), null);
  for (const kind of ["section", "direction"]) {
    row(model, "b").type = kind;
    assert.equal(captureMoveRow(model, "b"), null);
  }
  row(model, "a").version = Number.MAX_SAFE_INTEGER;
  assert.equal(captureMoveRow(model, "a"), null);
});

test("wordless reorder uses canonical permutation, rejects no-op and stale order", () => {
  const model = doc(), from = captureWordlessCard(model, "w", "last-picture"), to = captureMoveRow(model, "w");
  assert.deepEqual(planCardMove(model, from, to, { beforePayloadId: "first-picture" }),
    planVisualOnlyReorder(row(model, "w"), "last-picture", "first-picture"));
  assert.equal(planCardMove(model, from, to), null);
  assert.equal(planCardMove(model, from, to, { beforePayloadId: "last-picture" }), null);
  assert.equal(planCardMove(model, from, to, { beforePayloadId: "other" }), null);
  const w = row(model, "w");
  [w.payload, w.additionalVisuals[0].payload] = [w.additionalVisuals[0].payload, w.payload];
  assert.equal(planCardMove(model, from, to, { beforePayloadId: "first-picture" }), null);
  w.additionalVisuals[0].payload = w.payload;
  assert.equal(captureMoveRow(model, "w"), null);
});

test("wordless cross-row commands mint only model-required IDs and preserve cleared narration slot mapping", () => {
  const model = doc(), to = captureMoveRow(model, "b"), from = captureWordlessCard(model, "single", "sole-picture");
  let calls = 0;
  assert.deepEqual(planCardMove(model, from, to, { newId: () => fresh(++calls) }), {
    kind: "move_wordless_visual", sourceRowId: "single", payloadId: "sole-picture", destinationRowId: "b",
    replacementPayloadId: fresh(1), destinationSlotId: fresh(2), expectedDestinationSequenceVersion: 7,
  });
  assert.equal(calls, 2);
  assert.equal(planCardMove(model, from, to, { newId: () => fresh(1) }), null);
  assert.equal(planCardMove(model, from, to), null);
  assert.deepEqual(planCardMove(model, captureWordlessCard(model, "w", "last-picture"), captureMoveRow(model, "single")), {
    kind: "move_wordless_visual", sourceRowId: "w", payloadId: "last-picture", destinationRowId: "single",
  });
  const w = row(model, "w");
  w.clearedNarration = { id: "cleared", version: 3, slots: [
    { id: "original-first", visualId: "first-picture", version: 2 },
    { id: "original-last", visualId: "last-picture", version: 2 },
  ] };
  assert.equal(planCardMove(model, captureWordlessCard(model, "w", "last-picture"), to), null);
  w.additionalVisuals.push({ payload: picture("third-picture") });
  w.clearedNarration.slots.push({ id: "original-third", visualId: "third-picture", version: 1 });
  const mapped = captureWordlessCard(model, "w", "last-picture");
  assert.deepEqual(planCardMove(model, mapped, to, { newId: () => assert.fail("must keep original slot") }), {
    kind: "move_wordless_visual", sourceRowId: "w", payloadId: "last-picture", destinationRowId: "b",
    expectedDestinationSequenceVersion: 7,
  });
  w.clearedNarration.slots[1].id = "other";
  assert.equal(planCardMove(model, mapped, to), null);
  assert.deepEqual(planCardMove(model, from, captureMoveRow(model, "w"), { newId: () => fresh(++calls) }), {
    kind: "move_wordless_visual", sourceRowId: "single", payloadId: "sole-picture", destinationRowId: "w",
    replacementPayloadId: fresh(3), destinationSlotId: fresh(4),
  });
});

test("Library selection freezes exact committed words and never retargets repeated or direction words", () => {
  const model = doc(), b = row(model, "b");
  const target = { rowId: "b", selected: true, text: b.text, rowVersion: 4, sequenceVersion: 7,
    selection: { start: 15, end: 18 } };
  const snapshot = captureWordDrop(model, target);
  assert.ok(Object.isFrozen(snapshot) && Object.isFrozen(snapshot.range.selection));
  target.selection.start = 0;
  const expected = { kind: "selected_words", rowId: "b", expectedRowVersion: 4,
    expectedSequenceVersion: 7, startTokenId: "second", endTokenId: "second" };
  assert.deepEqual(resolveWordDrop(model, snapshot), expected);
  assert.deepEqual(resolveWordDrop(model, captureWordDrop(model, expected)), expected);
  assert.equal(captureWordDrop(model, { ...target, selection: { start: 7, end: 12 } }), null);
  assert.equal(captureWordDrop(model, { ...target, selection: { start: 15, end: 15 } }), null);
  const changed = structuredClone(model);
  row(changed, "b").tokens[2].id = "different";
  assert.equal(resolveWordDrop(changed, snapshot), null);
  b.primaryVisualSequence.version++;
  assert.equal(resolveWordDrop(model, snapshot), null);
  assert.deepEqual(resolveUnattachedDrop(model, captureMoveRow(model, "b")), {
    kind: "unattached", rowId: "b", expectedRowVersion: 4, expectedSequenceVersion: 8,
  });
  assert.equal(resolveUnattachedDrop(model, captureMoveRow(model, "w")), null);
  b.tokens = [];
  assert.equal(resolveUnattachedDrop(model, captureMoveRow(model, "b")), null);
});

test("Library copy is exact authorized catalog identity, not DOM or previous project/version", () => {
  const model = doc();
  const item = { projectId: fresh(1), clipId: fresh(2), clipVersion: 3, mediaUnavailable: true };
  const catalog = { status: "available", projectId: item.projectId, cards: [item] };
  const snapshot = captureLibraryCard(model, catalog, item);
  assert.ok(Object.isFrozen(snapshot));
  assert.deepEqual(resolveLibraryCard(model, catalog, snapshot), {
    researchProjectId: item.projectId, clipId: item.clipId, clipVersion: 3,
  });
  assert.equal(resolveLibraryCard({ ...model, id: "other" }, catalog, snapshot), null);
  assert.equal(resolveLibraryCard({ ...model, projectId: "other" }, catalog, snapshot), null);
  assert.equal(resolveLibraryCard(model, { ...catalog, status: "unavailable" }, snapshot), null);
  assert.equal(resolveLibraryCard(model, { ...catalog, cards: [item, item] }, snapshot), null);
  assert.equal(captureLibraryCard(model, catalog, { ...item, projectId: fresh(5) }), null);
  item.clipVersion++;
  assert.equal(resolveLibraryCard(model, catalog, snapshot), null);
});

test("#2226 picker retains repeated words and refuses stale catalog, destination or access", async () => {
  const { capturePickerTarget, resolvePickerTarget, captureStillCard, resolveStillCard } =
    await import("../../packages/project-service-host/browser/next/z53-card-drag-model.js");
  const { captureSelection } = await import("../../packages/project-service-host/browser/next/z51-selection-model.js");
  const { beginVisualPicker, currentVisualPicker, cancelVisualPicker } =
    await import("../../packages/project-service-host/browser/next/z51-library-picker.js");
  const model = doc();
  const snapshot = captureSelection(model, { rowId: "b", text: row(model, "b").text, selection: { start: 14, end: 19 } });
  assert.ok(snapshot);
  const destination = capturePickerTarget(model, "b", snapshot);
  assert.deepEqual(resolvePickerTarget(model, destination), {
    kind: "selected_words", rowId: "b", expectedRowVersion: 4, expectedSequenceVersion: 7,
    startTokenId: "second", endTokenId: "second",
  });
  assert.deepEqual(resolvePickerTarget(model, capturePickerTarget(model, "b")), {
    kind: "unattached", rowId: "b", expectedRowVersion: 4, expectedSequenceVersion: 7,
  });
  for (const mutate of [
    m => { m.projectId = "other"; }, m => { m.id = "other"; },
    m => { row(m, "b").version++; }, m => { row(m, "b").primaryVisualSequence.version++; },
    m => { row(m, "b").primaryVisualSequence.id = "other"; },
  ]) {
    const changed = structuredClone(model); mutate(changed);
    assert.equal(resolvePickerTarget(changed, destination), null);
  }
  const still = { itemId: fresh(1), itemVersion: 2 }, catalog = { status: "available", projectId: fresh(2), stills: [still] };
  const source = captureStillCard(model, catalog, { researchProjectId: catalog.projectId, ...still });
  assert.deepEqual(resolveStillCard(model, catalog, source), { researchProjectId: catalog.projectId, ...still });
  for (const denied of [
    { ...catalog, status: "unavailable" },
    { ...catalog, projectId: fresh(3) },
    { ...catalog, stills: [{ ...still, itemVersion: 3 }] },
    { ...catalog, stills: [still, still] },
  ]) assert.equal(resolveStillCard(model, denied, source), null);
  const edits = { writable: true, state: () => ({ document: model }), drag() { assert.fail("opening or cancellation must not write"); } };
  const document = {
    defaultView: { location: { href: "http://localhost/next/" }, CustomEvent: class {} },
    dispatchEvent() {},
    querySelector(selector) {
      assert.equal(selector, "[data-menu-pop]");
      return { getBoundingClientRect: () => ({ left: 120, top: 240 }) };
    },
  };
  const ctx = { edits, document, savedProject: {} };
  assert.equal(beginVisualPicker(ctx, "clip", "b", snapshot), true);
  assert.deepEqual(currentVisualPicker(edits).destination, destination);
  assert.deepEqual(currentVisualPicker(edits).point, { x: 120, y: 240 });
  cancelVisualPicker(edits, document);
  assert.equal(currentVisualPicker(edits), null);
  assert.equal(beginVisualPicker(ctx, "still", "b", snapshot), true);
  edits.writable = false;
  assert.equal(currentVisualPicker(edits), null);
  edits.writable = true;
  assert.equal(currentVisualPicker(edits), null, "revoked intent cannot resurrect when access returns");
});

test("a picked clip can go in a gap of its own (#1259)", async () => {
  const { captureGapTarget } = await import("../../packages/project-service-host/browser/next/z53-card-drag-model.js");
  const { createScriptWriter } = await import("../../packages/project-service-host/browser/next/z50-script-writer.js");
  const model = doc(), clip = { projectId: fresh(1), clipId: fresh(2), clipVersion: 3 };
  const catalog = { status: "available", projectId: clip.projectId, cards: [clip] };
  for (const [index, block] of model.activeDraft.blocks.entries()) block.id = fresh(200 + index);
  const [first, second] = model.activeDraft.blocks;
  const gap = { sectionId: null, afterRowId: first.id, beforeRowId: second.id };
  const sent = [], destination = captureGapTarget(model, gap);
  assert.equal(destination?.mode, "gap");
  const writer = createScriptWriter({ projectId: model.projectId, head: { document: model, revision: 1, digest: "digest" }, headers: {},
    newId: () => fresh(100), libraryCatalog: () => catalog,
    request: async (path, options) => { sent.push([path, JSON.parse(options.body).placement]); return { ok: false, status: 403, json: async () => ({ error: "action_not_allowed" }) }; } });
  await writer.drag({ kind: "library-picker", media: "clip", destination, source: captureLibraryCard(model, catalog, clip) });
  assert.deepEqual(sent, [["/authoring/research-insert", { kind: "gap", destination: { ...gap } }]]);
});

function stillGapFixture(transitionKind) {
  const model = doc(), still = { researchProjectId: fresh(1), itemId: fresh(2), itemVersion: 3 };
  const catalog = { status: "available", projectId: still.researchProjectId, stills: [still] };
  model.activeDraft.blocks.forEach((block, index) => { block.id = fresh(200 + index); });
  const [first, second] = model.activeDraft.blocks;
  const opening = transitionKind === "opening";
  const gap = { sectionId: null, afterRowId: opening ? null : first.id, beforeRowId: opening ? first.id : second.id };
  if (transitionKind) {
    model.rowTransitions = [{ id: fresh(2021), ...(opening ? {} : { fromRowId: first.id }),
      toRowId: gap.beforeRowId, effect: "Cross Dissolve", state: "active",
      settings: { durationFrames: 12, alignment: "center" } }];
  }
  const intent = { kind: "library-picker", media: "still", catalog,
    source: captureStillCard(model, catalog, still), destination: captureGapTarget(model, gap) };
  const placed = structuredClone(model);
  placed.rowEditRevision = 1;
  if (transitionKind) placed.rowTransitions[0].state = "needs_review";
  placed.activeDraft.blocks.splice(opening ? 0 : 1, 0, {
    type: "visual_only", id: fresh(2010), payload: { ...picture(fresh(2011)), researchStill: still },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
  });
  const digest = revision => "sha256:" + String(revision).repeat(64);
  const initial = { document: model, revision: 1, digest: digest(1), liveSequence: 1 };
  let saved = initial;
  const receipts = new Map();
  function put(body) {
    const prior = receipts.get(body.clientMutationId);
    if (prior) {
      assert.deepEqual(body, prior.body);
      return Response.json({ ...prior.receipt, duplicateDelivery: true });
    }
    if (body.expectedRevision !== saved.revision ||
        body.liveHead && (body.liveHead.digest !== saved.digest || body.liveHead.liveSequence !== saved.liveSequence))
      return Response.json({ error: "version_conflict" }, { status: 409 });
    const revision = saved.revision + 1;
    saved = { document: body.document, revision, digest: digest(revision), liveSequence: revision };
    const receipt = { projectId: model.projectId, clientMutationId: body.clientMutationId, revision, digest: saved.digest };
    receipts.set(body.clientMutationId, { body, receipt });
    return Response.json(receipt);
  }
  function prepare(body) {
    assert.deepEqual(body.document, model);
    assert.deepEqual(body.placement, { kind: "gap", destination: gap });
    assert.equal(body.expectedDocumentRevision, 0);
    return Response.json({ ok: true, document: placed });
  }
  return { initial, model, placed, gap, intent, prepare, put, saved: () => saved };
}

test("a picked still uses one gap save, one Undo and one Redo", async () => {
  const { createScriptWriter } = await import("../../packages/project-service-host/browser/next/z50-script-writer.js");
  const fixture = stillGapFixture();
  const { model, placed, intent, prepare, put, saved } = fixture;
  let writes = 0;
  const request = async (path, options) => {
    const body = JSON.parse(options.body);
    if (path === "/authoring/research-still-insert") return prepare(body);
    assert.equal(options.method, "PUT");
    writes++;
    return put(body);
  };
  const open = head => createScriptWriter({ projectId: model.projectId, head, headers: {}, request });
  const writer = open(saved());
  assert.equal((await writer.drag(intent)).ok, true);
  assert.equal(writes, 1);
  assert.deepEqual(open(structuredClone(saved())).read().document, placed);
  assert.deepEqual(writer.read().document, placed);
  assert.deepEqual(writer.read().undo, [{ label: "Add still image" }]);
  assert.equal((await writer.undo()).ok, true);
  await writer.settled();
  assert.deepEqual(saved().document, model);
  assert.equal(writes, 2);
  assert.equal((await writer.redo()).ok, true);
  await writer.settled();
  assert.deepEqual(saved().document, placed);
  assert.equal(writes, 3);
});

async function liveStillGapFixture(transitionKind) {
  const { createScriptWriter } = await import("../../packages/project-service-host/browser/next/z50-script-writer.js");
  const fixture = stillGapFixture(transitionKind);
  const { initial, model, prepare, put, saved } = fixture;
  const history = { undo: [], redo: [] };
  let locked = false;
  const live = {
    document: () => structuredClone(saved().document),
    state: () => ({ ...saved(), writable: !locked, lock: locked, save: "saved" }),
    labels: direction => history[direction].map(({ label }) => ({ label })),
    settledHead: async () => saved(), acknowledged: async () => true,
    arrived: async revision => saved().revision === revision,
    recordSaved(label, entry) {
      history.undo.push({ label, ...entry });
      history.redo.length = 0;
    },
    step: async direction => {
      const entry = history[direction].at(-1);
      const result = await entry.replay(direction);
      if (result.ok) history[direction === "undo" ? "redo" : "undo"].push(history[direction].pop());
      return result;
    },
  };
  const writer = createScriptWriter({ projectId: model.projectId, head: initial, headers: {}, live,
    request: async (path, options) => {
      const body = JSON.parse(options.body);
      if (path === "/authoring/research-still-insert") return prepare(body);
      if (path === "/authoring/command") {
        const { command } = body;
        assert.equal(command.kind, "create_row_audio_span");
        assert.deepEqual(body.document, saved().document);
        const cue = { id: command.cueId, startRowId: command.rowId, endRowId: command.rowId,
          source: { researchSelection: command.selection }, settings: {} };
        return Response.json({ ok: true, document: { ...body.document,
          rowEditRevision: body.document.rowEditRevision + 1, rowAudioSpans: [cue] } });
      }
      assert.equal(options.method, "PUT");
      assert.deepEqual(body.liveHead, { digest: saved().digest, liveSequence: saved().liveSequence });
      return put(body);
    } });
  function teammateSave(edit) {
    const at = saved(), document = structuredClone(at.document);
    edit(document);
    document.rowEditRevision++;
    const response = put({ document, expectedRevision: at.revision, clientMutationId: fresh(300 + at.revision) });
    assert.equal(response.ok, true);
  }
  return { ...fixture, writer, teammateSave, teammateEdit: edit => teammateSave(doc => edit(doc.activeDraft.blocks)),
    setLocked: value => { locked = value; } };
}

test("a confirmed live gap save records one guarded Undo and Redo", async () => {
  const { initial, model, placed, intent, saved, writer } = await liveStillGapFixture();
  assert.equal((await writer.drag(intent)).ok, true);
  assert.deepEqual(writer.read().undo, [{ label: "Add still image" }]);
  assert.equal((await writer.undo()).ok, true);
  assert.deepEqual(saved().document, { ...model, rowEditRevision: placed.rowEditRevision });
  assert.deepEqual(writer.read().redo, [{ label: "Add still image" }]);
  assert.equal((await writer.redo()).ok, true);
  assert.deepEqual(saved().document, placed);
  assert.equal(saved().revision, initial.revision + 3);
});

test("a signed-in editor can undo gap still placement after undoing music on another row", async () => {
  const { captureRowRange } = await import("../../packages/project-service-host/browser/next/z57-row-range.js");
  const { model, intent, saved, writer } = await liveStillGapFixture();
  assert.equal((await writer.drag(intent)).ok, true);
  const [other] = model.activeDraft.blocks;
  const selection = { researchProjectId: fresh(20), itemId: fresh(21), itemVersion: 1, sourceVersion: 1 };
  const command = { kind: "create_row_audio_span", cueId: fresh(22), rowId: other.id,
    expectedRowVersion: other.version, selection };
  const target = captureRowRange(saved().document, other.id, other.id);
  assert.equal((await writer.action(command, "Add music", null, null, target)).ok, true);
  assert.equal(saved().document.rowAudioSpans.length, 1);
  assert.equal((await writer.undo()).ok, true);
  assert.equal(saved().document.rowAudioSpans, undefined);
  const { rowEditRevision } = saved().document;
  const undo = await writer.undo();
  assert.equal(undo.ok, true, undo.message);
  assert.deepEqual(saved().document, { ...model, rowEditRevision });
});

test("a teammate's edits survive both Undo and Redo of a gap still", async () => {
  const { placed, intent, saved, writer, teammateEdit } = await liveStillGapFixture();
  assert.equal((await writer.drag(intent)).ok, true);
  teammateEdit(blocks => { blocks[0].text += "!"; blocks[0].version++; });
  const afterEdit = saved().document;
  const withoutStill = [afterEdit.activeDraft.blocks[0], ...afterEdit.activeDraft.blocks.slice(2)];
  const undo = await writer.undo();
  assert.equal(undo.ok, true, undo.message);
  assert.deepEqual(saved().document, { ...afterEdit, activeDraft: { ...afterEdit.activeDraft, blocks: withoutStill } });

  // Change the gap's index without changing its neighbours.
  teammateEdit(blocks => blocks.unshift(narration(fresh(2020))));
  const beforeRedo = saved().document;
  const [newRow, first, ...remaining] = beforeRedo.activeDraft.blocks;
  const redo = await writer.redo();
  assert.equal(redo.ok, true, redo.message);
  assert.deepEqual(saved().document, { ...beforeRedo, activeDraft: { ...beforeRedo.activeDraft,
    blocks: [newRow, first, placed.activeDraft.blocks[1], ...remaining] } });
});

for (const kind of ["between rows", "opening"]) {
  test(`signed-in still placement replays a Cross Dissolve at the ${kind} boundary`, async () => {
    const { model, placed, intent, saved, writer } = await liveStillGapFixture(kind);
    assert.equal((await writer.drag(intent)).ok, true);
    assert.deepEqual(saved().document.rowTransitions, placed.rowTransitions);
    assert.equal((await writer.undo()).ok, true);
    assert.deepEqual(saved().document.rowTransitions, model.rowTransitions);
    assert.equal((await writer.redo()).ok, true);
    assert.deepEqual(saved().document.rowTransitions, placed.rowTransitions);
  });
}

test("signed-in still history preserves a teammate's transition edit through Undo and Redo", async () => {
  const { intent, saved, writer, teammateSave } = await liveStillGapFixture("between rows");
  assert.equal((await writer.drag(intent)).ok, true);
  teammateSave(doc => { doc.rowTransitions[0].settings.durationFrames = 8; });
  const changed = saved().document.rowTransitions;
  assert.equal((await writer.undo()).ok, true);
  assert.deepEqual(saved().document.rowTransitions, changed);

  assert.equal((await writer.redo()).ok, true);
  assert.deepEqual(saved().document.rowTransitions, changed);
});

test("signed-in still Undo leaves the dissolve up for review if a teammate filled the gap", async () => {
  const { intent, saved, writer, teammateEdit } = await liveStillGapFixture("between rows");
  assert.equal((await writer.drag(intent)).ok, true);
  teammateEdit(blocks => blocks.splice(1, 0, narration(fresh(2022))));
  const changed = saved().document.rowTransitions;
  assert.equal((await writer.undo()).ok, true);
  assert.deepEqual(saved().document.rowTransitions, changed);
});

test("Undo refuses a changed gap still with a plain message and leaves the edit saved", async () => {
  const { intent, saved, writer, teammateEdit } = await liveStillGapFixture();
  assert.equal((await writer.drag(intent)).ok, true);
  teammateEdit(blocks => { blocks[1].visualOnlyTiming.durationOverrideMs = 6000; });
  const afterEdit = saved();
  const result = await writer.undo();
  assert.equal(result.ok, false);
  assert.match(result.message, /still image.*changed|changed.*still image/i);
  assert.deepEqual(saved(), afterEdit);
});

test("Undo refuses a removed gap still without removing its neighbour", async () => {
  const { intent, saved, writer, teammateEdit } = await liveStillGapFixture();
  assert.equal((await writer.drag(intent)).ok, true);
  teammateEdit(blocks => blocks.splice(1, 1));
  const afterEdit = saved();
  const result = await writer.undo();
  assert.equal(result.ok, false);
  assert.match(result.message, /still image row changed or was removed/i);
  assert.deepEqual(saved(), afterEdit);
});

test("a locked script keeps the gap still and can undo it once unlocked", async () => {
  const { intent, saved, writer, setLocked } = await liveStillGapFixture();
  assert.equal((await writer.drag(intent)).ok, true);
  const afterPlacement = saved();
  setLocked(true);
  assert.equal((await writer.undo()).ok, false);
  assert.deepEqual(saved(), afterPlacement);
  setLocked(false);
  assert.equal((await writer.undo()).ok, true);
});

test("Redo refuses when a new row occupies the original still gap", async () => {
  const { intent, saved, writer, teammateEdit } = await liveStillGapFixture();
  assert.equal((await writer.drag(intent)).ok, true);
  assert.equal((await writer.undo()).ok, true);
  teammateEdit(blocks => blocks.splice(1, 0, narration(fresh(2020))));
  const afterEdit = saved();
  assert.equal((await writer.redo()).ok, false);
  assert.deepEqual(saved(), afterEdit);
});

test("a refused gap save leaves the open script and Undo as they were", async () => {
  const { createScriptWriter } = await import("../../packages/project-service-host/browser/next/z50-script-writer.js");
  const { initial, model, intent, prepare, saved } = stillGapFixture();
  const displayed = [];
  let writes = 0;
  const writer = createScriptWriter({ projectId: model.projectId, head: initial, headers: {},
    onChange: state => displayed.push(state),
    request: async (path, options) => {
      if (path === "/authoring/research-still-insert") return prepare(JSON.parse(options.body));
      assert.equal(options.method, "PUT");
      writes++;
      return Response.json({ error: "version_conflict" }, { status: 409 });
    } });
  assert.equal((await writer.drag(intent)).ok, false);
  assert.equal(writes, 1);
  assert.deepEqual(saved(), initial);
  assert.deepEqual(writer.read().document, model);
  assert.deepEqual(writer.read().undo, []);
  assert.ok(displayed.every(state => state.document === model && state.undo.length === 0));
});

test("a lost gap PUT reply is replayed before reporting success or adding Undo", async () => {
  const { createScriptWriter } = await import("../../packages/project-service-host/browser/next/z50-script-writer.js");
  const { initial, model, placed, intent, prepare, put, saved } = stillGapFixture();
  const writes = [];
  const writer = createScriptWriter({ projectId: model.projectId, head: initial, headers: {},
    request: async (path, options) => {
      const body = JSON.parse(options.body);
      if (path === "/authoring/research-still-insert") return prepare(body);
      assert.equal(options.method, "PUT");
      assert.deepEqual(writer.read().document, model);
      assert.deepEqual(writer.read().undo, []);
      writes.push(body);
      const response = put(body);
      if (writes.length === 1) throw new Error("The reply was lost after the save");
      return response;
    } });
  assert.equal((await writer.drag(intent)).ok, true);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], writes[1]);
  assert.equal(saved().revision, initial.revision + 1);
  assert.deepEqual(saved().document, placed);
  assert.deepEqual(writer.read().document, placed);
  assert.deepEqual(writer.read().undo, [{ label: "Add still image" }]);
});

test("a live still gap save refuses when a second editor deletes the gap during the PUT", async () => {
  const { createScriptWriter } = await import("../../packages/project-service-host/browser/next/z50-script-writer.js");
  const { captureRowRange, rowActionFor } = await import("../../packages/project-service-host/browser/next/z57-row-range.js");
  const { initial, model, gap, intent, prepare, put, saved } = stillGapFixture();
  const deleted = structuredClone(model);
  deleted.activeDraft.blocks = deleted.activeDraft.blocks.filter(row => row.id !== gap.beforeRowId);
  deleted.rowEditRevision = 1;
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const live = { document: () => saved().document, state: () => ({ ...saved(), writable: true, save: "saved" }),
    labels: () => [], settledHead: async () => saved(), acknowledged: async () => true,
    commit: () => assert.fail("the shared script must only change through the guarded save"),
    recordSaved: () => assert.fail("the refused save must leave Undo alone") };
  const first = createScriptWriter({ projectId: model.projectId, head: initial, headers: {}, live,
    request: async (path, options) => {
      const body = JSON.parse(options.body);
      if (path === "/authoring/research-still-insert") return prepare(body);
      started.resolve(body);
      await release.promise;
      return put(body);
    } });
  const second = createScriptWriter({ projectId: model.projectId, head: initial, headers: {},
    request: async (path, options) => {
      const body = JSON.parse(options.body);
      if (path === "/authoring/command") {
        assert.deepEqual(body.command, { kind: "delete_rows", rowIds: [gap.beforeRowId] });
        return Response.json({ ok: true, document: deleted });
      }
      assert.equal(options.method, "PUT");
      return put(body);
    } });
  const placement = first.drag(intent);
  try {
    const body = await Promise.race([started.promise, placement]);
    assert.equal(body.expectedRevision, initial.revision);
    assert.deepEqual(body.liveHead, { digest: initial.digest, liveSequence: initial.liveSequence });
    const target = captureRowRange(model, gap.beforeRowId, gap.beforeRowId);
    const { command, label } = rowActionFor(target, "delete");
    assert.equal((await second.action(command, label, null, null, target)).ok, true);
    await second.settled();
    assert.deepEqual(saved().document, deleted);
  } finally { release.resolve(); }
  assert.equal((await placement).ok, false);
  assert.deepEqual(saved().document, deleted);
  assert.deepEqual(first.read().document, deleted);
  assert.deepEqual(first.read().undo, []);
});

test("#2226 Library picker sends exactly one authorized insert and one save; stale and refused choices never save", async () => {
  const { capturePickerTarget, captureStillCard } = await import("../../packages/project-service-host/browser/next/z53-card-drag-model.js");
  const { createScriptWriter } = await import("../../packages/project-service-host/browser/next/z50-script-writer.js");
  for (const media of ["clip", "still"]) {
    const model = doc(), destination = capturePickerTarget(model, "b");
    const clip = { projectId: fresh(1), clipId: fresh(2), clipVersion: 3 };
    const still = { itemId: fresh(3), itemVersion: 4 };
    const catalog = { status: "available", projectId: clip.projectId, cards: [clip], stills: [still] };
    const source = media === "clip" ? captureLibraryCard(model, catalog, clip) :
      captureStillCard(model, catalog, { researchProjectId: catalog.projectId, ...still });
    // A prepared clip must be exactly the chosen one, waiting in the chosen row (#2227's placement check).
    for (const scenario of ["success", "stale", "denied", "unchanged", "cancelled", "cancelled-after-read", ...(media === "clip" ? ["misplaced"] : [])]) {
      const calls = [];
      const initial = structuredClone(model);
      if (scenario === "stale") row(initial, "b").version++;
      const next = structuredClone(initial); row(next, "b").primaryVisualSequence.version++;
      next.rowEditRevision = 1;
      if (media === "clip") row(next, scenario === "misplaced" ? "a" : "b").unattachedVisuals = [{ slotId: fresh(5), version: 1, payload: {
        ...picture(fresh(6)), pictureKind: "clip",
        researchClip: { researchProjectId: clip.projectId, clipId: clip.clipId, clipVersion: clip.clipVersion } } }];
      let count = 0, current = scenario !== "cancelled";
      const writer = createScriptWriter({ projectId: initial.projectId, head: { document: initial, revision: 1, digest: "digest" },
        headers: {}, newId: () => fresh(++count + 100), libraryCatalog: () => catalog,
        request: async (path, options) => {
          calls.push({ path, body: JSON.parse(options.body) });
          if (path === "/authoring/research-insert" || path === "/authoring/research-still-insert") {
            if (scenario === "cancelled-after-read") current = false;
            return { ok: scenario !== "denied", status: scenario === "denied" ? 403 : 200,
              json: async () => scenario === "denied" ? { error: "action_not_allowed" } :
                { ok: true, document: scenario === "unchanged" ? initial : next } };
          }
          return { ok: true, status: 200, json: async () => ({ revision: 2, digest: "saved" }) };
        },
      });
      const result = await writer.drag({ kind: "library-picker", media, destination, source, catalog }, null, { current: () => current });
      await writer.settled();
      assert.equal(result.ok, scenario === "success", media + " " + scenario);
      assert.equal(calls.length, scenario === "success" ? 2 : ["stale", "cancelled"].includes(scenario) ? 0 : 1);
      assert.equal(writer.read().undo.length, scenario === "success" ? 1 : 0);
      if (scenario === "success") {
        assert.equal(calls[0].path, media === "clip" ? "/authoring/research-insert" : "/authoring/research-still-insert");
        assert.deepEqual(calls[0].body.placement, { kind: "unattached", rowId: "b", expectedRowVersion: 4, expectedSequenceVersion: 7 });
        assert.equal(calls[0].body.researchProjectId, catalog.projectId);
        assert.equal(calls[0].body[media === "clip" ? "clipVersion" : "itemVersion"], media === "clip" ? 3 : 4);
      }
    }
  }
});
