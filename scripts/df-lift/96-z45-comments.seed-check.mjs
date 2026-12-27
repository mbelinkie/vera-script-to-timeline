/* global getComputedStyle */
import assert from "node:assert/strict";
import { VIEWPORTS } from "../visual-fidelity.mjs";
const selector = "[data-z45-comments-panel]";
async function verify(next, viewport, saved) {
  const panel=next.locator(selector);
  await panel.waitFor();
  await panel.locator(`[data-cmt-list][data-df-variant="${viewport}"]`).waitFor();
  assert.equal(await panel.count(),1);
  assert.equal((await next.locator("#next-status").boundingBox()).height, 0, "Comments has no empty status band");
  const nav = await next.locator("[data-product-nav]").boundingBox();
  const row = await next.locator("#next-body-row").boundingBox();
  assert.equal(row.y, nav.y + nav.height, "Comments body begins immediately below nav");
  assert.equal(await panel.getAttribute("aria-label"),"Comments");
  assert.equal(await panel.locator("[data-cmt-list]").getAttribute("data-df-variant"),viewport);
  assert.equal(await panel.locator("[data-cmt-item]").count(),0,"local enrollment cannot read account comments");
  assert.equal(await panel.locator('[role="status"]').innerText(),"Comments unavailable in this session.");
  const receipt=await next.evaluate(async()=> (await import("/next/app.js")).currentProject());
  assert.deepEqual(receipt.head,saved);
  assert.equal(receipt.commentPanelView,null);
  assert.equal(await panel.evaluate(el=>getComputedStyle(el).backgroundColor),"rgb(251, 251, 250)");
  const button=panel.locator("[data-cmt-side-close]");
  assert.equal(await button.getAttribute("data-z45-unwired"),"");
  assert.equal(await button.getAttribute("aria-disabled"),null);
  // The panel keeps a focused control across a resize, so start this check unfocused.
  await button.evaluate(el=>el.blur());
  assert.equal(await button.evaluate(el=>getComputedStyle(el,"::after").display),"none");
  await button.focus();
  assert.equal(await button.evaluate(el=>getComputedStyle(el,"::after").content),'"Not available yet"');
  assert.equal(await button.evaluate(el=>getComputedStyle(el,"::after").display),"block","keyboard focus shows the note");
  await button.evaluate(el=>el.click());
  assert.equal(await panel.count(),1);
}
export default {
  id:"z45-comments",
  async afterLoad({next}) {assert.equal(await next.locator(selector).count(),0);},
  async perViewportStates({next, viewport, url, saved, frame}) {
    try {
      await next.goto(url+"&panel=comments");
      await next.locator(frame+'[data-state="ready"]').waitFor();
      await verify(next,viewport,saved);
      const alternate=viewport==="1280x800"?"1024x768":"1280x800";
      await next.setViewportSize(VIEWPORTS[alternate]);
      await verify(next,alternate,saved);
    } finally {
      await next.setViewportSize(VIEWPORTS[viewport]);
      await next.goto(url);
      await next.locator(frame+'[data-state="ready"]').waitFor();
    }
  },
};
