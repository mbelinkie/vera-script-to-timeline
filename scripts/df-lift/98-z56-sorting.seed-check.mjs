/* global document, getComputedStyle -- the evaluate callbacks run in the page. */
import assert from "node:assert/strict";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { setupPending, verifyPending, restorePending } from "./z56-pending-fixture.mjs";

// DF-56 (#1163): Sort rows opens the Sorting list, built from the saved script.
const body = "#next-sort-body";
const ready = (page, frame) => page.locator(frame + '[data-state="ready"]').waitFor();
const note = locator => locator.evaluate(node => {
  const after = getComputedStyle(node, "::after");
  return after.display === "none" ? null : after.content;
});

// The saved sections and their rows, read from the page's own receipt.
const savedSections = page => page.evaluate(async () => {
  const { blocks } = (await import("/next/app.js")).currentProject().head.document.activeDraft;
  const sections = [];
  for (const block of blocks) {
    if (block.type === "section") sections.push({ title: block.title, rows: 0 });
    else if (["narration", "direction", "visual_only"].includes(block.type) && sections.length) sections.at(-1).rows++;
  }
  return sections;
});

async function assertSorting(page, viewport) {
  await page.locator('#next-sort-toolbar[data-df-variant="' + viewport + '"]').waitFor();
  const list = page.locator(body);
  // setViewportSize returns before the media-query change handler has rebuilt
  // the shell and Sorting panel. Wait for the requested variant, not the old
  // panel (whose script element can be detached before evaluate runs).
  await list.locator(`[data-ohead][data-df-variant="${viewport}"]`).first().waitFor();
  assert.equal(await list.count(), 1);
  assert.equal(await page.locator("#next-script-panel").evaluate(node => getComputedStyle(node).display), "none");
  assert.equal(await page.locator("#next-sort-toolbar").count(), 1);
  assert.equal(await page.locator("#next-sort-status").count(), 1);
  assert.equal(await page.locator("#next-footer").evaluate(node => getComputedStyle(node).display), "none");
  assert.equal(await page.locator("#next-footer").boundingBox(), null);
  assert.equal(await page.locator("#next-sort-status").evaluate(node => getComputedStyle(node).boxShadow), "none");
  assert.match(await page.locator("#next-z11-row2 [data-oback]").innerText(), /Back to script/u);
  // r36 positions within the window, independent of its gallery origin.
  const top = (await page.locator("#next-frame").boundingBox()).y;
  assert.equal((await page.locator("#next-sort-toolbar").boundingBox()).y - top, 134);
  assert.equal((await page.locator("#next-z11-row2 [data-oback]").boundingBox()).y - top,
    viewport === "1280x800" ? 94.5 : 95.5);
  assert.match(await page.locator("#next-sort-toolbar").innerText(), /No changes yet/u);
  const sections = await savedSections(page);
  const heads = list.locator("[data-ohead]");
  assert.equal(await heads.count(), sections.length);
  for (const [index, section] of sections.entries()) {
    const head = heads.nth(index);
    assert.equal(await head.getAttribute("data-df-variant"), viewport);
    assert.match(await head.innerText(), new RegExp(section.title + "\\s+" + section.rows + " rows?"));
    assert.equal(await list.locator(`[data-orow][data-z56-section-index="${index}"]`).count(), section.rows);
  }
  // The first saved row opens on camera: its opening words are bold, its tiles On camera.
  const first = list.locator("[data-orow]").first();
  assert.equal(await first.locator("[data-open] [data-b]").first().getAttribute("data-b"), "1");
  assert.equal(await first.locator('[data-otile="OC"]').count(), 2);
  assert.equal(await first.locator('[data-omit="visual"]').innerText(), "+1");
  // A footage row shows its chip and its saved transcript, quoted.
  const footage = list.locator("[data-orow]:has([data-oclip])").first();
  assert.equal(await footage.locator("[data-oclip]").innerText(), "FOOTAGE");
  assert.match(await footage.locator("[data-open]").innerText(), /^“/u);
}

async function assertCollapse(page) {
  const list = page.locator(body);
  const head = list.locator("[data-ohead]").first();
  const rows = await list.locator('[data-orow][data-z56-section-index="0"]').count();
  await head.locator("[data-ocollapse]").click();
  assert.equal(await list.locator('[data-orow][data-z56-section-index="0"]').count(), 0);
  const shut = list.locator("[data-ohead]").first();
  assert.equal(await shut.locator("[data-ocollapse]").getAttribute("aria-expanded"), "false");
  assert.match(await shut.innerText(), new RegExp(rows + " rows hidden"));
  assert.equal(await page.evaluate(() => document.activeElement?.hasAttribute("data-ocollapse")), true);
  await shut.locator("[data-ocollapse]").click();
  assert.equal(await list.locator('[data-orow][data-z56-section-index="0"]').count(), rows);
}

// Moving, selecting and expanding rows are not wired yet: r36's look, nothing
// happens, and "Not available yet" only on hover or keyboard focus.
async function assertInert(page) {
  const list = page.locator(body);
  const url = page.url();
  const before = await list.innerHTML();
  const controls = list.locator("[data-z56-unwired]");
  assert.ok(await controls.count() > 0);
  await page.mouse.move(0, 0);
  for (const marker of ["[data-ohandle]", "[data-ogutter]", "[data-osechandle]", "[data-obody]"]) {
    const control = list.locator(marker).first();
    assert.equal(await note(control), null, marker + " note hidden at rest");
    await control.hover();
    assert.equal(await note(control), '"Not available yet"', marker);
    await page.mouse.move(0, 0);
  }
  await controls.evaluateAll(nodes => nodes.forEach(node => node.click()));
  assert.equal(await list.innerHTML(), before);
  assert.equal(page.url(), url);
}

// Compare like interaction states as well as the complete return to rest.
async function assertChromeInert(page, requests, frames, saved, pending = false) {
  const toolbar = page.locator("#next-sort-toolbar");
  const status = page.locator("#next-sort-status");
  const receipt = () => page.evaluate(async () => (await import("/next/app.js")).currentProject().head);
  const settle = () => page.evaluate(() => new Promise(resolve =>
    globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
  await page.waitForLoadState("networkidle");
  await settle();
  const before = await receipt();
  assert.deepEqual(before, saved);
  const address = page.url();
  const controls = toolbar.locator("[data-omoveto], [data-ostashsel], [data-oundo], [data-odiscard]");
  assert.equal(await controls.count(), 4);
  const statusUndo = status.locator("[data-ostatusundo]");
  assert.equal(await statusUndo.count(), Number(pending));
  assert.equal(await toolbar.locator("[data-oundo]").getAttribute("aria-disabled"), String(!pending));
  for (const control of [...await controls.all(), ...await statusUndo.all()]) {
    await page.mouse.move(0, 0);
    await control.evaluate(node => node.blur());
    assert.equal(await note(control), null);
    assert.equal(await control.getAttribute("aria-description"), null);
    const count = [requests.length, frames.length];
    const chrome = [await toolbar.innerHTML(), await status.innerHTML()];
    await control.hover();
    assert.equal(await note(control), '"Not available yet"');
    assert.equal(await control.getAttribute("aria-description"), "Not available yet");
    const described = [await toolbar.innerHTML(), await status.innerHTML()];
    await control.click({ force: true });
    assert.deepEqual([await toolbar.innerHTML(), await status.innerHTML()], described);
    await page.mouse.move(0, 0);
    await control.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await control.evaluate(node => document.activeElement === node), true);
    assert.equal(await note(control), '"Not available yet"');
    assert.equal(await control.getAttribute("aria-description"), "Not available yet");
    await page.keyboard.press("Enter");
    await page.keyboard.press("Space");
    await settle();
    await page.waitForTimeout(100);
    assert.deepEqual([requests.length, frames.length], count);
    assert.equal(page.url(), address);
    assert.deepEqual(await receipt(), before);
    assert.deepEqual([await toolbar.innerHTML(), await status.innerHTML()], described);
    await control.evaluate(node => node.blur());
    assert.equal(await control.getAttribute("aria-description"), null);
    assert.deepEqual([await toolbar.innerHTML(), await status.innerHTML()], chrome);
  }
}

async function assertPending(page, viewport, requests, frames, saved) {
  await page.waitForLoadState("networkidle");
  const count = [requests.length, frames.length];
  const args = { page, viewport };
  try {
    const projection = await setupPending(args);
    assert.ok(projection.changedId);
    assert.match(projection.status, /^Checked /u);
    await verifyPending(args);
    await assertChromeInert(page, requests, frames, saved, true);
    await verifyPending(args);
  } finally { await restorePending(args); }
  await assertSorting(page, viewport);
  assert.deepEqual([requests.length, frames.length], count, "pending projection, controls and restoration make no requests");
}

async function assertScript(page, url, frame, saved) {
  await page.waitForURL(url);
  await ready(page, frame);
  assert.equal(await page.locator("#next-sort-toolbar, #next-sort-status, " + body).count(), 0);
  assert.notEqual(await page.locator("#next-footer").evaluate(node => getComputedStyle(node).display), "none");
  assert.notEqual(await page.locator("#next-script-panel").evaluate(node => getComputedStyle(node).display), "none");
  assert.deepEqual(await page.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
}

export default {
  id: "z56-sorting",
  async afterLoad({ next }) {
    assert.equal(await next.locator(body).count(), 0, "the script page shows by default");
    assert.equal(await next.locator("#next-sort-toolbar, #next-sort-status").count(), 0);
    const sort = next.locator("#next-z11-row2 [data-otosort]");
    assert.equal(await sort.getAttribute("data-z11-unwired"), null);
    assert.equal(await sort.getAttribute("data-z56-sort"), "");
  },
  async afterAllViewports({ next, url, frame, requests, frames, saved }) {
    try {
      for (const [viewport, size] of Object.entries(VIEWPORTS)) {
        await next.setViewportSize(size);
        await next.goto(url);
        await ready(next, frame);
        await next.locator("#next-z11-row2 [data-otosort]").click();
        await next.waitForURL(/z56-state=sorting/u);
        await ready(next, frame);
        await assertSorting(next, viewport);
        const initialExcerpts = await next.locator(body).locator("[data-otext]").allTextContents();
        await assertCollapse(next);
        await next.waitForLoadState("networkidle");
        const beforeInert = [requests.length, frames.length];
        await assertInert(next);
        await assertChromeInert(next, requests, frames, saved);
        assert.deepEqual([requests.length, frames.length], beforeInert, "all inert controls make no requests");
        await assertPending(next, viewport, requests, frames, saved);
        const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
        await next.setViewportSize(VIEWPORTS[alternate]);
        await assertSorting(next, alternate);
        await assertPending(next, alternate, requests, frames, saved);
        // A resize with every section closed has no text column to measure.
        const list = next.locator(body);
        const excerpts = () => list.locator("[data-otext]").allTextContents();
        assert.ok(initialExcerpts.length > 0);
        const toggleAll = async () => {
          const buttons = list.locator("[data-ocollapse]");
          const count = await buttons.count();
          for (let i = 0; i < count; i++) await buttons.nth(i).click();
        };
        await toggleAll();
        assert.equal(await list.locator("[data-orow]").count(), 0);
        await next.setViewportSize(size);
        await list.locator(`[data-ohead][data-df-variant="${viewport}"]`).first().waitFor();
        assert.equal(await list.locator("[data-orow]").count(), 0);
        await toggleAll();
        await assertSorting(next, viewport);
        assert.deepEqual(await excerpts(), initialExcerpts);
        // A dismissed beforeunload must not leave Back latched or a stale
        // focus intent. This is a transient synthetic guard, not an edit.
        await next.evaluate(() => globalThis.addEventListener("beforeunload", event => {
          event.preventDefault();
          event.returnValue = "";
        }, { once: true }));
        const dismissed = next.waitForEvent("dialog").then(async dialog => {
          assert.equal(dialog.type(), "beforeunload");
          await dialog.dismiss();
        });
        await Promise.all([dismissed, next.locator("#next-z11-row2 [data-oback]").click({ noWaitAfter: true })]);
        assert.match(next.url(), /z56-state=sorting/u);
        await next.waitForFunction(() => !globalThis.sessionStorage.getItem("vera.next.sort-back-focus"));
        await assertSorting(next, viewport);
        // Explicit Back leaves Sorting, restores the footer and focus.
        await next.locator("#next-z11-row2 [data-oback]").click();
        await assertScript(next, url, frame, saved);
        assert.equal(await next.evaluate(() => document.activeElement?.hasAttribute("data-otosort")), true);
        await next.locator("#next-z11-row2 [data-otosort]").click();
        await next.waitForURL(/z56-state=sorting/u);
        await ready(next, frame);
        // Browser Back independently returns to the script page.
        await next.goBack();
        await ready(next, frame);
        assert.equal(await next.locator(body).count(), 0);
        assert.notEqual(await next.locator("#next-script-panel").evaluate(node => getComputedStyle(node).display), "none");
        // Direct entry preserves the selected sidebar and ignores two rapid activations.
        const script = new URL(url);
        script.searchParams.set("z11-state", "stash");
        const direct = new URL(script);
        direct.searchParams.set("z56-state", "sorting");
        await next.goto(direct.href);
        await ready(next, frame);
        await assertSorting(next, viewport);
        await next.locator("#next-z11-row2 [data-oback]").evaluate(button => { button.click(); button.click(); });
        await assertScript(next, script.href, frame, saved);
        assert.equal(await next.evaluate(() => document.activeElement?.hasAttribute("data-otosort")), true);
      }
    } finally {
      await next.goto(url);
      await ready(next, frame);
    }
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(body + ", #next-sort-toolbar, #next-sort-status, [data-otosort], [data-oback]").count(), 0);
  },
  async deniedVariants({ denied, url, frame, assertDenied }) {
    const direct = new URL(url);
    direct.searchParams.set("z56-state", "sorting");
    await denied.goto(direct.href);
    await denied.locator(frame + '[data-state="error"]').waitFor();
    await assertDenied(denied);
  },
};
