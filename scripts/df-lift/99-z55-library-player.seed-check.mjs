import assert from "node:assert/strict";
import path from "node:path";
import { writeFile } from "node:fs/promises";
import { isNextLibraryRead, isThumbnailRequest } from "./measure-seed.mjs";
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
  return ready(page);
}
async function ready(page) {
  const dialog = page.locator(player);
  await dialog.locator("img").waitFor(wait);
  await page.waitForFunction(selector => {
    const panel = globalThis.document.querySelector(selector);
    const image = panel?.querySelector("img");
    return image?.complete && image.naturalWidth > 0 && panel.hasAttribute("data-z55-frame");
  }, player, wait);
  return dialog;
}
async function verifiedRange(page, expected) {
  await page.waitForFunction(({ selector, expected }) => {
    const panel = globalThis.document.querySelector(selector);
    return panel?.getAttribute("data-z55-start-frame") === String(expected.start) &&
      panel.getAttribute("data-z55-end-frame") === String(expected.end) &&
      !panel.querySelector("[data-player-trimbtn]").disabled;
  }, { selector: player, expected }, wait);
}
const focused = locator => locator.evaluate(el => el === el.ownerDocument.activeElement);
const geometry = dialog => dialog.evaluate(panel => {
  const box = panel.getBoundingClientRect();
  const transcript = panel.querySelector("[data-trbox]").getBoundingClientRect();
  const stage = panel.querySelector(".z55-stage").getBoundingClientRect();
  return { width: box.width, height: box.height, transcriptHeight: transcript.height,
    stageWidth: stage.width, stageHeight: stage.height };
});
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
        if (request.url().startsWith("blob:") || isThumbnailRequest(request)) return;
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
      const described = page.waitForResponse(response => response.url() === origin + "/authoring/research-library-media" &&
        response.request().postDataJSON()?.action === "describe" && response.ok(), wait);
      dialog = await open(page, clip.id);
      const description = await (await described).json();
      const segmentFrames = Math.ceil(3 * description.frameRate.numerator / description.frameRate.denominator);
      const firstSegment = (start, end) => ({ startFrame: start, endFrame: Math.min(end, start + segmentFrames) });
      const exactSegment = (r, start, end) => r.action === "segment" && r.mediaReferenceId === description.mediaReferenceId &&
        r.startFrame === firstSegment(start, end).startFrame && r.endFrame === firstSegment(start, end).endFrame;
      const initial = await range(dialog);
      assert.equal(initial.start, 0);
      assert.ok(initial.end > 3, "seed has enough decoded frames to trim");
      assert.equal(await dialog.getAttribute("data-z55-frame"), "0");
      assert.equal(await dialog.locator("video").count(), 0, "open paused");
      assert.equal(await dialog.locator("[data-player-trimbtn]").getAttribute("aria-expanded"), "true");
      const expandedGeometry = await geometry(dialog);
      await dialog.screenshot({ path: path.join(evidence, "z55-" + viewport + "-expanded.png") });
      const transcript = dialog.locator("[data-trbox]");
      await transcript.scrollIntoViewIfNeeded(wait);
      assert.ok(await transcript.evaluate(el => {
        const panel = el.closest(".z55-player");
        const box = el.getBoundingClientRect(), bounds = panel.getBoundingClientRect();
        return box.height > 0 && box.bottom > bounds.top && box.top < bounds.bottom;
      }), "expanded transcript remains reachable by scrolling");
      await dialog.evaluate(panel => { panel.scrollTop = 0; });
      await dialog.getByRole("button", { name: "▶ Play" }).click();
      await page.waitForFunction(selector => {
        const panel = globalThis.document.querySelector(selector);
        const video = panel?.querySelector("video");
        return video?.videoWidth > 0 && video.currentTime > 0 && Number(panel.getAttribute("data-z55-frame")) > 0;
      }, player, wait);
      assert.ok(media.some(r => exactSegment(r, 0, initial.end)));
      // Playback crosses its segment boundaries in the same element, up to and
      // including the last logged frame, and reads each frame's media once.
      assert.ok(initial.end > segmentFrames, "seed clip is longer than one segment");
      await dialog.locator("video").evaluate(video => { video.dataset.firstElement = "1"; });
      await dialog.getByRole("status").filter({ hasText: "Playback finished." }).waitFor(wait);
      assert.equal(await dialog.locator("video").getAttribute("data-first-element"), "1");
      assert.equal(await dialog.getAttribute("data-z55-frame"), String(initial.end - 1));
      const segments = media.filter(r => r.action === "segment");
      segments.forEach((r, index) => assert.equal(r.startFrame, segments[index - 1]?.endFrame ?? 0));
      assert.equal(segments.at(-1).endFrame, initial.end);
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
      const collapsedGeometry = await geometry(dialog);
      await dialog.screenshot({ path: path.join(evidence, "z55-" + viewport + "-collapsed.png") });
      await dialog.getByRole("button", { name: "▶ Play" }).click();
      await page.waitForFunction(selector => {
        const panel = globalThis.document.querySelector(selector);
        const video = panel?.querySelector("video");
        return video?.videoWidth > 0 && video.currentTime > 0 && panel.hasAttribute("data-z55-frame");
      }, player, wait);
      assert.ok(media.some(r => exactSegment(r, retained.start, retained.end)));
      await close(dialog);
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor(wait);
      dialog = await open(page, clip.id);
      assert.deepEqual(await range(dialog), retained, "reload retains personal trim");

      // A continuation refused while a finished trim is still being verified
      // stops playback, but the trim's own fresh verification decides its fate.
      const mediaRoute = origin + "/authoring/research-library-media";
      const gate = () => { let open; return { opened: new Promise(resolve => { open = resolve; }), open: () => open() }; };
      const continuation = gate(), verification = gate();
      const interfere = async route => {
        const body = route.request().postDataJSON();
        if (body.action === "segment" && body.startFrame > retained.start) {
          await continuation.opened;
          await route.fulfill({ status: 503, json: { error: "research_library_media_unavailable" } });
          return;
        }
        if (body.action === "describe") await verification.opened;
        await route.continue();
      };
      await page.route(mediaRoute, interfere);
      try {
        await dialog.getByRole("button", { name: "▶ Play" }).click();
        await dialog.locator("video").waitFor(wait);
        await dialog.getByRole("slider", { name: "Trim in" }).press("ArrowRight");
        const refused = page.waitForResponse(response => response.url() === mediaRoute && response.status() === 503, wait);
        continuation.open();
        await refused;
        await dialog.locator("video").waitFor({ state: "detached", ...wait });
        verification.open();
        await verifiedRange(page, { start: retained.start + 1, end: retained.end });
      } finally {
        continuation.open(); verification.open();
        await page.unroute(mediaRoute, interfere);
      }
      dialog = await ready(page);
      await dialog.getByRole("slider", { name: "Trim in" }).press("ArrowLeft");
      await verifiedRange(page, retained);

      // Focus once: locator.press would refocus the handle and hide a native
      // disabled-button blur between verification rounds.
      const keyboardHandle = dialog.getByRole("slider", { name: "Trim in" });
      const opener = page.locator('[data-z41-card="' + clip.id + '"] [data-ftitle]');
      await keyboardHandle.focus();
      assert.equal(await focused(keyboardHandle), true);
      await page.keyboard.press("ArrowRight");
      await verifiedRange(page, { start: retained.start + 1, end: retained.end });
      assert.equal(await focused(keyboardHandle), true, "trim handle keeps native focus after verification");
      await page.keyboard.press("ArrowLeft");
      await verifiedRange(page, retained);
      assert.equal(await focused(keyboardHandle), true, "second native nudge keeps focus");
      await page.keyboard.press("Escape");
      await dialog.waitFor({ state: "detached", ...wait });
      assert.equal(await focused(opener), true, "Escape restores the Library title focus");
      dialog = await open(page, clip.id);
      assert.deepEqual(await range(dialog), retained, "native keyboard edits survive Escape and reopen");

      // Hold exactly the next real describe POST, not its response or the
      // fresh dialog's read. No mocked authorization, media or timing.
      const endpoint = origin + "/authoring/research-library-media";
      const describe = request => isNextLibraryRead(request, origin) &&
        request.postDataJSON().action === "describe" && request.postDataJSON().clipId === clip.id;
      let release, intercepted, heldRequest;
      const barrier = new Promise(resolve => { release = resolve; });
      const held = new Promise(resolve => { intercepted = resolve; });
      const forwarding = new Set();
      const hold = route => {
        const task = (async () => {
          if (!heldRequest && describe(route.request())) {
            heldRequest = route.request();
            intercepted(heldRequest);
            await barrier;
          }
          await route.continue();
        })();
        forwarding.add(task);
        return task.finally(() => forwarding.delete(task));
      };
      const completed = { start: retained.start, end: retained.end - 1 };
      await page.route(endpoint, hold);
      try {
        const out = dialog.getByRole("slider", { name: "Trim out" });
        await out.focus();
        const [pending] = await Promise.all([
          page.waitForRequest(describe, wait), page.keyboard.press("ArrowLeft"),
        ]);
        assert.equal(await held, pending, "verification request reached the route barrier");
        assert.deepEqual(await range(dialog), completed, "completed edit is visible during verification");
        assert.equal(await dialog.locator("[data-player-trimbtn]").isDisabled(), true);
        assert.equal(await focused(out), true, "pending verification preserves handle focus");
        assert.equal(await out.getAttribute("aria-disabled"), "true");
        const describeCount = media.filter(body => body.action === "describe").length;
        await page.keyboard.press("ArrowLeft");
        assert.deepEqual(await range(dialog), completed, "pending arrow does not edit or queue another trim");
        assert.equal(media.filter(body => body.action === "describe").length, describeCount);
        await close(dialog);

        // The new dialog must perform its own describe and access recheck
        // before we release the older edit; otherwise this is just a normal reopen.
        let reopenedDescribe = false;
        const accessURL = origin + "/authoring/projects/" + saved.document.projectId + "/access";
        const reopenedAccess = page.waitForResponse(response => {
          if (describe(response.request()) && response.request() !== pending) {
            reopenedDescribe = true;
          }
          return reopenedDescribe && response.url() === accessURL && response.request().method() === "GET";
        }, wait);
        const [accessResponse] = await Promise.all([reopenedAccess, opener.click(wait)]);
        await dialog.waitFor(wait);
        assert.equal(accessResponse.ok(), true);
        assert.equal(heldRequest, pending, "old verification is still held while reopen reads");
        // Give the browser a rendering turn after the actual access response;
        // the new dialog must not expose a stale initialized range.
        await page.evaluate(() => new Promise(resolve => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
        assert.equal(await dialog.getAttribute("data-z55-start-frame"), null, "reopen waits for pending save before reading the range");
        release();
        dialog = await ready(page);
        assert.deepEqual(await range(dialog), completed, "reopen reads the just-verified trim, not stale storage");
      } finally {
        release();
        // A failing assertion (including a guard mutation) can reach cleanup
        // before the released route resumes. Drain handlers before closing the
        // context so Playwright cannot mask that assertion with a route error.
        try { await Promise.all(forwarding); }
        finally { await page.unroute(endpoint, hold); }
        await Promise.all(forwarding);
      }
      await close(dialog);
      await page.reload();
      await page.locator('#next-frame[data-state="ready"]').waitFor(wait);
      dialog = await open(page, clip.id);
      assert.deepEqual(await range(dialog), completed, "delayed verified trim survives reload");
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
      // The producer corrected the reference height to 543px at both sizes.
      // Pin the real seeded clip as well as checking the paired fidelity report.
      const expectedSize = viewport === "1024x768" ? { width: 440 } : { width: 520 };
      const near = (actual, expected, label) => assert.ok(Math.abs(actual - expected) <= 3,
        viewport + " " + label + ": expected " + expected + " ±3px, got " + actual);
      near(expandedGeometry.width, expectedSize.width, "expanded width");
      near(expandedGeometry.height, 543, "expanded reference height");
      near(expandedGeometry.stageHeight, expandedGeometry.stageWidth * 9 / 16, "expanded video height");
      near(collapsedGeometry.width, expectedSize.width, "collapsed width");
      assert.equal(collapsedGeometry.transcriptHeight, 0, "collapsed transcript takes no space");
      assert.ok(collapsedGeometry.height < expandedGeometry.height, "collapsed player remains compact");
      await writeFile(path.join(evidence, "z55-" + viewport + ".json"), JSON.stringify({
        initial, retained, completed, expandedGeometry, collapsedGeometry, media,
      }, null, 2) + "\n");
    } finally { await context.close(); }
  },
};
