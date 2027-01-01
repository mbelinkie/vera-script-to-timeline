import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate } from "node:timers";
import { createEdits, mountHistoryBlur, mountUndoKeys, mountWritingInput, writingIntent, replayText, inputRange } from "../../packages/project-service-host/browser/next/z50-typing.js";
import { createScriptWriter } from "../../packages/project-service-host/browser/next/z50-script-writer.js";
import { mountUndoMenu, renderUndoMenu } from "../../packages/project-service-host/browser/next/z50-undo-menu.js";

const menuDom = {
  createTextNode: text => ({ text }),
  createElementNS: (_namespace, tag) => ({
    tag, attrs: {}, children: [],
    setAttribute(key, value) { this.attrs[key] = value; },
    append(...nodes) { this.children.push(...nodes); },
  }),
};
const menuText = node => node.text ?? node.children.map(menuText).join("");

test("a repeated failed save notifies status even when its wording is unchanged (#1193)", () => {
  const updates = [];
  const status = { get textContent() { return updates.at(-1); }, set textContent(text) { updates.push(text); } };
  const state = { save: "failed", message: "Unsaved changes are still here." };
  const edits = createEdits({ document: {}, status, remount: async () => {} });
  edits.attach({ read: () => state });
  edits.changed();
  assert.deepEqual(updates, [state.message, state.message]);
});

test("a local draft read warning accompanies live status but not a project closure (#1193)", () => {
  const status = {};
  const state = { save: "saved", message: "Saved.", draftReadWarning: "Draft read failed." };
  const edits = createEdits({ document: {}, status, remount: async () => {} });
  edits.attach({ read: () => state });
  assert.equal(status.textContent, "Saved. Draft read failed.");
  edits.setNotice(() => "Project closed.");
  assert.equal(status.textContent, "Project closed.");
});

for (const viewport of ["1280x800", "1024x768"]) {
  test(`Undo menu shows only this session's six steps, newest first (${viewport})`, () => {
    const labels = Object.freeze(["Select Footage", "Convert cutaway to sequential", "Add visual",
      "Reorder visuals", "Trim Ferry wake", "Set clip sound"]);
    const menu = renderUndoMenu(menuDom, viewport, labels);
    assert.equal(menu.attrs.role, "menu");
    assert.equal(menu.attrs["aria-label"], "Recent actions, newest first");
    assert.deepEqual(menu.children.map(menuText), ["Undo through — newest first", "1Set clip sound",
      "2Trim Ferry wake", "3Reorder visuals", "4Add visual", "5Convert cutaway to sequential", "6Select Footage"]);
    assert.deepEqual(menu.children.slice(1).map(node => [node.attrs.role, node.attrs["data-z50-steps"]]),
      Array.from({ length: 6 }, (_, i) => ["menuitem", String(i + 1)]));
  });

  test(`Undo menu is empty on a fresh session and caps history at twenty (${viewport})`, () => {
    const empty = renderUndoMenu(menuDom, viewport, []);
    assert.deepEqual(empty.children.map(menuText), ["Undo through — newest first"]);
    assert.equal(empty.children[0].attrs["data-z50-steps"], undefined);
    const labels = Object.freeze(Array.from({ length: 23 }, (_, i) => `Action ${i + 1}`));
    const menu = renderUndoMenu(menuDom, viewport, labels);
    assert.equal(menu.children.length, 21);
    assert.deepEqual(menu.children.slice(1).map(menuText), Array.from({ length: 20 }, (_, i) => `${i + 1}Action ${23 - i}`));
    assert.deepEqual(menu.children.slice(1).map(node => node.attrs["data-z50-steps"]),
      Array.from({ length: 20 }, (_, i) => String(i + 1)));
  });
}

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

// A minimal document double exercises the actual page-owned listeners and the
// restore callback, including the interval with no mounted prose.
function routedWriting() {
  globalThis.CSS ??= { escape: value => value };
  const command = writingGate(), mount = writingGate(), entered = writingGate();
  const listeners = new Map(), writes = [], status = {};
  let writable = true, mounts = 0;
  let blocks = [{ id: "source", type: "narration", state: "active", text: "old" }];
  const selection = { removeAllRanges() {}, addRange() {} };
  const document = {
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
    getSelection: () => selection,
    createRange: () => ({ setStart() {}, setEnd() {}, collapse() {} }),
    createTreeWalker(prose) { let first = true; return { nextNode: () => first ? (first = false, { data: prose.textContent }) : null }; },
    querySelector(selector) { return mounted.find(prose => selector.includes('"' + prose.id + '"')); },
    createElement() {
      const sink = { style: {}, setAttribute() {}, focus() { document.activeElement = sink; fire("focusin", sink); },
        remove() { if (document.activeElement === sink) document.activeElement = null; } };
      return sink;
    },
    body: { append() {} },
  };
  function prose(row) {
    const node = { id: row.id, textContent: row.text, isContentEditable: true, ownerDocument: document,
      closest: () => node, getAttribute: () => row.id,
      focus() { document.activeElement = node; fire("focusin", node); } };
    return node;
  }
  let mounted = blocks.map(prose);
  const source = document.activeElement = mounted[0];
  function fire(name, target, extra = {}) {
    const event = { target, prevented: false, stopped: false,
      preventDefault() { this.prevented = true; },
      stopImmediatePropagation() { this.stopped = true; }, ...extra };
    listeners.get(name)?.(event);
    return event;
  }
  const edits = createEdits({ document, status, remount: async (_model, restore) => {
    if (++mounts === 1) { entered.resolve(); await mount.promise; }
    mounted = blocks.map(prose);
    await restore();
  } });
  const writer = {
    read: () => ({ writable, document: { activeDraft: { blocks } }, undo: [1], redo: [1], message: "" }),
    structural: () => command.promise,
    undo: () => command.promise,
    redo: () => command.promise,
    edit: async (id, before, after) => {
      writes.push([id, before, after]);
      blocks = blocks.map(row => row.id === id ? { ...row, text: after } : row);
      return { ok: true, row: blocks.find(row => row.id === id), caret: after.length - 2 };
    },
  };
  edits.attach(writer);
  mountWritingInput(document, edits);
  return { edits, source, document, status, writes, command, mount, entered, fire,
    accept() {
      blocks = [{ id: "source", type: "narration", state: "active", text: "o" },
        { id: "created", type: "narration", state: "active", text: "ld" }];
      command.resolve({ ok: true, focus: { rowId: "created", offset: 0 } });
    }, conflict() { writable = false; } };
}

test("actual capture routes old prose and remount gap text once to the restored row", async () => {
  const s = routedWriting();
  const pending = s.edits.structural("source", { kind: "split", offset: 1 });
  const other = { closest: () => null };
  assert.equal(s.fire("beforeinput", other, { inputType: "insertText", data: "wrong" }).prevented, false);
  assert.equal(s.fire("beforeinput", s.source, { inputType: "insertText", data: "a" }).prevented, true);
  s.accept();
  await s.entered.promise;
  assert.notEqual(s.document.activeElement, s.source);
  const sink = s.document.activeElement;
  assert.equal(s.fire("beforeinput", sink, { inputType: "insertText", data: "b" }).prevented, true);
  s.mount.resolve();
  await pending;
  assert.deepEqual(s.writes, [["created", "ld", "ald"], ["created", "ald", "abld"]]);
  assert.equal(s.edits.hasRetainedInput(), false);
});

test("focus diversion, conflict and refusal keep pending input copyable without a replay write", async () => {
  for (const reason of ["focus", "conflict", "refusal"]) {
    const s = routedWriting();
    const pending = s.edits.structural("source", { kind: "split", offset: 1 });
    s.fire("beforeinput", s.source, { inputType: "insertText", data: "keep me" });
    if (reason === "refusal") s.command.resolve({ ok: false, message: "refused" });
    else {
      s.accept();
      await s.entered.promise;
      if (reason === "focus") {
        const field = { closest: () => null };
        s.document.activeElement = field;
        s.fire("focusin", field);
        assert.equal(s.fire("beforeinput", field, { inputType: "insertText", data: "other" }).prevented, false);
      } else s.conflict();
      s.mount.resolve();
    }
    await pending;
    assert.deepEqual(s.writes, [], reason);
    assert.equal(s.edits.hasRetainedInput(), true);
    assert.match(s.status.textContent, /keep me/u);
  }
});

test("composition updates are not replayed; its committed string crosses the remount exactly once", async () => {
  const s = routedWriting();
  const pending = s.edits.structural("source", { kind: "split", offset: 1 });
  s.accept();
  await s.entered.promise;
  const sink = s.document.activeElement;
  s.fire("compositionstart", sink);
  s.fire("beforeinput", sink, { inputType: "insertCompositionText", data: "n", isComposing: true });
  s.fire("beforeinput", sink, { inputType: "insertCompositionText", data: "に", isComposing: true });
  s.mount.resolve();
  await Promise.resolve();
  assert.deepEqual(s.writes, []);
  s.fire("compositionend", sink, { data: "に" });
  s.fire("beforeinput", sink, { inputType: "insertText", data: "に" });
  await pending;
  assert.deepEqual(s.writes, [["created", "ld", "にld"]]);
});

test("plain replacement uses event data without paste normalization, and deletions preserve scalars", () => {
  assert.deepEqual(writingIntent({ inputType: "insertReplacementText", data: "  a  b " }), { kind: "text", text: "  a  b " });
  assert.deepEqual(replayText("x😀y", 3, { kind: "backspace" }), { text: "xy", offset: 1 });
  assert.deepEqual(replayText("x😀y", 1, { kind: "delete" }), { text: "xy", offset: 1 });
});

test("explicit target ranges cannot silently fall back to the live selection", () => {
  const own = {}, outside = {};
  const live = { startContainer: own, endContainer: own, startOffset: 5, endOffset: 5 };
  const document = {
    getSelection: () => ({ rangeCount: 1, getRangeAt: () => live }),
    createRange: () => ({
      selectNodeContents() {},
      setStart(node, offset) { this.startContainer = node; this.startOffset = offset; },
      setEnd(node, offset) { this.endContainer = node; this.endOffset = offset; },
      toString() { return "x".repeat(this.endOffset); },
    }),
  };
  const prose = { contains: node => node === own, ownerDocument: document };
  const explicit = { ...live, startOffset: 1, endOffset: 3 };
  assert.deepEqual(inputRange(prose, { getTargetRanges: () => [explicit] }), { start: 1, end: 3 });
  assert.deepEqual(inputRange(prose, { getTargetRanges: () => [] }), { start: 5, end: 5 });
  assert.equal(inputRange(prose, { getTargetRanges: () => [{ ...explicit, endContainer: outside }] }), null);
  assert.equal(inputRange(prose, { getTargetRanges: () => [explicit, explicit] }), null);
});

for (const operation of ["undo", "redo"]) {
  test("actual keyboard " + operation + " replays only after authoritative focus restoration", async () => {
    const s = routedWriting();
    const pending = operation === "undo" ? s.edits.undo("keyboard") : s.edits.redo();
    s.fire("beforeinput", s.source, { inputType: "insertText", data: "x" });
    s.accept();
    await s.entered.promise;
    assert.deepEqual(s.writes, []);
    s.mount.resolve();
    await pending;
    assert.deepEqual(s.writes, [["created", "ld", "xld"]]);
  });
}

test("model-cleared narration keeps the focused prose alive for immediate retyping", async () => {
  globalThis.CSS ??= { escape: value => value };
  const prose = { textContent: "" };
  const document = { activeElement: prose, querySelector: () => prose };
  let mounts = 0;
  const status = {};
  const edits = createEdits({ document, status, remount: async () => { mounts += 1; } });
  const row = { type: "visual_only", id: "source", clearedNarration: { id: "sequence" } };
  edits.attach({
    read: () => ({ writable: true, document: { activeDraft: { blocks: [row] } } }),
    edit: async () => ({ ok: true, row, caret: 0 }),
    settled: async () => {},
  });
  assert.equal((await edits.type("source", "old", "")).ok, true);
  assert.equal(mounts, 0);
  assert.equal(edits.hasRetainedInput(), false);
});

test("refused ordinary input remains copyable and does not restore focus to a stale row", async () => {
  globalThis.CSS ??= { escape: value => value };
  const field = {}, prose = { textContent: "attempted", focus() { assert.fail("must not steal focus"); } };
  const document = { activeElement: field, querySelector: () => prose };
  const status = {};
  let mounts = 0;
  const edits = createEdits({ document, status, remount: async (_model, restore) => { mounts += 1; await restore(); } });
  edits.attach({
    read: () => ({ writable: true, message: "Refused.", document: {} }),
    edit: async () => ({ ok: false, message: "Refused." }),
    settled: async () => {},
  });
  assert.equal((await edits.type("source", "old", "attempted")).ok, false);
  assert.equal(mounts, 1);
  assert.equal(document.activeElement, field);
  assert.equal(edits.hasRetainedInput(), true);
  assert.match(status.textContent, /attempted/u);
});

for (const kept of [false, true]) {
  test(`a draft read warning gives way to words held to copy (${kept ? "lock refusal" : "ordinary refusal"})`, async () => {
    globalThis.CSS ??= { escape: value => value };
    const field = {}, prose = { textContent: "hello", focus() { assert.fail("must not steal focus"); } };
    const document = { activeElement: field, querySelector: () => prose };
    const status = {};
    const edits = createEdits({ document, status, remount: async (_model, restore) => { await restore(); } });
    const message = "Refused.", draftReadWarning = "Saved Restore drafts could not be loaded.";
    edits.attach({
      read: () => ({ writable: true, message, document: {}, draftReadWarning,
        ...(kept && { kept: { instead: message, label: "Copy your words: " } }) }),
      edit: async () => ({ ok: false, message }),
      settled: async () => {},
    });
    assert.equal((await edits.type("source", "old", "hello")).ok, false);
    assert.equal(status.textContent, kept
      ? "Copy your words: hello"
      : `${message} Input not applied; copy your pending text here: hello`);
  });
}

// Simulate a route being intercepted before Playwright publishes the request,
// and unroute taking ownership of a handler that has not yet completed.
function splitRoutePage({ publishRequest = false, typeError = null, sendSplit = true, duplicateRoute = false } = {}) {
  let handler, requestResolve, pending, handled = false, routeError;
  const calls = [];
  const request = { method: () => "POST", url: () => "http://local/authoring/command",
    postDataJSON: () => ({ command: { kind: "split_row" } }) };
  const route = { request: () => request, continue: async () => {
    if (handled) throw new Error("Route is already handled!");
    await new Promise(resolve => setImmediate(resolve));
    if (handled) throw new Error("Route was taken over before continuation completed!");
    handled = true;
    calls.push("continue");
  } };
  const page = {
    route: async (_pattern, fn) => { handler = fn; },
    waitForRequest: () => publishRequest ? new Promise(resolve => { requestResolve = resolve; })
      : new Promise((_, reject) => setImmediate(() => reject(new Error("request event not published while held")))),
    unroute: async (_pattern, fn) => {
      assert.equal(fn, handler);
      calls.push("unroute");
      if (pending && !handled) handled = true;
    },
    keyboard: {
      press: async key => {
        assert.equal(key, "Tab");
        calls.push("Tab");
        if (sendSplit) {
          const tasks = [handler(route)];
          if (duplicateRoute) tasks.push(handler(route));
          pending = Promise.all(tasks).catch(error => { routeError = error; });
          requestResolve?.(request);
        }
      },
      type: async key => {
        assert.equal(key, "q");
        assert.equal(handled, false, "the split must still be held when typing");
        calls.push("q");
        if (typeError) throw typeError;
      },
    },
  };
  return { page, calls, finished: async () => { await pending; assert.equal(routeError, undefined); } };
}

test("independent split setup waits for the mounted document and restored editable focus", async () => {
  const { restoredProseReady } = await import("./90-z50-typing.seed-check.mjs");
  const expected = { rowId: "source", text: "The harbor light" };
  const prose = { isContentEditable: true, textContent: expected.text };
  const state = { save: "saved", document: {} };
  let mounted = {};
  const root = { activeElement: prose, querySelector: selector => {
    assert.equal(selector, '[data-prose="source"]');
    return prose;
  } };
  const app = { currentEdits: () => state, currentProject: () => ({ head: { document: mounted } }) };
  const ready = () => restoredProseReady(expected, app, root);
  // Matching writer receipt, DOM text and focus alone do not prove the
  // remount has completed: its final restoration can still move the caret.
  assert.equal(ready(), false);
  mounted = state.document;
  root.activeElement = {};
  assert.equal(ready(), false);
  root.activeElement = prose;
  assert.equal(ready(), true);
  prose.isContentEditable = false;
  assert.equal(ready(), false);
  prose.isContentEditable = true;
  state.save = "saving";
  assert.equal(ready(), false);
});

test("rapid-writing seed waits for async live caret readiness before native Tab", async () => {
  const { typeDuringHeldSplit } = await import("./90-z50-typing.seed-check.mjs");
  const s = splitRoutePage();
  const caret = { rowId: "row", offset: 4, text: "one two three" };
  const install = s.page.route;
  s.page.route = async (...args) => { await install(...args); s.calls.push("route"); };
  let observations = 0;
  s.page.waitForFunction = async () => assert.fail("async caret predicate must be awaited, not passed to waitForFunction");
  s.page.evaluate = async (check, target) => {
    assert.equal(check.constructor.name, "AsyncFunction");
    assert.deepEqual(target, caret);
    observations += 1;
    s.calls.push(observations === 1 ? "not-ready" : "caret");
    return observations > 1;
  };
  s.page.waitForTimeout = async ms => { assert.equal(ms, 50); s.calls.push("poll"); };
  assert.equal(await typeDuringHeldSplit(s.page, { caret }), true);
  await s.finished();
  assert.deepEqual(s.calls, ["route", "not-ready", "poll", "caret", "Tab", "q", "continue", "unroute"]);
});

test("rapid-writing seed refuses Tab when async caret readiness never arrives", async () => {
  const { typeDuringHeldSplit } = await import("./90-z50-typing.seed-check.mjs");
  const s = splitRoutePage();
  const caret = { rowId: "row", offset: 4, text: "one two three" };
  s.page.waitForFunction = async () => assert.fail("must await caret readiness");
  let observations = 0;
  s.page.evaluate = async (_check, target) => {
    assert.deepEqual(target, caret);
    observations += 1;
    return observations === 1 ? false : { mounted: false, text: "old" };
  };
  await assert.rejects(typeDuringHeldSplit(s.page, { caret, timeoutMs: 0 }), /Z50 split caret not ready.*mounted/u);
  await s.finished();
  assert.deepEqual(s.calls, ["unroute"]);
});

test("rapid-writing settle guard requires saved state, exact row count and exact split text", async () => {
  const { rapidSplitSaved } = await import("./90-z50-typing.seed-check.mjs");
  const expected = { index: 0, suffix: "two three", length: 2 };
  const blocks = [{ id: "row", text: "one" }, { id: "new", text: "qtwo three" }, { id: "after", text: "four" }];
  let state;
  const before = globalThis.z50Edits;
  globalThis.z50Edits = () => state;
  try {
    const check = (save, rows) => {
      state = { save, document: { activeDraft: { blocks: rows } } };
      return rapidSplitSaved(expected);
    };
    assert.equal(rapidSplitSaved(expected), false, "missing writer is not settled");
    assert.equal(check("saved", blocks), true);
    for (const save of ["saving", "failed", "conflict"]) assert.equal(check(save, blocks), false);
    for (const text of ["wtwo three", "two three", "qqtwo three", "qtwo three "]) {
      assert.equal(check("saved", [blocks[0], { ...blocks[1], text }, blocks[2]]), false, text);
    }
    assert.equal(check("saved", blocks.slice(0, 2)), false);
    assert.equal(check("saved", [...blocks, { id: "extra", text: "" }]), false);
    assert.equal(check("saved", [blocks[0], blocks[2], blocks[1]]), false);
  } finally {
    if (before === undefined) delete globalThis.z50Edits;
    else globalThis.z50Edits = before;
  }
});

test("rapid-writing settle polls the exact writer state without animation frames", async () => {
  const { waitForRapidSplitSaved } = await import("./90-z50-typing.seed-check.mjs");
  const expected = { index: 0, suffix: "two three", length: 2 };
  const blocks = [{ id: "row", text: "one" }, { id: "new", text: "qtwo three" }, { id: "after", text: "four" }];
  const before = globalThis.z50Edits;
  const beforeDocument = globalThis.document;
  const states = [
    { save: "saving", document: { activeDraft: { blocks } } },
    { save: "saved", document: { activeDraft: { blocks: [blocks[0], { ...blocks[1], text: "wtwo three" }, blocks[2]] } } },
    { save: "saved", document: { activeDraft: { blocks } } },
  ];
  let polls = 0, observations = 0;
  const page = {
    waitForFunction: async () => assert.fail("writer settle must not depend on page animation frames"),
    evaluate: async (predicate, arg) => {
      assert.deepEqual(arg, expected);
      globalThis.z50Edits = () => states[observations++];
      return predicate(arg);
    },
    waitForTimeout: async ms => { assert.equal(ms, 50); polls += 1; },
  };
  try {
    await waitForRapidSplitSaved(page, expected);
    assert.equal(observations, 3);
    assert.equal(polls, 2);
    // A timeout is still a failure, not a successful diagnostic readback.
    globalThis.document = { activeElement: null, visibilityState: "hidden" };
    page.evaluate = async (predicate, arg) => predicate(arg);
    for (const state of states.slice(0, 2)) {
      globalThis.z50Edits = () => state;
      await assert.rejects(waitForRapidSplitSaved(page, expected, { timeout: 0 }), error => {
        assert.match(error.message, /Z50 rapid split not settled/u);
        assert.ok(error.message.includes(`"save":"${state.save}"`));
        assert.ok(error.message.includes(`"text":"${state.document.activeDraft.blocks[1].text}"`));
        assert.match(error.message, /"visibility":"hidden"/u);
        return true;
      });
    }
  } finally {
    if (before === undefined) delete globalThis.z50Edits;
    else globalThis.z50Edits = before;
    if (beforeDocument === undefined) delete globalThis.document;
    else globalThis.document = beforeDocument;
  }
});

test("rapid-writing seed releases and drains the held route even when typing fails", async () => {
  const { typeDuringHeldSplit } = await import("./90-z50-typing.seed-check.mjs");
  const error = new Error("keyboard failed");
  const s = splitRoutePage({ publishRequest: true, typeError: error });
  await assert.rejects(typeDuringHeldSplit(s.page), error);
  await s.finished();
  assert.deepEqual(s.calls, ["Tab", "q", "continue", "unroute"]);
});


test("rapid-writing seed times out without typing when no structural POST arrives", async () => {
  const { typeDuringHeldSplit } = await import("./90-z50-typing.seed-check.mjs");
  const s = splitRoutePage({ sendSplit: false });
  await assert.rejects(typeDuringHeldSplit(s.page, { timeoutMs: 5 }), /split_row POST was not intercepted/);
  await s.finished();
  assert.deepEqual(s.calls, ["Tab", "unroute"]);
});


test("rapid-writing seed never continues the same intercepted route twice", async () => {
  const { typeDuringHeldSplit } = await import("./90-z50-typing.seed-check.mjs");
  const s = splitRoutePage({ duplicateRoute: true });
  assert.equal(await typeDuringHeldSplit(s.page), true);
  await s.finished();
  assert.deepEqual(s.calls, ["Tab", "q", "continue", "unroute"]);
});

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return { promise, resolve };
}

function setup() {
  let saved = { text: "before" }, settling = Promise.resolve(), refuse = false;
  globalThis.CSS ??= { escape: value => value };
  const prose = { isContentEditable: true, closest: selector => selector === "[data-prose]" ? prose : null };
  const trigger = { closest: () => null, focus(options) { this.focusOptions = options; document.activeElement = trigger; } };
  const document = { activeElement: prose, querySelector: selector => selector === "#trigger" ? trigger : null };
  const draws = [];
  const edits = createEdits({ document, status: {}, remount: async (head, restore) => {
    draws.push(head);
    document.activeElement = null;
    await restore();
  } });
  edits.attach({
    read: () => ({ document: saved, writable: true, undo: [{ label: "Edit narration" }], redo: [1] }),
    edit: async (_id, _before, after) => {
      if (refuse) return { ok: false };
      saved = { text: after };
      return { ok: true, row: saved };
    },
    settled: () => settling,
    visual: async () => { saved = { text: "visual" }; return { ok: true }; },
    undo: async () => { saved = { text: "before" }; return { ok: true, focus: { selector: "#trigger" } }; },
    undoAction: async () => { saved = { text: "before" }; return { ok: true, focus: { selector: "#trigger" } }; },
  });
  return { edits, document, prose, trigger, draws,
    delay() { const gate = deferred(); settling = gate.promise; return gate.resolve; },
    refuse() { refuse = true; },
    async type() { await edits.type("r", "before", "after"); },
    blur() { document.activeElement = trigger; return edits.leave(null); },
  };
}

test("pointer-opened Undo menu takes focus from dirty prose and holds its redraw until Escape", async () => {
  const handlers = {}, clicks = {};
  const s = setup();
  const document = s.document;
  const trigger = s.trigger;
  const focus = trigger.focus.bind(trigger);
  let blur;
  trigger.focus = () => {
    const leaving = document.activeElement === s.prose;
    focus();
    if (leaving) blur = s.edits.leave(null);
  };
  trigger.closest = selector => selector === "[data-undomenu]" ? trigger : null;
  trigger.contains = target => target === trigger;
  trigger.setAttribute = () => {};
  trigger.removeAttribute = () => {};
  let menu = null;
  trigger.parentElement = { append(node) {
    menu = node;
    node.remove = () => { menu = null; };
    node.contains = () => false;
  } };
  Object.assign(document, menuDom, {
    addEventListener: (name, fn) => { handlers[name] = fn; },
    removeEventListener() {},
    querySelector: selector => selector === "#next-z11-row2 [data-undomenu]" ? trigger : null,
  });
  const host = {
    ownerDocument: document,
    querySelector: selector => selector === "[data-undomenu]" ? trigger : menu,
    addEventListener: (name, fn) => { clicks[name] = fn; },
    removeEventListener() {},
  };
  const mounted = mountUndoMenu(host, s.edits, { matches: false });
  await s.type();
  // The native Undo pointerdown guard deliberately leaves prose focused.
  clicks.click({ target: trigger, detail: 1 });
  assert.equal(document.activeElement, trigger);
  await blur;
  assert.ok(menu);
  assert.deepEqual(s.draws, []);
  let prevented = false;
  handlers.keydown({ target: trigger, key: "Escape", preventDefault() { prevented = true; }, stopPropagation() {} });
  await new Promise(setImmediate);
  assert.equal(prevented, true);
  assert.equal(menu, null);
  assert.deepEqual(s.draws, [{ text: "after" }]);
  assert.equal(document.activeElement, trigger);

  // Outside dismissal removes the overlay immediately, but a press must keep
  // its mounted target until the gesture ends (including pointer cancellation).
  document.activeElement = s.prose;
  await s.type();
  clicks.click({ target: trigger, detail: 1 });
  await blur;
  handlers.pointerdown({ target: { closest: () => null }, pointerId: 3 });
  assert.equal(menu, null);
  await new Promise(setImmediate);
  assert.equal(s.draws.length, 1);
  handlers.pointercancel({ pointerId: 3 });
  await new Promise(setImmediate);
  assert.equal(s.draws.length, 2);

  // Selecting a real history step owns the redraw instead of racing blur.
  document.activeElement = s.prose;
  await s.type();
  clicks.click({ target: trigger, detail: 1 });
  await blur;
  const item = { getAttribute: () => "1", closest: selector => selector === "[data-undolist] [data-z50-steps]" ? item : null };
  clicks.click({ target: item, detail: 1 });
  await new Promise(setImmediate);
  assert.equal(menu, null);
  assert.deepEqual(s.draws, [{ text: "after" }, { text: "after" }, { text: "before" }]);
  assert.equal(document.activeElement, trigger);
  mounted.stop();
});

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

test("History focus keeps an acknowledged typing blur pending until focus departs", async () => {
  const s = setup();
  const history = { closest: selector => selector === "[data-z62-history]" ? history : null };
  await s.type();
  const release = s.edits.holdBlurRefresh();
  s.document.activeElement = history;
  await s.edits.leave(null);
  await release();
  assert.deepEqual(s.draws, [], "History stays mounted after its native click");
  s.document.activeElement = s.trigger;
  await s.edits.drainBlur();
  assert.deepEqual(s.draws, [{ text: "after" }]);
  await s.edits.drainBlur();
  assert.equal(s.draws.length, 1);
});

function historyEvents(s) {
  const events = new Map(), viewEvents = new Map(), timers = new Map();
  let timerId = 0;
  s.document.addEventListener = (name, fn) => events.set(name, fn);
  s.document.removeEventListener = name => events.delete(name);
  s.document.defaultView = {
    addEventListener: (name, fn) => viewEvents.set(name, fn),
    removeEventListener: name => viewEvents.delete(name),
    setTimeout: fn => { const id = ++timerId; timers.set(id, fn); return id; },
    clearTimeout: id => timers.delete(id),
  };
  const dispose = mountHistoryBlur(s.document, s.edits);
  const target = selector => ({ closest: value => value === selector ? {} : null });
  return { history: target("[data-z62-history]"), row2: target("[data-r32hist-btn]"),
    emit: (name, props) => events.get(name)({ isPrimary: true, button: 0, pointerId: 1, ...props }),
    blur: () => viewEvents.get("blur")(),
    async tick() {
      for (const [id, fn] of [...timers]) if (timers.delete(id)) fn();
      await new Promise(resolve => setImmediate(resolve));
    },
    dispose() { dispose(); assert.equal(events.size + viewEvents.size + timers.size, 0); },
  };
}

test("#2430 Stash preview owns its typing-blur gesture without a second page hold", async () => {
  const s = setup(), e = historyEvents(s);
  await s.type();
  // A nested picture or title is in the side panel and its enabled, marked
  // preview button has a separate mount-owned gesture hold.
  s.trigger.closest = selector => selector === "#next-side-panel" ||
    selector.includes("data-z44-preview-identity") ? s.trigger : null;
  e.emit("pointerdown", { target: s.trigger });
  const finishPreview = s.edits.holdBlurRefresh();
  await s.blur();
  e.emit("pointerup");
  e.emit("click");
  await finishPreview({ selector: "#trigger" });
  assert.deepEqual(s.draws, [{ text: "after" }], "the preview release must await the redraw, not open before a later page release");
  assert.equal(s.document.activeElement, s.trigger);
  await e.tick();
  assert.equal(s.draws.length, 1);
  e.dispose();
});

test("native History gestures defer blur through release and preserve focus until departure", async () => {
  const s = setup(), e = historyEvents(s);
  await s.type();
  e.emit("pointerdown", { target: e.history });
  s.document.activeElement = e.history;
  await s.edits.leave(null);
  e.emit("pointerup");
  e.emit("click");
  await e.tick();
  assert.deepEqual(s.draws, []);
  // A History render can briefly remove its old focused control.
  e.emit("focusout", { target: e.history, relatedTarget: null });
  await e.tick();
  assert.deepEqual(s.draws, []);
  // A native outside click also needs to finish before the deferred redraw.
  e.emit("pointerdown", { target: s.trigger });
  s.document.activeElement = s.trigger;
  e.emit("focusout", { target: e.history, relatedTarget: s.trigger });
  await e.tick();
  assert.deepEqual(s.draws, []);
  e.emit("pointerup");
  e.emit("click");
  assert.deepEqual(s.draws, []);
  await e.tick();
  assert.deepEqual(s.draws, [{ text: "after" }]);
  e.dispose();
});

test("row2 gesture releases after click, no-click release, cancellation or window blur", async () => {
  for (const end of ["click", "pointerup", "pointercancel", "blur"]) {
    const s = setup(), e = historyEvents(s);
    await s.type();
    e.emit("pointerdown", { target: e.row2 });
    await s.blur();
    e.emit("pointercancel", { pointerId: 2 });
    await e.tick();
    assert.deepEqual(s.draws, [], "unrelated pointer cannot release");
    if (end === "blur") e.blur();
    else e.emit(end);
    await e.tick();
    assert.deepEqual(s.draws, [{ text: "after" }], end);
    e.dispose();
  }
});

test("unrelated presses do not delay typing reconciliation", async () => {
  for (const props of [{ target: null }, { button: 2 }, { isPrimary: false }]) {
    const s = setup(), e = historyEvents(s);
    await s.type();
    e.emit("pointerdown", { target: e.row2, ...props });
    await s.blur();
    assert.deepEqual(s.draws, [{ text: "after" }]);
    e.dispose();
  }
});

test("#2519 a native credit label press keeps the mounted card until its click", async () => {
  const s = setup(), e = historyEvents(s);
  const credit = { closest: selector => selector === ".z32-still-credit" ? {} : null };
  await s.type();
  e.emit("pointerdown", { target: credit });
  await s.blur();
  assert.deepEqual(s.draws, [], "typing blur must not detach the pressed label before click");
  e.emit("pointerup");
  e.emit("click");
  await e.tick();
  assert.deepEqual(s.draws, [{ text: "after" }]);
  e.dispose();
});

test("#2519 independent live refresh cannot consume a credit gesture or its pending receipt", async () => {
  const s = setup(), e = historyEvents(s);
  const credit = { closest: selector => selector === ".z32-still-credit" ? {} : null };
  await s.type();
  e.emit("pointerdown", { target: credit });
  await s.blur();
  // An independent collaboration refresh is not the typing-blur refresh.
  await s.edits.refresh(() => null);
  assert.deepEqual(s.draws, [], "live refresh must not detach the native label");
  e.emit("pointerup");
  e.emit("click");
  // Native change owns its own hold before the page gesture releases.
  const finishCredit = s.edits.holdBlurRefresh({ stillCredit: true });
  await e.tick();
  await s.edits.refresh(() => null);
  assert.deepEqual(s.draws, [], "live refresh must not detach the pending receipt owner");
  await finishCredit();
  assert.deepEqual(s.draws, [{ text: "after" }]);
  e.dispose();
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

// #1839: the real writer and the real controller, against a host whose first PUT fails.
async function retriedTrim({ statuses = [503], before: change = value => value, trimmed = "r" } = {}) {
  const digestAt = n => "sha256:" + n.toString(16).padStart(64, "0");
  const pin = { researchProjectId: "research", clipId: "clip", clipVersion: 2 };
  const clip = id => ({ type: "visual_only", id, version: 1, state: "active", researchClip: pin, payload: { payloadId: id + "-p" } });
  const cardOf = id => ({ kind: "visual_only", rowId: id, placementId: id, payloadId: id + "-p" });
  const saved = { id: "d", projectId: "project", rowEditRevision: 0, activeDraft: { blocks: [
    { type: "narration", id: "n", version: 1, state: "active", text: "words" }, clip("r"), clip("sibling")] } };
  const puts = [], draws = [];
  let revision = 1, hold;
  const request = async (path, init) => {
    const body = JSON.parse(init.body);
    const answer = (value, status = 200) => ({ ok: status === 200, status, json: async () => structuredClone(value) });
    if (init.method === "PUT") {
      puts.push(body);
      const status = statuses[puts.length - 1] ?? 200;
      if (hold && status === 200) await hold;
      return status === 200 ? answer({ revision: ++revision, digest: digestAt(revision) }) : answer({}, status);
    }
    const document = body.document ?? structuredClone(saved);
    if (path === "/authoring/command") document.activeDraft.blocks[0].text = body.command.insertedText;
    else {
      document.activeDraft.blocks.find(block => block.id === body.command.clipRowId).range = [body.command.startFrame, body.command.endFrame];
      document.rowEditRevision += 1;
    }
    return answer({ ok: true, document });
  };
  const edits = createEdits({ document: { querySelector: () => null }, status: {}, remount: async () => { draws.push(edits.footage?.trimReceipt); } });
  let seen = 0, serial = 0;
  const makeWriter = () => createScriptWriter({ projectId: "project", head: { document: saved, revision, digest: digestAt(revision) },
    headers: {}, request, newId: () => "mutation-" + ++serial, onChange: () => edits.changed(),
    scheduleRetry: () => 1, cancelRetry: () => {} });
  const writer = makeWriter();
  edits.attach(writer);
  edits.subscribe(() => { if (edits.footage?.trimReceipt) seen += 1; });
  await edits.openFootage(cardOf(trimmed), true);
  const head = writer.read();
  const before = change({ saved: { enabled: true }, identity: { projectId: "project", documentId: "d", revision: head.revision,
    digest: head.digest, rowEditRevision: 0, rowId: trimmed, placementId: trimmed, payloadId: trimmed + "-p", rowVersion: 1,
    sequenceVersion: null, slotVersion: null, ...pin } });
  const command = { kind: "trim_research_clip", clipRowId: trimmed, edge: "range", startFrame: 1, endFrame: 2 };
  const drawn = draws.length;
  assert.equal(await edits.trimFootage(head, command, null, before), false);
  return { edits, writer, puts, before, command, cardOf, makeWriter, saved,
    seen: () => seen, redraws: () => draws.length - drawn,
    holdPut() { let release; hold = new Promise(resolve => { release = resolve; }); return () => { hold = null; release(); }; } };
}

test("#1839 Try again publishes the exact trim receipt once the same change is saved, with a working Undo trim", async () => {
  const f = await retriedTrim();
  assert.equal(f.writer.read().save, "failed");
  assert.equal(f.edits.footage.trimReceipt, undefined);
  const epoch = f.writer.read().undoEpoch, release = f.holdPut();
  const retry = f.edits.retrySave();
  assert.equal(f.writer.read().save, "saving");
  assert.equal(f.edits.footage.trimReceipt, undefined);
  assert.equal(f.seen(), 0);
  release();
  await retry;
  assert.equal(f.puts.length, 2);
  assert.equal(f.puts[0].clientMutationId, f.puts[1].clientMutationId);
  assert.deepEqual(f.puts[0], f.puts[1]);
  const receipt = f.edits.footage.trimReceipt, state = f.writer.read();
  assert.ok(receipt, "the acknowledged retry has a receipt");
  assert.ok(f.seen() > 0, "the open panel is told");
  assert.equal(receipt.before, f.before);
  assert.equal(receipt.command, f.command);
  assert.equal(receipt.undoToken, epoch);
  assert.deepEqual(receipt.head, { document: state.document, revision: 2, digest: state.digest });
  assert.deepEqual(state.undo, [{ label: "Trim footage" }]);
  assert.equal(f.redraws(), 0, "a retry still does not redraw the script");
  assert.equal((await f.edits.undoTrim(receipt)).ok, true);
  await f.writer.settled();
  assert.equal(f.edits.footage.trimReceipt, null);
  assert.deepEqual(f.writer.read().document.activeDraft, f.saved.activeDraft);
  assert.equal(f.puts.length, 3);
  assert.notEqual(f.puts[2].clientMutationId, f.puts[0].clientMutationId);
});

test("#1839 repeated failures wait for the save that succeeds", async () => {
  const f = await retriedTrim({ statuses: [503, 503] });
  await f.edits.retrySave();
  assert.equal(f.writer.read().save, "failed");
  assert.equal(f.edits.footage.trimReceipt, undefined);
  await f.edits.retrySave();
  assert.ok(f.edits.footage.trimReceipt);
  assert.equal(new Set(f.puts.map(put => put.clientMutationId)).size, 1);
});

test("#1839 a retried trim that no longer belongs to the open panel never shows a notice", async () => {
  const cases = {
    "closed panel": f => f.edits.closeFootage(),
    "closed and reopened on the same clip": async f => { f.edits.closeFootage(); await f.edits.openFootage(f.cardOf("r"), true); },
    "another clip": f => f.edits.openFootage(f.cardOf("sibling"), true),
    "replaced writer": f => f.edits.attach(f.makeWriter()),
    "same writer attached again": f => f.edits.attach(f.writer),
    "newer edit": async f => { await f.edits.type("n", "words", "newer"); },
    "undone before it was saved": f => f.edits.undo(),
    "disposed writer": f => f.writer.dispose(),
  };
  for (const [name, invalidate] of Object.entries(cases)) {
    for (const during of [false, true]) {
      const f = await retriedTrim(), label = name + (during ? " during the retry" : " before the retry");
      const release = during && f.holdPut(), retry = during && f.writer.retry();
      const changing = invalidate(f);
      if (during) { release(); await retry; }
      await changing;
      await f.writer.retry();
      await f.writer.settled();
      assert.ok(!f.edits.footage?.trimReceipt, label);
      assert.equal(f.seen(), 0, label);
    }
  }
});

test("#1839 a conflicting retry, an unproven basis or a presentation that is off never shows a notice", async () => {
  for (const options of [{ statuses: [503, 409] },
    { before: value => ({ ...value, identity: { ...value.identity, payloadId: "other" } }) },
    { before: value => ({ ...value, identity: { ...value.identity, revision: 9 } }) },
    { before: value => ({ ...value, saved: { enabled: false } }) }, { before: () => null }]) {
    const f = await retriedTrim(options);
    await f.edits.retrySave();
    assert.equal(f.writer.read().save, options.statuses ? "conflict" : "saved");
    assert.ok(!f.edits.footage.trimReceipt);
    assert.equal(f.seen(), 0);
  }
});

test("Footage readiness is notified only after the replacement redraw and focus restore finish", async () => {
  const entered = deferred(), finish = deferred();
  const state = { document: {}, writable: true, save: "saved" };
  const edits = createEdits({ document: {}, status: {}, remount: async () => {
    entered.resolve();
    await finish.promise;
  } });
  edits.attach({ read: () => state, settled: async () => {} });
  const observed = [];
  edits.subscribe(() => observed.push(edits.redrawing));
  const opening = edits.openFootage({ rowId: "row" });
  await entered.promise;
  assert.equal(edits.redrawing, true);
  assert.equal(observed.at(-1), true);
  finish.resolve();
  await opening;
  assert.equal(edits.redrawing, false);
  assert.equal(observed.at(-1), false);
});

test("toast Undo redraw focuses its restored control without scrolling; keyboard Undo keeps navigation", async () => {
  const s = setup();
  await s.edits.undoAction(7);
  assert.equal(s.document.activeElement, s.trigger);
  assert.deepEqual(s.trigger.focusOptions, { preventScroll: true });
  await s.edits.undo("keyboard");
  assert.equal(s.document.activeElement, s.trigger);
  assert.equal(s.trigger.focusOptions, undefined);
});

test("toolbar Undo keeps toolbar focus while keyboard Undo returns to the restored row control", async () => {
  const s = setup();
  const toolbar = { focus() { s.document.activeElement = this; } };
  s.document.activeElement = toolbar;
  const query = s.document.querySelector;
  s.document.querySelector = selector => selector === "#next-z11-row2 [data-undo]" ? toolbar : query(selector);
  await s.edits.undo("button");
  assert.equal(s.document.activeElement, toolbar);
  await s.edits.undo("keyboard");
  assert.equal(s.document.activeElement, s.trigger);
});

test("Undo key reaches history from the controller's own hidden input but not from other fields", () => {
  const handlers = {};
  let settingsOpen = false;
  const doc = { addEventListener: (name, fn) => { handlers[name] = fn; }, removeEventListener() {}, activeElement: null,
    querySelector: selector => settingsOpen && selector === ".yt-personal-settings[open]" ? {} : null };
  const calls = [];
  const targetWith = (...matches) => ({ closest: selector => selector.split(/,\s*/u).some(part => matches.includes(part)) ? {} : null });
  const sink = targetWith("input:not(.takes-tick[type=checkbox])");
  const other = targetWith("textarea");
  const editor = targetWith(".yt-editor");
  const card = targetWith(".yt-comment-card");
  const settings = targetWith("[data-acct-settings]");
  const edits = { writable: true, writingTarget: target => target === sink ? {} : null,
    undo: from => calls.push(["undo", from]), redo: () => calls.push(["redo"]) };
  mountUndoKeys(doc, edits);
  const press = (target, extra = {}) => { let prevented = false;
    handlers.keydown({ target, key: "z", ctrlKey: true, preventDefault: () => { prevented = true; }, ...extra }); return prevented; };
  assert.equal(press(sink), true);
  assert.equal(press(sink, { shiftKey: true }), true);
  assert.equal(press(other), false);
  // The YouTube presentation editor keeps its own Undo/Redo.
  assert.equal(press(editor), false);
  assert.equal(press(card), false);
  assert.equal(press(settings), false);
  settingsOpen = true;
  assert.equal(press(sink), false);
  assert.equal(press(sink, { shiftKey: true }), false);
  assert.deepEqual(calls, [["undo", "keyboard"], ["redo"]]);
});

test("locked shortcuts dispatch only the currently admitted comment inverse", () => {
  const handlers={}, calls=[];
  const doc={addEventListener:(name,fn)=>{handlers[name]=fn;},removeEventListener(){},querySelector:()=>null};
  let state={commentUndo:false,commentRedo:false};
  const edits={writable:false,state:()=>state,writingTarget:()=>null,
    undo:from=>calls.push(["undo",from]),redo:()=>calls.push(["redo"])};
  mountUndoKeys(doc,edits);
  const target={closest:()=>null};
  const press=shiftKey=>{
    let prevented=false;
    handlers.keydown({target,key:"z",ctrlKey:true,shiftKey,preventDefault:()=>{prevented=true;}});
    return prevented;
  };
  assert.equal(press(false),false);
  assert.equal(press(true),false);
  state={commentUndo:true,commentRedo:false};
  assert.equal(press(false),true);
  assert.equal(press(true),false);
  state={commentUndo:false,commentRedo:true};
  assert.equal(press(false),false);
  assert.equal(press(true),true);
  assert.deepEqual(calls,[["undo","keyboard"],["redo"]]);
});
