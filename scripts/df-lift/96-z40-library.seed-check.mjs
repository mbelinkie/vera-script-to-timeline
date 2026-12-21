/* global document, getComputedStyle, URL */
import assert from "node:assert/strict";
import { stateHook } from "./z40-library.measure-state.mjs";
import { assertNamedFocus } from "./z81-focus-order.mjs";
import { resolveState, withMeasurementState } from "./measure-region.mjs";

const library = "#next-side-panel > [data-fpanel]";
const controls = '[data-df-family="z40-library-controls"]';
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

const defaults = {
  kinds: ["all", "footage", "quotes"].map(value => [value, String(value === "all"), false, value === "all" ? 0 : -1]),
  usage: ["all", "unused", "used"].map(value => [value, String(value === "all"), false, value === "all" ? 0 : -1]),
  groups: ["radiogroup", "radiogroup"],
  search: ["search", "", false, true],
  short: ["checkbox", false, false],
  logger: ["", false, [["", "Any logger"]]],
  label: ["", false, [["", "Any label"]]],
  sort: ["new", false, [["new", "Newest logged first"], ["old", "Oldest logged first"], ["title", "Title A–Z"]]],
  slider: ["range", "0", "100", "5", "40", false],
};

// What the lists show: visible card ids in order, and whether the quote list is drawn.
async function shown(panel) {
  return panel.evaluate(root => {
    const visible = node => node.getClientRects().length > 0;
    const ids = (selector, key) => [...root.querySelectorAll(selector)].filter(visible).map(node => node.getAttribute(key));
    const footage = [...root.querySelectorAll("[data-z41-card]")];
    return {
      footage: ids("[data-z41-card]", "data-z41-card"),
      footageAll: footage.map(node => ({ id: node.getAttribute("data-z41-card"), title: node.getAttribute("data-z41-title"),
        used: Number(node.getAttribute("data-z41-script-count")) > 0 })),
      quotes: ids("[data-z42-card]", "data-z42-card"),
      quotesAll: [...root.querySelectorAll("[data-z42-card]")].map(node => ({ id: node.getAttribute("data-z42-card"),
        text: node.getAttribute("data-z42-text"), used: Number(node.getAttribute("data-z42-use-count")) > 0 })),
      quoteList: visible(root.querySelector('[aria-label="Quotes"]')),
    };
  });
}

const plural = (n, one, many) => n + " " + (n === 1 ? one : many);
function expectedCount(kind, lists, shownClips) {
  const clips = lists.footageAll.length, used = lists.footageAll.filter(card => card.used).length;
  const clipLine = (shownClips === clips ? clips + " clips" : shownClips + " of " + clips + " clips") +
    " · " + used + " used in the script. Click a clip to preview it.";
  const usedQuotes = lists.quotesAll.filter(card => card.used).length;
  const quoteLine = plural(lists.quotes.length, "quote", "quotes") + (usedQuotes ? " · " + usedQuotes + " used" : "");
  return kind === "footage" ? clipLine : kind === "quotes"
    ? quoteLine + ". Drag a quote to a sentence boundary or the line between rows to insert it, or onto selected words to attach it."
    : quoteLine + " · " + clipLine;
}

async function assertCatalog(panel) {
  // Z42's authorized quote read settles after load.
  await panel.locator('[aria-label="Quotes"][data-z42-state="available"]').waitFor({ timeout: 30_000 });
  const lists = await shown(panel);
  assert.ok(lists.footageAll.length > 0 && lists.quotesAll.length > 0, "the seeded catalog lists footage and quotes");
  assert.deepEqual(lists.footage, lists.footageAll.map(card => card.id));
  assert.deepEqual(lists.quotes, lists.quotesAll.map(card => card.id));
  assert.equal(await panel.locator("[data-fp-count]").innerText(), expectedCount("all", lists, lists.footageAll.length));
}

async function assertFrame(next, viewport, catalog = true) {
  const panel = next.locator(library);
  assert.equal(await panel.count(), 1, "one Library interior in the shared side panel");
  assert.ok(await panel.isVisible());
  assert.equal(await panel.getAttribute("data-df-lift"), "z40-library-shell");
  assert.equal(await panel.getAttribute("data-df-variant"), viewport);
  assert.equal(await panel.locator(controls).count(), 1);
  const { count, ...state } = await controlState(panel);
  assert.deepEqual(state, defaults);
  if (catalog) await assertCatalog(panel);
  else assert.ok(count.length > 0);
  assert.match(await panel.locator("[data-fp-short]").innerText(), /saved in this browser/);
  for (const selector of listSelectors) {
    const list = panel.locator(selector);
    assert.equal(await list.count(), 1);
    assert.equal(await list.getAttribute("data-df-variant"), viewport);
  }
  const close = next.locator('#next-side-panel > [data-df-lift="z40-library-header"] button');
  if (await close.count()) {
    assert.equal(await close.count(), 1);
    assert.equal(await close.getAttribute("data-z40-unwired"), "");
  }
  // The frame never invents cards or catalog states of its own.
  assert.equal(await panel.locator(controls + " [data-fitem], " + controls + " [data-q30card]").count(), 0);
  assert.equal(await panel.locator("[data-q30state], [data-fp-empty]").count(), 0);
}

const note = (locator, pseudoOwner) => locator.evaluate((node, owner) => {
  const target = owner ? node.closest(owner) : node;
  const after = getComputedStyle(target, "::after");
  return after.display === "none" || after.content === "none" ? null : after.content;
}, pseudoOwner);

// Show, search, Usage and Sort filter the real cards; the unwired controls
// change nothing and say so on hover or focus. No request, no navigation.
async function assertBehaviour(next, requests) {
  const panel = next.locator(library);
  const before = requests.length, url = next.url();
  const all = await shown(panel);
  const click = selector => panel.locator(selector).click();

  await click('[data-q30kind="quotes"]');
  let lists = await shown(panel);
  assert.deepEqual(lists.footage, []);
  assert.deepEqual(lists.quotes, all.quotes);
  assert.equal(await panel.locator('[data-q30kind="quotes"]').getAttribute("aria-checked"), "true");
  assert.equal(await panel.locator(controls).getAttribute("data-df-lift"), "z40-library-controls-quotes");
  assert.equal(await panel.locator("[data-fp-count]").innerText(), expectedCount("quotes", lists, 0));
  // Arrow keys move the choice and focus, as q30KindKey does.
  await next.keyboard.press("ArrowRight");
  assert.equal(await panel.locator('[data-q30kind="all"]').getAttribute("aria-checked"), "true");
  assert.ok(await panel.locator('[data-q30kind="all"]').evaluate(node => node === document.activeElement));
  await next.keyboard.press("ArrowRight");
  lists = await shown(panel);
  assert.equal(lists.quoteList, false);
  assert.deepEqual(lists.footage, all.footage);
  assert.equal(await panel.locator("[data-fp-count]").innerText(), expectedCount("footage", lists, all.footage.length));
  await click('[data-q30kind="all"]');

  // Search: every word, in clip titles and transcripts, quote text and the rest.
  const word = all.quotesAll[0].text.split(/\s+/u).find(part => part.length > 4);
  await panel.locator("[data-fp-q]").fill(word.toUpperCase());
  lists = await shown(panel);
  assert.ok(lists.quotes.includes(all.quotes[0]));
  assert.equal(await panel.locator("[data-fp-count]").innerText(), expectedCount("all", lists, lists.footage.length));
  await panel.locator("[data-fp-q]").fill("zz-no-such-word");
  lists = await shown(panel);
  assert.deepEqual([lists.footage, lists.quotes, lists.quoteList], [[], [], false]);
  assert.equal(await panel.locator("[data-fp-count]").innerText(), expectedCount("all", lists, 0));
  await panel.locator("[data-fp-q]").fill("");

  await click('[data-fp-use="used"]');
  lists = await shown(panel);
  assert.deepEqual(lists.footage, all.footageAll.filter(card => card.used).map(card => card.id));
  assert.deepEqual(lists.quotes, all.quotesAll.filter(card => card.used).map(card => card.id));
  assert.equal(await panel.locator('[data-fp-use="used"]').evaluate(node => getComputedStyle(node).backgroundColor), "rgb(43, 47, 54)");
  assert.equal(await panel.locator('[data-fp-use="all"]').evaluate(node => getComputedStyle(node).backgroundColor), "rgb(255, 255, 255)");
  // Usage is a roving radio group. Home and End move both selection and focus.
  await next.keyboard.press("Home");
  await assertNamedFocus(next, { locator: panel.locator('[data-fp-use="all"]'), role: "radio", name: "All" }, "Z40 Usage Home");
  assert.deepEqual((await shown(panel)).footage, all.footage);
  await next.keyboard.press("End");
  await assertNamedFocus(next, { locator: panel.locator('[data-fp-use="used"]'), role: "radio", name: "Used" }, "Z40 Usage End");
  assert.deepEqual((await shown(panel)).footage, all.footageAll.filter(card => card.used).map(card => card.id));
  await next.keyboard.press("Home");
  // The group has one Tab stop, with native reverse traversal back to it.
  const use = panel.locator('[data-fp-use="all"]');
  await next.keyboard.press("Shift+Tab");
  await assertNamedFocus(next, { locator: panel.locator("[data-fp-sort]"), role: "combobox", name: "Sort footage" }, "Z40 reverse Tab to Sort");
  await next.keyboard.press("Tab");
  await assertNamedFocus(next, { locator: use, role: "radio", name: "All" }, "Z40 forward Tab to Usage");
  await next.keyboard.press("Tab");
  assert.equal(await panel.locator("[data-fp-thumb]").evaluate(node => node === document.activeElement), true);
  await next.keyboard.press("Shift+Tab");
  await assertNamedFocus(next, { locator: use, role: "radio", name: "All" }, "Z40 reverse Tab to Usage");
  console.log("DF-81 Z40: Usage Home, End, Sort footage → checked All → Thumbnails and reverse");

  await panel.locator("[data-fp-sort]").selectOption("title");
  lists = await shown(panel);
  assert.deepEqual(lists.footage, [...all.footageAll].sort((a, b) =>
    a.title.localeCompare(b.title, "en", { sensitivity: "base" }) || (a.id < b.id ? -1 : 1)).map(card => card.id));
  await panel.locator("[data-fp-sort]").selectOption("new");
  assert.deepEqual((await shown(panel)).footage, all.footage);

  // Unwired: the designed value stays; hover or focus shows the note.
  await panel.locator("[data-fp-shortcb]").press("Space");
  assert.equal(await panel.locator("[data-fp-shortcb]").isChecked(), false);
  await panel.locator("[data-fp-thumb]").press("ArrowRight");
  assert.equal(await panel.locator("[data-fp-thumb]").inputValue(), "40");
  await click("[data-fp-shortcb]");
  assert.equal(await panel.locator("[data-fp-shortcb]").isChecked(), false);
  await panel.locator("[data-fp-logger]").hover();
  assert.equal(await note(panel.locator("[data-fp-logger]"), "[data-z40-note-select]"), '"Not available yet"');
  await panel.locator("[data-fp-thumb]").hover();
  assert.equal(await note(panel.locator("[data-fp-thumb]"), "[data-z40-note]"), '"Not available yet"');
  const close = next.locator('#next-side-panel > [data-df-lift="z40-library-header"] button');
  if (await close.count()) {
    await close.hover();
    assert.equal(await note(close), '"Not available yet"');
    await close.click();
  }
  await next.mouse.move(0, 0);
  await panel.locator("[data-fp-q]").focus();
  assert.equal(await note(panel.locator("[data-fp-logger]"), "[data-z40-note-select]"), null);
  await panel.locator("[data-fp-q]").blur();

  const { count, ...state } = await controlState(panel);
  assert.deepEqual(state, defaults);
  assert.equal(count, expectedCount("all", all, all.footage.length));
  assert.deepEqual(await shown(panel), all);
  assert.equal(next.url(), url);
  assert.equal(requests.length, before, "Library filters perform no request");
}

function assertReads(requests, origin) {
  assert.ok(requests.every(req => req.method === "GET" && new URL(req.url).origin === origin));
}

export default {
  id: "z40-library",
  async setup({ inputs }) {
    const regions = inputs.regions.regions.filter(region => region.id.startsWith("s03.dfz-z40-library."));
    assert.deepEqual(regions.map(region => region.id), states.map(state => "s03.dfz-z40-library." + state));
    for (const region of regions) {
      if (region.state === "s03.default") assert.equal(region.status, "pending");
      else assert.ok(["pending", "locked"].includes(region.status), region.id);
      assert.deepEqual(region.viewports, ["1280x800", "1024x768"]);
      assert.equal(region.design.selector, "[data-cmt-sidebar]");
      assert.equal(region.app.selector, "#next-side-panel");
      assert.ok(resolveState(region, [stateHook]), region.id);
      assert.equal(Object.hasOwn(region.app, "unreachable"), false);
    }
  },
  async afterLoad({ next, viewport, receipt, saved, requests, origin }) {
    assert.deepEqual(receipt.head, saved);
    await assertFrame(next, viewport);
    await assertBehaviour(next, requests);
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
    await assertBehaviour(next, requests);
  },
  async afterResize(_context, _state, handles) {
    for (const handle of handles) await handle.dispose();
  },
  async perViewportStates({ next, viewport, inputs, saved, requests, origin }) {
    const regions = inputs.regions.regions.filter(region =>
      region.id.startsWith("s03.dfz-z40-library."));
    for (const region of regions) {
      await withMeasurementState(resolveState(region, [stateHook]), { page: next, viewport, saved }, async () => {});
      await assertFrame(next, viewport);
      const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
      assert.deepEqual(receipt.head, saved);
      assert.equal(receipt.libraryStatus, null);
      assertReads(requests, origin);
    }
  },
  async empty({ next, emptySaved, viewport, requests, origin }) {
    // An authorized empty Script still gets the read-only chrome, not a fabricated empty Library.
    const receipt = await next.evaluate(async () => (await import("/next/app.js")).currentProject());
    assert.deepEqual(receipt.head, emptySaved);
    await assertFrame(next, viewport, false);
    assertReads(requests, origin);
  },
  async denied({ denied }) {
    assert.equal(await denied.locator("[data-fpanel]").count(), 0);
    assert.equal(await denied.locator(controls).count(), 0);
    for (const selector of listSelectors) assert.equal(await denied.locator(selector).count(), 0);
  },
};
