import assert from "node:assert/strict";
import { stateHook, verifySidePanelHeader } from "./z40-library.measure-state.mjs";

const library = "#next-side-panel > [data-fpanel]";
const controls = '[data-df-lift="z40-library-controls-default"]';
const listSelectors = ['[data-df-lift="z40-library-quotes-list"]', '[data-df-lift="z40-library-footage-list"]'];
const states = ["default", "library-quotes", "library-footage", "library-empty", "library-unavailable", "research-none"];

async function controlState(panel) {
  return panel.locator(controls).evaluate(root => {
    const get = selector => root.querySelector(selector);
    const group = key => [...root.querySelectorAll("[" + key + "]")].map(button =>
      [button.getAttribute(key), button.getAttribute("aria-checked"), button.disabled, button.tabIndex]);
    const select = key => {
      const node = get("[" + key + "]");
      return [node.value, node.disabled, [...node.options].map(option => [option.value, option.textContent.trim()])];
    };
    const search = get("[data-fp-q]"), checkbox = get("[data-fp-shortcb]"), range = get("[data-fp-thumb]");
    return {
      kinds: group("data-q30kind"), usage: group("data-fp-use"),
      groups: [get("[data-q30kinds]").getAttribute("role"), get("[data-fp-use]").parentElement.getAttribute("role")],
      search: [search.type, search.value, search.disabled, Boolean(search.getAttribute("aria-label"))],
      short: [checkbox.type, checkbox.checked, checkbox.disabled],
      logger: select("data-fp-logger"), label: select("data-fp-label"), sort: select("data-fp-sort"),
      slider: [range.type, range.min, range.max, range.step, range.value, range.disabled],
      count: get("[data-fp-count]").textContent.trim(),
    };
  });
}

const expectedControls = {
  kinds: ["all", "footage", "quotes"].map(value => [value, String(value === "all"), true, -1]),
  usage: ["all", "unused", "used"].map(value => [value, String(value === "all"), true, -1]),
  groups: ["radiogroup", "radiogroup"],
  search: ["search", "", true, true],
  short: ["checkbox", false, true],
  logger: ["", true, [["", "Any logger"]]],
  label: ["", true, [["", "Any label"]]],
  sort: ["new", true, [["new", "Newest logged first"], ["old", "Oldest logged first"], ["title", "Title A–Z"]]],
  slider: ["range", "0", "100", "5", "40", true],
  count: "Library count unavailable",
};

async function assertFrame(next, viewport, catalogAvailable = true) {
  const panel = next.locator(library);
  assert.equal(await panel.count(), 1, "one Library interior in the shared side panel");
  assert.ok(await panel.isVisible());
  assert.equal(await panel.getAttribute("data-df-lift"), "z40-library-shell");
  assert.equal(await panel.getAttribute("data-df-variant"), viewport);
  assert.equal(await panel.locator(controls).count(), 1);
  assert.deepEqual(await controlState(panel), expectedControls);
  assert.match(await panel.locator("[data-fp-short]").innerText(), /read-only draft/);
  for (const selector of listSelectors) {
    const list = panel.locator(selector);
    assert.equal(await list.count(), 1);
    assert.equal(await list.getAttribute("data-df-variant"), viewport);
  }
  await verifySidePanelHeader({ page: next, viewport, title: "Library", bodySelector: "[data-fpanel]" });
  assert.equal(await next.locator("[data-foot-btn]").getAttribute("aria-label"), catalogAvailable ? "Library, 4 quotes and 10 clips. Closes the library panel." : "Library, count unavailable. Closes the library panel.");
  // Saved placements are not proof of an authorized Library catalog.
  // Future independently owned lists may contain authorized data. The frame
  // itself must never invent cards or catalog state.
  assert.equal(await panel.locator(controls + " [data-fitem], " + controls + " [data-q30card]").count(), 0);
  assert.equal(await panel.locator("[data-q30state], [data-fp-empty]").count(), 0);
}

async function assertInert(next, requests) {
  const panel = next.locator(library);
  const before = requests.length, url = next.url();
  await panel.locator(controls + " button, " + controls + " input, " + controls + " select")
    .evaluateAll(nodes => nodes.forEach(node => {
      node.click();
      node.focus();
      const Event = node.ownerDocument.defaultView.KeyboardEvent;
      node.dispatchEvent(new Event("keydown", { key: "Enter", bubbles: true }));
      node.dispatchEvent(new Event("keydown", { key: "ArrowRight", bubbles: true }));
    }));
  await next.locator('#next-side-panel > [data-df-lift="z40-library-header"] button')
    .evaluateAll(nodes => nodes.forEach(node => node.click()));
  assert.deepEqual(await controlState(panel), expectedControls);
  assert.equal(next.url(), url);
  assert.equal(requests.length, before, "Library controls perform no request");
}

function assertReads(requests, origin) {
  assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
}

export default {
  id: "z40-library",
  async setup({ inputs }) {
    const regions = inputs.regions.regions.filter(stateHook.matches);
    assert.deepEqual(regions.map(region => region.id), states.map(state => "s03.dfz-z40-library." + state));
    for (const region of regions) {
      assert.equal(region.status, "pending");
      assert.equal(region.design.selector, "[data-cmt-sidebar]");
      assert.equal(region.app.selector, "#next-side-panel");
      assert.equal(Boolean(stateHook.plan(region)), region.state === "s03.default");
    }
  },
  async afterLoad({ next, viewport, receipt, saved, requests, origin }) {
    assert.deepEqual(receipt.head, saved);
    await assertFrame(next, viewport);
    await assertInert(next, requests);
    await assertFrame(next, viewport);
    assertReads(requests, origin);
  },
  async beforeResize({ next }) {
    return next.locator([library, ...listSelectors.map(selector => library + " " + selector)].join(", ")).elementHandles();
  },
  async resized({ next, viewport, requests }, _state, handles) {
    await next.locator(library + '[data-df-variant="' + viewport + '"]').waitFor();
    assert.equal(handles.length, 3);
    for (const handle of handles) assert.ok(await handle.evaluate((node, viewport) =>
      node.isConnected && node.getAttribute("data-df-variant") === viewport &&
      node.closest("#next-side-panel") !== null, viewport), "owned mount survives resize");
    await assertFrame(next, viewport);
    await assertInert(next, requests);
  },
  async afterResize(_context, _state, handles) {
    for (const handle of handles) await handle.dispose();
  },
  async perViewportStates({ next, viewport, inputs }) {
    const region = inputs.regions.regions.find(region => stateHook.matches(region) && region.state === "s03.default");
    await stateHook.plan(region).verify({ page: next, viewport });
  },
  async empty({ next, emptySaved, viewport, requests, origin }) {
    // An authorized empty Script still gets the read-only chrome, not a fabricated empty Library.
    const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
    assert.deepEqual(receipt.head, emptySaved);
    await assertFrame(next, viewport, false);
    await assertInert(next, requests);
    assertReads(requests, origin);
  },
  async denied({ denied }) {
    assert.equal(await denied.locator('[data-df-lift="z40-library-header"]').count(), 0);
    assert.equal(await denied.locator("[data-fpanel]").count(), 0);
    assert.equal(await denied.locator(controls).count(), 0);
    for (const selector of listSelectors) assert.equal(await denied.locator(selector).count(), 0);
  },
};
