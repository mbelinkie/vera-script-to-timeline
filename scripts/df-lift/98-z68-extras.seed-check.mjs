/* global getComputedStyle */
// DF-68 (#1171): the seeded Stash's From the script view. The seed stashes no
// script rows, so the view is TL1107's empty state with the real Stash counts.
import assert from "node:assert/strict";
import { VIEWPORTS } from "../visual-fidelity.mjs";

const selector = '[data-df-family="z68-extras"][data-cmt-stash]';
async function verify(next, viewport, saved) {
  const root = next.locator(selector);
  await next.locator(`${selector}[data-df-variant="${viewport}"]`).waitFor();
  assert.equal(await root.count(), 1);
  assert.equal(await next.locator('[data-df-family="z44-stash"]').count(), 0, "Z44 steps aside for this view");
  assert.equal(await root.getAttribute("data-df-lift"), "z68-extras-empty");
  const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
  assert.deepEqual(receipt.head, saved);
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
