/* global document, getComputedStyle -- the evaluate callbacks run in the page. */
import assert from "node:assert/strict";
import { VIEWPORTS } from "../visual-fidelity.mjs";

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
  const list = page.locator(body);
  assert.equal(await list.count(), 1);
  assert.equal(await page.locator("#next-script-panel").evaluate(node => getComputedStyle(node).display), "none");
  assert.equal(await page.locator("#next-sort-toolbar").count(), 1);
  assert.equal(await page.locator("#next-sort-status").count(), 1);
  assert.equal(await page.locator("#next-footer").evaluate(node => getComputedStyle(node).display), "none");
  assert.match(await page.locator("#next-z11-row2 [data-oback]").innerText(), /Back to script/u);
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

// Phase 1 red contract; exercise the real chrome in final seeded acceptance.
async function assertChromeInert(page, requests, frames) {
  const toolbar = page.locator("#next-sort-toolbar");
  const status = page.locator("#next-sort-status");
  const receipt = () => page.evaluate(async () => (await import("/next/app.js")).currentProject().head);
  const settle = () => page.evaluate(() => new Promise(resolve =>
    globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(resolve))));
  await settle();
  const before = await receipt();
  const address = page.url();
  const controls = toolbar.locator("[data-omoveto], [data-ostashsel], [data-oundo], [data-odiscard]");
  assert.equal(await controls.count(), 4);
  for (const control of await controls.all()) {
    await page.mouse.move(0, 0);
    await control.evaluate(node => node.blur());
    assert.equal(await note(control), null);
    const count = [requests.length, frames.length];
    const chrome = [await toolbar.innerHTML(), await status.innerHTML()];
    await control.hover();
    assert.equal(await note(control), '"Not available yet"');
    await control.click({ force: true });
    await page.mouse.move(0, 0);
    await control.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    assert.equal(await control.evaluate(node => document.activeElement === node), true);
    assert.equal(await note(control), '"Not available yet"');
    await page.keyboard.press("Enter");
    await settle();
    assert.deepEqual([requests.length, frames.length], count);
    assert.equal(page.url(), address);
    assert.deepEqual(await receipt(), before);
    assert.deepEqual([await toolbar.innerHTML(), await status.innerHTML()], chrome);
  }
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
  async afterAllViewports({ next, url, frame, requests, frames }) {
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
        await assertInert(next);
        await assertChromeInert(next, requests, frames);
        const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
        await next.setViewportSize(VIEWPORTS[alternate]);
        await assertSorting(next, alternate);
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
        // Explicit Back leaves Sorting, restores the footer and focus.
        await next.locator("#next-z11-row2 [data-oback]").click();
        await next.waitForURL(address => !address.searchParams.has("z56-state"));
        await ready(next, frame);
        assert.equal(await next.locator("#next-sort-toolbar, #next-sort-status").count(), 0);
        assert.notEqual(await next.locator("#next-footer").evaluate(node => getComputedStyle(node).display), "none");
        assert.equal(await next.evaluate(() => document.activeElement?.hasAttribute("data-otosort")), true);
        await next.locator("#next-z11-row2 [data-otosort]").click();
        await next.waitForURL(/z56-state=sorting/u);
        await ready(next, frame);
        // Browser Back independently returns to the script page.
        await next.goBack();
        await ready(next, frame);
        assert.equal(await next.locator(body).count(), 0);
        assert.notEqual(await next.locator("#next-script-panel").evaluate(node => getComputedStyle(node).display), "none");
      }
    } finally {
      await next.goto(url);
      await ready(next, frame);
    }
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(body).count(), 0);
  },
};
