/* global document, NodeFilter */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { savedLibraryUses } from "../../packages/project-service-host/browser/next/z41-library-data.js";

const ready = '#next-frame[data-state="ready"]';
const transient = "[data-z53-ghost],[data-z53-line],[data-z53-words],[data-z53-source]";
const card = (row, payload) => `[data-rowid="${row}"] > [data-next-card-payload="${payload}"]`;
async function fixture(page, path, method = "GET", body) {
  const result = await page.evaluate(async ({ path, method, body }) => {
    const headers = { "X-VERA-Authoring": "1", "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { path, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + path + ": " + result.status);
  return result.body;
}
const state = next => next.evaluate(async () => (await import("/next/app.js")).currentEdits());
async function savedAfter(next, revision) {
  await next.waitForFunction(async revision => {
    const app = await import("/next/app.js"), state = app.currentEdits();
    return state.message || state.save === "saved" && state.revision > revision && app.currentProject()?.head.revision === state.revision;
  }, revision, { timeout: 15_000 });
  assert.equal((await state(next)).message, "");
}
async function originPoint(locator) {
  return locator.evaluate(node => {
    const r = node.getBoundingClientRect();
    for (const y of [.5, .25, .75, .1, .9]) for (const x of [.06, .15, .4, .8, .95]) {
      const left = r.left + r.width * x, top = r.top + r.height * y;
      const hit = document.elementFromPoint(left, top);
      const control = hit?.closest("button,a,input,select,textarea,[contenteditable=true],[role=button],[data-z52-drag]");
      if (hit && node.contains(hit) && (!control || control === node || node.hasAttribute("data-z41-card") &&
          control.matches("[data-ftitle],[data-fthumb]"))) return [left, top];
    }
    throw Error("No visible drag origin in real card " + node.outerHTML.slice(0, 150));
  });
}
async function drag(next, source, point, { cancel = false, feedback = "[data-z53-line]" } = {}) {
  const from = await originPoint(source), before = await state(next);
  await next.mouse.move(...from);
  await next.mouse.down();
  try {
    await next.mouse.move(...point, { steps: 8 });
    assert.equal(await next.locator("[data-z53-ghost]").count(), 1);
    assert.equal(await next.locator("[data-z53-source]").count(), 1);
    if (feedback) assert.ok(await next.locator(feedback).count() > 0);
    const during = await state(next);
    assert.equal(during.revision, before.revision);
    assert.deepEqual(during.undo, before.undo);
    if (cancel) await next.keyboard.press("Escape");
  } finally { await next.mouse.up(); }
  assert.equal(await next.locator(transient).count(), 0);
  if (cancel) {
    const after = await state(next);
    assert.equal(after.revision, before.revision);
    assert.deepEqual(after.document, before.document);
  } else {
    await savedAfter(next, before.revision);
    assert.equal((await state(next)).undo.length, before.undo.length + 1);
  }
}
async function rowPoint(next, rowId) {
  return next.locator(`[data-rowid="${rowId}"]`).evaluate(node => {
    const r = node.getBoundingClientRect(), band = node.closest("[data-rowband]").getBoundingClientRect();
    const x = r.left + r.width / 2, y = Math.max(band.top + 18, r.top + 18);
    if (!node.contains(document.elementFromPoint(x, y))) throw Error("Destination row not visible");
    return [x, y];
  });
}
async function selectWord(next, row) {
  const token = row.tokens.find(t => t.spoken !== false);
  assert.ok(token);
  return next.locator(`[data-prose="${row.id}"]`).evaluate((prose, token) => {
    const walker = document.createTreeWalker(prose, NodeFilter.SHOW_TEXT);
    let offset = 0;
    while (walker.nextNode()) {
      const text = walker.currentNode;
      if (token.startOffset >= offset && token.endOffset <= offset + text.length) {
        const range = document.createRange();
        range.setStart(text, token.startOffset - offset);
        range.setEnd(text, token.endOffset - offset);
        const selection = document.getSelection();
        selection.removeAllRanges(); selection.addRange(range);
        const r = range.getBoundingClientRect();
        return [r.left + r.width / 2, r.top + r.height / 2];
      }
      offset += text.length;
    }
    throw Error("No committed spoken token range");
  }, token);
}
export default {
  id: "z53-card-drag",
  async afterLoad({ next }) {
    assert.ok(await next.locator("[data-z53-draggable]").count() > 0);
    assert.ok(await next.locator("[data-z53-library]").count() > 0);
    assert.equal(await next.locator(transient).count(), 0);
  },
  async afterStates({ next, page, origin, saved: seed, report }) {
    // Every mutation is on an independent saved fixture, never the shared seed.
    for (const [width, height] of [[1280, 800], [1024, 768]]) {
      const copyId = randomUUID(), copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
      copy.id = randomUUID();
      await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title, clientRequestId: randomUUID(), document: copy });
      const path = `/authoring/projects/${copyId}/document`;
      const original = await fixture(page, path);
      await next.setViewportSize({ width, height });
      await next.goto(origin + "/next/?project=" + copyId);
      await next.locator(ready).waitFor({ timeout: 30_000 });
      const row = id => original.document.activeDraft.blocks.find(r => r.id === id);
      const from = row(report.allRows.c3), to = row(report.allRows.fpr1), selected = row(report.allRows.c1);
      assert.equal(from.type, "narration"); assert.equal(to.type, "visual_only"); assert.equal(selected.type, "narration");
      const slot = from.primaryVisualSequence.slots.find(s => s.kind === "content" && s.payload.kind === "visual");
      assert.ok(slot);
      const source = next.locator(card(from.id, slot.payload.payloadId));
      await source.scrollIntoViewIfNeeded();
      await next.locator(`[data-rowid="${to.id}"]`).scrollIntoViewIfNeeded();
      const point = await rowPoint(next, to.id);
      await drag(next, source, point, { cancel: true });
      assert.deepEqual((await fixture(page, path)).document, original.document);
      await drag(next, source, point);
      let head = await fixture(page, path);
      let target = head.document.activeDraft.blocks.find(r => r.id === to.id);
      const payloads = [target.payload, ...(target.additionalVisuals ?? []).map(v => v.payload)];
      assert.equal(payloads.length, 2);
      assert.deepEqual(payloads.find(p => p.payloadId === slot.payload.payloadId), slot.payload);
      // Same-row reorder from actual saved identities, not an ordinal or clip ID.
      const last = next.locator(card(to.id, payloads[1].payloadId));
      const first = next.locator(card(to.id, payloads[0].payloadId));
      await last.scrollIntoViewIfNeeded(); await first.scrollIntoViewIfNeeded();
      const firstBox = await first.boundingBox();
      await drag(next, last, [firstBox.x + firstBox.width / 2, firstBox.y + Math.min(16, firstBox.height / 4)]);
      head = await fixture(page, path);
      target = head.document.activeDraft.blocks.find(r => r.id === to.id);
      assert.deepEqual([target.payload, ...target.additionalVisuals.map(v => v.payload)], [...payloads].reverse());
      // Move a wordless card to a narrated row, where it is a real waiting occurrence.
      const wordless = next.locator(card(to.id, slot.payload.payloadId));
      await wordless.scrollIntoViewIfNeeded();
      await next.locator(`[data-rowid="${selected.id}"]`).scrollIntoViewIfNeeded();
      await drag(next, wordless, await rowPoint(next, selected.id));
      head = await fixture(page, path);
      const waiting = head.document.activeDraft.blocks.find(r => r.id === selected.id).unattachedVisuals.find(v => v.payload.payloadId === slot.payload.payloadId);
      assert.deepEqual(waiting.payload, slot.payload);
      await next.locator(card(selected.id, slot.payload.payloadId) + " [data-z53-attach]").waitFor();
      // Undo all three: exact saved fixture restored, including trims/coverage.
      for (let i = 0; i < 3; i++) {
        const before = await state(next);
        await next.keyboard.press("ControlOrMeta+z");
        await savedAfter(next, before.revision);
      }
      assert.deepEqual((await fixture(page, path)).document, original.document);
      // Authorized footage is copied onto an exact existing word selection.
      const library = next.locator('[data-z53-library][data-z41-script-count="0"]').first();
      await library.scrollIntoViewIfNeeded();
      await next.locator(`[data-prose="${selected.id}"]`).scrollIntoViewIfNeeded();
      const clipId = await library.getAttribute("data-z41-card"), projectId = await library.getAttribute("data-z41-project");
      const uses = doc => savedLibraryUses(doc).filter(use => use.clipId === clipId && use.projectId === projectId && use.surface === "script");
      const word = await selectWord(next, selected);
      await drag(next, library, word, { feedback: '[data-z53-words="on"]' });
      head = await fixture(page, path);
      assert.equal(uses(head.document).length, uses(original.document).length + 1);
      assert.equal(await next.locator(`[data-z41-card="${clipId}"]`).getAttribute("data-z41-script-count"), String(uses(head.document).length));
      await next.reload(); await next.locator(ready).waitFor({ timeout: 30_000 });
      assert.deepEqual((await state(next)).document, head.document);
    }
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(ready).waitFor({ timeout: 30_000 });
  },
  async empty({ next }) { assert.equal(await next.locator("[data-z53-draggable]").count(), 0); },
  async denied({ next }) { assert.equal(await next.locator("[data-z53-draggable],[data-z53-library]").count(), 0); },
};
