/* global getComputedStyle */
// DF-68 (#1171): use the base seed for the empty state and a separate
// authorized saved project for the populated From the script view.
import assert from "node:assert/strict";
import { VIEWPORTS } from "../visual-fidelity.mjs";
import { assertReceipt } from "./measure-seed.mjs";
import { provisionZ68Fixture } from "./z68-extras-fixture.mjs";

const selector = '[data-df-family="z68-extras"][data-cmt-stash]';
async function verify(next, viewport, saved) {
  const root = next.locator(selector);
  await next.locator(`${selector}[data-df-variant="${viewport}"]`).waitFor();
  assert.equal(await root.count(), 1);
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
  assert.equal(await root.locator('[data-xshow-opt="script"]').getAttribute("aria-checked"), "true");
  assert.equal(await root.locator("[data-breakdown]").innerText(), "Nothing here");
  assert.equal(await root.locator("[data-empty]").innerText(), "Nothing from the script is in Stash\n" +
    "Rows, visuals and quotes you stash from the script show here, grouped by the section they came from, so you can put them back.");
  // The size slider is not wired yet: hidden note at rest, shown on keyboard focus.
  const slider = root.locator("[data-strel]");
  assert.equal(await slider.getAttribute("data-z68-unwired"), "");
  assert.equal(await slider.getAttribute("disabled"), null);
  const label = root.locator("label:has(> [data-strel])");
  await slider.evaluate(element => element.blur());
  await next.mouse.move(0, 0);
  assert.equal(await label.evaluate(element => getComputedStyle(element, "::after").display), "none");
  await slider.focus();
  assert.equal(await label.evaluate(element => getComputedStyle(element, "::after").content), '"Not available yet"');
  await next.keyboard.press("ArrowRight");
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
    const selectedUrl = new URL(url);
    selectedUrl.searchParams.set("project", fixture.projectId);
    selectedUrl.searchParams.set("z11-state", "stash");
    selectedUrl.searchParams.set("stash-view", "script");
    const ready = () => next.locator(frame + '[data-state="ready"]').waitFor({ timeout: 120_000 });
    const root = next.locator(selector);
    const ids = () => root.locator("[data-sitem]").evaluateAll(items => items.map(item => item.getAttribute("data-sitem")));
    const expectedIds = fixture.saved.document.stash.filter(bundle => bundle.originalGap).map(bundle => bundle.rows[0].id);
    try {
      for (const [viewport, size] of Object.entries(VIEWPORTS)) {
        await next.setViewportSize(size);
        await next.goto(selectedUrl.href);
        await ready();
        await assertReceipt(next, fixture.projectId, fixture.saved);
        await next.locator(`${selector}[data-df-variant="${viewport}"]`).waitFor();
        assert.equal(await root.count(), 1);
        assert.equal(await root.getAttribute("data-df-lift"), "z68-extras-few");
        assert.equal(await next.locator('[data-df-family="z44-stash"]').count(), 0);
        assert.deepEqual(await root.locator("[data-xshow-opt]").allInnerTexts(), ["Notes (2)", "From the script (5)", "All (6)"]);
        assert.equal(await root.locator('[data-xshow-opt="script"]').getAttribute("aria-checked"), "true");
        assert.deepEqual(await ids(), expectedIds);
        assert.equal(await root.locator("[data-by]").count(), 0);
        assert.deepEqual(await root.locator("[data-block]").evaluateAll(blocks => blocks.map(block => block.getAttribute("aria-label"))),
          ["From Why the Signal Changes", "From Following the Evidence", "From Closing the Loop", "From Deleted section"]);
        assert.match(await root.locator("[data-sitem]").nth(0).innerText(), /VISUAL ROW[\s\S]*Ferry wake · wide · 0:06/u);
        assert.match(await root.locator("[data-sitem]").nth(2).getAttribute("aria-label"), /Under note “Outline: open on the gauge,…”/u);
        assert.match(await root.locator("[data-sitem]").nth(3).innerText(), /2 ROWS[\s\S]*Before the crew left[\s\S]*The next tide came in without a spike\./u);
        assert.equal(await root.locator("[data-xrestore]").last().innerText(), "Restore in Sorting…");
        assert.match(await root.locator("[data-breakdown]").innerText(), /5 saved items: 3 rows · 1 visual-only row · 1 group \(2 rows inside\)/u);
        const filter = root.locator("[data-xsec]");
        assert.deepEqual(await filter.locator("option").allInnerTexts(), ["All sections (5)", "Why the Signal Changes (2)",
          "Following the Evidence (1)", "Closing the Loop (1)", "Deleted section · deleted (1)"]);
        const section = fixture.saved.document.activeDraft.blocks[0].id;
        await filter.selectOption(section);
        assert.equal(await filter.evaluate(element => element === element.ownerDocument.activeElement), true);
        assert.deepEqual(await ids(), expectedIds.slice(0, 2));
        assert.match(await root.locator("[data-xcount]").innerText(), /^2 of 5 from Why the Signal Changes/u);
        const alternate = viewport === "1280x800" ? "1024x768" : "1280x800";
        await next.setViewportSize(VIEWPORTS[alternate]);
        await next.locator(`${selector}[data-df-variant="${alternate}"]`).waitFor();
        assert.deepEqual(await ids(), expectedIds.slice(0, 2));
        await next.setViewportSize(size);
        await next.locator(`${selector}[data-df-variant="${viewport}"]`).waitFor();
        await filter.selectOption("all");
        assert.deepEqual(await ids(), expectedIds);
        const items = root.locator("[data-sitem]");
        const focused = () => root.locator('[data-sitem][tabindex="0"]').evaluateAll(nodes =>
          nodes.map(node => ({ id: node.getAttribute("data-sitem"), focused: node === node.ownerDocument.activeElement })));
        await items.first().focus();
        for (const [key, index] of [["ArrowDown", 1], ["End", 4], ["ArrowUp", 3], ["Home", 0]]) {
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
        assert.equal(await slider.getAttribute("data-z68-unwired"), "");
        await slider.focus();
        await next.keyboard.press("ArrowRight");
        assert.equal(await slider.inputValue(), "100");
        await assertReceipt(next, fixture.projectId, fixture.saved);
        await root.locator('[data-xshow-opt="script"]').focus();
        await next.keyboard.press("ArrowRight");
        await next.locator('[data-df-family="z44-stash"]').first().waitFor();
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
        assert.equal(await denied.locator(frame).getAttribute("data-project-id"), null);
        assert.equal(await denied.evaluate(async () => (await import("/next/app.js")).currentProject()), undefined);
        assert.ok(deniedRequests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
        assert.ok(!deniedRequests.some(req => req.url.includes("/authoring/projects/")));
      } finally { await anonymous.close(); }
      assert.ok(requests.slice(firstOwnRequest).every(req => req.method === "GET" && new URL(req.url).origin === origin));
      assert.deepEqual(await fixture.readSaved(), fixture.saved);
    } finally {
      await next.goto(url);
      await ready();
      await assertReceipt(next, projectId, saved);
    }
  },
  async perViewportStates({ next, viewport, url, saved, frame }) {
    try {
      await next.goto(url + "&z11-state=stash&stash-view=script");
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
      assert.equal(new URL(next.url()).searchParams.get("z11-state"), "stash");
    } finally {
      await next.setViewportSize(VIEWPORTS[viewport]);
      await next.goto(url);
      await next.locator(frame + '[data-state="ready"]').waitFor();
    }
  },
};
