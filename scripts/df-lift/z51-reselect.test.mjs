/* global structuredClone, AbortController */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { test } from "node:test";
import { canReselect, captureReselectHead, planReselect } from "../../packages/project-service-host/browser/next/z51-reselect-model.js";
import { captureSelection } from "../../packages/project-service-host/browser/next/z51-selection-model.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";

function fixture() {
  const document = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")).document;
  const row = document.activeDraft.blocks[0], [parent, child] = row.primaryVisualSequence.slots;
  child.payload = { ...parent.payload, payloadId: "00000000-0000-4000-8000-000000000099", pictureKind: "image" };
  return { document, row, parent, child, head: { document, revision: 4, digest: "saved", writable: true, save: "saved" } };
}
const selected = (document, row, start, end) => captureSelection(document, { rowId: row.id, text: row.text, selection: { start, end } });
test("exact eligible saved occurrence and selected word identity, including a swap", () => {
  const { document, row, parent, child, head } = fixture();
  assert.equal(canReselect(document, row.id, parent.id), true);
  assert.equal(canReselect(document, row.id, child.id), true);
  assert.equal(canReselect(document, row.id, row.primaryVisualSequence.slots[2].id), false);
  assert.equal(canReselect(document, row.id, child.payload.payloadId), false);
  const basis = captureReselectHead(head, row.id, parent.id);
  assert.ok(Object.isFrozen(basis));
  const snapshot = selected(document, row, 6, 10);
  const plan = planReselect(head, basis, snapshot);
  assert.equal(plan.ok, true);
  assert.equal(plan.wordCount, 1);
  assert.deepEqual(plan.setCommand, { kind: "set_visual_range", blockId: row.id, slotId: parent.id,
    startTokenId: row.tokens[1].id, endTokenId: row.tokens[1].id });
  assert.deepEqual(plan.swapCommand, { kind: "swap_ranges", blockId: row.id, firstSlotId: parent.id, secondSlotId: child.id });
  assert.equal(planReselect(head, basis, selected(document, row, 0, row.text.length)).ok, false);
  assert.equal(planReselect(head, basis, { ...snapshot, selection: { start: 10, end: 6 } }).ok, false);
  assert.equal(planReselect(head, basis, { ...snapshot, rowId: "elsewhere" }).ok, false);
  assert.equal(planReselect(head, basis, { ...snapshot, startTokenId: row.tokens[0].id }).ok, false);
  for (const changed of [{ ...head, revision: 5 }, { ...head, digest: "other" }, { ...head, writable: false }])
    assert.equal(planReselect(changed, basis, snapshot).ok, false);
  for (const mutate of [r => r.version++, r => r.primaryVisualSequence.version++, r => r.text += "!",
    r => r.primaryVisualSequence.slots[0].payload.payloadId = "00000000-0000-4000-8000-000000000098",
    r => r.state = "excluded", r => r.plainDirection = true]) {
    const changed = structuredClone(document);
    mutate(changed.activeDraft.blocks[0]);
    assert.equal(planReselect({ ...head, document: changed }, basis, snapshot).ok, false);
  }
  assert.equal(captureReselectHead({ ...head, save: "saving" }, row.id, parent.id), null);
  parent.payload.pictureKind = "unresolved_visual";
  parent.payload.source = { kind: "unresolved_visual" };
  parent.payload.researchClip = { researchProjectId: "research", clipId: "clip" };
  assert.equal(canReselect(document, row.id, parent.id), true);
});

function writer({ fail = false, waitPreview = null } = {}) {
  const data = fixture(), calls = [];
  let revision = 4;
  const w = createScriptWriter({ projectId: data.document.projectId, head: data.head, headers: {},
    newId: () => "mutation", scheduleRetry: () => 1, cancelRetry: () => {},
    request: async (path, init) => {
      const body = JSON.parse(init.body);
      calls.push({ path, body, method: init.method });
      if (path === "/authoring/visual-preview" && waitPreview) await waitPreview;
      if (init.method === "PUT") return fail
        ? { ok: false, status: 400, json: async () => ({}) }
        : { ok: true, status: 200, json: async () => ({ revision: ++revision, digest: "saved-" + revision }) };
      const document = structuredClone(body.document);
      document.activeDraft.blocks[0].primaryVisualSequence.version++;
      return { ok: true, json: async () => ({ ok: true, document, projection: { rows: [] } }) };
    },
  });
  const basis = w.captureReselect(data.row.id, data.parent.id);
  const snapshot = selected(data.document, data.row, 6, 10);
  return { ...data, w, calls, basis, snapshot };
}

test("preview never commits; only a reviewed exact choice can save once and Undo exactly", async () => {
  const { w, document, calls, row, parent, child, basis, snapshot } = writer();
  const reviewed = await w.previewReselect(basis, snapshot);
  assert.equal(reviewed.ok, true);
  assert.ok(reviewed.set.intent && reviewed.swap.intent);
  assert.deepEqual(w.read().document, document);
  assert.equal(w.read().undo.length, 0);
  assert.deepEqual(calls.map(c => c.path), ["/authoring/visual-preview", "/authoring/visual-preview"]);
  assert.equal((await w.visual(row.id, { ...reviewed.swap.intent }, "Swap ranges")).ok, false);
  assert.equal((await w.visual(row.id, reviewed.swap.intent, "Swap ranges")).ok, true);
  await w.settled();
  assert.equal(calls.filter(c => c.path === "/authoring/command").length, 1);
  assert.deepEqual(calls.find(c => c.path === "/authoring/command").body.command,
    { kind: "swap_ranges", blockId: row.id, firstSlotId: parent.id, secondSlotId: child.id });
  assert.equal(calls.find(c => c.path === "/authoring/command").body.expectedSequenceVersion, row.primaryVisualSequence.version);
  assert.equal(calls.filter(c => c.method === "PUT").length, 1);
  assert.equal(w.read().undo.length, 1);
  assert.equal((await w.visual(row.id, reviewed.swap.intent, "Swap ranges")).ok, false);
  await w.undo();
  await w.settled();
  assert.deepEqual(w.read().document, document);
});

test("queued prior change or failed PUT invalidates reviewed intent without retry or extra Undo", async () => {
  for (const fail of [false, true]) {
    const { w, row, parent, basis, snapshot, calls } = writer({ fail });
    const reviewed = await w.previewReselect(basis, snapshot);
    const first = w.visual(row.id, { kind: "set_visual_range", blockId: row.id, slotId: parent.id,
      startTokenId: row.tokens[0].id, endTokenId: row.tokens[0].id }, "Other edit");
    const second = w.visual(row.id, reviewed.set.intent, "Reselect visual range");
    await first;
    assert.equal((await second).ok, false);
    await w.settled();
    assert.equal(calls.filter(c => c.path === "/authoring/command").length, 1);
    assert.equal(calls.filter(c => c.method === "PUT").length, 1);
    assert.equal(w.read().undo.length, 1);
  }
});

test("a preview returning after a different queued edit cannot approve a choice", async () => {
  let release;
  const waitPreview = new Promise(resolve => { release = resolve; });
  const { w, row, parent, basis, snapshot } = writer({ waitPreview });
  const preview = w.previewReselect(basis, snapshot);
  await w.visual(row.id, { kind: "set_visual_range", blockId: row.id, slotId: parent.id,
    startTokenId: row.tokens[0].id, endTokenId: row.tokens[0].id }, "Other edit");
  release();
  assert.equal((await preview).ok, false);
  await w.settled();
});

test("cancel and restart invalidate preview replies and already reviewed choices without writes", async () => {
  let release;
  const waitPreview = new Promise(resolve => { release = resolve; });
  const { w, row, parent, basis, snapshot, calls } = writer({ waitPreview });
  const pending = w.previewReselect(basis, snapshot);
  w.cancelReselect(basis);
  release();
  assert.equal((await pending).ok, false);
  const next = w.captureReselect(row.id, parent.id);
  const controller = new AbortController();
  const reviewed = await w.previewReselect(next, snapshot, controller.signal);
  assert.equal(reviewed.ok, true);
  controller.abort();
  assert.equal((await w.visual(row.id, reviewed.set.intent, "Reselect visual range")).ok, false);
  const final = await w.previewReselect(next, snapshot);
  assert.equal(final.ok, true);
  w.captureReselect(row.id, parent.id);
  assert.equal((await w.visual(row.id, final.swap.intent, "Swap ranges")).ok, false);
  assert.equal(calls.filter(c => c.method === "PUT" || c.path === "/authoring/command").length, 0);
  assert.equal(w.read().undo.length, 0);
});

test("preview freezes caller-owned selection before its first await", async () => {
  let release;
  const waitPreview = new Promise(resolve => { release = resolve; });
  const { w, row, parent, basis, snapshot, calls } = writer({ waitPreview });
  const input = structuredClone(snapshot);
  const pending = w.previewReselect(basis, input);
  input.selection.start = 0;
  input.startTokenId = row.tokens[0].id;
  release();
  const reviewed = await pending;
  assert.equal(reviewed.ok, true);
  assert.equal((await w.visual(row.id, reviewed.set.intent, "Reselect visual range")).ok, true);
  assert.deepEqual(calls.find(c => c.path === "/authoring/command").body.command,
    { kind: "set_visual_range", blockId: row.id, slotId: parent.id, startTokenId: row.tokens[1].id, endTokenId: row.tokens[1].id });
});
