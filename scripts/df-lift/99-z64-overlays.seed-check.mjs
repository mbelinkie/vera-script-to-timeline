/* global document */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { waitForAsync } from "./wait-async.mjs";
import { assertNamedFocus } from "./z81-focus-order.mjs";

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
      // The previous viewport's real Stash/Undo exercises restore the document
      // but advance its revision. Compare preferences against this viewport's
      // starting revision, not the revision when the project was created.
      const beforeView = await fixture(page, path);
      assert.deepEqual(beforeView.document, original.document);
      const view = next.locator("[data-vs-btn]");
      const panel = next.locator("#r33-view");
      async function expectViewClosed() {
        assert.equal(await panel.count(), 0);
        assert.equal(await view.getAttribute("aria-expanded"), "false");
        assert.ok(await view.evaluate(el => el === document.activeElement));
      }
      await view.focus();
      await next.keyboard.press("Enter");
      await panel.waitFor();
      assert.equal(await panel.and(next.getByRole("dialog", { name: "View settings", exact: true })).count(), 1);
      const sizeStop = { locator: panel.locator("[data-topaa]"), role: "slider", name: "Authoring size, percent of default", disabled: false };
      const thumbsStop = { locator: panel.locator("[data-topthumb]"), role: "slider", name: "Thumbnail size. 0% shows words only", disabled: false };
      await assertNamedFocus(next, sizeStop, "View settings initial");
      const sliderValues = () => panel.getByRole("slider").evaluateAll(nodes => nodes.map(node => node.value));
      const warnings = panel.getByRole("checkbox", { name: "Warn before changing a recorded sentence", exact: true });
      assert.equal(await warnings.isChecked(), true, "recording warnings default to on");
      const values = await sliderValues();
      assert.deepEqual(values, ["100", "22"]);
      await next.keyboard.press("ArrowRight");
      assert.equal(await sizeStop.locator.inputValue(), "105");
      assert.equal(await sizeStop.locator.getAttribute("aria-valuetext"), "105%");
      await next.keyboard.press("Tab");
      await assertNamedFocus(next, thumbsStop, "View settings forward");
      await next.keyboard.press("End");
      await next.keyboard.press("Shift+Tab");
      await assertNamedFocus(next, sizeStop, "View settings reverse");
      assert.deepEqual(await sliderValues(), ["105", "100"]);
      assert.equal(await thumbsStop.locator.getAttribute("aria-valuetext"), "100%");
      await sizeStop.locator.dblclick();
      await thumbsStop.locator.dblclick();
      assert.deepEqual(await sliderValues(), values);
      assert.equal(await warnings.isChecked(), true, "slider changes leave recording warnings enabled");
      await sizeStop.locator.focus();
      const afterView = await fixture(page, path);
      assert.deepEqual(afterView.document, original.document);
      assert.equal(afterView.revision, beforeView.revision, `View settings must not write at ${size.width}x${size.height}`);
      await next.keyboard.press("Escape");
      await expectViewClosed();

      await view.click();
      await panel.getByText("Only changes your view. Others don’t see it.", { exact: true }).click();
      assert.equal(await panel.count(), 1, "plain panel text does not dismiss View");
      await next.keyboard.press("Escape");
      await expectViewClosed();

      await view.click();
      const focusInView = () => view.evaluate(el => el.closest('[data-popwrap="vs"]').contains(document.activeElement));
      assert.ok(await focusInView());
      for (let n = 0; n < 6 && await focusInView(); n++) await next.keyboard.press("Tab");
      assert.ok(!await focusInView(), "Tab can leave nonmodal View");
      assert.ok(await next.evaluate(() => document.activeElement !== document.body), "Tab reached a page control");
      assert.equal(await panel.count(), 1, "Tab leaves View open");
      await next.keyboard.press("Escape");
      await expectViewClosed();

      const notice = next.locator(toast);
      async function stashAndUndo() {
        await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).click();
        await next.locator('[data-cmt-rm-item="stash"]').click();
        await notice.waitFor();
        assert.match(await notice.textContent(), /Stashed /u);
        assert.equal(await notice.getAttribute("role"), "status");
        const stashed = await fixture(page, path);
        assert.ok(!stashed.document.activeDraft.blocks.some(b => b.id === row.id));
        assert.ok(stashed.document.stash.some(b => b.rows.some(r => r.id === row.id)));
        assert.equal(await notice.getAttribute("aria-live"), "polite");
        await notice.hover();
        const undo = notice.locator("[data-cmt-undo]");
        const dismiss = notice.locator("[data-cmt-toast-x]");
        await undo.focus();
        await next.keyboard.press("Tab");
        await assertNamedFocus(next, { locator: dismiss, role: "button", name: "Dismiss notification" }, "Toast forward");
        await next.keyboard.press("Shift+Tab");
        await assertNamedFocus(next, { locator: undo, role: "button", name: "Undo" }, "Toast reverse");
        await next.keyboard.press("Enter");
        await notice.waitFor();
        await next.waitForFunction(() => document.querySelector("[data-cmt-toast]")?.textContent.includes("Action undone."));
        assert.equal(await notice.locator("[data-cmt-undo]").count(), 0);
        assert.deepEqual((await fixture(page, path)).document, original.document);
      }
      await stashAndUndo();
      // A known live control precedes entry into the ordinary Undo receipt.
      // Exercise Escape and native Enter across the two sizes.
      await notice.hover();
      await view.focus();
      assert.ok(await view.evaluate(el => el === document.activeElement));
      if (size.width === 1280) {
        // Keyboard opening has no outside pointerdown. Both overlays can coexist;
        // Escape on the toast must not strand either overlay or steal its focus return.
        await next.keyboard.press("Enter");
        await panel.waitFor();
        await view.focus();
      }
      const close = notice.locator("[data-cmt-toast-x]");
      await close.focus();
      assert.ok(await close.evaluate(el => el === document.activeElement));
      await next.keyboard.press(size.width === 1280 ? "Escape" : "Enter");
      assert.equal(await notice.count(), 0);
      await expectViewClosed();
      assert.deepEqual((await fixture(page, path)).document, original.document);

      // A fresh actual receipt exercises native Space activation at each size.
      await stashAndUndo();
      await notice.hover();
      await view.focus();
      assert.ok(await view.evaluate(el => el === document.activeElement));
      await close.focus();
      assert.ok(await close.evaluate(el => el === document.activeElement));
      await next.keyboard.down("Space");
      assert.equal(await notice.count(), 1, "Space activates the native button on release");
      await next.keyboard.up("Space");
      assert.equal(await notice.count(), 0);
      await expectViewClosed();
      // Native clicks must not scroll a still-focused offscreen script control
      // back into view, including the later authoritative Undo redraw.
      const stash = async () => {
        await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).click();
        await next.locator('[data-cmt-rm-item="stash"]').click();
        await notice.waitFor();
        assert.match(await notice.textContent(), /Stashed /u);
        assert.ok(!(await fixture(page, path)).document.activeDraft.blocks.some(b => b.id === row.id));
      };
      const scrollPosition = () => next.evaluate(() => ({
        top: document.getElementById("next-page-scroller").scrollTop, window: globalThis.scrollY,
      }));
      const scrollAway = async () => {
        // Keep a real script field focused while moving the scroller away.
        const prior = next.locator("#z20-script [data-prose][contenteditable=true]").first();
        await notice.hover();
        await prior.focus();
        const position = await prior.evaluate(el => {
          const scroller = document.getElementById("next-page-scroller");
          scroller.scrollTop = scroller.scrollHeight;
          const field = el.getBoundingClientRect(), view = scroller.getBoundingClientRect();
          return { top: scroller.scrollTop, offscreen: field.bottom < view.top,
            focused: document.activeElement === el };
        });
        assert.ok(position.top > 0 && position.offscreen && position.focused, JSON.stringify(position));
        return { prior, before: await scrollPosition() };
      };
      await stash();
      const dismissed = await scrollAway();
      await notice.locator("[data-cmt-toast-x]").click();
      assert.equal(await notice.count(), 0);
      assert.ok(await dismissed.prior.evaluate(el => document.activeElement === el));
      assert.deepEqual(await scrollPosition(), dismissed.before, "native X preserves scroller and window");
      // Restore through the real header Undo, then get a fresh action receipt.
      await next.locator("#next-z11-row2 [data-undo]").click();
      await waitForAsync(next, async () => (await import("/next/app.js")).currentEdits()?.save === "saved");
      assert.deepEqual((await fixture(page, path)).document, original.document);
      await stash();
      const undone = await scrollAway();
      await notice.locator("[data-cmt-undo]").click();
      await next.waitForFunction(() => document.querySelector("[data-cmt-toast]")?.textContent.includes("Action undone."));
      assert.deepEqual(await scrollPosition(), undone.before, "native Undo preserves scroll after redraw");
      assert.ok(await next.locator(`#z20-script [data-rowmenu="${row.id}"]`).evaluate(el => document.activeElement === el));
      assert.deepEqual((await fixture(page, path)).document, original.document);
    }
    await next.goto(origin + "/next/?project=" + seed.document.projectId);
    await next.locator(frame).waitFor({ timeout: 30_000 });
  },
};
