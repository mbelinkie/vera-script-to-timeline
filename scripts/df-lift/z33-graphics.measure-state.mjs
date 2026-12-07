/* global window */
import assert from "node:assert/strict";
import { verifyTemplate } from "./measure-region.mjs";

const prefix = "s03.dfz-z33-graphic.";
export const graphicStates = [
  { name: "default", query: {}, template: "z33-graphic-default" },
  { name: "role-viewer", query: { "z33-state": "role-viewer" }, template: "z33-graphic-viewer" },
];

export async function revealGraphic(page, selector) {
  const card = page.locator(selector);
  assert.equal(await card.count(), 1);
  await card.scrollIntoViewIfNeeded();
  assert.ok(await card.isVisible(), "whole saved graphic is visible");
  const visible = await card.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const scroller = el.closest("#next-page-scroller");
    if (!scroller) return false;
    const clip = scroller.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0 &&
      rect.left >= clip.left - 1 && rect.right <= clip.right + 1 &&
      rect.top >= clip.top - 1 && rect.bottom <= clip.bottom + 1 &&
      rect.left >= -1 && rect.top >= -1 &&
      rect.right <= window.innerWidth + 1 && rect.bottom <= window.innerHeight + 1;
  });
  assert.ok(visible, "whole graphic fits inside the viewport after scrolling");
}

export const stateHook = {
  matches: region => region.id.startsWith(prefix) && region.app.selector.includes("[data-z33-card="),
  plan(region) {
    const state = graphicStates.find(item => prefix + item.name === region.id);
    if (!state) return null;
    return {
      query: state.query,
      label: "s03." + state.name + " (seeded read-only graphic; whole card scrolled into view)",
      setup: ({ page }) => revealGraphic(page, region.app.selector),
      verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: state.template }),
    };
  },
};
