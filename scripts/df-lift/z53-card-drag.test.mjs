import assert from "node:assert/strict";
import { test } from "node:test";
import {
  captureMoveRow, resolveMoveRow, captureNarratedCard, captureWordlessCard, resolveMoveCard,
  planCardMove, captureWordDrop, resolveWordDrop, resolveUnattachedDrop, captureLibraryCard, resolveLibraryCard,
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

test("a picked still uses one gap save, one Undo and one Redo, and refuses a stale save", async () => {
  const { captureGapTarget, captureStillCard } = await import("../../packages/project-service-host/browser/next/z53-card-drag-model.js");
  const { createScriptWriter } = await import("../../packages/project-service-host/browser/next/z50-script-writer.js");
  const model = doc(), still = { researchProjectId: fresh(1), itemId: fresh(2), itemVersion: 3 };
  const catalog = { status: "available", projectId: still.researchProjectId, stills: [still] };
  model.activeDraft.blocks.forEach((block, index) => { block.id = fresh(200 + index); });
  const [first, second] = model.activeDraft.blocks;
  const gap = { sectionId: null, afterRowId: first.id, beforeRowId: second.id };
  const destination = captureGapTarget(model, gap);
  const source = captureStillCard(model, catalog, still);
  const placed = structuredClone(model);
  placed.rowEditRevision = 1;
  placed.activeDraft.blocks.splice(1, 0, {
    type: "visual_only", id: fresh(2010), payload: { ...picture(fresh(2011)), researchStill: still },
    visualOnlyTiming: { kind: "visual_only", durationOverrideMs: 4000 },
  });
  const digest = revision => "sha256:" + String(revision).repeat(64);
  for (const stale of [false, true]) {
    let saved = { document: model, revision: 1, digest: digest(1) }, writes = 0;
    const request = async (path, options) => {
      const body = JSON.parse(options.body);
      if (path === "/authoring/research-still-insert") {
        assert.deepEqual(body.placement, { kind: "gap", destination: gap });
        assert.equal(body.expectedDocumentRevision, 0);
        return Response.json({ ok: true, document: placed });
      }
      assert.equal(options.method, "PUT");
      assert.equal(body.expectedRevision, saved.revision);
      writes++;
      if (stale) return Response.json({ error: "version_conflict" }, { status: 409 });
      saved = { document: body.document, revision: saved.revision + 1, digest: digest(saved.revision + 1) };
      return Response.json(saved);
    };
    const open = head => createScriptWriter({ projectId: model.projectId, head, headers: {}, request });
    const writer = open(saved);
    const result = await writer.drag({ kind: "library-picker", media: "still", catalog, source, destination });
    assert.equal(result.ok, !stale);
    assert.equal(writes, 1);
    const reloaded = open(JSON.parse(JSON.stringify(saved)));
    assert.deepEqual(reloaded.read().document, stale ? model : placed);
    if (stale) continue;
    assert.deepEqual(writer.read().undo, [{ label: "Add still image" }]);
    assert.equal((await writer.undo()).ok, true);
    await writer.settled();
    assert.deepEqual(saved.document, model);
    assert.equal(writes, 2);
    assert.equal((await writer.redo()).ok, true);
    await writer.settled();
    assert.deepEqual(saved.document, placed);
    assert.equal(writes, 3);
  }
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
