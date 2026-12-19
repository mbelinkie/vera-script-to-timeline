import assert from "node:assert/strict";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { isNextLibraryRead } from "./measure-seed.mjs";
import { assertNamedFocus } from "./z81-focus-order.mjs";

const player = ".z55-player";
const wait = { timeout: 120_000 };
const range = async dialog => ({
  start: Number(await dialog.getAttribute("data-z55-start-frame")),
  end: Number(await dialog.getAttribute("data-z55-end-frame")),
});
async function open(page, clipId, keyboard = false) {
  const card = page.locator('[data-z41-card="' + clipId + '"]');
  if (keyboard) await card.press("Enter", wait);
  else await card.locator("[data-ftitle]").click(wait);
  const dialog = page.locator(player);
  await dialog.locator("img").waitFor(wait);
  await page.waitForFunction(selector => {
    const panel = globalThis.document.querySelector(selector);
    const image = panel?.querySelector("img");
    return image?.complete && image.naturalWidth > 0 && panel.hasAttribute("data-z55-frame");
  }, player, wait);
  return dialog;
}
async function close(dialog) {
  await dialog.getByRole("button", { name: "Close the clip player" }).click();
  await dialog.waitFor({ state: "detached" });
}

export default {
  id: "z55-library-player",
  async afterLoad({ next, browser, origin, url, report, viewport, size, reload, evidence, saved, readSaved }) {
    assert.equal(await next.locator(player).count(), 0, "Library player never opens on initial load");
    // Keep the card-only seed's GET/first-frame request accounting untouched.
    // The separate context is enrolled from this disposable seed, not the Producer.
    if (reload) return;
    const clip = report.research.clips.harbor;
    assert.ok(clip?.id, "seed must contain the real logged harbor clip");
    const context = await browser.newContext({ storageState: await next.context().storageState(), viewport: size });
    try {
      const page = await context.newPage();
      const media = [], unexpected = [], errors = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("request", request => {
        if (request.url().startsWith("blob:")) return;
        if (request.method() === "GET" && request.url().startsWith(origin + "/")) return;
        if (request.method() === "POST" && request.url() === origin + "/authoring/research-media" &&
            request.postDataJSON().action === "frame") return;
        if (isNextLibraryRead(request, origin)) {
          media.push(request.postDataJSON());
          return;
        }
        unexpected.push({ method: request.method(), url: request.url() });
      });
      await page.goto(url);
      await page.locator('#next-frame[data-state="ready"]').waitFor(wait);
      const card = page.locator('[data-z41-card="' + clip.id + '"]');
      const title = card.locator("[data-ftitle]");
      let dialog = await open(page, clip.id, true);
      await assertNamedFocus(page, { locator: dialog, role: "dialog", name: "Clip player" }, "Z55 card Enter");
      await page.keyboard.press("Tab");
      await assertNamedFocus(page, { locator: dialog.getByRole("button", { name: "Close the clip player" }),
        role: "button", name: "Close the clip player" }, "Z55 first Tab");
      await page.keyboard.press("Tab");
      await assertNamedFocus(page, { locator: dialog.getByRole("button", { name: "▶ Play" }),
        role: "button", name: "▶ Play" }, "Z55 second Tab");
      await page.keyboard.press("Shift+Tab");
      await assertNamedFocus(page, { locator: dialog.getByRole("button", { name: "Close the clip player" }),
        role: "button", name: "Close the clip player" }, "Z55 reverse Tab");
      // The Library replaces card nodes across the two supported sizes. The
      // same owned clip must retain its original keyboard entry point.
      const oldCard = await card.elementHandle();
      try {
        await page.setViewportSize(size.width === 1280 ? { width: 1024, height: 768 } : { width: 1280, height: 800 });
        await page.waitForFunction(element => !element.isConnected, oldCard, wait);
        assert.equal(await dialog.count(), 1);
        await assertNamedFocus(page, { locator: dialog.getByRole("button", { name: "Close the clip player" }),
          role: "button", name: "Close the clip player" }, "Z55 resize while focused");
      } finally { await oldCard.dispose(); }
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await card.evaluate(el => el.ownerDocument.activeElement === el), true, "Escape restores replacement keyboard card stop");
      await page.keyboard.press("Tab");
      await assertNamedFocus(page, { locator: title, role: "button",
        name: "Preview " + await card.getAttribute("data-z41-title") + " at its logged range" }, "Z55 next card stop");
      await page.keyboard.press("Enter");
      await dialog.locator("img").waitFor(wait);
      await page.waitForFunction(selector => globalThis.document.querySelector(selector)?.hasAttribute("data-z55-frame"), player, wait);
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached" });
      assert.equal(await title.evaluate(el => el.ownerDocument.activeElement === el), true);
      const resizedCard = await card.elementHandle();
      try {
        await page.setViewportSize(size);
        await page.waitForFunction(element => !element.isConnected, resizedCard, wait);
      } finally { await resizedCard.dispose(); }
      console.log("DF-81 Z55: native card/title Enter, dialog Tab/Shift+Tab, resize, Escape restores each opener");
      const nested = card.locator("[data-flabadd]");
      await nested.press("Enter");
      assert.equal(await page.locator(player).count(), 0, "nested label action cannot preview");
      dialog = await open(page, clip.id);
      const initial = await range(dialog);
      assert.equal(initial.start, 0);
      assert.ok(initial.end > 3, "seed has enough decoded frames to trim");
      assert.equal(await dialog.getAttribute("data-z55-frame"), "0");
      assert.equal(await dialog.locator("video").count(), 0, "open paused");
      assert.equal(await dialog.locator("[data-player-trimbtn]").getAttribute("aria-expanded"), "true");
      await dialog.screenshot({ path: path.join(evidence, "z55-" + viewport + "-expanded.png") });
      await dialog.getByRole("button", { name: "▶ Play" }).click();
      await page.waitForFunction(selector => {
        const panel = globalThis.document.querySelector(selector);
        const video = panel?.querySelector("video");
        return video?.videoWidth > 0 && video.currentTime > 0 && Number(panel.getAttribute("data-z55-frame")) > 0;
      }, player, wait);
      assert.ok(media.some(r => r.action === "preview" && r.startFrame === 0 && r.endFrame === initial.end));
      await close(dialog);
      dialog = await open(page, clip.id);
      const inHandle = dialog.getByRole("slider", { name: "Trim in" });
      await inHandle.press("ArrowRight");
      await page.waitForFunction(selector => globalThis.document.querySelector(selector)?.getAttribute("data-z55-start-frame") === "1" &&
        !globalThis.document.querySelector(selector)?.querySelector("[data-player-trimbtn]").disabled, player, wait);
      const retained = await range(dialog);
      assert.deepEqual(retained, { start: 1, end: initial.end });
      assert.equal(await inHandle.getAttribute("aria-valuenow"), "1");
      assert.equal(await inHandle.getAttribute("aria-valuemin"), "0");
      assert.equal(await inHandle.getAttribute("aria-valuemax"), String(initial.end - 1));
      const outHandle = dialog.getByRole("slider", { name: "Trim out" });
      assert.equal(await outHandle.getAttribute("aria-valuemin"), "2");
      assert.equal(await outHandle.getAttribute("aria-valuenow"), String(initial.end));
      // Begin a real native drag, then cancel via Escape before pointer release.
      const handleBox = await inHandle.boundingBox(), trackBox = await dialog.locator("[data-trimtrack]").boundingBox();
      assert.ok(handleBox && trackBox);
      await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
      await page.mouse.down();
      await page.mouse.move(trackBox.x + trackBox.width * .5, trackBox.y + trackBox.height / 2);
      assert.notEqual((await range(dialog)).start, retained.start, "draft visibly moves");
      await page.keyboard.press("Escape");
      await page.mouse.up();
      assert.deepEqual(await range(dialog), retained, "cancel restores previous range");
      await close(dialog);
      dialog = await open(page, clip.id);
      assert.deepEqual(await range(dialog), retained, "reopen retains completed trim");
      await dialog.locator("[data-player-trimbtn]").press("Space");
      await page.waitForFunction(selector => {
        const panel = globalThis.document.querySelector(selector);
        return panel?.getAttribute("data-z55-frame") === "1" && panel.querySelector("img")?.complete;
      }, player, wait);
      assert.equal(await dialog.locator("[data-player-trimbtn]").getAttribute("aria-expanded"), "false");
      assert.equal(await dialog.getByRole("slider", { name: "Trim in" }).count(), 0);
      assert.equal(await dialog.getByRole("slider", { name: "Trim out" }).count(), 0);
      await dialog.screenshot({ path: path.join(evidence, "z55-" + viewport + "-collapsed.png") });
      await dialog.getByRole("button", { name: "▶ Play" }).click();
      await page.waitForFunction(selector => {
        const panel = globalThis.document.querySelector(selector);
        const video = panel?.querySelector("video");
        return video?.videoWidth > 0 && video.currentTime > 0 && panel.hasAttribute("data-z55-frame");
      }, player, wait);
      assert.ok(media.some(r => r.action === "preview" && r.startFrame === retained.start && r.endFrame === retained.end));
      await close(dialog);
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor(wait);
      dialog = await open(page, clip.id);
      assert.deepEqual(await range(dialog), retained, "reload retains personal trim");
      await close(dialog);
      assert.deepEqual(await readSaved(), saved, "no saved document mutation");
      for (const body of media) {
        assert.equal(body.clipId, clip.id);
        assert.equal(body.clipVersion, clip.version);
        assert.equal(body.researchProjectId, report.research.projectId);
        assert.equal(body.timelineProjectId, saved.document.projectId);
      }
      assert.deepEqual(unexpected, []);
      assert.deepEqual(errors, []);
      await writeFile(path.join(evidence, "z55-" + viewport + ".json"), JSON.stringify({ initial, retained, media }, null, 2) + "\n");
    } finally { await context.close(); }
  },
};
