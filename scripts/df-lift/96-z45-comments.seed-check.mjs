/* global document */
import assert from "node:assert/strict";
import { verifySidePanelHeader } from "./z40-library.measure-state.mjs";
import { VIEWPORTS } from "../visual-fidelity.mjs";
const selector = "[data-z45-comments-panel]";
async function verify(next, viewport, saved) {
  const panel=next.locator(selector);
  await panel.waitFor();
  await panel.locator(`[data-cmt-list][data-df-variant="${viewport}"]`).waitFor();
  assert.equal(await panel.count(),1);
  await verifySidePanelHeader({ page: next, viewport, title: "Comments", bodySelector: "[data-cmt-list]" });
  assert.equal(await next.locator("[data-cmt-view-btn]").getAttribute("aria-label"), "Comments, count unavailable. Closes the sidebar.");
  assert.equal(await panel.getAttribute("aria-label"),"Comments");
  assert.equal(await panel.locator("[data-cmt-list]").getAttribute("data-df-variant"),viewport);
  assert.equal(await panel.locator("[data-cmt-item]").count(),0,"local enrollment cannot read account comments");
  assert.equal(await panel.locator('[role="status"]').innerText(),"Comments unavailable in this session.");
  const receipt=await next.evaluate(async()=> (await import("/next/app.js")).currentProject());
  assert.deepEqual(receipt.head,saved);
  assert.equal(receipt.commentPanelView,null);
  const button=panel.locator("[data-cmt-side-close]");
  assert.equal(await button.getAttribute("aria-disabled"),"true");
  await button.evaluate(el=>el.click());
  assert.equal(await panel.count(),1);
}
export default {
  id:"z45-comments",
  async afterLoad({next}) {assert.equal(await next.locator(selector).count(),0);},
  async perViewportStates({next, viewport, url, saved, frame}) {
    try {
      await next.goto(url+"&z11-state=comments");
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
