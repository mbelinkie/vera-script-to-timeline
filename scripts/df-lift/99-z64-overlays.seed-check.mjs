/* global document */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

async function fixture(page, pathname, method = "GET", body) {
  const result = await page.evaluate(async ({ pathname, method, body }) => {
    const headers = { "X-VERA-Authoring": "1",
      "X-VERA-Session": globalThis.localStorage.getItem("vera.authoring.sessionProof") ?? "" };
    if (body !== undefined) headers["Content-Type"] = "application/json";
    const response = await globalThis.fetch(pathname, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }, { pathname, method, body });
  assert.ok(result.status >= 200 && result.status < 300, method + " " + pathname + ": " + result.status);
  return result.body;
}
const frame = '#next-frame[data-state="ready"]';
const toast = "[data-cmt-toast]";

export default {
  id: "z64-overlays",
  async afterLoad({ next }) {
    assert.equal(await next.locator(toast).count(), 0);
  },
  async afterStates({ next, page, origin, saved: seed }) {
    const copyId = randomUUID();
    const copy = JSON.parse(JSON.stringify(seed.document).replaceAll(seed.document.projectId, copyId));
    copy.id = randomUUID();
    await fixture(page, "/authoring/projects", "POST", { projectId: copyId, title: copy.title,
      clientRequestId: randomUUID(), document: copy });
    const path = "/authoring/projects/" + copyId + "/document";
    const original = await fixture(page, path);
    const row = original.document.activeDraft.blocks.find(b => b.type === "narration" && !b.plainDirection && b.text.length > 20);
    assert.ok(row);
    for (const size of [{ width: 1280, height: 800 }, { width: 1024, height: 768 }]) {
      await next.setViewportSize(size);
      await next.goto(origin + "/next/?project=" + copyId);
      await next.locator(frame).waitFor({ timeout: 30_000 });
      const view = next.locator("[data-vs-btn]");
      await view.click();
      await next.locator("#r33-view").waitFor();
      assert.equal(await next.locator("#r33-view").getAttribute("role"), "dialog");
      await next.keyboard.press("Escape");
      assert.equal(await next.locator("#r33-view").count(), 0);
      assert.ok(await view.evaluate(el => el === document.activeElement));

      await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).click();
      await next.locator('[data-cmt-rm-item="stash"]').click();
      const notice = next.locator(toast);
      await notice.waitFor();
      assert.match(await notice.textContent(), /Stashed /u);
      assert.equal(await notice.getAttribute("role"), "status");
      const stashed = await fixture(page, path);
      assert.ok(!stashed.document.activeDraft.blocks.some(b => b.id === row.id));
      assert.ok(stashed.document.stash.some(b => b.rows.some(r => r.id === row.id)));
      await notice.locator("[data-cmt-undo]").click();
      await notice.waitFor();
      await next.waitForFunction(() => document.querySelector("[data-cmt-toast]")?.textContent.includes("Action undone."));
      assert.equal(await notice.locator("[data-cmt-undo]").count(), 0);
      assert.deepEqual((await fixture(page, path)).document, original.document);
      await notice.locator("[data-cmt-toast-x]").click();
      assert.equal(await notice.count(), 0);
    }
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame).waitFor({ timeout: 30_000 });
  },
};
