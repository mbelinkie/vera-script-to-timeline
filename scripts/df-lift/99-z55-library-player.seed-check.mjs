import assert from "node:assert/strict";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { isNextLibraryRead } from "./measure-seed.mjs";

const player = ".z55-player";
const wait = { timeout: 120_000 };
const range = async dialog => ({
  start: Number(await dialog.getAttribute("data-z55-start-frame")),
  end: Number(await dialog.getAttribute("data-z55-end-frame")),
});
async function open(page, clipId) {
  await page.locator('[data-z41-card="' + clipId + '"] [data-ftitle]').click(wait);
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
      let dialog = await open(page, clip.id);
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
      await dialog.locator("[data-player-trimbtn]").click();
      await page.waitForFunction(selector => {
        const panel = globalThis.document.querySelector(selector);
        return panel?.getAttribute("data-z55-frame") === "1" && panel.querySelector("img")?.complete;
      }, player, wait);
      assert.equal(await dialog.locator("[data-player-trimbtn]").getAttribute("aria-expanded"), "false");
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
