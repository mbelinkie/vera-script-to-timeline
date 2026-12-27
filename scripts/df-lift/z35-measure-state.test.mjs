import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { stateHook } from "./z35-visual-chrome.measure-state.mjs";
import { resolveState, withMeasurementState } from "./measure-region.mjs";

const regions = JSON.parse(readFileSync(new URL("../../design/fidelity/regions.json", import.meta.url))).regions;
const region = regions.find(r => r.id === "s03.dfz-z35-addzone.add-visual");
const selector = region.app.selector;
const trigger = selector + " [data-addvisual]";
const portal = "#next-frame > [data-menu-pop]";
const items = ["Footage", "On Camera", "Still Image", "Web Capture", "Graphic",
  "Onscreen Placeholder", "Need to Find", "Visual Undefined"];

function fakePage(viewport) {
  const events = [];
  const state = { top: 900, open: false, visible: true, focus: false, labels: items, title: "Add a visual",
    unwired: false, expanded: false, count: 1, variant: viewport };
  const view = { innerWidth: 1024, innerHeight: 768 };
  const root = { parentElement: null, ownerDocument: { defaultView: view },
    getBoundingClientRect: () => ({ left: 10, right: 210, top: state.top, bottom: state.top + 40, width: 200, height: 40 }),
    scrollIntoView: () => { events.push("scroll"); state.top = 200; } };
  const doc = {};
  const button = { ownerDocument: doc,
    get attributes() { return state.unwired ? [{ name: "data-z35-unwired" }] : []; },
    hasAttribute: name => name === "aria-expanded" && state.expanded };
  Object.defineProperty(doc, "activeElement", { get: () => state.focus ? button : null });
  const menu = { getAttribute: name => name === "aria-label" ? state.title : "menu",
    get children() { return [{ textContent: state.title }]; },
    querySelectorAll: () => state.labels.map(textContent => ({ children: [{ children: [{ textContent }] }] })) };
  const page = {
    locator(sel) {
      if (sel === selector) return { count: async () => 1, evaluate: async fn => fn(root),
        getAttribute: async name => name === "data-df-lift" ? "z35-addzone-default" : state.variant };
      if (sel === trigger) return { count: async () => 1, isVisible: async () => true,
        evaluate: async fn => fn(button),
        hover: async () => { assert.equal(state.top, 200); events.push("hover"); },
        click: async () => { events.push("click"); state.open = !state.open; state.focus = true; } };
      if (sel === portal) return { count: async () => state.open ? state.count : 0,
        isVisible: async () => state.open && state.visible, evaluate: async fn => fn(menu) };
      if (sel === portal + '[aria-label="Add a visual"]') return {
        waitFor: async options => { events.push("wait visible"); assert.equal(options.state, "visible");
          assert.ok(state.open && state.visible && state.title === "Add a visual"); } };
      throw Error("unexpected selector " + sel);
    },
    keyboard: { press: async key => { assert.equal(key, "Escape"); events.push("Escape"); state.open = false; } },
    evaluate: async () => { events.push("blur"); state.focus = false; },
    mouse: { move: async (x, y) => { assert.deepEqual([x, y], [0, 0]); events.push("move away"); } },
  };
  return { page, state, events };
}

test("open region is reachable but pending; default and Viewer routes remain unchanged", () => {
  assert.equal(region.status, "pending");
  assert.equal(region.app.unreachable, undefined);
  const plan = resolveState(region, [stateHook]);
  assert.deepEqual(plan.query, {});
  for (const r of regions.filter(stateHook.matches)) {
    if (r.state === "s03.default") {
      assert.deepEqual(Object.keys(resolveState(r, [stateHook])).sort(), ["label", "query", "verify"]);
    } else if (r.state === "s03.role-viewer") {
      assert.equal(resolveState(r, [stateHook], { role: "producer" }), null);
    }
  }
  assert.equal(stateHook.plan({ ...region, id: "s03.dfz-z35-return.add-visual" }), null);
});

for (const viewport of ["1280x800", "1024x768"]) {
  test("real trigger lifecycle and whole capture at " + viewport, async () => {
    const { page, state, events } = fakePage(viewport);
    const plan = resolveState(region, [stateHook]);
    const result = await withMeasurementState(plan, { page, viewport }, () => {
      assert.equal(state.open, true);
      assert.equal(state.focus, true);
      events.push("capture");
      return "captured";
    });
    assert.equal(result, "captured");
    assert.deepEqual(events, ["scroll", "hover", "click", "wait visible", "capture", "Escape", "blur", "move away"]);
    assert.equal(state.open, false);
    assert.equal(state.focus, false);
  });
}

test("post-capture verification rejects closed, hidden, duplicate, wrong menu or trigger and clipped zone", async () => {
  for (const [change, error] of [
    [{ open: false }, /matched 0/],
    [{ visible: false }, /expected visible/],
    [{ count: 2 }, /matched 2/],
    [{ title: "Change type" }, /actual Add a visual/],
    [{ labels: [...items].reverse() }, /actual Add a visual/],
    [{ focus: false }, /real wired/],
    [{ unwired: true }, /real wired/],
    [{ expanded: true }, /real wired/],
    [{ variant: "wrong" }, /wrong seeded state/],
    [{ top: 900 }, /whole region is not inside/],
  ]) {
    const { page, state, events } = fakePage("1280x800");
    await assert.rejects(withMeasurementState(stateHook.plan(region), { page, viewport: "1280x800" },
      () => Object.assign(state, change)), error);
    assert.equal(state.open, false);
    assert.equal(state.focus, false);
    assert.deepEqual(events.slice(-2), ["blur", "move away"]);
  }
});

test("wrong initial state fails before capture and does not toggle another menu", async () => {
  const { page, state, events } = fakePage("1280x800");
  state.open = true;
  await assert.rejects(withMeasurementState(stateHook.plan(region), { page, viewport: "1280x800" },
    () => assert.fail("must not capture")), /expected closed menu/);
  assert.deepEqual(events, []);
});

test("setup failure after click restores the menu without hiding the setup error", async () => {
  const { page, state, events } = fakePage("1280x800");
  state.visible = false;
  await assert.rejects(withMeasurementState(stateHook.plan(region), { page, viewport: "1280x800" },
    () => assert.fail("must not capture")), /state.open && state.visible/);
  assert.equal(state.open, false);
  assert.deepEqual(events.slice(-3), ["Escape", "blur", "move away"]);
});

test("default verifier does not scroll, open or restore the menu", async () => {
  const { page, events } = fakePage("1280x800");
  const r = regions.find(r => r.id === "s03.dfz-z35-addzone.default");
  assert.equal(r.app.selector, selector);
  await withMeasurementState(stateHook.plan(r), { page, viewport: "1280x800" }, () => events.push("capture"));
  assert.deepEqual(events, ["capture"]);
});
