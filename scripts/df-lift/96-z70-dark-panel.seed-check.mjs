/* global getComputedStyle */
import assert from "node:assert/strict";
import { floatingRegionId, stateHook } from "./z70-dark-panel.measure-state.mjs";

const selector = "[data-z70-dark-panel]";

async function assertPanel(next, viewport, cue) {
  const root = next.locator(selector);
  assert.equal(await root.count(), 1);
  assert.ok(await root.isVisible());
  assert.equal(await root.getAttribute("data-z70-dark-panel"), cue.id);
  assert.equal(await root.getAttribute("data-df-lift"), "z70-floating-shell");
  assert.equal(await root.getAttribute("data-df-variant"), viewport);
  assert.equal(await root.locator("h3").innerText(), cue.source.researchSelection.title);
  assert.equal(await root.getAttribute("aria-labelledby"), await root.locator("h3").getAttribute("id"));
  assert.equal(await root.locator("button").count(), 1);
  assert.equal(await root.evaluate(el => getComputedStyle(el).pointerEvents), "none");
  const close = root.locator("button");
  assert.equal(await close.getAttribute("aria-disabled"), "true");
  assert.equal(await close.getAttribute("tabindex"), "-1");
  assert.equal(await close.isDisabled(), true);
  assert.equal(await close.evaluate(el => getComputedStyle(el).pointerEvents), "none");
  assert.deepEqual(await root.locator("[data-df-node]").evaluateAll(nodes =>
    nodes.filter(el => getComputedStyle(el).pointerEvents !== "none")
      .map(el => el.getAttribute("data-df-node"))), [], "all lifted descendants must be pointer-transparent");
  assert.equal(await root.locator('[data-df-node="0.1"]').evaluate(el => el.children.length), 0);
  assert.equal(await next.locator("#next-frame > " + selector).count(), 1);
  assert.deepEqual(await next.locator("#next-body-row").evaluate(el =>
    [...el.children].map(child => child.id || child.getAttribute("role"))),
  ["next-page-scroller", "separator", "next-side-panel"]);
  assert.equal(await next.locator("#next-side-panel " + selector).count(), 0);
  assert.equal(await next.locator("#next-frame > #next-body-row + #next-footer").count(), 1);
}

export default {
  id: "z70-dark-panel",
  async setup({ saved, inputs }) {
    const cue = saved.document.rowAudioSpans.find(span => (span.role ?? "music") === "music");
    assert.ok(cue?.id && cue.source?.researchSelection?.title, "seed has a saved named music cue");
    const regions = inputs.regions.regions.filter(stateHook.matches);
    assert.deepEqual(regions.map(region => region.id), [floatingRegionId]);
    assert.ok(regions.every(region => region.status === "pending" && region.authority === "s17-r10"));
    return cue;
  },
  async afterLoad({ next, viewport, requests }, cue) {
    await assertPanel(next, viewport, cue);
    const before = requests.length;
    const url = next.url();
    await next.locator(selector + " button").evaluate(button => button.click());
    assert.equal(requests.length, before);
    assert.equal(next.url(), url);
    await assertPanel(next, viewport, cue);
  },
  async resized({ next, viewport }, cue) {
    await next.locator(selector + '[data-df-variant="' + viewport + '"]').waitFor();
    await assertPanel(next, viewport, cue);
  },
  async empty({ next }) {
    assert.equal(await next.locator(selector).count(), 0);
  },
  async denied({ denied }) {
    assert.equal(await denied.locator(selector).count(), 0);
  },
};
