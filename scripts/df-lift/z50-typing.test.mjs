import assert from "node:assert/strict";
import { test } from "node:test";
import { createEdits } from "../../packages/project-service-host/browser/next/z50-typing.js";

function writingGate() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function writingSetup() {
  const command = writingGate(), mount = writingGate(), entered = writingGate();
  const prose = { isContentEditable: true, closest: () => prose, getAttribute: () => "source" };
  const document = { activeElement: prose };
  let writable = true;
  const calls = [];
  const edits = createEdits({ document, status: {}, remount: async () => {
    entered.resolve();
    document.activeElement = null;
    await mount.promise;
  } });
  const writer = {
    read: () => ({ writable, document: {}, undo: [1], redo: [1] }),
    structural: (row, intent) => { calls.push([row, intent]); return command.promise; },
    undo: () => { calls.push(["undo"]); return command.promise; },
    redo: () => { calls.push(["redo"]); return command.promise; },
  };
  edits.attach(writer);
  return { edits, document, command, mount, entered, calls, writer, conflict: () => { writable = false; } };
}

test("writing transition acquires synchronously and retains ordered input through the actual remount", async () => {
  const s = writingSetup();
  const pending = s.edits.structural("source", { kind: "split", offset: 3 });
  const token = s.edits.pendingWriting?.();
  assert.equal(token?.rowId, "source");
  assert.deepEqual(s.calls, [["source", { kind: "split", offset: 3 }]]);
  assert.equal(s.edits.queueWritingInput(token, "neighbor", { kind: "text", text: "wrong" }), false);
  assert.equal(s.edits.queueWritingInput(token, "source", { kind: "text", text: "a" }), true);
  const focus = { rowId: "created", offset: 0 };
  s.command.resolve({ ok: true, focus });
  await s.entered.promise;
  assert.equal(s.edits.pendingWriting(), token);
  assert.equal(s.edits.queueWritingInput(token, "source", { kind: "text", text: "b" }), true);
  s.mount.resolve();
  const result = await pending;
  assert.deepEqual(result, { ok: true, focus, bufferedInputs: [{ kind: "text", text: "a" }, { kind: "text", text: "b" }] });
  assert.equal(s.edits.pendingWriting(), null);
  assert.equal(s.edits.queueWritingInput(token, "source", { kind: "text", text: "late" }), false);
});

test("refusal returns captured intent without inventing a destination; stale tokens cannot enter a new transition", async () => {
  const s = writingSetup();
  const first = s.edits.structural("source", { kind: "join" });
  const token = s.edits.pendingWriting?.();
  assert.equal(token?.rowId, "source");
  assert.equal(s.edits.queueWritingInput(token, "source", { kind: "text", text: "q" }), true);
  s.command.resolve({ ok: false, message: "refused" });
  assert.deepEqual(await first, { ok: false, message: "refused", bufferedInputs: [{ kind: "text", text: "q" }] });
  assert.equal(s.edits.pendingWriting(), null);
  const second = s.edits.structural("source", { kind: "join" });
  assert.notEqual(s.edits.pendingWriting(), token);
  assert.equal(s.edits.queueWritingInput(token, "source", { kind: "text", text: "stale" }), false);
  assert.deepEqual((await second).bufferedInputs, []);
});

for (const operation of ["undo", "redo"]) {
  test("keyboard " + operation + " owns writing before awaiting the writer", async () => {
    const s = writingSetup();
    const pending = operation === "undo" ? s.edits.undo("keyboard") : s.edits.redo();
    const token = s.edits.pendingWriting?.();
    assert.equal(token?.rowId, "source");
    assert.equal(s.edits.queueWritingInput(token, "source", { kind: "text", text: "x" }), true);
    s.command.resolve({ ok: true, focus: { rowId: "restored", offset: 1 } });
    await s.entered.promise;
    s.mount.resolve();
    assert.deepEqual((await pending).bufferedInputs, [{ kind: "text", text: "x" }]);
    assert.equal(s.edits.pendingWriting(), null);
  });
}

test("a conflicting or replaced writer cannot admit more input; teardown rejects stale tokens", async () => {
  const s = writingSetup();
  const pending = s.edits.structural("source", { kind: "split", offset: 0 });
  const token = s.edits.pendingWriting?.();
  assert.equal(token?.rowId, "source");
  s.conflict();
  assert.equal(s.edits.queueWritingInput(token, "source", { kind: "text", text: "x" }), false);
  s.edits.attach({ ...s.writer });
  assert.equal(s.edits.pendingWriting(), null);
  assert.equal(s.edits.queueWritingInput(token, "source", { kind: "text", text: "y" }), false);
  s.command.resolve({ ok: false, message: "conflict" });
  await pending;
});

test("unexpected command rejection releases the active transition", async () => {
  const s = writingSetup();
  const pending = s.edits.structural("source", { kind: "join" });
  assert.equal(s.edits.pendingWriting?.()?.rowId, "source");
  s.command.reject(new Error("unexpected"));
  await assert.rejects(pending, /unexpected/);
  assert.equal(s.edits.pendingWriting(), null);
});
