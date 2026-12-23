/* global document, NodeFilter */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

export const typedViewports = [{ width: 1280, height: 800 }, { width: 1024, height: 768 }];
export const readyFrame = '#next-frame[data-state="ready"]';

export async function readTypedFixture(page, id, body) {
  const path = body ? "/authoring/projects" : "/authoring/projects/" + id + "/document";
  const result = await page.evaluate(async ({ path, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(path, { method: body ? "POST" : "GET", headers,
      body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  }, { path, body });
  assert.ok(result.status >= 200 && result.status < 300, path + ": " + result.status);
  return result.body;
}

export async function openTypedCopy({ next, page, origin, saved }, size) {
  const id = randomUUID();
  const copy = JSON.parse(JSON.stringify(saved.document).replaceAll(saved.document.projectId, id));
  copy.id = randomUUID();
  await readTypedFixture(page, id, { projectId: id, title: copy.title, clientRequestId: randomUUID(), document: copy });
  const head = await readTypedFixture(page, id);
  await next.setViewportSize(size);
  await next.goto(origin + "/next/?project=" + id);
  await next.locator(readyFrame).waitFor({ timeout: 30_000 });
  return { id, head, read: () => readTypedFixture(page, id) };
}

// Use the saved text's UTF-16 offsets only before editing, and the actual
// writer-returned offsets after editing. A real native caret/input is required.
export async function typeInside(next, prose, row, token) {
  assert.match(token.value, /^[a-z]{3,}[.,;:!?]?$/iu);
  const handle = await prose.elementHandle();
  const before = await next.evaluate(async () => (await import("/next/app.js")).currentEdits().revision);
  await prose.scrollIntoViewIfNeeded();
  await prose.evaluate((el, token) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let at = token.startOffset + 1;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (at >= node.length) { at -= node.length; continue; }
      el.focus();
      document.getSelection().collapse(node, at);
      return;
    }
    throw new Error("no live typing caret");
  }, token);
  await next.keyboard.type("q");
  const expected = row.text.slice(0, token.startOffset + 1) + "q" + row.text.slice(token.startOffset + 1);
  // Evaluate a synchronous predicate: an async one returns a truthy Promise and
  // would end the wait before the save lands.
  const app = await next.evaluateHandle(() => import("/next/app.js"));
  await next.waitForFunction(([app, before]) => {
    const state = app.currentEdits();
    return state.message || state.save === "saved" && state.revision > before;
  }, [app, before], { timeout: 15_000 });
  await app.dispose();
  assert.equal(await next.evaluate(async () => (await import("/next/app.js")).currentEdits().message), "");
  assert.equal(await prose.textContent(), expected);
  assert.ok(await handle.evaluate(el => el.isConnected && document.activeElement === el),
    "native typing settles without leaving or replacing the original focused prose");
  await handle.dispose();
  return expected;
}

export async function liveWordCenter(prose, token) {
  return prose.evaluate((el, token) => {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let at = token.startOffset;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (at >= node.length) { at -= node.length; continue; }
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + token.value.length);
      if (range.toString() !== token.value) throw new Error("wrong live target " + token.value);
      const box = range.getClientRects()[0];
      if (!box || !box.width) throw new Error("no live word rectangle");
      return [box.x + box.width / 2, box.y + box.height / 2];
    }
    throw new Error("no live word " + token.id);
  }, token);
}
