/* global document, getComputedStyle, DataTransfer, InputEvent */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { setTimeout, clearTimeout } from "node:timers";
import path from "node:path";
import { waitForAsync } from "./wait-async.mjs";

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
  await next.evaluate(async () => { globalThis.z50Edits = (await import("/next/app.js")).currentEdits; });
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
  const afterJoin = head.document;

  // The ▾ menu lists this session's actions, newest first; a pick undoes through it.
  const caret = next.locator("#next-z11-row2 [data-undomenu]");
  assert.equal(await caret.getAttribute("data-z11-unwired"), null);
  await caret.click();
  assert.equal(await caret.getAttribute("aria-expanded"), "true");
  const menu = next.locator("#next-z11-row2 [data-undolist][role=menu]");
  assert.equal(await menu.getAttribute("aria-label"), "Recent actions, newest first");
  assert.deepEqual(await menu.evaluate(list => [...list.children].map(item => item.textContent)),
    ["Undo through — newest first", "1Join to previous row", "2Edit narration", "3Split into new row"]);
  await act(next, () => menu.locator("[role=menuitem]").nth(2).click());
  head = await headOf(page, copyId);
  assert.deepEqual(head.document, original.document);
  assert.equal(await next.locator("#next-z11-row2 [data-undolist]").count(), 0);
  assert.equal((await undoState(next)).title, "Nothing to undo in this session");

  // Cmd/Ctrl+Shift+Z: Redo returns to before the pick in one step.
  await act(next, () => next.keyboard.press("ControlOrMeta+Shift+z"));
  head = await headOf(page, copyId);
  assert.deepEqual(head.document, afterJoin);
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
  assert.equal(pasted.length, afterJoin.activeDraft.blocks.length + 1);
  assert.equal(pasted[first].text, "Fog first.");
  assert.ok(pasted[first + 1].text.startsWith("Then light\nagain."));
  assert.equal((await undoState(next)).title, "Undo Paste as 2 rows (Cmd/Ctrl+Z)");
  await next.waitForFunction(id => document.activeElement?.getAttribute("data-prose") === id, pasted[first + 1].id);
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
    assert.equal(await prose.textContent(), save === "saved" && attempts.length === 0 ? row.text : text);
    return next.evaluate(async () => {
      const state = (await import("/next/app.js")).currentEdits();
      return { save: state.save, revision: state.revision, digest: state.digest, message: state.message };
    });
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
    assert.match(records.failed.message, /unsaved changes are still here/i);
    assert.equal(records.failed.revision, original.revision);
    assert.deepEqual(await headOf(page, copyId), original, "failed PUT has not committed");
    assert.equal(await retry.textContent(), "Try again");
    assert.equal(await retry.getAttribute("aria-disabled"), null);
    await capture("failed");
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
    // Two accepted edits during one held background replay. Neither may clear
    // the original failed state or replace the actual retry button.
    text += " more";
    await next.keyboard.insertText(" more");
    await enteredPut(1);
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

export default {
  id: "z50-typing",
  async afterLoad({ next }) {
    // The seeded session is an enrolled local Producer: Undo is wired and starts empty.
    assert.deepEqual(await undoState(next), { title: "Nothing to undo in this session",
      label: "Nothing to undo in this session", disabled: "true", unwired: false });
    assert.ok(await next.locator("#z20-script [data-prose][contenteditable=true]").count() > 0);
    assert.equal(await footNote(next), 0);
  },
  // Typing writes, so it runs on a copy of the seeded script; the seed itself stays unchanged.
  async afterStates(context) {
    const { next, page, origin, saved: seed } = context;
    for (const [viewport, size] of Object.entries({
      "1280x800": { width: 1280, height: 800 }, "1024x768": { width: 1024, height: 768 },
    })) await verifySaveRecovery(context, viewport, size);
    const unchanged = await headOf(page, seed.document.projectId);
    assert.equal(unchanged.revision, seed.revision, "DF-61 copies leave the enrolled seed revision unchanged");
    assert.equal(unchanged.digest, seed.digest);
    assert.deepEqual(unchanged.document, seed.document);
    const copyId = randomUUID();
    const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
    copy.id = randomUUID();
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
    await next.waitForFunction(([id, text]) => document.querySelector(`[data-prose="${id}"]`)?.textContent === text, [row.id, row.text + " ahoy"]);
    await next.keyboard.press("ControlOrMeta+z");
    await settledAs(next, row.id, row.text);
    await next.waitForFunction(([id, text]) => document.querySelector(`[data-prose="${id}"]`)?.textContent === text, [row.id, row.text]);
    head = await fixture(page, `/authoring/projects/${copyId}/document`);
    assert.deepEqual(head.document, original.document);
    assert.equal(await next.locator(`[data-prose="${row.id}"]`).textContent(), row.text);
    assert.equal((await undoState(next)).title, "Nothing to undo in this session");
    assert.equal((await undoState(next)).disabled, "true");
    await structural(next, page, copyId, row, original);
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
  },
};
