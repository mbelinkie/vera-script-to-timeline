/* global getComputedStyle */
// DF-68 (#1171, #1681): keep the base seed check and provision separate
// authorized saved projects for the exact empty and supported few scenes.
import assert from "node:assert/strict";
import { URL } from "node:url";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { assertReceipt } from "./measure-seed.mjs";
import { provisionZ68Fixture, provisionZ68EmptyFixture } from "./z68-extras-fixture.mjs";

const selector = '[data-df-family="z68-extras"][data-cmt-stash]';
const headerSelector = '#next-side-panel > [data-df-lift="z40-library-header"]';
async function verifyHeader(next, viewport) {
  const header = next.locator(headerSelector);
  await header.locator('[data-cmt-side-close]').waitFor();
  assert.equal(await header.count(), 1);
  assert.equal(await header.getAttribute("data-df-variant"), viewport);
  assert.equal(await header.locator(":scope > span").innerText(), "Stash");
  const close = header.getByRole("button", { name: "Close the sidebar. Drafts are kept.", exact: true });
  assert.equal(await close.count(), 1);
  assert.equal(await close.isEnabled(), true);
  assert.equal(await close.getAttribute("data-z40-unwired"), null);
  const [titleBox, closeBox, bodyBox, tabsBox] = await Promise.all([header.boundingBox(), close.boundingBox(),
    next.locator(selector).boundingBox(), next.locator(`${selector} [data-xshow-opt]`).first().boundingBox()]);
  const { width, height } = VIEWPORTS[viewport];
  for (const box of [titleBox, closeBox, tabsBox]) {
    assert.ok(box && box.width > 0 && box.height > 0);
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1);
  }
  assert.ok(bodyBox && titleBox.y + titleBox.height <= bodyBox.y + 1, "shared header precedes Extras body");
  assert.ok(titleBox.y + titleBox.height <= tabsBox.y + 1, "header precedes picker");
  assert.equal(await next.locator(`${headerSelector} + ${selector}`).count(), 1);
  return close;
}

async function closeAndReopen(next, viewport, saved, ready, activation) {
  const close = await verifyHeader(next, viewport);
  const original = new URL(next.url());
  const closed = new URL(original);
  closed.searchParams.set("panel", "closed");
  const scroller = next.locator("#next-page-scroller");
  const before = await scroller.boundingBox();
  assert.ok(before);
  if (activation === "pointer") await close.click();
  else {
    await close.focus();
    await next.keyboard.press("Shift+Tab");
    await next.keyboard.press("Tab");
    assert.equal(await close.evaluate(node => node === node.ownerDocument.activeElement), true);
    await next.keyboard.press(activation);
  }
  await next.waitForURL(closed.href);
  await ready();
  assert.equal(await next.locator(selector).count(), 0);
  assert.equal(await next.locator(headerSelector).count(), 0);
  assert.equal(await next.locator("#next-side-panel").isVisible(), false);
  assert.equal(await next.locator("#next-body-row > [data-stdiv]").isVisible(), false);
  const after = await scroller.boundingBox();
  assert.ok(after && after.width > before.width, "closed sidebar releases space to script");
  for (const marker of ["data-foot-btn", "data-stash-btn", "data-cmt-view-btn"]) {
    assert.equal(await next.locator(`#next-z11-row2 [${marker}]`).getAttribute("aria-pressed"), "false");
  }
  const stash = next.locator("#next-z11-row2 [data-stash-btn]");
  assert.equal(await stash.evaluate(node => node === node.ownerDocument.activeElement), true, "close returns focus to Stash");
  await assertReceipt(next, saved.document.projectId, saved);
  if (activation === "pointer") await stash.click();
  else await next.keyboard.press("Enter");
  await next.waitForURL(original.href);
  await ready();
  await verifyHeader(next, viewport);
  await assertReceipt(next, saved.document.projectId, saved);
}

async function verify(next, viewport, saved, exactCount) {
  const root = next.locator(selector);
  await next.locator(`${selector}[data-df-variant="${viewport}"]`).waitFor();
  assert.equal(await root.count(), 1);
  await verifyHeader(next, viewport);
  assert.equal(await next.locator('[data-df-family="z44-stash"]').count(), 0, "Z44 steps aside for this view");
  assert.equal(await root.getAttribute("data-df-lift"), "z68-extras-empty");
  const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
  assert.deepEqual(receipt.head, saved);
  await assertReceipt(next, saved.document.projectId, saved);
  const options = await root.locator("[data-xshow-opt]").allInnerTexts();
  assert.equal(options.length, 3);
  assert.match(options[0], /^Notes \(\d+\)$/u);
  assert.equal(options[1], "From the script (0)");
  assert.match(options[2], /^All \(\d+\)$/u);
  if (exactCount !== undefined) assert.deepEqual(options, [`Notes (${exactCount})`, "From the script (0)", `All (${exactCount})`]);
  assert.equal(await root.locator('[data-xshow-opt="script"]').getAttribute("aria-checked"), "true");
  assert.equal(await root.locator("[data-breakdown]").innerText(), "Nothing here");
  assert.equal(await root.locator("[data-empty]").innerText(), "Nothing from the script is in Stash\n" +
    "Rows, visuals and quotes you stash from the script show here, grouped by the section they came from, so you can put them back.");
  // Personal size is live; the other actions remain independently guarded.
  const slider = root.locator("[data-strel]");
  assert.equal(await slider.getAttribute("data-z68-unwired"), null);
  assert.equal(await slider.getAttribute("disabled"), null);
  const label = root.locator("label:has(> [data-strel])");
  await slider.evaluate(element => element.blur());
  await next.mouse.move(0, 0);
  assert.notEqual(await label.evaluate(element => getComputedStyle(element, "::after").content), '"Not available yet"');
  await slider.focus();
  assert.notEqual(await label.evaluate(element => getComputedStyle(element, "::after").content), '"Not available yet"');
  await next.keyboard.press("ArrowRight");
  assert.equal(await slider.inputValue(), "105");
  assert.equal(await slider.getAttribute("aria-valuetext"), "105% of the Authoring size");
  assert.equal(await root.locator("[data-tree]").evaluate(node => Number(getComputedStyle(node).zoom)), 1.05);
  await slider.dblclick();
  assert.equal(await slider.inputValue(), "100");
  await slider.evaluate(element => element.blur());
}

export default {
  id: "z68-extras",
  async afterLoad({ next }) { assert.equal(await next.locator(selector).count(), 0); },
  async afterStates({ next, page, origin, projectId, saved, frame, url, browser, requests }) {
    // Earlier checks in a shard (e.g. z52's drag writes) share this log; judge only our own requests.
    const firstOwnRequest = requests.length;
    // Provision only through the enrolled seed page, never through /next/.
    const fixture = await provisionZ68Fixture(page, { baseProjectId: projectId });
    const empty = await provisionZ68EmptyFixture(page, { baseProjectId: projectId });
    assert.notEqual(empty.projectId, fixture.projectId);
    const selectedUrl = new URL(url);
    selectedUrl.searchParams.set("project", fixture.projectId);
    selectedUrl.searchParams.set("panel", "stash");
    selectedUrl.searchParams.set("stash-view", "script");
    const ready = () => next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 120_000 });
    const root = next.locator(selector);
    const ids = () => root.locator("[data-sitem]").evaluateAll(items => items.map(item => item.getAttribute("data-sitem")));
    // Explicit IDs in script order; don't derive this list from the renderer or
    // from all gap bundles (which may have different kinds or group membership).
    const expectedIds = [202, 203, 806000, 204, 205, 207].map(n =>
      `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`);
    const emptyUrl = new URL(selectedUrl);
    emptyUrl.searchParams.set("project", empty.projectId);
    try {
      for (const [viewport, size] of Object.entries(VIEWPORTS)) {
        await next.setViewportSize(size);
        await next.goto(emptyUrl.href);
        await ready();
        await verify(next, viewport, empty.saved, 4);
        await closeAndReopen(next, viewport, empty.saved, ready, "Space");
        assert.equal(await root.locator("[data-sitem]").count(), 0);
        assert.deepEqual(await empty.readSaved(), empty.saved);
        await next.goto(selectedUrl.href);
        await ready();
        await assertReceipt(next, fixture.projectId, fixture.saved);
        await next.locator(`${selector}[data-df-variant="${viewport}"]`).waitFor();
        assert.equal(await root.count(), 1);
        assert.equal(await root.getAttribute("data-df-lift"), "z68-extras-few");
        await closeAndReopen(next, viewport, fixture.saved, ready, "pointer");
        await closeAndReopen(next, viewport, fixture.saved, ready, "Enter");
        assert.equal(await next.locator('[data-df-family="z44-stash"]').count(), 0);
        assert.deepEqual(await root.locator("[data-xshow-opt]").allInnerTexts(), ["Notes (5)", "From the script (6)", "All (10)"]);
        assert.equal(await root.locator('[data-xshow-opt="script"]').getAttribute("aria-checked"), "true");
        assert.deepEqual(await ids(), expectedIds);
        assert.equal(await root.locator("[data-by]").count(), 0);
        assert.deepEqual(await root.locator("[data-block]").evaluateAll(blocks => blocks.map(block => block.getAttribute("aria-label"))),
          ["From Why the Signal Changes", "From Following the Evidence", "From Closing the Loop", "From Deleted section"]);
        assert.match(await root.locator("[data-sitem]").nth(0).innerText(), /VISUAL ROW[\s\S]*Ferry wake · wide · 0:06/u);
        assert.match(await root.locator("[data-clipopen]").innerText(), /Channel light · wake reaches the piling/u);
        assert.equal(await root.locator("[data-cliprange]").innerText(), "0:07 · logged 0:08–0:15");
        assert.equal(await root.locator("[data-z68-no-thumbnail]").innerText(), "No thumbnail");
        assert.equal(await root.locator("[data-clipopen] img").count(), 0);
        assert.match(await root.locator("[data-sitem]").nth(2).getAttribute("aria-label"), /Clip[\s\S]*After “Down at the piling, the…/u);
        assert.match(await root.locator("[data-sitem]").nth(3).getAttribute("aria-label"), /Under note “Outline: open on the gauge,…”/u);
        assert.match(await root.locator("[data-sitem]").nth(4).innerText(), /2 ROWS[\s\S]*Before the crew left[\s\S]*The next tide came in without a spike\./u);
        assert.equal(await root.locator("[data-xrestore]").last().innerText(), "Restore in Sorting…");
        assert.match(await root.locator("[data-breakdown]").innerText(), /6 saved items: 3 rows · 1 visual-only row · 1 group \(2 rows inside\) · 1 clip/u);
        const filter = root.locator("[data-xsec]");
        assert.deepEqual(await filter.locator("option").allInnerTexts(), ["All sections (6)", "Why the Signal Changes (3)",
          "Following the Evidence (1)", "Closing the Loop (1)", "Deleted section · deleted (1)"]);
        const section = fixture.saved.document.activeDraft.blocks[0].id;
        await filter.selectOption(section);
        assert.equal(await filter.evaluate(element => element === element.ownerDocument.activeElement), true);
        assert.deepEqual(await ids(), expectedIds.slice(0, 3));
        assert.match(await root.locator("[data-xcount]").innerText(), /^3 of 6 from Why the Signal Changes/u);
        const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
        await next.setViewportSize(VIEWPORTS[alternate]);
        await next.locator(`${selector}[data-df-variant="${alternate}"]`).waitFor();
        await verifyHeader(next, alternate);
        assert.deepEqual(await ids(), expectedIds.slice(0, 3));
        await next.setViewportSize(size);
        await next.locator(`${selector}[data-df-variant="${viewport}"]`).waitFor();
        await verifyHeader(next, viewport);
        await filter.selectOption("all");
        assert.deepEqual(await ids(), expectedIds);
        const items = root.locator("[data-sitem]");
        const focused = () => root.locator('[data-sitem][tabindex="0"]').evaluateAll(nodes =>
          nodes.map(node => ({ id: node.getAttribute("data-sitem"), focused: node === node.ownerDocument.activeElement })));
        await items.first().focus();
        for (const [key, index] of [["ArrowDown", 1], ["End", 5], ["ArrowUp", 4], ["Home", 0]]) {
          await next.keyboard.press(key);
          assert.deepEqual(await focused(), [{ id: expectedIds[index], focused: true }]);
        }
        for (const marker of ["data-xrestore", "data-more"]) {
          const control = root.locator(`[${marker}]`).first();
          assert.equal(await control.getAttribute("data-z68-unwired"), "");
          await control.focus();
          await next.keyboard.press("Enter");
          await control.click();
          assert.deepEqual(await ids(), expectedIds);
        }
        const slider = root.locator("[data-strel]");
        assert.equal(await slider.getAttribute("data-z68-unwired"), null);
        await slider.focus();
        await next.keyboard.press("ArrowRight");
        assert.equal(await slider.inputValue(), "105");
        assert.equal(await slider.getAttribute("aria-valuetext"), "105% of the Authoring size");
        assert.equal(await root.locator("[data-tree]").evaluate(node => Number(getComputedStyle(node).zoom)), 1.05);
        await slider.dblclick();
        assert.equal(await slider.inputValue(), "100");
        await assertReceipt(next, fixture.projectId, fixture.saved);
        await root.locator('[data-xshow-opt="script"]').focus();
        await next.keyboard.press("ArrowRight");
        await next.locator('[data-df-family="z44-stash"]').first().waitFor();
        assert.equal(await next.locator(headerSelector).count(), 1);
        assert.equal(await next.locator(`${headerSelector} [data-cmt-side-close]`).getAttribute("data-z40-unwired"), null);
        assert.equal(new URL(next.url()).searchParams.get("project"), fixture.projectId);
        await assertReceipt(next, fixture.projectId, fixture.saved);
        await next.goto(selectedUrl.href);
        await ready();
        await root.locator('[data-xshow-opt="script"]').focus();
        await next.keyboard.press("ArrowLeft");
        await next.locator('[data-df-family="z44-stash"]').first().waitFor();
        assert.equal(new URL(next.url()).searchParams.get("project"), fixture.projectId);
        assert.equal(new URL(next.url()).searchParams.get("stash-view"), null);
        await assertReceipt(next, fixture.projectId, fixture.saved);
        await next.goto(selectedUrl.href);
        await ready();
        assert.equal(await filter.inputValue(), "all");
        assert.deepEqual(await ids(), expectedIds);
        await assertReceipt(next, fixture.projectId, fixture.saved);
        assert.deepEqual(await fixture.readSaved(), fixture.saved);
      }
      const anonymous = await browser.newContext();
      try {
        const denied = await anonymous.newPage();
        const deniedRequests = [];
        denied.on("request", req => deniedRequests.push({ url: req.url(), method: req.method() }));
        await denied.goto(selectedUrl.href);
        await denied.locator(frame + '[data-state="error"]').waitFor();
        assert.equal(await denied.locator(selector).count(), 0);
        assert.equal(await denied.locator(headerSelector).count(), 0);
        assert.equal(await denied.locator(frame).getAttribute("data-project-id"), null);
        assert.equal(await denied.evaluate(async () => (await import("/next/app.js")).currentProject()), undefined);
        assert.ok(deniedRequests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
        assert.ok(!deniedRequests.some(req => req.url.includes("/authoring/projects/")));
      } finally { await anonymous.close(); }
      assert.ok(requests.slice(firstOwnRequest).every(req => req.method === "GET" && new URL(req.url).origin === origin));
      assert.deepEqual(await fixture.readSaved(), fixture.saved);
      assert.deepEqual(await empty.readSaved(), empty.saved);
    } finally {
      await next.goto(url);
      await ready();
      await assertReceipt(next, projectId, saved);
    }
  },
  async perViewportStates({ next, viewport, url, saved, frame }) {
    try {
      await next.goto(url + "&panel=stash&stash-view=script");
      await next.locator(frame + '[data-state="ready"]').waitFor();
      await verify(next, viewport, saved);
      const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
      await next.setViewportSize(VIEWPORTS[alternate]);
      await verify(next, alternate, saved);
      // The picker is wired: Notes goes back to the Stash panel.
      await next.locator('[data-xshow-opt="notes"]').click();
      await next.locator(frame + '[data-state="ready"]').waitFor();
      await next.locator('[data-df-family="z44-stash"]').first().waitFor();
      assert.equal(new URL(next.url()).searchParams.get("stash-view"), null);
      assert.equal(new URL(next.url()).searchParams.get("panel"), "stash");
    } finally {
      await next.setViewportSize(VIEWPORTS[viewport]);
      await next.goto(url);
      await next.locator(frame + '[data-state="ready"]').waitFor();
    }
  },
};
