/* global document, URL, structuredClone, setTimeout, clearTimeout */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { measureReference } from "./measure-seed.mjs";
import { measureRegions } from "./seed-measure.mjs";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { blankNarrationRow } from "../seed-design-script.mjs";
import { verifyTemplate } from "./measure-region.mjs";
import { historyRegionId, historySelector as selector, darkSelectors } from "./z62-history.measure-state.mjs";
import { waitForAsync } from "./wait-async.mjs";

const allFloats = selector + ", " + darkSelectors;
const historyPath = url => /\/authoring\/projects\/[^/]+\/(?:history|checkpoints)(?:\/|$)/u.test(new URL(url).pathname);
const hash = /^sha256:[0-9a-f]{64}$/u;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u;
const isRevision = n => Number.isSafeInteger(n) && n >= 0;
// Match the seed browser's time zone while keeping the oracle independent of the renderer.
const timeZone = "America/New_York";
const calendarDay = new Intl.DateTimeFormat("en-US", { timeZone, dateStyle: "short" });
const clock = instant => new Intl.DateTimeFormat("en-US", { timeZone,
  hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(instant));
const name = (value, id) => typeof value === "string" && value.trim() && value.length <= 100 &&
  value.trim() !== id && !/[@\p{Cc}\p{Cf}]|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/iu.test(value)
  ? value.trim() : "Unknown author";
const attributed = r => "Revision " + r.revision + " · " + name(r.actorDisplayName, r.actorId) + " · " + clock(r.createdAt);
const expectedBar = actorId => {
  let hash = 2166136261;
  for (let i = 0; i < actorId.length; i++) hash = Math.imul(hash ^ actorId.charCodeAt(i), 16777619);
  return ["rgb(196, 155, 80)", "rgb(169, 139, 208)", "rgb(111, 155, 209)"][(hash >>> 0) % 3];
};
const summary = row => typeof row.changeSummary === "string" && row.changeSummary.trim() &&
  row.changeSummary.length <= 160 &&
  !/[\p{Cc}\p{Cf}]/u.test(row.changeSummary.replace(/\p{RGI_Emoji_ZWJ_Sequence}/gv, ""))
  ? row.changeSummary.trim() : "Saved revision";

// The opening asks for 20 rows, then either 20 more at a time or, after a quick
// first page, everything its bound of 100 still lacks (#1821). Nothing else.
function pageLimit(actual, loaded) {
  const limit = Number(new URL(actual).searchParams.get("limit"));
  assert.ok(limit === 20 || (loaded >= 20 && limit === 100 - loaded), "one actual page per cursor asks for 20 rows or the rest; got " + limit);
  return limit;
}
const pageURL = (url, limit) => url.replace("limit=20", "limit=" + limit);

// Independent oracle from the real HTTP response, never the product reader or
// renderer. Reject partial/malformed receipts without inventing sample records.
export async function historyOracle(responses, url, saved) {
  const pages = responses.filter(res => new URL(res.url).pathname.endsWith("/history"));
  assert.ok(pages.length >= 1 && pages.length <= 5, "one actual history response per bounded page; got " +
    JSON.stringify(responses.map(res => res.status + " " + new URL(res.url).pathname.split("/").pop() + new URL(res.url).search)));
  const unavailable = reason => ({ status: "unavailable", reason, rows: [] });
  const rows = [];
  let expectedRevision = saved.revision, cursor = null;
  for (const [index, res] of pages.entries()) {
    const limit = pageLimit(res.url, rows.length);
    assert.equal(res.url, pageURL(url, limit) + (cursor === null ? "" : "&beforeRevision=" + cursor), "one actual history response per cursor");
    if (res.status < 200 || res.status >= 300) return unavailable("History read returned HTTP " + res.status);
    let body;
    try { body = await res.response.json(); }
    catch { return unavailable("History response was not JSON"); }
    if (body?.projectId !== saved.projectId || !Array.isArray(body.revisions) ||
        body.revisions.length > limit || !(body.nextBeforeRevision === null || isRevision(body.nextBeforeRevision))) {
      return unavailable("Invalid history receipt");
    }
    for (const row of body.revisions) {
      if (!row || row.revision !== expectedRevision || !isRevision(row.revision) ||
          row.expectedRevision !== (row.revision === 0 ? null : row.revision - 1) ||
          typeof row.actorId !== "string" || !row.actorId.trim() ||
          typeof row.clientMutationId !== "string" || !row.clientMutationId.trim() ||
          typeof row.digest !== "string" || !hash.test(row.digest) ||
          typeof row.createdAt !== "string" || !Number.isFinite(Date.parse(row.createdAt))) {
        return unavailable("Invalid or inconsistent history revision");
      }
      if (expectedRevision === saved.revision && row.digest !== saved.digest) return unavailable("History does not match saved head");
      if (row.restoreOrigin !== null) {
        const restore = row.restoreOrigin;
        if (!restore || typeof restore.checkpointId !== "string" || !uuid.test(restore.checkpointId) ||
            !isRevision(restore.sourceRevision) || restore.sourceRevision >= row.revision ||
            restore.sourceDigest !== row.digest) return unavailable("Invalid restore attribution");
      }
      rows.push({ revision: String(row.revision), text: attributed(row), bar: expectedBar(row.actorId),
        detail: row.restoreOrigin ? "Restored from revision " + row.restoreOrigin.sourceRevision : summary(row) });
      expectedRevision--;
    }
    if (body.nextBeforeRevision !== null && (body.revisions.length !== limit ||
        body.nextBeforeRevision !== body.revisions.at(-1)?.revision || body.nextBeforeRevision === 0)) {
      return unavailable("Invalid history cursor");
    }
    if (index > 0 && !body.revisions.length) return unavailable("Invalid empty continuation");
    cursor = body.nextBeforeRevision;
    if (cursor === null) assert.equal(index, pages.length - 1, "one actual history response per cursor");
  }
  assert.ok(cursor === null || rows.length === 100, "all bounded history continuation pages were read");
  return { status: "available", rows, nextBeforeRevision: cursor };
}

// Separate independent checkpoint oracle: summaries have page-level project identity.
export async function checkpointOracle(responses, url, saved, seededReceipts, now = new Date()) {
  const matches = responses.filter(res => new URL(res.url).pathname.endsWith("/checkpoints"));
  assert.ok(matches.length >= 1 && matches.length <= 5, "one actual checkpoint response per bounded page");
  const rows = [], receipts = [];
  let cursor = null;
  let previous = null;
  const seen = new Set();
  for (const [index, response] of matches.entries()) {
    const limit = pageLimit(response.url, rows.length);
    assert.equal(response.url, pageURL(url, limit) + (cursor === null ? "" : "&beforeCheckpointId=" + cursor));
    assert.equal(response.status, 200);
    const body = await response.response.json();
    assert.equal(body.projectId, saved.projectId);
    assert.ok(Array.isArray(body.checkpoints));
    assert.ok(body.checkpoints.length <= limit);
    assert.ok(index === 0 || body.checkpoints.length > 0, "nonempty checkpoint continuation");
    for (const row of body.checkpoints) {
      assert.match(row.checkpointId, uuid);
      assert.ok(!seen.has(row.checkpointId), "unique checkpoint ID");
      seen.add(row.checkpointId);
      assert.equal(typeof row.createdAt, "string");
      const milliseconds = Date.parse(row.createdAt);
      assert.ok(Number.isFinite(milliseconds), "valid checkpoint timestamp");
      if (previous !== null) {
        assert.ok(milliseconds < previous.milliseconds ||
          (milliseconds === previous.milliseconds && row.checkpointId < previous.id), "descending checkpoint order");
      }
      previous = { milliseconds, id: row.checkpointId };
      assert.equal(row.documentId, saved.document.id);
      assert.ok(isRevision(row.sourceRevision) && row.sourceRevision <= saved.revision);
      assert.match(row.sourceDigest, hash);
      assert.ok(typeof row.createdBy === "string" && row.createdBy.trim());
      assert.ok(Number.isFinite(Date.parse(row.createdAt)));
      if (row.approval !== null) {
        assert.ok(typeof row.approval?.approvedBy === "string" && row.approval.approvedBy.trim());
        assert.ok(Number.isFinite(Date.parse(row.approval.approvedAt)));
      }
      const { checkpointId, sourceRevision, sourceDigest, createdBy, approval } = row;
      receipts.push({ checkpointId, sourceRevision, sourceDigest, createdBy, approval });
      const day = calendarDay.format(milliseconds) === calendarDay.format(now) ? "Today, " : "";
      rows.push({ id: row.checkpointId, name: row.name,
        attribution: "Revision " + row.sourceRevision + " · named by " + name(row.createdByDisplayName, row.createdBy) + " · " + day + clock(row.createdAt),
        approval: row.approval ? "Approved by " + name(row.approvedByDisplayName, row.approval.approvedBy) : "Not approved" });
    }
    if (body.nextBeforeCheckpointId !== null) {
      assert.equal(body.checkpoints.length, limit);
      assert.equal(body.nextBeforeCheckpointId, previous?.id);
    }
    cursor = body.nextBeforeCheckpointId;
    if (cursor === null) assert.equal(index, matches.length - 1);
  }
  assert.ok(cursor === null || rows.length === 100, "all bounded checkpoint continuation pages were read");
  if (seededReceipts !== undefined) assert.deepEqual(receipts, seededReceipts, "actual checkpoint list matches immutable seed receipts");
  return { rows, nextBeforeCheckpointId: cursor };
}

export function verifySeedCheckpoints(rows) {
  assert.equal(rows.length, 2, "two real checkpoint receipts in the canonical seed");
  assert.equal(rows[0].name, "Cut for Dana");
  assert.equal(rows[0].approval, "Not approved");
  assert.match(rows[0].attribution, /^Revision \d+ · named by Jonah · (?:Today, )?\d{2}:\d{2}$/u);
  assert.equal(rows[1].name, "Approved review cut");
  assert.equal(rows[1].approval, "Approved by Dana");
  assert.match(rows[1].attribution, /^Revision \d+ · named by Dana · (?:Today, )?\d{2}:\d{2}$/u);
  assert.notEqual(rows[0].id, rows[1].id);
}

async function ready(next, frame, saved, timeout = 30_000) {
  await next.locator(frame + '[data-state="ready"]').waitFor({ timeout });
  assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
}

export async function waitForHistorySave(page, { rowId, text, revision }) {
  await waitForAsync(page, async ({ rowId, text, revision }) => {
    const state = (await import("/next/app.js")).currentEdits();
    return state?.save === "saved" && state.revision === revision &&
      state.document.activeDraft.blocks.find(row => row.id === rowId)?.text === text;
  }, { rowId, text, revision }, { timeout: 15_000 });
}

export async function waitForHistoryRemount(page, revision) {
  await waitForAsync(page, async revision => (await import("/next/app.js")).currentProject().head.revision === revision,
    revision, { timeout: 15_000 });
}

async function noHistory(next, requests = []) {
  assert.equal(await next.locator(selector + ", #r32-history, [data-r32hist]").count(), 0);
  assert.deepEqual(requests.filter(req => historyPath(req.url)), [], "History read is gated by float=history");
}

async function paint(next) {
  await next.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve)));
  });
}

async function verify(next, viewport, saved, expected, writable) {
  const root = next.locator(selector);
  await verifyTemplate({ page: next, viewport, selector, template: "z62-history" });
  assert.equal(await next.locator(allFloats).count(), 1);
  assert.equal(await next.locator("#next-frame > [data-z62-anchor] > #r32-history[data-r32hist]").count(), 1);
  assert.ok(await root.isVisible());
  assert.equal(await root.getAttribute("role"), "dialog");
  assert.equal(await root.getAttribute("aria-label"), "History");
  assert.equal(await root.getAttribute("data-z62-history"), expected.status);
  assert.equal(await root.locator("[data-r32revs]").count(), 1);
  assert.deepEqual(await root.locator("[data-z62-revision]").evaluateAll(rows => rows.map(row => ({
    revision: row.getAttribute("data-z62-revision"),
    bar: row.ownerDocument.defaultView.getComputedStyle(row).borderLeftColor,
    text: row.querySelector('[data-df-node="0.7.0.0.0"]').textContent,
    detail: row.querySelector('[data-df-node="0.7.0.1.0"]').textContent,
  }))), expected.rows);
  assert.equal(await root.locator("[data-r32head]").textContent(),
    "Current: " + (expected.rows[0]?.text.replace(/^Revision /u, "revision ") ?? "revision " + saved.revision));
  const statuses = [];
  if (expected.status === "available" && !expected.checkpoints.length) statuses.push("No named checkpoints.");
  if (expected.status === "unavailable") statuses.push("History unavailable in this session.");
  else if (!expected.rows.length) statuses.push("No saved revisions.");
  assert.deepEqual(await root.locator('[role="status"]').allTextContents(), statuses);
  assert.deepEqual(await root.locator("[data-r32cp]").evaluateAll(cards => cards.map(card => ({
    id: card.getAttribute("data-r32cp"),
    name: card.querySelector('[data-df-node="0.4.0.0"]').textContent,
    attribution: card.querySelector('[data-df-node="0.4.1.0"]').textContent,
    approval: card.querySelector('[data-df-node="0.4.2.0"]').textContent,
  }))), expected.checkpoints);
  await verifyTemplate({ page: next, viewport, selector: selector + " label", template: "z62-checkpoint-label" });
  await verifyTemplate({ page: next, viewport, selector: selector + ' [data-df-lift="z62-checkpoint-controls"]', template: "z62-checkpoint-controls" });
  for (const control of ["[data-r32hist-close]", "#r32-cp-name", "[data-r32cp-save]"]) {
    assert.equal(await root.locator(control).count(), 1, control);
  }
  assert.equal(await root.locator("form, a[href], [contenteditable]").count(), 0);
  assert.equal(await root.locator('[data-z62-more="checkpoints"]').count(), expected.nextBeforeCheckpointId ? 1 : 0);
  assert.equal(await root.locator('[data-z62-more="revisions"]').count(), expected.nextBeforeRevision != null ? 1 : 0);
  // The enrolled account is the Producer: Approve, only where nobody has approved.
  const unapproved = expected.checkpoints.filter(row => row.approval === "Not approved");
  assert.deepEqual(await root.locator("[data-r32cp-approve]").evaluateAll(nodes =>
    nodes.map(node => [node.getAttribute("data-r32cp-approve"), node.textContent, node.nextElementSibling.textContent])),
  unapproved.map(row => [row.id, "Approve", "Restore…"]));
  assert.equal(await root.locator("button, input").count(), 3 + 2 * expected.checkpoints.length + unapproved.length +
    Number(!!expected.nextBeforeCheckpointId) + Number(expected.nextBeforeRevision != null));
  for (const control of await root.locator("button, input").all()) {
    const close = await control.getAttribute("data-r32hist-close") !== null;
    const compare = await control.getAttribute("data-r32cp-compare") !== null;
    const more = await control.getAttribute("data-z62-more") !== null;
    const enabled = close || (expected.status === "available" && (compare || more || writable));
    assert.equal(await control.isEnabled(), enabled);
    if (!enabled) {
      assert.equal(await control.getAttribute("aria-disabled"), "true");
      assert.equal(await control.getAttribute("tabindex"), "-1");
    }
  }
}

// Only the synthetic fixture page creates and advances this separate project.
// The checkpoint, comparison and restore themselves must go through real /next/
// UI controls, never test hooks or mocked responses.
async function fixtureRequest(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers,
      body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status + " " + JSON.stringify(result.body));
  return result.body;
}

// Use the same valid base visual sequence as a newly authored narration row.
export function disposableHistoryDocument() {
  const id = randomUUID(), sectionId = randomUUID(), rowId = randomUUID(), title = "Z62 disposable history";
  return { schemaVersion: "script-document/v2", id: randomUUID(), projectId: id, title,
    activeDraft: { blocks: [{ type: "section", id: sectionId, title: "History test", orderKey: "1", version: 1 },
      { ...blankNarrationRow(rowId), id: rowId, orderKey: "2", text: "Original",
        tokens: [{ id: randomUUID(), value: "Original", startOffset: 0, endOffset: 8 }] }],
      supportingItems: [] }, ideaOutline: [], extras: [], liveHeadSequence: 0, liveStateVector: "",
    liveContentHash: "sha256:" + "0".repeat(64) };
}

// Playwright's APIRequestContext is not Chromium: explicitly forward the
// intercepted browser's enrollment headers and same-origin Fetch Metadata,
// as in the existing account History lost-response acceptance test.
export async function fetchRestoreForLostResponse(route, origin) {
  const request = route.request();
  assert.equal(new URL(request.url()).origin, origin);
  assert.equal(request.method(), "POST");
  const headers = await request.allHeaders();
  assert.equal(headers["x-vera-authoring"], "1");
  assert.ok(headers["x-vera-session"], "the real browser supplied its enrollment proof");
  assert.ok(headers.origin === undefined || headers.origin === origin);
  assert.ok(headers["sec-fetch-site"] === undefined || headers["sec-fetch-site"] === "same-origin");
  const real = await route.fetch({ headers: { ...headers, "sec-fetch-site": "same-origin" } });
  return { status: real.status(), receipt: await real.json() };
}

// As in the Z50 held-split probe, observe interception itself and finish
// continuing each intercepted route before removing its handler.
export async function withHeldHistorySave(editor, documentURL, trigger, inspect, timeoutMs = 10_000) {
  const held = Promise.withResolvers();
  const observed = Promise.withResolvers();
  const handled = new WeakSet();
  const handlers = [];
  let timeout, probeFailure;
  const results = [];
  const holdSave = route => {
    if (handled.has(route)) return;
    handled.add(route);
    const task = (async () => {
      if (route.request().method() === "PUT") {
        observed.resolve();
        await held.promise;
      }
      await route.continue();
    })();
    // Record any failure immediately, then surface it in the awaited cleanup
    // rather than leaking an asynchronous rejection from Playwright's callback.
    handlers.push(task.then(() => ({ status: "fulfilled" }), reason => ({ status: "rejected", reason })));
    return handlers.at(-1);
  };
  await editor.route(documentURL, holdSave);
  try {
    await trigger();
    await Promise.race([observed.promise, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(new Error("Z62 document PUT was not intercepted")), timeoutMs);
    })]);
    await inspect();
  } catch (reason) {
    probeFailure = { reason };
  } finally {
    clearTimeout(timeout);
    held.resolve();
    // A readback can arrive while the PUT is being continued.
    while (results.length < handlers.length) {
      results.push(...await Promise.all(handlers.slice(results.length)));
    }
    await editor.unroute(documentURL, holdSave);
  }
  const failed = results.find(result => result.status === "rejected");
  if (probeFailure && failed) throw new AggregateError([probeFailure.reason, failed.reason], "Z62 held-save probe and continuation failed");
  if (probeFailure) throw probeFailure.reason;
  if (failed) throw failed.reason;
}

// Deliberately separate the native press and release; locator.click can
// retry a detached target and conceal the first-click regression.
async function firstHistoryClick(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const target = await locator.elementHandle();
  try {
    const bounds = await target.boundingBox();
    assert.ok(bounds, "native History target has a visible box");
    await page.mouse.move(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(resolve)));
    assert.equal(await target.evaluate(el => el.isConnected), true, "first History press must survive until release");
  } finally {
    await page.mouse.up();
    await target.dispose();
  }
}

async function exerciseHistory({ next, page, origin, frame, viewport, evidence }) {
  const initial = disposableHistoryDocument();
  const { projectId: id, title } = initial;
  const [sectionId, rowId] = initial.activeDraft.blocks.map(block => block.id);
  const projectPath = "/authoring/projects/" + id;
  await fixtureRequest(page, "/authoring/projects", "POST", {
    projectId: id, title, clientRequestId: randomUUID(), document: initial,
  });
  const original = await fixtureRequest(page, projectPath + "/document");
  const base = origin + "/next/?project=" + id + "&panel=comments#history-proof";
  const target = new URL(base);
  target.searchParams.set("float", "history");
  const editor = await next.context().newPage();
  const writes = [];
  editor.on("request", req => {
    if (req.method() !== "GET" && new URL(req.url()).pathname.startsWith(projectPath)) {
      writes.push({ method: req.method(), path: new URL(req.url()).pathname, body: req.postDataJSON() });
    }
  });
  try {
    await editor.setViewportSize(VIEWPORTS[viewport]);
    await editor.goto(base);
    await ready(editor, frame, original);
    const historyButton = editor.locator("button[data-r32hist-btn]");
    await historyButton.click();
    await editor.waitForURL(target.href);
    await ready(editor, frame, original);
    const root = editor.locator(selector);
    assert.equal(await root.locator("[data-r32cp-save]").isEnabled(), true, "real enrolled writer can name a checkpoint");
    const name = "Original " + viewport;
    const input = root.locator("#r32-cp-name");
    await input.fill(name);
    await root.locator("[data-r32cp-save]").click();
    const card = root.locator("[data-r32cp]").filter({ hasText: name });
    await card.waitFor();
    const cp = await card.getAttribute("data-r32cp");
    assert.match(cp, uuid);
    const detail = await fixtureRequest(page, projectPath + "/checkpoints/" + cp);
    assert.equal(detail.sourceRevision, original.revision);
    assert.equal(detail.sourceDigest, original.digest);
    assert.deepEqual(detail.document, original.document);
    assert.deepEqual(await fixtureRequest(page, projectPath + "/document"), original, "checkpoint does not write script");
    const comparison = root.locator("[data-z62-comparison]");
    await card.locator("[data-r32cp-compare]").click();
    await comparison.getByText("No supported saved Script changes between these revisions.", { exact: true }).waitFor();
    await comparison.locator("[data-z62-compare-back]").click();
    assert.equal(await card.locator("[data-r32cp-compare]").evaluate(el => document.activeElement === el), true);
    const prose = editor.locator('[data-prose="' + rowId + '"]');
    await prose.waitFor();
    await prose.evaluate(async el => {
      el.focus();
      (await import("/next/z50-typing.js")).placeCaret(el, 8);
    });
    const documentURL = origin + projectPath + "/document";
    await withHeldHistorySave(editor, documentURL, () => editor.keyboard.insertText(" later"), async () => {
      await editor.locator(selector + '[data-z62-history="stale"]').waitFor();
      assert.equal(await root.locator("[data-r32cp-save]").isEnabled(), false);
      assert.equal(await card.locator("[data-r32cp-compare]").isEnabled(), false);
      assert.equal(await prose.evaluate(el => document.activeElement === el), true, "History retains the typing focus while saving");
      assert.deepEqual(await fixtureRequest(page, projectPath + "/document"), original, "the held PUT has not committed");
    });
    await editor.evaluate(async () => { globalThis.z62TestEdits = (await import("/next/app.js")).currentEdits; });
    await editor.waitForFunction(rowId => {
      const state = globalThis.z62TestEdits();
      return state?.save === "saved" && state.document.activeDraft.blocks.find(row => row.id === rowId)?.text === "Original later";
    }, rowId, { timeout: 15_000 });
    const later = await fixtureRequest(page, projectPath + "/document");
    assert.equal(later.revision, original.revision + 1);
    assert.notEqual(later.digest, original.digest);
    assert.equal(later.document.activeDraft.blocks.find(row => row.id === rowId).text, "Original later");
    await editor.locator(selector + '[data-z62-history="available"] [data-z62-revision="' + later.revision + '"]').waitFor();
    assert.equal(await root.locator("[data-r32cp-save]").isEnabled(), true);
    assert.equal(await prose.evaluate(async el => document.activeElement === el &&
      (await import("/next/z50-typing.js")).caretOffset(el, document.getSelection()) === "Original later".length), true,
    "acknowledged save and History refresh preserve typing focus and caret");
    assert.equal(await editor.evaluate(async () => (await import("/next/app.js")).currentProject().head.revision),
      original.revision, "the History refresh did not remount the script");
    // The very first native Compare click leaves acknowledged prose focus.
    // It must act without a preparatory blur or another click.
    await firstHistoryClick(editor, card.locator("[data-r32cp-compare]"));
    await comparison.locator(".history-visual-fact-pair").getByText("Original later", { exact: true }).waitFor();
    assert.equal(await editor.evaluate(async () => (await import("/next/app.js")).currentProject().head.revision),
      original.revision, "comparison keeps the typing remount deferred while History owns focus");
    // Leaving History now permits normal script reconciliation.
    await comparison.locator("[data-z62-compare-back]").click();
    await editor.evaluate(() => document.activeElement.blur());
    await waitForHistoryRemount(editor, later.revision);
    await editor.locator(selector + '[data-z62-history="available"] [data-z62-revision="' + later.revision + '"]').waitFor();
    assert.equal(editor.url(), target.href);
    await card.locator("[data-r32cp-compare]").click();
    await comparison.locator(".history-visual-fact-pair").getByText("Original", { exact: true }).waitFor();
    await comparison.locator(".history-visual-fact-pair").getByText("Original later", { exact: true }).waitFor();
    assert.match(await comparison.textContent(), new RegExp("Revision " + original.revision + " · Not approved → Current saved revision " + later.revision));
    assert.equal(await comparison.locator("[data-z62-compare-picker]").inputValue(), cp);
    assert.equal(await root.locator("[data-r32cp-restore], [data-r32cp-approve], [data-r32cp-save]").count(), 0);
    assert.deepEqual(await fixtureRequest(page, projectPath + "/document"), later, "comparison does not write script");
    await editor.screenshot({ path: path.join(evidence, "z62-comparison-" + viewport + ".png") });
    await comparison.locator("[data-z62-compare-back]").click();
    await card.locator("[data-r32cp-restore]").click();
    const confirm = root.locator("[data-z62-restore-confirm]");
    await confirm.waitFor();
    assert.equal(await confirm.isEnabled(), true);
    await editor.screenshot({ path: path.join(evidence, "z62-restore-confirmation-" + viewport + ".png") });
    // An independently authorized edit lands between selection and confirmation.
    const advanced = structuredClone(later.document);
    const section = advanced.activeDraft.blocks.find(row => row.id === sectionId);
    section.title = "Concurrent fixture edit"; section.version++;
    await fixtureRequest(page, projectPath + "/document", "PUT", {
      expectedRevision: later.revision, clientMutationId: randomUUID(), document: advanced,
    });
    const concurrent = await fixtureRequest(page, projectPath + "/document");
    assert.equal(concurrent.revision, later.revision + 1);
    await confirm.click();
    await root.getByText("Restore rejected. Review the saved revision before trying again.", { exact: true }).waitFor();
    assert.deepEqual(await fixtureRequest(page, projectPath + "/document"), concurrent);
    assert.equal(await editor.evaluate(async () => (await import("/next/app.js")).currentEdits().restoreLocked), false);
    await editor.reload();
    await ready(editor, frame, concurrent);
    await card.locator("[data-r32cp-restore]").click();
    await confirm.waitFor();
    // The actual host commits the restore; simulate only loss of its response.
    // The next click must replay the identical body, not perform another restore.
    const restoreURL = origin + projectPath + "/checkpoints/" + cp + "/restore";
    let delivered;
    await editor.route(restoreURL, async route => {
      if (delivered) { await route.continue(); return; }
      delivered = await fetchRestoreForLostResponse(route, origin);
      await route.abort("failed");
    });
    await confirm.click();
    await root.getByText("Restore delivery or readback is uncertain. Retry the same restore; editing remains paused.", { exact: true }).waitFor();
    assert.equal(delivered?.status, 200, "intercepted restore must actually commit: " + (delivered?.receipt?.error ?? "no error code"));
    assert.equal(delivered.receipt.duplicateDelivery, false);
    assert.equal(await root.locator("[data-r32hist-close]").isEnabled(), false);
    assert.equal(await editor.evaluate(async () => (await import("/next/app.js")).currentEdits().restoreLocked), true);
    const replay = editor.waitForResponse(res => res.url() === restoreURL && res.request().method() === "POST").then(res => res.json());
    await Promise.all([editor.waitForNavigation({ waitUntil: "domcontentloaded" }), confirm.click()]);
    const replayReceipt = await replay;
    assert.deepEqual(replayReceipt, { ...delivered.receipt, duplicateDelivery: true });
    await editor.locator(frame + '[data-state="ready"]').waitFor({ timeout: 30_000 });
    const restored = await fixtureRequest(page, projectPath + "/document");
    assert.equal(restored.revision, concurrent.revision + 1);
    assert.equal(restored.digest, original.digest);
    assert.deepEqual(restored.document, original.document);
    const provenance = await fixtureRequest(page, projectPath + "/history/" + restored.revision);
    assert.deepEqual(provenance.attribution.restoreOrigin, { checkpointId: cp, sourceRevision: original.revision, sourceDigest: original.digest });
    assert.equal(provenance.attribution.expectedRevision, concurrent.revision);
    assert.deepEqual(provenance.document, original.document);
    assert.deepEqual((await fixtureRequest(page, projectPath + "/history/" + later.revision)).document, later.document);
    assert.deepEqual(writes.map(write => [write.method, write.path]), [
      ["POST", projectPath + "/checkpoints"], ["PUT", projectPath + "/document"],
      ["POST", projectPath + "/checkpoints/" + cp + "/restore"],
      ["POST", projectPath + "/checkpoints/" + cp + "/restore"],
      ["POST", projectPath + "/checkpoints/" + cp + "/restore"],
    ]);
    assert.equal(writes[2].body.expectedRevision, later.revision);
    assert.deepEqual(writes[3].body, writes[4].body, "uncertain restore replays the exact immutable body");
    assert.notEqual(writes[2].body.clientMutationId, writes[3].body.clientMutationId);
    assert.equal(provenance.attribution.clientMutationId, writes[3].body.clientMutationId);
    assert.equal(writes[3].body.expectedRevision, concurrent.revision);
    await ready(editor, frame, restored);
    await editor.reload();
    await ready(editor, frame, restored);
    await root.locator('[data-z62-revision="' + restored.revision + '"]').getByText("Restored from revision " + original.revision, { exact: true }).waitFor();
    assert.deepEqual(await fixtureRequest(page, projectPath + "/checkpoints/" + cp), detail);
    await root.locator("[data-r32hist-close]").click();
    assert.equal(await prose.textContent(), "Original");
    assert.deepEqual(await editor.evaluate(async () => (await import("/next/app.js")).currentEdits().undo), []);
    assert.equal(editor.url(), base);
    await historyButton.click();
    await editor.waitForURL(target.href);
    await ready(editor, frame, restored);
    console.log("Z62 real disposable checkpoint/compare/restore/reopen:", JSON.stringify({
      viewport, originalRevision: original.revision, laterRevision: later.revision, concurrentRevision: concurrent.revision, restoredRevision: restored.revision,
      originalDigest: original.digest, restoredDigest: restored.digest, restoreOrigin: provenance.attribution.restoreOrigin,
    }));
  } finally { await editor.close(); }
}

// Persist the exact audit reproduction through the real host, then open a
// fresh History view. The expected literal is independent of the receipt oracle.
async function exerciseJoinedSummary({ next, page, origin, frame, viewport }) {
  const initial = disposableHistoryDocument();
  const projectPath = "/authoring/projects/" + initial.projectId;
  const text = "Meet the family 👨‍👩‍👧‍👦 today";
  const expected = "Edited “" + text + "”";
  const setText = (row, value) => {
    row.text = value;
    row.tokens = Array.from(value.matchAll(/\S+/gu), match => ({
      id: randomUUID(), value: match[0], startOffset: match.index, endOffset: match.index + match[0].length,
    }));
  };
  setText(initial.activeDraft.blocks[1], text);
  await fixtureRequest(page, "/authoring/projects", "POST", {
    projectId: initial.projectId, title: initial.title, clientRequestId: randomUUID(), document: initial,
  });
  const before = await fixtureRequest(page, projectPath + "/document");
  const draft = structuredClone(before.document);
  setText(draft.activeDraft.blocks[1], text.replace("today", "tomorrow"));
  draft.activeDraft.blocks[1].version++;
  await fixtureRequest(page, projectPath + "/document", "PUT", {
    expectedRevision: before.revision, clientMutationId: randomUUID(), document: draft,
  });
  const saved = await fixtureRequest(page, projectPath + "/document");
  assert.equal(saved.revision, before.revision + 1);
  const listed = await fixtureRequest(page, projectPath + "/history?limit=20");
  assert.equal(listed.revisions[0].revision, saved.revision);
  assert.equal(listed.revisions[0].digest, saved.digest);
  assert.equal(listed.revisions[0].changeSummary, expected);
  const editor = await next.context().newPage();
  try {
    await editor.setViewportSize(VIEWPORTS[viewport]);
    await editor.goto(origin + "/next/?project=" + initial.projectId + "&float=history");
    await ready(editor, frame, saved);
    await editor.locator(selector + ' [data-z62-revision="' + saved.revision + '"]')
      .getByText(expected, { exact: true }).waitFor();
  } finally { await editor.close(); }
}

// Populate a disposable project through the actual authoring API; exercise
// only the real mounted controls for continuation, without intercepting reads.
async function exerciseOlderHistory({ next, page, origin, frame, viewport }) {
  const initial = disposableHistoryDocument();
  const id = initial.projectId, projectPath = "/authoring/projects/" + id;
  await fixtureRequest(page, "/authoring/projects", "POST", {
    projectId: id, title: initial.title, clientRequestId: randomUUID(), document: initial,
  });
  const draft = structuredClone(initial), checkpoints = [];
  for (let revision = 0; revision < 125; revision++) {
    if (revision > 0) {
      draft.activeDraft.blocks[0].title = "History fixture " + revision;
      draft.activeDraft.blocks[0].version++;
      const receipt = await fixtureRequest(page, projectPath + "/document", "PUT", {
        expectedRevision: revision - 1, clientMutationId: randomUUID(), document: draft,
      });
      assert.equal(receipt.revision, revision);
    }
    const checkpointId = randomUUID();
    const checkpoint = await fixtureRequest(page, projectPath + "/checkpoints", "POST", {
      checkpointId, clientMutationId: randomUUID(), name: "Fixture " + revision, sourceRevision: revision,
    });
    assert.equal(checkpoint.checkpointId, checkpointId);
    checkpoints.push(checkpoint);
  }
  checkpoints.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) ||
    (a.checkpointId < b.checkpointId ? 1 : -1));
  const saved = await fixtureRequest(page, projectPath + "/document");
  const editor = await next.context().newPage();
  try {
    await editor.setViewportSize(VIEWPORTS[viewport]);
    await editor.goto(origin + "/next/?project=" + id + "&panel=comments&float=history#history-proof");
    await ready(editor, frame, saved);
    const root = editor.locator(selector);
    await editor.locator(selector + '[data-z62-history="available"]').waitFor();
    const revisionRows = root.locator("[data-z62-revision]");
    const checkpointRows = root.locator("[data-r32cp]");
    const revisions = Array.from({ length: 125 }, (_, index) => String(124 - index));
    const ids = checkpoints.map(row => row.checkpointId);
    const checkRows = async (revisionCount, checkpointCount) => {
      assert.deepEqual(await revisionRows.evaluateAll(rows => rows.map(row => row.getAttribute("data-z62-revision"))),
        revisions.slice(0, revisionCount));
      assert.deepEqual(await checkpointRows.evaluateAll(rows => rows.map(row => row.getAttribute("data-r32cp"))),
        ids.slice(0, checkpointCount));
    };
    await checkRows(100, 100);
    const more = kind => root.getByRole("button", { name: "Load more " + kind, exact: true });
    const writes = [];
    editor.on("request", req => {
      if (req.method() !== "GET" && new URL(req.url()).pathname.startsWith(projectPath))
        writes.push([req.method(), new URL(req.url()).pathname]);
    });
    const load = async (kind, count) => {
      const marker = kind === "revisions" ? "data-z62-revision" : "data-r32cp";
      const last = (kind === "revisions" ? revisions : ids)[count - 1];
      await more(kind).click();
      await root.locator("[" + marker + '="' + last + '"]').waitFor({ state: "attached" });
      assert.equal(await (kind === "revisions" ? revisionRows : checkpointRows).count(), count);
    };
    await load("revisions", 120);
    await checkRows(120, 100);
    assert.equal(await more("revisions").evaluate(el => el === el.ownerDocument.activeElement), true);
    await load("checkpoints", 120);
    await checkRows(120, 120);
    assert.equal(await more("checkpoints").evaluate(el => el === el.ownerDocument.activeElement), true);
    assert.deepEqual(await fixtureRequest(page, projectPath + "/document"), saved, "paging is read-only");
    assert.deepEqual(writes, []);

    const rowId = initial.activeDraft.blocks[1].id;
    const prose = editor.locator('[data-prose="' + rowId + '"]');
    const input = root.locator("#r32-cp-name");
    const typeAndSave = async (suffix, expectedRevision, historyOpen = true) => {
      const before = await prose.textContent();
      await prose.evaluate(async el => {
        el.focus();
        (await import("/next/z50-typing.js")).placeCaret(el, el.textContent.length);
      });
      await editor.keyboard.insertText(suffix);
      await waitForHistorySave(editor, { rowId, text: before + suffix, revision: expectedRevision });
      const receipt = await fixtureRequest(page, projectPath + "/document");
      assert.equal(receipt.revision, expectedRevision);
      assert.equal(receipt.document.activeDraft.blocks.find(row => row.id === rowId).text, before + suffix);
      if (historyOpen) {
        await editor.locator(selector + '[data-z62-history="available"] [data-z62-revision="' + expectedRevision + '"]').waitFor();
        revisions.unshift(String(expectedRevision));
      }
      assert.equal(await prose.evaluate(el => document.activeElement === el), true);
      return receipt;
    };
    const unsentName = "Unsent older History " + viewport;
    const first = await typeAndSave(" first", 125);
    await checkRows(121, 120);
    await firstHistoryClick(editor, input);
    assert.equal(await input.evaluate(el => el === document.activeElement), true, "first click focuses the checkpoint input");
    await editor.keyboard.insertText(unsentName);
    assert.equal(await input.inputValue(), unsentName);
    const priorRoot = await root.elementHandle();
    const scroll = await root.evaluate(el => { el.scrollTop = 240; return el.scrollTop; });
    assert.ok(scroll > 0, "History has actual nonzero scroll");
    const priorProse = await prose.elementHandle();
    await input.evaluate(el => el.blur());
    await waitForHistoryRemount(editor, first.revision);
    await editor.locator(selector + '[data-z62-history="available"] [data-z62-revision="125"]').waitFor();
    // An open History stays in place while the script is redrawn (#1979), and is not
    // drawn again when nothing in it changed (#896). The script row proves the redraw.
    assert.equal(await priorProse.evaluate(el => el.isConnected), false, "script remount actually replaced the script");
    assert.equal(await priorRoot.evaluate(el => el.isConnected), true, "script remount leaves the open History in place");
    await priorProse.dispose();
    await priorRoot.dispose();
    assert.equal(await input.inputValue(), unsentName, "unsent name survives a real script remount");
    assert.equal(await root.evaluate(el => el.scrollTop), scroll, "actual scroll survives a real script remount");
    await checkRows(121, 120);

    await load("revisions", 126);
    await checkRows(126, 120);
    assert.equal(await more("revisions").count(), 0);
    await load("checkpoints", 125);
    await checkRows(126, 125);
    assert.equal(await more("checkpoints").count(), 0);
    assert.equal(await root.locator("[data-r32hist-close]").evaluate(el => el === el.ownerDocument.activeElement), true);
    const second = await typeAndSave(" second", 126);
    await checkRows(127, 125);
    assert.equal(await input.inputValue(), unsentName);
    assert.equal(await more("revisions").count(), 0);
    assert.equal(await more("checkpoints").count(), 0);
    assert.deepEqual(writes, [["PUT", projectPath + "/document"], ["PUT", projectPath + "/document"]]);

    // First click Close after typing; then type with History closed and open
    // it via the actual row2 control. Preserve unrelated URL state.
    await firstHistoryClick(editor, root.locator("[data-r32hist-close]"));
    await root.waitFor({ state: "detached" });
    await waitForHistoryRemount(editor, second.revision);
    const closedURL = new URL(editor.url());
    assert.equal(closedURL.searchParams.has("float"), false);
    const third = await typeAndSave(" third", 127, false);
    closedURL.searchParams.set("float", "history");
    await firstHistoryClick(editor, editor.locator("button[data-r32hist-btn]"));
    await editor.waitForURL(closedURL.href);
    await ready(editor, frame, third);
    assert.equal(await root.count(), 1);
    assert.equal(await input.inputValue(), "", "a real close does not restore the old draft");
    assert.deepEqual(writes, Array.from({ length: 3 }, () => ["PUT", projectPath + "/document"]));
    console.log("Z62 real older History evidence:", JSON.stringify({
      viewport, firstClick: true, remountScroll: scroll, draftRetained: true, afterFirstSave: 121,
      afterContinuation: 126, afterSecondSave: 127, checkpoints: 125, row2FirstClick: true,
    }));
  } finally { await editor.close(); }
}

export default {
  id: "z62-history",
  setup({ inputs }) {
    const regions = inputs.regions.regions.filter(region => region.id.includes("dfz-z62-"));
    assert.deepEqual(regions.map(region => region.id), [historyRegionId]);
    const [region] = regions;
    assert.equal(region.state, "s03.history");
    assert.equal(region.authority, "s03-r36");
    assert.equal(region.app.selector, selector);
    return region;
  },
  async afterLoad({ next, requests }) { await noHistory(next, requests); },
  async resized({ next, requests }) { await noHistory(next, requests); },
  async perViewportStates(ctx, region) {
    const { next, url, frame, saved, viewport, size, requests, frames, responses, origin, projectId, browser, server, inputs, staged, evidence } = ctx;
    const historyURL = origin + "/authoring/projects/" + projectId + "/history?limit=20";
    const checkpointURL = origin + "/authoring/projects/" + projectId + "/checkpoints?limit=20";
    let verified = false;
    try {
      for (const [query, other] of [
        ["unknown", null], ["History", null], ["music", "[data-z70-dark-panel]"], ["lower-third", "[data-z72-panel]"],
      ]) {
        const start = requests.length;
        await next.goto(url + "&float=" + query);
        await ready(next, frame, saved);
        await noHistory(next, requests.slice(start));
        assert.equal(await next.locator(allFloats).count(), other ? 1 : 0);
        if (other) assert.equal(await next.locator(other).count(), 1);
      }
      const start = requests.length, responseStart = responses.length;
      await next.goto(url + "&float=history");
      // The canonical seed fills the opening with revisions before its checkpoints.
      await ready(next, frame, saved, 90_000);
      const actualResponses = responses.slice(responseStart).filter(res => historyPath(res.url));
      assert.deepEqual(requests.slice(start).filter(req => historyPath(req.url)),
        actualResponses.map(res => ({ method: "GET", url: res.url })), "only the real ordered History reads");
      const expected = await historyOracle(actualResponses, historyURL, saved);
      const checkpoints = expected.status === "available" ? await checkpointOracle(actualResponses, checkpointURL, saved, ctx.report.historyCheckpoints) : { rows: [] };
      expected.checkpoints = checkpoints.rows;
      expected.nextBeforeCheckpointId = checkpoints.nextBeforeCheckpointId;
      if (expected.status === "available") {
        assert.equal(ctx.report.historyCheckpoints?.length, 2, "seed creation receipts");
        verifySeedCheckpoints(expected.checkpoints);
        assert.ok(expected.rows.some(row => row.detail !== "Saved revision"), "real revision summaries");
        assert.ok(expected.rows.some(row => row.text.includes(" · Alex · ")), "real owner attribution");
        assert.ok(expected.rows.some(row => / · (Mira|Jonah|Dana|Wren) · /u.test(row.text)),
          "real collaborator attribution");
      }
      console.log("Z62 real history evidence:", JSON.stringify({ viewport, status: expected.status,
        reason: expected.reason ?? null, revisions: expected.rows.length }));
      const writable = await next.evaluate(async () => (await import("/next/app.js")).currentEdits()?.writable === true);
      assert.equal(writable, true, "canonical enrolled seed is writable");
      await verify(next, viewport, saved, expected, writable);
      await paint(next);
      const before = requests.length, frameCount = frames.length, panelURL = next.url();
      const input = next.locator(selector + " input");
      if (expected.status === "available") {
        const close = next.locator(selector + " [data-r32hist-close]");
        const save = next.locator(selector + " [data-r32cp-save]");
        await close.focus();
        await next.keyboard.press("Tab");
        assert.equal(await input.and(next.getByRole("textbox", { name: /Name a checkpoint of revision/u })).count(), 1);
        assert.equal(await input.evaluate(el => el === document.activeElement), true);
        await next.keyboard.press("Tab");
        assert.equal(await save.and(next.getByRole("button", { name: "Save", exact: true })).count(), 1);
        assert.equal(await save.evaluate(el => el === document.activeElement), true);
        await next.keyboard.press("Shift+Tab");
        assert.equal(await input.evaluate(el => el === document.activeElement), true);
        await next.keyboard.press("Shift+Tab");
        assert.equal(await close.evaluate(el => el === document.activeElement), true);
        await input.fill("Resize focus proof");
        await input.focus();
      }
      const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
      for (const target of [alternate, viewport]) {
        await next.setViewportSize(VIEWPORTS[target]);
        await next.locator(selector + '[data-df-variant="' + target + '"]').waitFor();
        await paint(next);
        await verify(next, target, saved, expected, writable);
        if (expected.status === "available") {
          assert.equal(await input.inputValue(), "Resize focus proof");
          assert.equal(await input.evaluate(el => document.activeElement === el), true);
        }
      }
      await ready(next, frame, saved);
      assert.equal(requests.length, before, "History controls and resize send no requests");
      assert.equal(frames.length, frameCount, "History controls and resize read no frames");
      assert.equal(next.url(), panelURL);
      if (expected.status === "available") {
        await input.fill("");
        await next.locator(selector).focus();
        await measureRegions(region => measureReference({ browser, server, inputs, staged,
          page: next, region, viewport, fixture: "live seeded saved revision and checkpoint history" }),
        [region], viewport, evidence, "Z62 whole-dialog baseline:");
      }
      await next.locator(selector + " [data-r32hist-close]").focus();
      await next.keyboard.press("Escape");
      await next.locator(selector).waitFor({ state: "detached" });
      await noHistory(next, requests.slice(before));
      assert.equal(new URL(next.url()).searchParams.has("float"), false);
      // r36: closing returns to the History button; opening it moves into the dialog.
      const button = next.locator("#next-z11-row2 [data-r32hist-btn]");
      assert.equal(await button.evaluate(el => el === document.activeElement), true);
      await next.keyboard.press("Enter");
      await next.waitForURL(address => address.searchParams.get("float") === "history");
      await ready(next, frame, saved, 90_000);
      assert.equal(await next.locator(selector).evaluate(el => el === document.activeElement), true);
      await next.keyboard.press("Escape");
      await next.locator(selector).waitFor({ state: "detached" });
      assert.equal(await button.evaluate(el => el === document.activeElement), true);
      if (expected.status === "unavailable") {
        assert.ok(region.app.unreachable?.includes(expected.reason),
          "Declare populated History unreachable using real evidence: " + expected.reason);
      } else {
        assert.ok(!region.app.unreachable, "real saved history is reachable");
        assert.ok(expected.rows.length, "populated Harbor Lights has saved revisions");
        await exerciseHistory(ctx);
        await exerciseJoinedSummary(ctx);
        await exerciseOlderHistory(ctx);
      }
      verified = true;
    } finally {
      const start = requests.length;
      await next.setViewportSize(size);
      await next.goto(url);
      await ready(next, frame, saved);
      // A failed History load may still be draining requests during navigation.
      if (verified) {
        await noHistory(next, requests.slice(start));
        assert.equal(await next.locator(allFloats).count(), 0);
      }
    }
  },
  async empty({ next, requests }) { await noHistory(next, requests); },
  async denied({ denied }) { await noHistory(denied); },
  async deniedVariants({ denied, url, frame, assertDenied }) {
    await denied.goto(url + "&float=history");
    await denied.locator(frame + '[data-state="error"]').waitFor();
    await assertDenied(denied);
  },
};
