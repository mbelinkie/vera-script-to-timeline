/* global document, getComputedStyle, DataTransfer, InputEvent, StaticRange, CompositionEvent */
import assert from "node:assert/strict";
import { assertStatusKeepsPlace, writingPlace } from "./status-line.mjs";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { setTimeout, clearTimeout } from "node:timers";
import path from "node:path";
import { waitForAsync } from "./wait-async.mjs";
import { assertFocusRoute, assertNamedFocus } from "./z81-focus-order.mjs";

const frame = "#next-frame";
const hint = "Return: paragraph · Tab: split row · Esc: leave text";

// Fixture creation and readback go through the enrolled seed page, never /next/.
async function fixture(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status + " " + JSON.stringify(result.body));
  return result.body;
}

const undoState = next => next.locator("#next-z11-row2 [data-undo]").evaluate(button => ({
  title: button.getAttribute("title"), label: button.getAttribute("aria-label"),
  disabled: button.getAttribute("aria-disabled"), unwired: button.hasAttribute("data-z11-unwired"),
}));
const footNote = next => next.locator('#next-footer [data-zone="2"] [role="status"] .z50-foot-note').count();
// Settled: the writer is idle and its saved row holds the expected text.
const settledAs = async (next, rowId, text) => {
  await next.evaluate(async () => {
    globalThis.z50App = await import("/next/app.js");
    globalThis.z50Edits = globalThis.z50App.currentEdits;
  });
  await next.waitForFunction(({ rowId, text }) => {
    const state = globalThis.z50Edits();
    return state?.save === "saved" && state.document.activeDraft.blocks.find(block => block.id === rowId)?.text === text;
  }, { rowId, text }, { timeout: 15_000 }).catch(async error => {
    const state = await next.evaluate(rowId => {
      const state = globalThis.z50Edits();
      return state && { save: state.save, message: state.message, undo: state.undo, revision: state.revision,
        text: state.document.activeDraft.blocks.find(block => block.id === rowId)?.text.slice(-40) };
    }, rowId);
    throw new Error("Z50 not settled as " + JSON.stringify(text.slice(-40)) + ": " + JSON.stringify(state), { cause: error });
  });
};

// Slice 2: Tab, Backspace at a row's start, a pasted blank line, the ▾ menu and Redo.
const headOf = (page, id) => fixture(page, `/authoring/projects/${id}/document`);
// One structural action: wait for a new saved revision, failing with the writer's message if refused.
async function act(next, run) {
  const from = await next.evaluate(() => globalThis.z50Edits().revision);
  await run();
  await next.waitForFunction(from => {
    const state = globalThis.z50Edits();
    return state.message || state.save === "saved" && state.revision > from;
  }, from, { timeout: 15_000 });
  assert.equal(await next.evaluate(() => globalThis.z50Edits().message), "");
}
const caretAt = (next, rowId, offset) => next.evaluate(async ([rowId, offset]) => {
  const prose = document.querySelector(`[data-prose="${rowId}"]`);
  prose.focus();
  (await import("/next/z50-typing.js")).placeCaret(prose, offset);
}, [rowId, offset]);
const focusedRow = next => next.evaluate(() => document.activeElement?.getAttribute("data-prose"));
const rowIds = head => head.document.activeDraft.blocks.map(block => block.id);

// A saved writer receipt and newly rendered text can precede completion of the
// asynchronous region remount (including restoration of the Undo caret).
// Starting the next independent gesture before that point lets the remount
// steal the focus/caret we just set up for Tab.
export function restoredProseReady({ rowId, text }, app = globalThis.z50App, root = document) {
  const state = app.currentEdits();
  const prose = root.querySelector(`[data-prose="${rowId}"]`);
  return state?.save === "saved" && app.currentProject()?.head.document === state.document &&
    prose?.isContentEditable === true && prose.textContent === text && root.activeElement === prose;
}
async function waitForRestoredProse(next, rowId, text) {
  await next.waitForFunction(restoredProseReady, { rowId, text }, { timeout: 15_000 });
}

async function drainHeldRoutes(next, pattern, handler, handlers) {
  const results = await Promise.allSettled(handlers);
  await next.unroute(pattern, handler);
  const failed = results.find(result => result.status === "rejected");
  if (failed) throw failed.reason;
}

export async function typeDuringHeldSplit(next, { caret, timeoutMs = 30_000 } = {}) {
  let release, observe, timeout;
  const held = new Promise(resolve => { release = resolve; });
  const observed = new Promise(resolve => { observe = resolve; });
  let released = false;
  const pattern = "**/authoring/command";
  const handled = new WeakSet();
  const handlers = [];
  const delaySplit = route => {
    if (handled.has(route)) return;
    handled.add(route);
    const task = (async () => {
      if (route.request().method() === "POST" && route.request().postDataJSON().command?.kind === "split_row") {
        // The route itself is the observation: a separate request event may
        // not be delivered while the request is intercepted.
        observe();
        if (!released) await held;
      }
      await route.continue();
    })();
    handlers.push(task);
    return task;
  };
  await next.route(pattern, delaySplit);
  try {
    // Undo can mount its document before the PUT returns a new revision.
    // Wait for the saved writer and the same mounted document, not equal
    // revisions. Resolve the live row after installing the route. In particular,
    // waitForFunction treats an async predicate's Promise as a truthy result.
    if (caret) await waitForAsync(next, async ({ rowId, offset, text }) => {
      const { currentEdits, currentProject } = await import("/next/app.js");
      const { caretOffset, placeCaret } = await import("/next/z50-typing.js");
      const state = currentEdits();
      if (state?.save !== "saved" || !state.writable || currentProject()?.head.document !== state.document) return false;
      const row = state.document.activeDraft.blocks.find(block => block.id === rowId);
      const prose = document.querySelector(`[data-prose="${rowId}"]`);
      if (row?.text !== text || !prose?.isConnected || !prose.isContentEditable || prose.textContent !== text) return false;
      prose.focus();
      placeCaret(prose, offset);
      const selection = document.getSelection();
      return prose.isConnected && document.activeElement === prose && selection?.isCollapsed && caretOffset(prose, selection) === offset;
    }, caret, { timeout: timeoutMs }).catch(async error => {
      const actual = await next.evaluate(async ({ rowId }) => {
        const { currentEdits, currentProject } = await import("/next/app.js");
        const { caretOffset } = await import("/next/z50-typing.js");
        const state = currentEdits(), project = currentProject();
        const prose = document.querySelector(`[data-prose="${rowId}"]`);
        const selection = document.getSelection();
        return { save: state?.save, message: state?.message, revision: state?.revision,
          mountedRevision: project?.head.revision, mounted: !!state && project?.head.document === state.document,
          modelText: state?.document.activeDraft.blocks.find(block => block.id === rowId)?.text,
          connected: !!prose?.isConnected, editable: !!prose?.isContentEditable, text: prose?.textContent,
          focusedRow: document.activeElement?.getAttribute("data-prose"), collapsed: selection?.isCollapsed,
          offset: prose ? caretOffset(prose, selection) : null };
      }, caret).catch(diagnostic => ({ diagnostic: String(diagnostic) }));
      throw new Error("Z50 split caret not ready: expected " + JSON.stringify(caret) + "; actual " + JSON.stringify(actual), { cause: error });
    });
    await next.keyboard.press("Tab");
    await Promise.race([observed, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("Z50 split_row POST was not intercepted after Tab")), timeoutMs);
    })]);
    // #1775 guard mutation: in a disposable synthetic checkout, change only
    // this native q to w; run DF_NEXT_ACCEPTANCE_ONLY=z50 node --test
    // --test-concurrency=1 scripts/df-lift/next-seed.test.mjs. The exact saved
    // text check must fail with w + suffix (still expecting q + suffix).
    // Restore this line before running the clean seed and shard.
    await next.keyboard.type("q");
    return true;
  } finally {
    clearTimeout(timeout);
    released = true;
    release();
    // Do not let unroute take over a route whose continuation is still pending.
    // Drain even if a handler fails, and never suppress its error.
    await drainHeldRoutes(next, pattern, delaySplit, handlers);
  }
}

// A saved writer alone is not enough: it must contain exactly the split row
// count and the exact text from the native key, not just the expected suffix.
export function rapidSplitSaved({ index, suffix, length }) {
  const state = globalThis.z50Edits?.();
  const rows = state?.document?.activeDraft?.blocks;
  return state?.save === "saved" && rows?.length === length + 1 && rows[index + 1]?.text === "q" + suffix;
}

export async function waitForRapidSplitSaved(next, expected, { timeout = 15_000 } = {}) {
  // CI #1778 observed the exact saved row and count in the timeout diagnostic.
  // Poll via host-driven evaluate, not waitForFunction's default rAF polling:
  // the seed also owns other pages and the writer is not an animation signal.
  await waitForAsync(next, rapidSplitSaved, expected, { timeout }).catch(async error => {
    const actual = await next.evaluate(({ index }) => {
      const state = globalThis.z50Edits?.();
      const rows = state?.document?.activeDraft?.blocks;
      return { save: state?.save, message: state?.message, revision: state?.revision,
        rowCount: rows?.length, source: rows?.[index] && { id: rows[index].id, text: rows[index].text },
        split: rows?.[index + 1] && { id: rows[index + 1].id, text: rows[index + 1].text },
        focusedRow: document.activeElement?.getAttribute("data-prose"), visibility: document.visibilityState };
    }, expected).catch(diagnostic => ({ diagnostic: String(diagnostic) }));
    throw new Error("Z50 rapid split not settled: expected " + JSON.stringify({ rowCount: expected.length + 1, text: "q" + expected.suffix }) +
      "; actual " + JSON.stringify(actual), { cause: error });
  });
}

// Hold the actual structural POST until the following native key has arrived.
// Waiting for a new revision or new focus before typing would hide the race.
async function rapidWriting(next, page, copyId, row, original) {
  const at = row.tokens[2].startOffset;
  const index = rowIds(original).indexOf(row.id);
  const suffix = row.text.slice(at);
  const intercepted = await typeDuringHeldSplit(next, { caret: { rowId: row.id, offset: at, text: row.text } });
  const expected = { index, suffix, length: rowIds(original).length };
  await waitForRapidSplitSaved(next, expected);
  assert.equal(intercepted, true);
  let head = await headOf(page, copyId);
  const created = head.document.activeDraft.blocks[index + 1];
  assert.equal(created.text, "q" + suffix);
  assert.notEqual(created.id, row.id);
  assert.deepEqual(head.document.activeDraft.blocks.slice(0, index), original.document.activeDraft.blocks.slice(0, index));
  assert.deepEqual(head.document.activeDraft.blocks.slice(index + 2), original.document.activeDraft.blocks.slice(index + 1));
  await waitForAsync(next, id => document.activeElement?.getAttribute("data-prose") === id, created.id, { timeout: 30_000 });

  // Undo the typed q and immediately replace it at the restored caret.
  // No wait for revision, mount, or selection between the two keyboard actions.
  await next.keyboard.press("ControlOrMeta+z");
  await next.keyboard.type("v");
  await settledAs(next, created.id, "v" + suffix);
  head = await headOf(page, copyId);
  assert.equal(head.document.activeDraft.blocks[index + 1].text, "v" + suffix);
  assert.equal(head.document.activeDraft.blocks[index + 1].id, created.id);
  assert.deepEqual(head.document.activeDraft.blocks.slice(index + 2), original.document.activeDraft.blocks.slice(index + 1));
  await next.keyboard.press("ControlOrMeta+z");
  // The second press follows at once; it must queue behind the first Undo.
  await next.keyboard.press("ControlOrMeta+z");
  await settledAs(next, row.id, row.text);
  head = await headOf(page, copyId);
  assert.deepEqual(head.document, original.document);
  await waitForAsync(next, id => document.activeElement?.getAttribute("data-prose") === id, row.id, { timeout: 30_000 });
}

// A replacement's explicit target wins over the live caret. A target outside
// this prose must not fall back to the live caret or edit another row.
async function replacementRanges(next, page, copyId, row, original) {
  await caretAt(next, row.id, row.text.length);
  const from = await next.evaluate(() => globalThis.z50Edits().revision);
  await next.evaluate(id => {
    const prose = document.querySelector(`[data-prose="${id}"]`);
    const other = [...document.querySelectorAll("[data-prose]")].find(node => node !== prose && node.textContent.length);
    const node = document.createTreeWalker(other, 4).nextNode();
    const target = new StaticRange({ startContainer: node, endContainer: node, startOffset: 0, endOffset: 1 });
    const event = new InputEvent("beforeinput", { inputType: "insertReplacementText", data: "WRONG", bubbles: true, cancelable: true });
    Object.defineProperty(event, "getTargetRanges", { value: () => [target] });
    prose.dispatchEvent(event);
  }, row.id);
  assert.equal(await next.evaluate(() => globalThis.z50Edits().revision), from);
  assert.equal(await next.locator(`[data-prose="${row.id}"]`).textContent(), row.text);
  await next.evaluate(id => {
    const prose = document.querySelector(`[data-prose="${id}"]`);
    const node = document.createTreeWalker(prose, 4).nextNode();
    const target = new StaticRange({ startContainer: node, endContainer: node, startOffset: 0, endOffset: 1 });
    const event = new InputEvent("beforeinput", { inputType: "insertReplacementText", data: "Q", bubbles: true, cancelable: true });
    Object.defineProperty(event, "getTargetRanges", { value: () => [target] });
    prose.dispatchEvent(event);
  }, row.id);
  await settledAs(next, row.id, "Q" + row.text.slice(1));
  let head = await headOf(page, copyId);
  assert.deepEqual(head.document.activeDraft.blocks.filter(block => block.id !== row.id),
    original.document.activeDraft.blocks.filter(block => block.id !== row.id));
  await next.keyboard.press("ControlOrMeta+z");
  await settledAs(next, row.id, row.text);
  // The next gesture is a Tab: wait until the redraw after this Undo has put the caret back too.
  await waitForRestoredProse(next, row.id, row.text);
  head = await headOf(page, copyId);
  assert.deepEqual(head.document, original.document);
}

// Synthetic composition events on actual prose exercise the route while the
// real split command is held. Native OS IME remains a final acceptance check.
async function rapidComposition(next, page, copyId, row, original) {
  const at = row.tokens[2].startOffset, index = rowIds(original).indexOf(row.id);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  const pattern = "**/authoring/command";
  const handlers = [];
  const delaySplit = route => {
    const task = (async () => {
      if (route.request().method() === "POST" && route.request().postDataJSON().command?.kind === "split_row") await held;
      await route.continue();
    })();
    handlers.push(task);
    return task;
  };
  await caretAt(next, row.id, at);
  await next.route(pattern, delaySplit);
  try {
    const request = next.waitForRequest(request => request.url().endsWith("/authoring/command") &&
      request.method() === "POST" && request.postDataJSON().command?.kind === "split_row");
    await next.keyboard.press("Tab");
    await request;
    await next.evaluate(id => {
      const prose = document.querySelector(`[data-prose="${id}"]`);
      prose.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      for (const data of ["n", "に"]) prose.dispatchEvent(new InputEvent("beforeinput",
        { inputType: "insertCompositionText", data, isComposing: true, bubbles: true, cancelable: false }));
      prose.dispatchEvent(new CompositionEvent("compositionend", { data: "に", bubbles: true }));
      prose.dispatchEvent(new InputEvent("beforeinput",
        { inputType: "insertText", data: "に", bubbles: true, cancelable: true }));
    }, row.id);
  } finally {
    release();
    // Let every held continuation finish before the route is removed.
    await drainHeldRoutes(next, pattern, delaySplit, handlers);
  }
  const suffix = row.text.slice(at);
  await next.waitForFunction(({ index, suffix }) => {
    const state = globalThis.z50Edits();
    return state.save === "saved" && state.document.activeDraft.blocks[index + 1]?.text === "に" + suffix;
  }, { index, suffix }, { timeout: 15_000 });
  let head = await headOf(page, copyId);
  const created = head.document.activeDraft.blocks[index + 1];
  assert.equal(created.text, "に" + suffix);
  await next.waitForFunction(id => document.activeElement?.getAttribute("data-prose") === id, created.id);
  await next.keyboard.press("ControlOrMeta+z");
  // The second press follows at once; it must queue behind the first Undo.
  await next.keyboard.press("ControlOrMeta+z");
  await settledAs(next, row.id, row.text);
  head = await headOf(page, copyId);
  assert.deepEqual(head.document, original.document);
  await next.waitForFunction(id => document.activeElement?.getAttribute("data-prose") === id, row.id);
}

async function structural(next, page, copyId, row, original) {
  const blocks = () => original.document.activeDraft.blocks;
  const at = row.tokens[2].startOffset;
  // Tab: the words from the caret on become a new row below, focused at its start.
  await caretAt(next, row.id, at);
  await act(next, () => next.keyboard.press("Tab"));
  let head = await headOf(page, copyId);
  const index = rowIds(head).indexOf(row.id), created = head.document.activeDraft.blocks[index + 1];
  assert.equal(rowIds(head).length, blocks().length + 1);
  assert.equal(created.text, row.text.slice(at));
  await next.waitForFunction(id => document.activeElement?.getAttribute("data-prose") === id, created.id);
  assert.equal((await undoState(next)).title, "Undo Split into new row (Cmd/Ctrl+Z)");
  // Backspace straight after puts the row back exactly (r36 decision 124).
  await act(next, () => next.keyboard.press("Backspace"));
  head = await headOf(page, copyId);
  assert.deepEqual(head.document, original.document);
  await next.waitForFunction(id => document.activeElement?.getAttribute("data-prose") === id, row.id);
  assert.equal((await undoState(next)).title, "Nothing to undo in this session");

  // Split, type, then Backspace at the new row's start: a real join, as a new paragraph.
  await act(next, () => next.keyboard.press("Tab"));
  await next.waitForFunction(id => ![null, undefined, id].includes(document.activeElement?.getAttribute("data-prose")), row.id);
  await act(next, () => next.keyboard.type("q"));
  const newId = await focusedRow(next);
  await caretAt(next, newId, 0);
  await act(next, () => next.keyboard.press("Backspace"));
  head = await headOf(page, copyId);
  assert.deepEqual(rowIds(head), rowIds(original));
  const joined = head.document.activeDraft.blocks.find(block => block.id === row.id).text;
  assert.equal(joined.replace(/\s+/gu, " "), (row.text.slice(0, at) + "q" + row.text.slice(at)).replace(/\s+/gu, " "));
  assert.equal((await undoState(next)).title, "Undo Join to previous row (Cmd/Ctrl+Z)");

  // Three more genuine saved actions on the disposable copy give the menu
  // six real snapshots, without importing earlier-session prototype labels.
  await caretAt(next, row.id, joined.length);
  await act(next, () => next.keyboard.press("Enter"));
  await settledAs(next, row.id, joined + "\n");
  await act(next, () => next.keyboard.type("x"));
  await settledAs(next, row.id, joined + "\nx");
  await caretAt(next, row.id, joined.length + 1);
  await act(next, () => next.keyboard.press("Backspace"));
  await settledAs(next, row.id, joined + "x");
  head = await headOf(page, copyId);
  const afterSix = head.document;
  assert.deepEqual(await next.evaluate(() => globalThis.z50Edits().undo.map(entry => entry.label)),
    ["Split into new row", "Edit narration", "Join to previous row", "Paragraph break", "Edit narration", "Remove paragraph break"]);

  // The ▾ menu lists this session's actions, newest first; a pick undoes through it.
  const caret = next.locator("#next-z11-row2 [data-undomenu]");
  assert.equal(await caret.getAttribute("data-z11-unwired"), null);
  const priorCaret = await caret.elementHandle();
  assert.equal(await focusedRow(next), row.id);
  await caret.click();
  assert.equal(await caret.getAttribute("aria-expanded"), "true");
  assert.equal(await caret.evaluate(el => el.ownerDocument.activeElement === el), true);
  const menu = next.locator("#next-z11-row2 [data-undolist][role=menu]");
  assert.equal(await menu.getAttribute("aria-label"), "Recent actions, newest first");
  const entries = ["Undo through — newest first", "1Remove paragraph break", "2Edit narration",
    "3Paragraph break", "4Join to previous row", "5Edit narration", "6Split into new row"];
  assert.deepEqual(await menu.evaluate(list => [...list.children].map(item => item.textContent)), entries);
  assert.deepEqual(await menu.locator("[role=menuitem]").evaluateAll(items => items.map(item => item.getAttribute("data-z50-steps"))),
    ["1", "2", "3", "4", "5", "6"]);
  assert.equal(await priorCaret.evaluate(el => el.isConnected), true);
  await next.keyboard.press("ArrowDown");
  assert.equal(await menu.locator("[role=menuitem]").first().evaluate(el => el.ownerDocument.activeElement === el), true);
  await next.keyboard.press("Escape");
  // Closing releases the dirty-narration blur refresh. Verify focus on the
  // replacement trigger, not just the briefly focused old DOM node.
  await next.waitForFunction(el => !el.isConnected && document.activeElement?.hasAttribute("data-undomenu"), priorCaret);
  await priorCaret.dispose();
  assert.equal(await menu.count(), 0);
  assert.equal(await caret.evaluate(el => el.ownerDocument.activeElement === el), true);
  await caret.click();
  assert.deepEqual(await menu.evaluate(list => [...list.children].map(item => item.textContent)), entries);
  await act(next, () => menu.locator("[role=menuitem]").nth(5).click());
  head = await headOf(page, copyId);
  assert.deepEqual(head.document, original.document);
  assert.equal(await next.locator("#next-z11-row2 [data-undolist]").count(), 0);
  assert.equal((await undoState(next)).title, "Nothing to undo in this session");

  // Cmd/Ctrl+Shift+Z: Redo returns to before the pick in one step.
  await act(next, () => next.keyboard.press("ControlOrMeta+Shift+z"));
  head = await headOf(page, copyId);
  assert.deepEqual(head.document, afterSix);
  assert.equal((await undoState(next)).title, "Undo Split into new row (Cmd/Ctrl+Z)");

  // A pasted blank line starts a new row; one line break stays a paragraph break.
  await caretAt(next, row.id, 0);
  await act(next, () => next.evaluate(id => {
    const data = new DataTransfer();
    data.setData("text/plain", "Fog first.\n\nThen light\nagain. ");
    document.querySelector(`[data-prose="${id}"]`).dispatchEvent(new InputEvent("beforeinput",
      { inputType: "insertFromPaste", dataTransfer: data, bubbles: true, cancelable: true }));
  }, row.id));
  head = await headOf(page, copyId);
  const pasted = head.document.activeDraft.blocks;
  const first = pasted.findIndex(block => block.id === row.id);
  assert.equal(pasted.length, afterSix.activeDraft.blocks.length + 1);
  assert.equal(pasted[first].text, "Fog first.");
  assert.ok(pasted[first + 1].text.startsWith("Then light\nagain."));
  assert.equal((await undoState(next)).title, "Undo Paste as 2 rows (Cmd/Ctrl+Z)");
  await next.waitForFunction(id => document.activeElement?.getAttribute("data-prose") === id, pasted[first + 1].id);
}

// Use a separate tab of the disposable copy: terminal conflict must not
// contaminate the original seed or allow a stale tab to overwrite the head.
async function saveIntegrity(next, page, origin, copyId) {
  const probe = await next.context().newPage();
  const path = `/authoring/projects/${copyId}/document`;
  const pattern = "**" + path;
  try {
    await probe.goto(origin + "/next/?project=" + copyId);
    await probe.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    let head = await headOf(page, copyId);
    const row = head.document.activeDraft.blocks.find(block => block.type === "narration" &&
      block.state === "active" && !block.plainDirection && block.text.length > 20);
    assert.ok(row, "eligible ordinary narration for save fault");
    const puts = [];
    let committed;
    const loseReceipt = async route => {
      if (route.request().method() !== "PUT") return route.continue();
      puts.push(route.request().postDataJSON());
      if (puts.length !== 1) return route.continue();
      // The server really commits the first request; only its reply is lost.
      // route.fetch() is not a browser fetch, so it lacks the Sec-Fetch-Site the browser adds itself.
      const receipt = await route.fetch({ headers: { ...await route.request().allHeaders(), "sec-fetch-site": "same-origin" } });
      assert.ok(receipt.ok(), "initial real PUT must succeed");
      committed = await receipt.json();
      await route.abort("failed");
    };
    await probe.route(pattern, loseReceipt);
    await caretAt(probe, row.id, row.text.length);
    await probe.keyboard.insertText(" retry");
    await settledAs(probe, row.id, row.text + " retry");
    await probe.unroute(pattern, loseReceipt);
    assert.equal(puts.length, 2, "one idle retry, without another edit");
    assert.deepEqual(puts[1], puts[0], "exact mutation identity, revision and document");
    head = await headOf(page, copyId);
    assert.equal(head.revision, committed.revision, "replay must not advance the server twice");
    assert.deepEqual(head.document, puts[0].document);

    // Another enrolled tab advances the real head before the stale writer saves.
    const external = await fixture(page, "/authoring/command", "POST", { document: head.document,
      command: { kind: "edit_narration_text", rowId: row.id, startOffset: row.text.length + 6,
        endOffset: row.text.length + 6, insertedText: " external", editId: randomUUID() } });
    assert.equal(external.ok, true);
    await fixture(page, path, "PUT", { expectedRevision: head.revision, clientMutationId: randomUUID(), document: external.document });
    const advanced = await headOf(page, copyId);
    const conflictPuts = [], conflictCommands = [];
    await probe.route(pattern, route => {
      if (route.request().method() === "PUT") conflictPuts.push(route.request().postDataJSON());
      return route.continue();
    });
    await probe.route("**/authoring/command", route => {
      if (route.request().method() === "POST") conflictCommands.push(route.request().postDataJSON());
      return route.continue();
    });
    await probe.keyboard.insertText(" stale");
    await probe.waitForFunction(() => globalThis.z50Edits()?.save === "conflict");
    assert.equal(await probe.evaluate(() => globalThis.z50Edits().writable), false);
    assert.equal(await probe.evaluate(() => !globalThis.dispatchEvent(new globalThis.Event("beforeunload", { cancelable: true }))), true);
    await probe.keyboard.insertText(" refused");
    await probe.keyboard.press("ControlOrMeta+z");
    await probe.keyboard.press("ControlOrMeta+Shift+z");
    await probe.waitForTimeout(1500); // exceed the one-second idle retry interval
    assert.equal(conflictPuts.length, 1);
    assert.equal(conflictCommands.length, 1);
    assert.deepEqual(await headOf(page, copyId), advanced);
  } finally {
    await probe.close({ runBeforeUnload: false });
  }
}

// A narration row the model can clear to a visual-only row: several plain still
// pictures, no notes or footage. Research stills cannot become standalone visual-only
// pictures (the schema refuses them), so the seeded copy swaps them for plain stills.
const clearable = block => block.type === "narration" &&
  block.state === "active" && !block.plainDirection && block.text &&
  !block.attachedFootage && !block.notes?.length && !block.overlayEvents?.length &&
  !block.annotations?.length && !block.performanceBeats?.length &&
  block.primaryVisualSequence?.slots.filter(slot => slot.kind === "content" &&
    slot.payload.kind === "visual" && slot.payload.pictureKind === "image").length >= 2 &&
  block.primaryVisualSequence.slots.every(slot => slot.kind !== "content" ||
    slot.playoutPolicy === "match_structural_interval" &&
    (slot.payload.kind === "visual" && slot.payload.pictureKind === "image" ||
     slot.payload.kind === "on_camera" && slot.payload.presenterChoiceId === null));
const plainStills = block => {
  for (const slot of block.primaryVisualSequence.slots) {
    if (slot.kind === "content" && slot.payload.kind === "visual") {
      delete slot.payload.researchStill;
      delete slot.payload.showResearchStillCredit;
    }
  }
};
// D135: only model-cleared narration may be restored by text. While the
// original editor is focused, the host's actual command retains picture IDs.
// After a remount this visual-only row has no prose mount; Undo still restores
// its exact original document, but a new editable visual-only UI is not added.
async function clearedWriting(next, page, origin, copyId) {
  const probe = await next.context().newPage();
  try {
    const original = await headOf(page, copyId);
    const row = original.document.activeDraft.blocks.find(clearable);
    assert.ok(row, "seed needs a model-eligible multi-picture narration row");
    await probe.goto(origin + "/next/?project=" + copyId);
    await probe.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    await probe.evaluate(async id => {
      globalThis.z50Edits = (await import("/next/app.js")).currentEdits;
      const prose = document.querySelector(`[data-prose="${id}"]`);
      prose.focus();
      const range = document.createRange();
      range.selectNodeContents(prose);
      document.getSelection().removeAllRanges();
      document.getSelection().addRange(range);
    }, row.id);
    await probe.keyboard.press("Backspace");
    await probe.waitForFunction(id => {
      const state = globalThis.z50Edits();
      const row = state.document.activeDraft.blocks.find(block => block.id === id);
      return state.save === "saved" && row.type === "visual_only" && !!row.clearedNarration;
    }, row.id);
    const cleared = await headOf(page, copyId);
    const clearedRow = cleared.document.activeDraft.blocks.find(block => block.id === row.id);
    assert.equal(await focusedRow(probe), row.id);
    await probe.keyboard.insertText("New narration");
    await settledAs(probe, row.id, "New narration");
    const restored = await headOf(page, copyId);
    const restoredRow = restored.document.activeDraft.blocks.find(block => block.id === row.id);
    assert.equal(restoredRow.type, "narration");
    assert.deepEqual(restoredRow.unattachedVisuals.map(visual => [visual.slotId, visual.payload.payloadId]),
      clearedRow.clearedNarration.slots.map(slot => [slot.id, slot.visualId]));
    assert.deepEqual(restored.document.activeDraft.blocks.filter(block => block.id !== row.id),
      original.document.activeDraft.blocks.filter(block => block.id !== row.id));
    await act(probe, () => probe.locator("#next-z11-row2 [data-undo]").click());
    assert.deepEqual((await headOf(page, copyId)).document, cleared.document);
    await probe.waitForFunction(id => !document.querySelector(`[data-prose="${id}"]`), row.id);
    await act(probe, () => probe.locator("#next-z11-row2 [data-undo]").click());
    assert.deepEqual((await headOf(page, copyId)).document, original.document);
  } finally {
    await probe.close({ runBeforeUnload: false });
  }
}

// DF-61: a real accepted command followed by a held PUT, injected ordinary
// failure, and the same PUT retried against the actual isolated host.
async function verifySaveRecovery({ next, page, origin, saved: seed, evidence }, viewport, size) {
  const copyId = randomUUID();
  const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
  copy.id = randomUUID();
  await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
    clientRequestId: randomUUID(), document: copy });
  const original = await headOf(page, copyId);
  const row = original.document.activeDraft.blocks.find(block => block.type === "narration" &&
    !block.plainDirection && block.text.length > 20);
  assert.ok(row);
  let text = row.text + " syncprobe";
  await next.setViewportSize(size);
  await next.goto(origin + "/next/?project=" + copyId);
  await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  const header = next.locator("#next-z10-header [data-topline1]");
  const retry = header.locator("[data-sync-retry]");
  const prose = next.locator(`[data-prose="${row.id}"]`);
  const target = origin + "/authoring/projects/" + copyId + "/document";
  const attempts = [];
  const gates = Array.from({ length: 3 }, () => Promise.withResolvers());
  const entered = Array.from({ length: 4 }, () => Promise.withResolvers());
  const handler = async route => {
    if (route.request().method() !== "PUT") return route.continue();
    const index = attempts.push(route.request().postDataJSON()) - 1;
    if (index < entered.length) entered[index].resolve();
    if (index < gates.length) await gates[index].promise;
    if (index < 2) return route.fulfill({ status: 503, contentType: "application/json", body: "{}" });
    if (index > 3) return route.abort();
    return route.continue();
  };
  const snapshot = async (save, label, retryCount) => {
    await waitForAsync(next, async ({ save, label }) => {
      const state = (await import("/next/app.js")).currentEdits();
      return state?.save === save &&
        document.querySelector("#next-z10-header [data-sync]")?.textContent === label;
    }, { save, label }, { timeout: 10_000 });
    assert.equal(await header.getAttribute("data-df-variant"), viewport);
    assert.equal(await retry.count(), retryCount);
    assert.equal(await header.locator("[data-sync]").getAttribute("role"), "status");
    const dotColor = await header.locator("[data-sync]").evaluate(status =>
      getComputedStyle(status.parentElement.querySelector(':scope > [aria-hidden="true"]')).backgroundColor);
    assert.equal(dotColor, { saved: "rgb(111, 191, 138)", saving: "rgb(58, 65, 75)", failed: "rgb(224, 122, 122)" }[save],
      "DF-61 " + save + " dot at " + viewport);
    assert.equal(await prose.textContent(), save === "saved" && attempts.length === 0 ? row.text : text);
    return { ...await next.evaluate(async () => {
      const state = (await import("/next/app.js")).currentEdits();
      return { save: state.save, revision: state.revision, digest: state.digest, message: state.message };
    }), dotColor };
  };
  const capture = name => header.screenshot({ path: path.join(evidence, "df61-" + viewport + "-" + name + ".png"), timeout: 3000 });
  // Bound a route-entry wait independently of the writer's timeout.
  const enteredPut = async index => {
    let timer;
    try {
      await Promise.race([entered[index].promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("DF-61 PUT did not enter: " + index)), 8000);
      })]);
    } finally { clearTimeout(timer); }
  };
  const records = {};
  await next.route(target, handler);
  try {
    records.initial = await snapshot("saved", "Saved", 0);
    assert.equal(records.initial.revision, original.revision);
    assert.equal(records.initial.digest, original.digest);
    await caretAt(next, row.id, row.text.length);
    await next.keyboard.insertText(" syncprobe");
    await enteredPut(0);
    records.held = await snapshot("saving", "Saving…", 0);
    // #1768: the real failed save below shows its message without moving the writer.
    await assertStatusKeepsPlace(next, "Script typing at " + viewport);
    const place = await writingPlace(next);
    assert.equal(records.held.revision, original.revision);
    assert.equal(attempts[0].expectedRevision, original.revision);
    assert.ok(attempts[0].clientMutationId);
    assert.equal(attempts[0].document.activeDraft.blocks.find(b => b.id === row.id).text, text);
    assert.deepEqual(await headOf(page, copyId), original, "held PUT has not committed");
    await capture("held");
    // A screenshot alone cannot prove the request was still held.
    await snapshot("saving", "Saving…", 0);
    gates[0].resolve();
    records.failed = await snapshot("failed", "Sync failed", 1);
    assert.equal(await next.locator("#next-status").innerText(), records.failed.message);
    assert.deepEqual(await writingPlace(next), place, "a failed save keeps the caret and scroll position");
    assert.match(records.failed.message, /unsaved changes are still here/i);
    assert.equal(records.failed.revision, original.revision);
    assert.deepEqual(await headOf(page, copyId), original, "failed PUT has not committed");
    assert.equal(await retry.textContent(), "Try again");
    assert.equal(await retry.getAttribute("aria-disabled"), null);
    // Observe actual DOM transitions, including transient changes between polls.
    await header.evaluate(el => {
      const label = el.querySelector("[data-sync] span");
      const button = el.querySelector("[data-sync-retry]");
      const status = document.querySelector("#next-status");
      const changes = [];
      const observer = new globalThis.MutationObserver(records => changes.push(...records));
      observer.observe(el, { childList: true, subtree: true });
      observer.observe(status, { childList: true });
      globalThis.df61Sticky = { label, button, status, changes, observer };
    });
    await capture("failed");
    // Wait for the scheduled retry before typing, proving it works without
    // another edit. Both edits during the held replay must retain failure.
    await enteredPut(1);
    await snapshot("failed", "Sync failed", 1);
    text += " more";
    await next.keyboard.insertText(" more");
    await waitForAsync(next, async ({ rowId, text }) =>
      (await import("/next/app.js")).currentEdits().document.activeDraft.blocks.find(b => b.id === rowId)?.text === text,
    { rowId: row.id, text }, { timeout: 8000 });
    records.automaticHeld = await snapshot("failed", "Sync failed", 1);
    assert.deepEqual(attempts[1], attempts[0]);
    text += " again";
    await next.keyboard.insertText(" again");
    await waitForAsync(next, async ({ rowId, text }) =>
      (await import("/next/app.js")).currentEdits().document.activeDraft.blocks.find(b => b.id === rowId)?.text === text,
    { rowId: row.id, text }, { timeout: 8000 });
    await snapshot("failed", "Sync failed", 1);
    const messagesBeforeFailure = await next.evaluate(() => {
      const { status, observer, changes } = globalThis.df61Sticky;
      changes.push(...observer.takeRecords());
      return changes.filter(r => r.target === status).length;
    });
    const failedResponse = next.waitForResponse(response => response.url() === target &&
      response.request().method() === "PUT" && response.status() === 503);
    gates[1].resolve();
    await (await failedResponse).finished();
    // Wait for the failed replay's notification, not just a still-failed label.
    await next.waitForFunction(before => {
      const { status, changes } = globalThis.df61Sticky;
      return changes.filter(r => r.target === status).length > before;
    }, messagesBeforeFailure);
    await snapshot("failed", "Sync failed", 1);
    const sticky = await header.evaluate(el => {
      const { label, button, status, changes, observer } = globalThis.df61Sticky;
      changes.push(...observer.takeRecords());
      observer.disconnect();
      return { same: el.querySelector("[data-sync-retry]") === button,
        labels: changes.filter(r => r.target === label).flatMap(r => Array.from(r.addedNodes, n => n.textContent)),
        messages: changes.filter(r => r.target === status).map(r => Array.from(r.addedNodes, n => n.textContent).join("")),
        removed: changes.some(r => Array.from(r.removedNodes).some(n => n === button || n.contains?.(button))) };
    });
    assert.equal(sticky.same, true);
    assert.equal(sticky.removed, false);
    assert.ok(sticky.labels.every(label => label === "Sync failed"), JSON.stringify(sticky));
    assert.ok(sticky.messages.length && sticky.messages.every(message => message === records.failed.message), JSON.stringify(sticky));
    records.sticky = sticky;
    assert.equal(await next.locator("#next-status").innerText(), records.failed.message);
    assert.deepEqual(await headOf(page, copyId), original);
    // Native keyboard navigation establishes focus-visible, not merely focus().
    await retry.focus();
    await next.keyboard.press("Shift+Tab");
    await next.keyboard.press("Tab");
    const ring = await retry.evaluate(button => {
      const css = getComputedStyle(button);
      return { focused: button === document.activeElement && button.matches(":focus-visible"),
        style: css.outlineStyle, width: css.outlineWidth, offset: css.outlineOffset, color: css.outlineColor };
    });
    assert.deepEqual(ring, { focused: true, style: "solid", width: "2px", offset: "2px", color: "rgb(196, 155, 80)" });
    records.ring = ring;
    await capture("retry-focus");
    await next.keyboard.press("Enter");
    await enteredPut(2);
    records.retrying = await snapshot("saving", "Saving…", 0);
    assert.equal(await header.locator("[data-sync]").evaluate(status => document.activeElement === status), true,
      "keyboard focus remains at the status during retry");
    assert.deepEqual(attempts[2], attempts[0], "retry reuses exact mutation ID, expected revision and body");
    assert.deepEqual(await headOf(page, copyId), original, "retry still held");
    gates[2].resolve();
    await enteredPut(3);
    await settledAs(next, row.id, text);
    records.recovered = await snapshot("saved", "Saved", 0);
    assert.equal(records.recovered.message, "");
    assert.equal(await next.locator("#next-status").innerText(), "");
    assert.equal(attempts.length, 4);
    assert.equal(attempts[3].expectedRevision, original.revision + 1);
    assert.notEqual(attempts[3].clientMutationId, attempts[0].clientMutationId);
    assert.equal(attempts[3].document.activeDraft.blocks.find(b => b.id === row.id).text, text);
    const head = await headOf(page, copyId);
    assert.equal(head.revision, original.revision + 2);
    assert.equal(head.revision, records.recovered.revision);
    assert.equal(head.digest, records.recovered.digest);
    assert.deepEqual(head.document, attempts[3].document);
    await capture("recovered");
    await next.reload();
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    records.reloaded = await snapshot("saved", "Saved", 0);
    assert.equal(records.reloaded.revision, head.revision);
    assert.equal(records.reloaded.digest, head.digest);
    assert.deepEqual(await headOf(page, copyId), head);
    const receipt = { viewport, copyId, records, attempts: attempts.length,
      mutationId: attempts[0].clientMutationId, text };
    await writeFile(path.join(evidence, "df61-" + viewport + ".json"),
      JSON.stringify(receipt, null, 2) + "\n");
    console.log("DF-61 verified live recovery:", JSON.stringify(receipt));
  } finally {
    for (const gate of gates) gate.resolve();
    await next.unroute(target, handler);
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  }
}

// #2033: every save used to add the whole script to its comments' saved history, which has a
// size limit. The sample reached it on the 21st save and then no save was ever accepted again.
const longScriptSaves = 26;
async function verifyLongScriptKeepsSaving({ next, page, origin, saved: seed, people }) {
  const copyId = randomUUID();
  const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
  copy.id = randomUUID();
  await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
    clientRequestId: randomUUID(), document: copy });
  const { bearer, actorId } = Object.values(people)[0];
  await fixture(page, `/authoring/projects/${copyId}/members/${actorId}`, "PATCH", { role: "editor" });
  const comments = async (pathname, body) => {
    const response = await fetch(`${origin}/v1/projects/${copyId}/comments${pathname}`, { method: body ? "POST" : "GET",
      headers: { Authorization: bearer, ...(body && { "Content-Type": "application/json" }) }, body: body && JSON.stringify(body) });
    assert.ok(response.ok, "comments " + response.status);
    return await response.json();
  };
  const plain = copy.activeDraft.blocks.filter(block => block.type === "narration" && !block.plainDirection && block.text.length > 20);
  const anchor = { kind: "block", blockId: plain[0].id };
  await comments("/operations", { expectedCommentRevision: 0, clientMutationId: randomUUID(), operation: { kind: "create",
    threadId: randomUUID(), messageId: randomUUID(), body: "Still here", mentionActorIds: [], anchor,
    anchorCapture: { projectId: copyId, documentRevision: 0, anchor } } });
  const { postedAt } = (await comments("")).threads[0].messages[0];
  assert.ok(postedAt);

  await next.setViewportSize({ width: 1280, height: 800 });
  await next.goto(origin + "/next/?project=" + copyId);
  await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  await next.evaluate(async () => { globalThis.z50Edits = (await import("/next/app.js")).currentEdits; });
  const typed = [];
  for (let save = 0; save < longScriptSaves; save++) {
    const row = plain[save % plain.length].id;
    if (save % 6 === 4) {
      await caretAt(next, row, 6);
      await act(next, () => next.keyboard.press("Tab"));
    } else if (save % 6 === 5) {
      await act(next, () => next.locator("#next-z11-row2 [data-undo]").click());
    } else {
      const word = " saved" + save;
      const end = await next.evaluate(id => globalThis.z50Edits().document.activeDraft.blocks.find(block => block.id === id).text.length, row);
      await caretAt(next, row, end);
      await act(next, () => next.keyboard.insertText(word));
      typed.push(word);
    }
    await next.waitForFunction(() => globalThis.z50Edits().save === "saved" && !document.querySelector("[data-sync-retry]"));
  }
  const words = () => next.locator("#z20-script [data-prose]").evaluateAll(rows => rows.map(row => row.textContent));
  const written = await words();
  for (const word of typed) assert.ok(written.some(text => text.includes(word)), "typed" + word);
  await next.reload();
  await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  assert.deepEqual(await words(), written, "every word is there after a reload");
  assert.ok((await headOf(page, copyId)).revision >= longScriptSaves);
  const kept = (await comments("")).threads[0].messages[0];
  assert.deepEqual([kept.body, kept.postedAt], ["Still here", postedAt]);
}

export default {
  id: "z50-typing",
  async afterLoad({ next, saved, viewport, readSaved, reload }) {
    // The seeded session is an enrolled local Producer: Undo is wired and starts empty.
    assert.deepEqual(await undoState(next), { title: "Nothing to undo in this session",
      label: "Nothing to undo in this session", disabled: "true", unwired: false });
    assert.ok(await next.locator("#z20-script [data-prose][contenteditable=true]").count() > 0);
    assert.equal(await footNote(next), 0);
    const keyboardReceipt = () => next.evaluate(async () => {
      const { document, undo, revision, save } = (await import("/next/app.js")).currentEdits();
      return { document, undo, revision, save };
    });
    const beforeKeyboard = await keyboardReceipt();
    assert.equal(beforeKeyboard.save, "saved");
    const blocks = saved.document.activeDraft.blocks;
    const row = blocks[blocks.findIndex(block => block.type === "section") + 1];
    assert.equal(row.type, "narration");
    const words = row.text.replace(/\[[^\]]*\]/gu, " ").trim().split(/\s+/u);
    const opening = words.slice(0, 5).join(" ").replace(/[.,;:]+$/u, "") + (words.length > 5 ? "…" : "");
    const band = next.locator('[data-z20-block="' + row.id + '"]');
    const prose = { locator: band.locator("[data-prose]"), role: "textbox",
      name: "Narration, editable: " + opening, outline: true };
    await next.mouse.move(1, 1);
    await assertFocusRoute(next, [
      { locator: band.locator("[data-cmt-addrow]"), role: "button",
        name: "Start a discussion on the whole row “" + opening + "”", outline: true },
      prose,
    ], "Z50 narration entry " + viewport + (reload ? " reload" : " initial"));
    // Return to prose by Tab from the comment button. Never Tab from prose:
    // that is D114's split-row command, already covered on a separate copy.
    await next.keyboard.press("Tab");
    await assertNamedFocus(next, prose, "Z50 editable narration");
    assert.equal(await next.locator("#next-footer .z50-foot-note").textContent(), hint);
    await next.keyboard.press("Escape");
    await next.locator("#next-footer .z50-foot-note").waitFor({ state: "detached" });
    // r36 decision 140: Escape moves to the row's first visual, so Tab continues there.
    const firstVisual = `[data-z20-block="${row.id}"] [data-slot]`;
    assert.equal(await next.locator(firstVisual).first().evaluate(element =>
      element === document.activeElement && getComputedStyle(element).outlineStyle), "solid");
    assert.deepEqual(await keyboardReceipt(), beforeKeyboard, "reverse Tab and Escape leave writer state and undo unchanged");
    assert.deepEqual(await readSaved(), saved, "navigating into and out of narration changes no saved receipt");
  },
  // Typing writes, so it runs on a copy of the seeded script; the seed itself stays unchanged.
  async afterStates(context) {
    const { next, page, origin, saved: seed } = context;
    for (const [viewport, size] of Object.entries({
      "1280x800": { width: 1280, height: 800 }, "1024x768": { width: 1024, height: 768 },
    })) await verifySaveRecovery(context, viewport, size);
    await verifyLongScriptKeepsSaving(context);
    const unchanged = await headOf(page, seed.document.projectId);
    assert.equal(unchanged.revision, seed.revision, "DF-61 copies leave the enrolled seed revision unchanged");
    assert.equal(unchanged.digest, seed.digest);
    assert.deepEqual(unchanged.document, seed.document);
    const copyId = randomUUID();
    const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
    copy.id = randomUUID();
    // Make one multi-picture row clearable (see `clearable`), as the D135 check needs.
    const eligible = copy.activeDraft.blocks.find(clearable);
    if (eligible) plainStills(eligible);
    await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
      clientRequestId: randomUUID(), document: copy });
    const original = await fixture(page, `/authoring/projects/${copyId}/document`);
    const row = original.document.activeDraft.blocks.find(block => block.type === "narration" &&
      !block.plainDirection && block.text.length > 20);
    await next.setViewportSize({ width: 1280, height: 800 });
    await next.goto(origin + "/next/?project=" + copyId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    const prose = next.locator(`[data-prose="${row.id}"]`);
    assert.match(await prose.getAttribute("aria-label"), /^Narration, editable: ./u);

    // A newly opened session on the copy has no actionable earlier history.
    assert.equal((await undoState(next)).disabled, "true");
    const undoCaret = next.locator("#next-z11-row2 [data-undomenu]");
    await undoCaret.click();
    const emptyMenu = next.locator("#next-z11-row2 [data-undolist]");
    assert.deepEqual(await emptyMenu.evaluate(list => [...list.children].map(item => item.textContent)),
      ["Undo through — newest first"]);
    assert.equal(await emptyMenu.locator("[role=menuitem]").count(), 0);
    await next.keyboard.press("Escape");
    assert.equal(await emptyMenu.count(), 0);

    // Focus: r36's ring and the footer's keyboard note.
    await prose.focus();
    await prose.evaluate(el => {
      const range = el.ownerDocument.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      el.ownerDocument.getSelection().removeAllRanges();
      el.ownerDocument.getSelection().addRange(range);
    });
    assert.equal(await footNote(next), 1);
    assert.equal(await next.locator("#next-footer .z50-foot-note").textContent(), hint);
    assert.deepEqual(await prose.evaluate(el => {
      const style = getComputedStyle(el);
      return [style.outlineStyle, style.outlineWidth, style.outlineColor, style.outlineOffset];
    }), ["solid", "2px", "rgb(184, 147, 63)", "3px"]);

    // Typing: one saved edit, and one Undo step for the word.
    await next.keyboard.type(" ahoy");
    await settledAs(next, row.id, row.text + " ahoy");
    let head = await fixture(page, `/authoring/projects/${copyId}/document`);
    const text = () => head.document.activeDraft.blocks.find(block => block.id === row.id).text;
    assert.equal(text(), row.text + " ahoy");
    assert.ok(head.revision > original.revision);
    assert.equal(await prose.textContent(), row.text + " ahoy");
    assert.deepEqual(await undoState(next), { title: "Undo Edit narration (Cmd/Ctrl+Z)",
      label: "Undo Edit narration (Cmd/Ctrl+Z)", disabled: "false", unwired: false });

    // Return is a paragraph break in the saved text.
    await next.waitForTimeout(1100);
    await next.keyboard.press("Enter");
    await next.keyboard.type("x");
    await settledAs(next, row.id, row.text + " ahoy\nx");
    head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.equal(text(), row.text + " ahoy\nx");

    // Esc leaves the text; the page redraws from the saved document.
    await next.keyboard.press("Escape");
    await next.locator("#next-footer .z50-foot-note").waitFor({ state: "detached" });
    await next.waitForFunction(id => !document.activeElement?.closest?.(`[data-prose="${id}"]`), row.id);
    // The redraw hands focus to the same row's first visual, never to the top of the page.
    await waitForAsync(next, async id => {
      const { currentEdits } = await import("/next/app.js");
      // The ⋯ comes first in the page, but only stands in for a row with no visual.
      const row = `[data-z20-block="${id}"] `;
      return currentEdits().save === "saved" && document.activeElement ===
        (document.querySelector(row + "[data-slot]") ?? document.querySelector(row + "[data-rowmenu]"));
    }, row.id, { timeout: 15_000 });
    // Redrawn from the saved document: the typed word has its own token.
    const last = head.document.activeDraft.blocks.find(block => block.id === row.id).tokens.at(-1);
    assert.equal(last.value,"x");
    await waitForAsync(next, async ({id,last}) => {
      const { locateWord } = await import("/next/narration-region.js");
      const point = locateWord(document.querySelector(`[data-prose="${id}"]`),last.id);
      return point?.node.data.slice(point.offset) === "x";
    }, {id:row.id,last}, {timeout:15_000});
    assert.equal(await next.locator(`[data-prose="${row.id}"]`).textContent(), row.text + " ahoy\nx");

    // Undo from the button: "x" goes; focus stays on Undo, which now names the break.
    await next.locator("#next-z11-row2 [data-undo]").click();
    await settledAs(next, row.id, row.text + " ahoy\n");
    head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.equal(text(), row.text + " ahoy\n");
    await next.waitForFunction(() => document.activeElement?.hasAttribute("data-undo"), null, { timeout: 15_000 });
    assert.equal((await undoState(next)).title, "Undo Paragraph break (Cmd/Ctrl+Z)");

    // Undo from the keyboard: the break, then the word, back to the exact original.
    await next.keyboard.press("ControlOrMeta+z");
    await settledAs(next, row.id, row.text + " ahoy");
    await waitForRestoredProse(next, row.id, row.text + " ahoy");
    await next.keyboard.press("ControlOrMeta+z");
    await settledAs(next, row.id, row.text);
    await waitForRestoredProse(next, row.id, row.text);
    head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.deepEqual(head.document, original.document);
    assert.equal(await next.locator(`[data-prose="${row.id}"]`).textContent(), row.text);
    assert.equal((await undoState(next)).title, "Nothing to undo in this session");
    assert.equal((await undoState(next)).disabled, "true");
    await rapidWriting(next, page, copyId, row, original);
    await replacementRanges(next, page, copyId, row, original);
    await rapidComposition(next, page, copyId, row, original);
    await structural(next, page, copyId, row, original);
    await clearedWriting(next, page, origin, copyId);
    await saveIntegrity(next, page, origin, copyId);
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  },
};
