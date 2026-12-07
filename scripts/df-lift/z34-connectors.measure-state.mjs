/* global document, getComputedStyle */
import assert from "node:assert/strict";
import { designSideOf } from "../visual-fidelity.mjs";
import { assertUnique, measureCapturedRegion, verifyTemplate } from "./measure-region.mjs";

const queries = { default: {}, "text-small": { text: "small" }, "thumbs-off": { thumbs: "0" } };
export const matchesZ34 = region => /^s03\.dfz-z34-overlay-(open|close)\./u.test(region.id);
// The registrations carry no `state`: the gate must scroll C3 into view for its
// design self-capture, so the view variant is read from the id.
export const z34State = region => "s03." + region.id.split(".").at(-1);
export function z34Plan(region) {
  const match = /^s03\.dfz-z34-overlay-(open|close)\.(default|text-small|thumbs-off)$/u.exec(region.id);
  if (!match) return null;
  return {
    query: { ...queries[match[2]] },
    label: "live seeded Z34 " + match[2],
    verify: args => verifyTemplate({ ...args, selector: region.app.selector, template: "z34-overlay-" + match[1] + "-default" }),
  };
}
export const stateHook = {
  matches: matchesZ34,
  plan(region) {
    const plan = z34Plan(region);
    if (!plan) return null;
    return { ...plan, setup() {
      throw Error("C3 is outside the initial scroll clip; use node scripts/df-lift/z34-connectors-measure-test-fixtures.mjs for visible full-region comparison");
    } };
  },
};

// C3 is far below the initial internal scroller viewport. The general CLI
// cannot navigate that locked design scroller, so a Z34-only seeded capture
// uses ordinary scrolling on BOTH real pages before calling the unchanged
// measureCapturedRegion. Capture the complete selected cap; never crop/mask
// its descendants, substitute a different selector, or adjust its geometry.
async function reveal(page, selector, side) {
  await assertUnique(page, selector, side);
  await page.locator(selector).evaluate(node => {
    node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  });
  await assertVisibleCrop(page, selector, side);
}

async function assertVisibleCrop(page, selector, side) {
  const visible = await page.locator(selector).evaluate(node => {
    const rect = node.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0 && rect.left >= 0 && rect.top >= 0 &&
      rect.right <= document.documentElement.clientWidth && rect.bottom <= document.documentElement.clientHeight)) return false;
    for (let ancestor = node.parentElement; ancestor; ancestor = ancestor.parentElement) {
      const style = getComputedStyle(ancestor);
      const box = ancestor.getBoundingClientRect();
      if (/(auto|scroll|hidden|clip)/u.test(style.overflowY) && (rect.top < box.top || rect.bottom > box.bottom)) return false;
      if (/(auto|scroll|hidden|clip)/u.test(style.overflowX) && (rect.left < box.left || rect.right > box.right)) return false;
    }
    return true;
  });
  assert.ok(visible, side + " full Z34 cap must be inside the visible scroll clip: " + selector);
}

export async function measureZ34({ browser, server, inputs, staged, next, viewport, region }) {
  const { openDesign, settle } = await import("../visual-fidelity-capture.mjs");
  const plan = z34Plan(region);
  assert.ok(plan);
  const state = z34State(region);
  const frame = inputs.states.states.find(item => item.id === state).frame;
  const existing = new Set(browser.contexts());
  try {
    const opened = await openDesign(browser, server, inputs.references, staged,
      designSideOf({ state }, inputs.states), viewport, frame);
    assert.ok((await settle(opened.page, frame)).stable, "locked design frame settles before scrolling");
    await plan.verify({ page: next, viewport });
    await reveal(opened.page, region.design.selector, "design");
    await reveal(next, region.app.selector, "app");
    const measured = await measureCapturedRegion({ designPage: opened.page, appPage: next,
      region, viewport, fixture: plan.label + " (both full caps scrolled into view)" });
    await assertVisibleCrop(opened.page, region.design.selector, "design");
    await assertVisibleCrop(next, region.app.selector, "app");
    await plan.verify({ page: next, viewport });
    return measured;
  } finally {
    for (const context of browser.contexts()) if (!existing.has(context)) await context.close();
  }
}
