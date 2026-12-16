import assert from "node:assert/strict";
import { test } from "node:test";
import { createEdits } from "../../packages/project-service-host/browser/next/z50-typing.js";

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function setup() {
  let saved = { text: "before" }, settling = Promise.resolve(), refuse = false;
  globalThis.CSS ??= { escape: value => value };
  const prose = { isContentEditable: true, closest: () => prose };
  const trigger = { closest: () => null, focus() { document.activeElement = trigger; } };
  const document = { activeElement: prose, querySelector: selector => selector === "#trigger" ? trigger : null };
  const draws = [];
  const edits = createEdits({ document, status: {}, remount: async (head, restore) => {
    draws.push(head);
    document.activeElement = null;
    restore();
  } });
  edits.attach({
    read: () => ({ document: saved, writable: true, undo: [1], redo: [1] }),
    edit: async (_id, _before, after) => {
      if (refuse) return { ok: false };
      saved = { text: after };
      return { ok: true, row: saved };
    },
    settled: () => settling,
    visual: async () => { saved = { text: "visual" }; return { ok: true }; },
    undo: async () => { saved = { text: "before" }; return { ok: true }; },
  });
  return { edits, document, prose, trigger, draws,
    delay() { const gate = deferred(); settling = gate.promise; return gate.resolve; },
    refuse() { refuse = true; },
    async type() { await edits.type("r", "before", "after"); },
    blur() { document.activeElement = trigger; return edits.leave(null); },
  };
}

test("blur settling before release keeps the mounted target until menu close, then restores focus", async () => {
  const s = setup();
  await s.type();
  const release = s.edits.holdBlurRefresh();
  await s.blur();
  assert.deepEqual(s.draws, []);
  await release({ selector: "#trigger", ifActive: s.trigger });
  assert.deepEqual(s.draws, [{ text: "after" }]);
  assert.equal(s.document.activeElement, s.trigger);
});

test("release before save settles coalesces concurrent leave and release", async () => {
  const s = setup();
  await s.type();
  const settle = s.delay();
  const release = s.edits.holdBlurRefresh();
  const blur = s.blur();
  const released = release();
  assert.deepEqual(s.draws, []);
  settle();
  await Promise.all([blur, released, release()]);
  assert.deepEqual(s.draws, [{ text: "after" }]);
});

test("refocusing prose defers reconciliation to the next leave; stale releases cannot clear a newer hold", async () => {
  const s = setup();
  await s.type();
  const first = s.edits.holdBlurRefresh();
  const second = s.edits.holdBlurRefresh();
  await s.blur();
  await first();
  assert.deepEqual(s.draws, []);
  s.document.activeElement = s.prose;
  await second();
  assert.deepEqual(s.draws, []);
  await s.blur();
  assert.deepEqual(s.draws, [{ text: "after" }]);
});

test("no dirty typing means no redraw; later focus change suppresses old Escape restoration", async () => {
  const s = setup();
  await s.edits.holdBlurRefresh()();
  await s.blur();
  assert.deepEqual(s.draws, []);
  await s.type();
  const release = s.edits.holdBlurRefresh();
  const settle = s.delay();
  const blur = s.blur();
  const released = release({ selector: "#trigger", ifActive: s.trigger });
  s.document.activeElement = null;
  settle();
  await Promise.all([blur, released]);
  assert.equal(s.draws.length, 1);
  assert.equal(s.document.activeElement, null);
});

test("visual pick owns its explicit redraw instead of draining an obsolete blur refresh", async () => {
  const s = setup();
  await s.type();
  const release = s.edits.holdBlurRefresh();
  await s.blur();
  const action = s.edits.visual("r", {}, "Change", { selector: "#trigger" });
  await Promise.all([action, release()]);
  assert.deepEqual(s.draws, [{ text: "visual" }]);
  assert.equal(s.document.activeElement, s.trigger);
});

test("explicit Undo or refused typing redraw despite a hold; stale disposal cannot redraw again", async () => {
  const s = setup();
  await s.type();
  const release = s.edits.holdBlurRefresh();
  await s.blur();
  await s.edits.undo("keyboard");
  await release();
  assert.deepEqual(s.draws, [{ text: "before" }]);
  s.refuse();
  const again = s.edits.holdBlurRefresh();
  await s.type();
  await again();
  assert.deepEqual(s.draws, [{ text: "before" }, { text: "before" }]);
});


test("trim receipt survives redraw only for exact acknowledged occurrence and history", async () => {
  const digestAt = n => "sha256:" + n.toString(16).padStart(64, "0");
  const card = { kind: "visual_only", rowId: "r", placementId: "r", payloadId: "p" };
  const pin = { researchProjectId: "research", clipId: "clip", clipVersion: 2 };
  const model = { id: "d", projectId: "project", rowEditRevision: 0, activeDraft: { blocks: [
    { type: "visual_only", id: "r", version: 1, researchClip: pin, payload: { payloadId: "p" } }
  ] } };
  let state = { document: model, revision: 1, digest: digestAt(1), undoEpoch: 10, undo: [],
    writable: true, save: "saved" };
  const draws = [];
  const edits = createEdits({ document: {}, status: {}, remount: async () => draws.push(edits.footage?.trimReceipt) });
  let refused = false, undoCalled;
  const writer = {
    read: () => state, settled: async () => {},
    trim: async () => {
      if (refused) return { ok: false };
      const revision = state.revision + 1;
      state = { ...state, document: { ...state.document, rowEditRevision: revision - 1 }, revision,
        digest: digestAt(revision), undoEpoch: state.undoEpoch + 1, undo: [{ label: "Trim footage" }] };
      edits.changed();
      return { ok: true, undoToken: state.undoEpoch, head: { document: state.document, revision, digest: state.digest } };
    },
    undoAction: async token => {
      undoCalled = token; state = { ...state, undoEpoch: state.undoEpoch + 1, undo: [] }; edits.changed();
      return { ok: true };
    }
  };
  const before = () => ({ saved: { enabled: true }, identity: {
    projectId: "project", documentId: "d", revision: state.revision, digest: state.digest,
    rowEditRevision: state.document.rowEditRevision, rowId: "r", placementId: "r", payloadId: "p",
    rowVersion: 1, sequenceVersion: null, slotVersion: null, ...pin
  } });
  const command = { kind: "trim_research_clip", clipRowId: "r", edge: "range", startFrame: 1, endFrame: 2 };
  edits.attach(writer);
  await edits.openFootage(card, true);
  const projection = before();
  assert.equal(await edits.trimFootage(state, command, null, projection), true);
  const receipt = edits.footage.trimReceipt;
  assert.equal(draws.at(-1), receipt);
  assert.equal(receipt.before, projection);
  assert.equal(receipt.undoToken, state.undoEpoch);
  refused = true;
  assert.equal(await edits.trimFootage(state, command, null, before()), false);
  assert.equal(edits.footage.trimReceipt, receipt);
  refused = false;
  await edits.trimFootage(state, command, null, before());
  const latest = edits.footage.trimReceipt;
  assert.notEqual(latest.undoToken, receipt.undoToken);
  assert.equal((await edits.undoTrim(receipt)).ok, false);
  assert.equal(undoCalled, undefined);
  assert.equal((await edits.undoTrim(latest)).ok, true);
  assert.equal(undoCalled, latest.undoToken);
  assert.equal(edits.footage.trimReceipt, null);
  await edits.trimFootage(state, command, null, { ...before(), identity: { ...before().identity, payloadId: "other" } });
  assert.equal(edits.footage.trimReceipt, null);
  await edits.trimFootage(state, command, null, before());
  assert.ok(edits.footage.trimReceipt);
  // The head can stay identical while history is invalidated (e.g. conflict
  // recovery). Matching the saved document alone must not revive the receipt.
  const sameHeadReceipt = edits.footage.trimReceipt;
  state = { ...state, undoEpoch: state.undoEpoch + 1 };
  edits.changed();
  assert.equal(edits.footage.trimReceipt, null);
  assert.equal((await edits.undoTrim(sameHeadReceipt)).ok, false);
  await edits.trimFootage(state, { ...command, clipRowId: "sibling" }, null, before());
  assert.equal(edits.footage.trimReceipt, null);
  await edits.trimFootage(state, command, null, before());
  assert.ok(edits.footage.trimReceipt);
  edits.attach(writer);
  assert.equal(edits.footage.trimReceipt, null);
});
