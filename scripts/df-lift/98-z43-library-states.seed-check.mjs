/* global document, location, localStorage, sessionStorage */
import assert from "node:assert/strict";

const selector = "[data-z43-status]";
const panel = "#next-side-panel";
const verified = { authorized: true, catalogComplete: true };
const fixtures = [
  { state: "empty", evidence: { ...verified, itemCount: 0 },
    copy: ["Nothing in the Library yet",
      "Clips and quotes appear here once they are logged in VERA Research. Log one there, then place it from here.",
      "Open in VERA Research"] },
  { state: "media", evidence: { ...verified, itemCount: 5, quoteMetadataReadable: true, picturesUnavailable: true },
    copy: ["Pictures can’t be loaded right now",
      "Quote text and citations still work. A quote placed now gets a Need to Find background you can replace later."] },
];

async function neutral(page) {
  assert.equal(await page.locator(selector).count(), 0, "no unsupported Library claim");
  assert.equal(await page.locator('[data-q30state="denied"]').count(), 0);
}
async function mountFixture(next, viewport, evidence) {
  return next.evaluateHandle(async ({ viewport, evidence }) => {
    const { mountZ43 } = await import("/next/z43-library-states.js");
    const host = document.getElementById("next-side-panel");
    if (!host || document.getElementById("next-frame").dataset.state !== "ready") {
      throw new Error("Fixture needs an authorized seeded page and existing panel");
    }
    const siblings = [...host.childNodes];
    const mount = mountZ43(host, viewport, evidence);
    return { mount, siblings, host };
  }, { viewport, evidence });
}
async function cleanup(next, handle) {
  try {
    assert.equal(await next.evaluate(({ mount, siblings }) => {
      mount.dispose();
      const host = document.getElementById("next-side-panel");
      return host.childNodes.length === siblings.length &&
        siblings.every((node, index) => host.childNodes[index] === node);
    }, handle), true, "fixture cleanup preserves existing panel children");
  } finally { await handle.dispose(); }
}
async function inspect(next, viewport, { state, copy }) {
  const root = next.locator(panel + " " + selector);
  assert.equal(await root.count(), 1);
  assert.equal(await root.getAttribute("data-q30state"), state);
  assert.equal(await root.getAttribute("data-z43-status"), state);
  assert.equal(await root.getAttribute("role"), "status");
  assert.equal(await root.getAttribute("data-df-lift"), "z43-" + state);
  assert.equal(await root.getAttribute("data-df-variant"), viewport);
  assert.deepEqual(await root.locator(":scope > *").allTextContents(), copy);
  const box = await root.boundingBox();
  assert.ok(box && box.width > 0 && box.height > 0, "full visible lifted root");
  assert.equal(await root.locator("button").count(), state === "empty" ? 1 : 0);
  assert.equal(await root.locator("a, input, form, [onclick]").count(), 0);
}
const snapshot = next => next.evaluate(() => ({
  url: location.href, local: JSON.stringify(localStorage), session: JSON.stringify(sessionStorage),
}));

async function activateFixtureButton(button) {
  // The explicit Library fixture is not a live selection. Other draft owners
  // may have floating panels above the real side slot (e.g. Z72). Keep the
  // actual mounted root and its button, but give this interaction-only fixture
  // its own temporary non-modal top layer. Do not hide or edit other owners,
  // force clicks, or change the product renderer or its measured geometry.
  const handle = await button.evaluateHandle(element => {
    const root = element.closest("[data-z43-status]");
    const width = root.getBoundingClientRect().width;
    const wrapper = document.createElement("div");
    wrapper.setAttribute("popover", "manual");
    wrapper.style.cssText = "padding:0;border:0;background:transparent;overflow:visible;width:" + width + "px";
    root.before(wrapper);
    wrapper.append(root);
    const clicks = [];
    const record = event => clicks.push({ trusted: event.isTrusted, detail: event.detail });
    element.addEventListener("click", record);
    try {
      wrapper.showPopover();
    } catch (error) {
      element.removeEventListener("click", record);
      wrapper.replaceWith(root);
      throw error;
    }
    return { root, wrapper, element, record, clicks };
  });
  try {
    await button.click();
    await button.press("Enter");
    await button.press("Space");
    assert.deepEqual(await handle.evaluate(value => value.clicks), [
      { trusted: true, detail: 1 },
      { trusted: true, detail: 0 },
      { trusted: true, detail: 0 },
    ], "real pointer and keyboard activations reached the inert Research button");
  } finally {
    try {
      await handle.evaluate(({ root, wrapper, element, record }) => {
        element.removeEventListener("click", record);
        wrapper.hidePopover();
        wrapper.replaceWith(root);
      });
    } finally { await handle.dispose(); }
  }
}

export default {
  id: "z43-library-states",
  async afterLoad({ next, receipt, saved }) {
    assert.deepEqual(receipt.head, saved);
    await neutral(next);
  },
  async beforeResize({ next, viewport }) {
    await neutral(next);
    return mountFixture(next, viewport, fixtures[1].evidence);
  },
  async resized({ next, viewport }, _state, handle) {
    // The real shell transfers child nodes on its media-query change. Wait
    // for that transfer before exercising the owned renderer's resize API.
    await next.waitForFunction(({ host }) => host !== document.getElementById("next-side-panel"), handle);
    assert.equal(await next.evaluate(({ fixture: { mount, siblings, host }, viewport }) => {
      const current = document.getElementById("next-side-panel");
      const old = current.querySelector("[data-z43-status]");
      if (!old || old.parentNode !== current) return false;
      mount.resize(current, viewport);
      return siblings.every((node, index) => current.childNodes[index] === node) &&
        current !== host && current.querySelector("[data-z43-status]") !== old;
    }, { fixture: handle, viewport }), true);
    await inspect(next, viewport, fixtures[1]);
    // Track the current shell for the reverse resize.
    await handle.evaluate(value => { value.host = document.getElementById("next-side-panel"); });
  },
  async afterResize({ next }, _state, handle) {
    await cleanup(next, handle);
    await neutral(next);
  },
  async perViewportStates({ next, viewport, requests, saved }) {
    for (const fixture of fixtures) {
      const before = await snapshot(next);
      const requestCount = requests.length;
      const handle = await mountFixture(next, viewport, fixture.evidence);
      try {
        await inspect(next, viewport, fixture);
        assert.equal(await next.evaluate(({ siblings, host }) =>
          siblings.every((node, index) => host.childNodes[index] === node), handle), true);
        if (fixture.state === "empty") {
          const button = next.locator(selector + " button");
          assert.equal(await button.getAttribute("type"), "button");
          assert.equal(await button.getAttribute("data-fp-research"), "1");
          await activateFixtureButton(button);
          await inspect(next, viewport, fixture);
        }
        assert.deepEqual(await snapshot(next), before, "no navigation or storage change");
        assert.equal(requests.length, requestCount, "no requests from fixture or inert button");
        assert.deepEqual(await next.evaluate(async () => (await import("/next/app.js")).currentProject().head), saved);
      } finally {
        await cleanup(next, handle);
      }
      await neutral(next);
      console.log("Z43 explicit fixture renderer verified:", fixture.state, viewport, "(not live catalog evidence)");
    }
  },
  async empty({ next }) { await neutral(next); },
  async denied({ denied }) {
    await neutral(denied);
    assert.equal(await denied.locator(panel).count(), 0);
  },
};
