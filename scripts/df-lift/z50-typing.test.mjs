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

test("mounted presentation owns one pending change and matching Undo/Redo; closing flushes the script once", async () => {
  const document = { querySelector: () => null }, draws = [];
  let head = { revision: 1 }, gate = deferred(), busy = false, finished = [];
  const card = { kind: "visual_only", rowId: "r", placementId: "r", payloadId: "p" };
  const edits = createEdits({ document, status: {}, remount: async value => { draws.push(value); } });
  const writer = {
    read: () => ({ document: head, writable: true, save: "saved", undo: [1], redo: [1] }),
    settled: async () => {},
    async setAuthoredPresentation() { await gate.promise; head = { revision: 2 }; return { ok: true, changed: true, document: head }; },
    presentationHistoryFor: (owner, direction) => owner === card && ["undo", "redo"].includes(direction),
    async undo() { head = { revision: 3 }; return { ok: true, document: head }; },
    async redo() { head = { revision: 4 }; return { ok: true, document: head }; },
  };
  edits.attach(writer);
  await edits.openFootage(card);
  const selection = edits.footage;
  selection.editor = true;
  const release = edits.registerPresentation(selection, {
    begin() { assert.equal(busy, false); busy = true; return true; },
    async finish(result, desired) { assert.equal(busy, true); busy = false; finished.push([result.document, desired]); return true; },
  });
  const desired = { kind: "camera", id: "frame" };
  const pending = edits.authoredPresentation(card, {}, {}, "Add camera", null, desired);
  assert.equal(busy, true);
  assert.equal((await edits.authoredPresentation(card, {}, {}, "Duplicate")).ok, false);
  await edits.undo("keyboard");
  gate.resolve();
  assert.equal((await pending).ok, true);
  await edits.undo("keyboard");
  await edits.redo();
  assert.deepEqual(finished, [[{ revision: 2 }, desired], [{ revision: 3 }, undefined], [{ revision: 4 }, undefined]]);
  assert.deepEqual(draws, [{ revision: 1 }]);
  selection.editor = false;
  await release();
  assert.deepEqual(draws, [{ revision: 1 }, { revision: 4 }]);
});

test("closing a pending presentation never refreshes or reopens its disposed mount", async () => {
  const gate = deferred(), draws = [];
  const card = { kind: "visual_only", rowId: "r", placementId: "r", payloadId: "p" };
  let head = { revision: 1 }, finishes = 0;
  const edits = createEdits({ document: {}, status: {}, remount: async value => { draws.push(value); } });
  edits.attach({
    read: () => ({ document: head, writable: true, save: "saved" }), settled: async () => {},
    async setAuthoredPresentation() { await gate.promise; head = { revision: 2 }; return { ok: true, document: head }; },
  });
  await edits.openFootage(card);
  edits.footage.editor = true;
  const release = edits.registerPresentation(edits.footage, { begin: () => true, finish: () => { finishes++; return true; } });
  const pending = edits.authoredPresentation(card, {}, {}, "Add");
  edits.footage.editor = false;
  release();
  gate.resolve();
  await pending;
  assert.equal(finishes, 0);
  assert.equal(edits.footage.editor, false);
  assert.deepEqual(draws, [{ revision: 1 }, { revision: 2 }]);
});
