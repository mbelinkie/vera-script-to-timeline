/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { measureRegions } from "./seed-measure.mjs";

async function assertRegions(next, saved, viewport, projectId) {
  const footer = next.locator("#next-footer");
  const scroller = next.locator("#next-page-scroller");
  const count = saved.document.activeDraft.blocks
    .filter((block) => block.type === "narration" && block.state === "active" && block.plainDirection !== true)
    .flatMap((block) => block.tokens).filter((token) => token.spoken !== false).length;
  assert.equal(await footer.getAttribute("data-df-variant"), viewport);
  assert.equal(await scroller.getAttribute("data-df-variant"), viewport);
  assert.ok(await footer.isVisible());
  assert.ok(await scroller.isVisible());
  assert.equal(await footer.locator("[data-zone]").count(), 5);
  // r36 trBounds() over the saved rows: main-level pictures (no cutaways or returns),
  // one cut between rows, plus the start and the end.
  const rows = saved.document.activeDraft.blocks
    .filter((block) => block.type === "visual_only" || (block.type === "narration" && block.state === "active"));
  const inRow = rows.map((row) => row.type === "visual_only" ? 1 + (row.additionalVisuals?.length ?? 0)
    : (row.primaryVisualSequence?.slots ?? []).filter((item) => item.kind === "content" && item.relation.kind !== "cutaway").length);
  const pictures = rows.length ? inRow.reduce((sum, n) => sum + Math.max(n - 1, 0), 0) + rows.length + 1 : 0;
  const transitions = (saved.document.rowTransitions ?? []).filter((item) => item.state === "active").length;
  assert.equal(await footer.locator("#next-picture-count").innerText(),
    pictures + " picture change" + (pictures === 1 ? "" : "s") + " · " + transitions + " transition" + (transitions === 1 ? "" : "s"));
  // The shared fixture keeps all three repeated harbor clips inside their logged
  // 4.8s ranges, not the prototype's distinct out-of-bounds trims. The five
  // timed clips total 24 + 22 + 3*4.8 = 60.4s. The Harbor door still (c2)
  // is placed on a legacy blank narration row by writePlacementLayer, NOT
  // converted to a visual_only block with an authored four-second hold.
  if (rows.length) {
    assert.equal(count, 3117);
    assert.equal(rows.filter(row => row.type === "visual_only" && row.payload.pictureKind === "clip").length, 5);
    const wordlessStills = rows.filter(row => row.type === "narration" && row.tokens.length === 0 &&
      row.primaryVisualSequence?.slots.some(slot => slot.kind === "content" &&
        slot.relation.kind === "base" && slot.payload.pictureKind === "image"));
    assert.equal(wordlessStills.length, 1, "the seed still is on blank narration, without a timed hold");
  }
  const main = rows.length ? "Est. 21:47 · excludes 1 untimed row" : "Est. 0:00";
  const sub = count.toLocaleString("en-US") + " spoken words · 150 wpm manual" +
    (rows.length ? " · 1:00 visual-only" : "");
  assert.equal(await footer.locator("[data-r34rt-main]").innerText(), main);
  assert.equal(await footer.locator("[data-r34rt-sub]").innerText(), sub);
  assert.equal(await footer.locator("button[data-r34rt]").getAttribute("aria-label"),
    main + ". " + sub + ". Opens Project settings, Narration pace.");
  assert.equal(await footer.locator("button").count(), 1);
  assert.equal(await scroller.locator("#next-script-change").getAttribute("data-change"), projectId);
  assert.equal(await scroller.locator("#next-script-change").getAttribute("aria-label"), saved.document.title + " — Draft");
  assert.equal(await scroller.locator("#next-script-panel").getAttribute("aria-labelledby"), "next-script-change");
  assert.equal(await scroller.locator("#next-doc-body").count(), 1);
  // Rows belong to separate drafts; this shell clones no prototype rows. Only the saved-project Z20 mount lives here.
  assert.deepEqual(await scroller.locator("#next-doc-body").evaluate((el) => [...el.children].map((child) => child.id)), ["z20-script"]);
  assert.equal(await next.locator("#next-status").innerText(), "");
  // The locked default: the scroller, a splitter and an empty side panel shell share one flex row.
  const row = next.locator("#next-body-row");
  assert.equal(await row.count(), 1);
  assert.deepEqual(await row.evaluate((el) => [...el.children].map((child) => child.id || child.getAttribute("role"))),
    ["next-page-scroller", "separator", "next-side-panel"]);
  assert.equal(await row.getAttribute("data-df-variant"), viewport);
  assert.deepEqual(await next.locator("#next-side-panel").evaluate((el) => [...el.children].map((child) => child.getAttribute("data-df-lift"))), ["z40-library-header", "z40-library-shell"], "side panel contains exactly the Z40 Library header and interior");
  assert.equal(await next.locator("#next-frame > #next-body-row + #next-footer").count(), 1, "footer follows the body row");
  const [scrollerBox, panelBox, splitterBox] = await Promise.all([
    scroller.boundingBox(), next.locator("#next-side-panel").boundingBox(), next.locator("#next-body-row > [role=separator]").boundingBox()]);
  const locked = viewport === "1280x800" ? { scroller: 933, panel: 340 } : { scroller: 717, panel: 300 };
  assert.equal(Math.round(scrollerBox.width), locked.scroller, "page scroller has the locked design width");
  assert.equal(Math.round(panelBox.width), locked.panel, "side panel column has the locked design width");
  assert.equal(Math.round(splitterBox.width), 5);
  const [outer, middle, bottom] = await Promise.all([next.locator("#next-frame").boundingBox(), scroller.boundingBox(), footer.boundingBox()]);
  assert.ok(outer && middle && bottom);
  assert.ok(middle.width > 0 && middle.height > 0 && bottom.height > 0);
  assert.ok(middle.y + middle.height <= bottom.y + 1, "scroller and fixed footer do not overlap");
  assert.ok(bottom.y + bottom.height <= outer.y + outer.height + 1, "footer remains inside frame");
}


export default {
  id: "z12-shell",
  async setup({ inputs, region }) {
    // The footer stays locked (#1140). #1649 ancestor CI has equal scroller crops but
    // unexplained descendant differences at both sizes; retain pending until measured green.
    const expected = { "s03.dfz-footer.default": "locked", "s03.dfz-page-scroller.default": "pending" };
    const draftRegions = Object.entries(expected).map(([id, status]) => {
      const entry = inputs.regions.regions.find((item) => item.id === id);
      assert.ok(entry, id);
      assert.equal(entry.status, status, id);
      assert.equal(entry.state, region.state);
      assert.deepEqual(entry.reference, region.reference);
      return entry;
    });
    return { draftRegions };
  },
  async afterLoad({ next, saved, viewport, projectId, requests, url }) {
    await assertRegions(next, saved, viewport, projectId);
    const footer = next.locator("#next-footer");
    // Pinned independently of the formula: r36 shows 52 because it stores s11 as three
    // main-level cards, while the seed saves s11 as a cutaway with a return.
    assert.equal(await footer.locator("#next-picture-count").innerText(), "50 picture changes · 0 transitions");
    const beforeClick = requests.length;
    const runtime = footer.locator("button[data-r34rt]");
    const note = () => runtime.evaluate((el) => {
      const style = getComputedStyle(el, "::after");
      return style.display === "none" ? null : style.content;
    });
    assert.equal(await note(), null, "no note until hover or focus");
    await runtime.hover();
    assert.equal(await note(), '"Not available yet"', "hover says the control is not available yet");
    await runtime.click();
    assert.equal(next.url(), url);
    assert.equal(requests.length, beforeClick, "runtime control makes no requests");
    await next.mouse.move(0, 0);
    await next.evaluate(() => document.activeElement?.blur());
    assert.equal(await note(), null);
    await runtime.focus();
    await next.keyboard.press("Shift+Tab");
    await next.keyboard.press("Tab");
    assert.equal(await note(), '"Not available yet"', "keyboard focus says the control is not available yet");
    await next.evaluate(() => document.activeElement?.blur());
  },

  async beforeResize({ next }) {
    return next.locator("#next-page-scroller").evaluate(el => {
      const original = el.scrollTop;
      el.scrollTop = 20;
      if (el.scrollTop !== 20) throw new Error("Seeded scroller must support nonzero scroll");
      return original;
    });
  },
  async resized({ next, viewport }) {
    const scroller = next.locator('#next-page-scroller[data-df-variant="' + viewport + '"]');
    await scroller.waitFor();
    assert.equal(await scroller.evaluate(el => el.scrollTop), 20, "resize preserves nonzero scroll");
  },
  async afterResize({ next }, _state, original) {
    await next.locator("#next-page-scroller").evaluate((el, top) => { el.scrollTop = top; }, original);
  },
  async measureDefault({ capture, viewport, evidence }, { draftRegions }) {
    // Full registered selectors; no masks, ignored properties or narrowed shell.
    await measureRegions(capture, draftRegions, viewport, evidence, "DFZ Z12 independent region measurement:");
  },
  async afterStates({ next, requests, saved, projectId }) {
    // Resize the existing ready page without reloading or making another request.
    const requestCount = requests.length;
    await next.setViewportSize({ width: 1280, height: 800 });
    await next.locator('#next-footer[data-df-variant="1280x800"]').waitFor();
    await assertRegions(next, saved, "1280x800", projectId);
    assert.equal(requests.length, requestCount, "resize does not reread or write the project");
  },

  async empty({ next, emptySaved, viewport, emptyId }) {
    await assertRegions(next, emptySaved, viewport, emptyId);
    assert.equal(await next.locator("[data-r34rt-sub]").innerText(), "0 spoken words · 150 wpm manual");
    assert.equal(await next.locator("#next-picture-count").innerText(), "0 picture changes · 0 transitions");
  },
  async denied({ denied }) {
    assert.equal(await denied.locator("#next-footer, #next-page-scroller").count(), 0);
  },
};
