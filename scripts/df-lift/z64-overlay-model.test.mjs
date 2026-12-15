import assert from "node:assert/strict";
import { test } from "node:test";
import { loadFidelityInputs } from "../visual-fidelity.mjs";
import * as view from "../../packages/project-service-host/browser/next/z64-view-settings.generated.js";
import * as undo from "../../packages/project-service-host/browser/next/z64-toast-undo.generated.js";

const sizes = ["1280x800", "1024x768"];
const dom = {
  createElementNS: (_, tag) => ({ tag, attrs: {}, children: [],
    setAttribute(key, value) { this.attrs[key] = value; },
    append(...children) { this.children.push(...children); } }),
  createTextNode: text => ({ text }),
};
const walk = node => [node, ...(node.children ?? []).flatMap(walk)];
const values = (template, size) => Object.fromEntries(template.variants[size].slots.map(s => [s.key, "bound:" + s.key]));

test("Z64 state book uses real design controls for stash, not injected overlays", async () => {
  const { states } = await loadFidelityInputs();
  const find = id => states.states.find(s => s.id === id);
  const stash = find("s03.z64-toast-undo");
  assert.deepEqual(stash.viewports, sizes);
  assert.deepEqual(stash.setup, [
    { action: "focus", target: { selector: '[data-rowmenu="nrq30"]' } },
    { action: "press", key: "Enter" },
    { action: "click", target: { selector: '[data-cmt-rm-item="stash"]' } },
  ]);
  assert.equal(find("s03.view-settings").setup[0].target.selector, "[data-r33view-btn]");
});

test("Z64 personal view is nonmodal with two inert captured ranges and explicit value slots", () => {
  for (const size of sizes) {
    const bound = values(view, size);
    const root = view.instantiate(dom, size, bound);
    assert.equal(root.attrs.role, "dialog");
    assert.equal(root.attrs["aria-modal"], undefined);
    const sliders = walk(root).filter(n => n.tag === "input");
    assert.deepEqual(sliders.map(n => [n.attrs.type, n.attrs.min, n.attrs.max, n.attrs.step, n.attrs.disabled]),
      [["range", "80", "150", "5", ""], ["range", "0", "100", "5", ""]]);
    for (const slider of sliders) assert.match(slider.attrs.value, /^bound:.*:value$/u);
    delete bound["0.1.1:value"];
    assert.throws(() => view.instantiate(dom, size, bound), /Missing text\/attribute binding/);
  }
});

test("Z64 toast variants require caller text and only the actionable shape includes Undo", () => {
  for (const size of sizes) {
    for (const actionable of [true, false]) {
      const template = undo;
      const bound = values(template, size);
      bound["0:aria-live"] = "polite";
      const message = template.variants[size].slots.find(s => s.kind === "text" && s.semantic === "span");
      assert.ok(message);
      bound[message.key] = "Actual receipt";
      const root = template.instantiate(dom, size, bound, { shallow: true });
      root.append(template.instantiate(dom, size, bound, { path: "0.0" }));
      if (actionable) root.append(template.instantiate(dom, size, bound, { path: "0.1" }));
      root.append(template.instantiate(dom, size, bound, { path: "0.2" }));
      const nodes = walk(root);
      assert.equal(root.attrs.role, "status");
      assert.equal(root.attrs["aria-live"], "polite");
      assert.equal(nodes.filter(n => n.tag === "button").length, actionable ? 2 : 1);
      assert.equal(nodes.some(n => Object.hasOwn(n.attrs ?? {}, "data-cmt-undo")), actionable);
      assert.equal(nodes.filter(n => Object.hasOwn(n.attrs ?? {}, "data-cmt-toast-x")).length, 1);
      assert.ok(nodes.some(n => n.text === "Actual receipt"));
      assert.ok(!nodes.some(n => Object.keys(n.attrs ?? {}).some(k => /^on/iu.test(k))));
      delete bound[message.key];
      assert.throws(() => template.instantiate(dom, size, bound), /Missing text\/attribute binding/);
    }
  }
});

import { createToastClock, toastCanUndo, toastClock, toastDelay, holdToast, resumeToast } from "../../packages/project-service-host/browser/next/z64-overlay-model.js";
import { renderToast } from "../../packages/project-service-host/browser/next/z64-toast.js";

test("toast counts active time; refusal persists; resume gives at least one second", () => {
  let c = toastClock("action", 0);
  assert.equal(toastDelay(c, 5900), 100);
  c = holdToast(c, 5900);
  assert.equal(toastDelay(c, 9000), null);
  c = resumeToast(c, 9000);
  assert.equal(toastDelay(c, 9000), 1000);
  assert.equal(toastDelay(c, 10000), 0);
  assert.equal(toastDelay(toastClock("refusal", 0), 999999), null);
});

test("independent holds, stale callbacks, replacement and remount disposal", () => {
  let now = 0, expired = 0;
  const jobs = [];
  const clock = createToastClock({ now: () => now, schedule: (fn, delay) => {
    jobs.push({ fn, delay, cancelled: false }); return jobs.length - 1;
  }, cancel: i => { jobs[i].cancelled = true; }, expire: () => { expired++; } });
  clock.show("action");
  assert.equal(jobs[0].delay, 6000);
  now = 2000;
  clock.hold("pointer", true);
  clock.hold("focus", true);
  assert.equal(jobs[0].cancelled, true);
  jobs[0].fn();
  assert.equal(expired, 0);
  clock.hold("pointer", false);
  assert.equal(jobs.length, 1);
  now = 9000;
  clock.hold("focus", false);
  assert.equal(jobs[1].delay, 4000);
  clock.show("ordinary");
  jobs[1].fn();
  assert.equal(expired, 0);
  clock.clear();
  jobs[2].fn();
  assert.equal(expired, 0);
  clock.show("refusal");
  assert.equal(jobs.length, 3);
  clock.show("action");
  jobs[3].fn();
  assert.equal(expired, 1);
});

test("only the exact still-writable newest action offers Undo", () => {
  const receipt = { kind: "action", undoToken: 7 };
  const state = { writable: true, undoEpoch: 7, undo: [{ label: "Same" }] };
  assert.equal(toastCanUndo(receipt, state), true);
  assert.equal(toastCanUndo(receipt, { ...state, undoEpoch: 8 }), false);
  assert.equal(toastCanUndo(receipt, { ...state, writable: false }), false);
  assert.equal(toastCanUndo(receipt, { ...state, undo: [] }), false);
  assert.equal(toastCanUndo({ ...receipt, kind: "refusal" }, state), false);
  assert.equal(toastCanUndo(null, state), false);
  const rendered = renderToast(dom, sizes[0], { kind: "ordinary", message: "Action undone." }, false);
  assert.ok(walk(rendered).some(n => n.text === "Action undone."));
  assert.equal(walk(rendered).filter(n => n.tag === "button").length, 1);
});

test("mounted toast dismisses, releases subscriptions, and ignores detached-node events after remount", async () => {
  const { mountToast } = await import("../../packages/project-service-host/browser/next/z64-toast.js");
  const makeNode = tag => ({
    tag, attrs: {}, children: [], events: {},
    setAttribute(key, value) { this.attrs[key] = value; },
    append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } },
    remove() { if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this); this.parent = null; },
    addEventListener(name, fn) { this.events[name] = fn; },
    querySelector(selector) { return walk(this).find(n => Object.hasOwn(n.attrs ?? {}, selector.slice(1, -1))); },
    closest(selector) { return Object.hasOwn(this.attrs, selector.slice(1, -1)) ? this : null; },
  });
  const document = { createElementNS: (_, tag) => makeNode(tag), createTextNode: text => ({ text }) };
  const frame = makeNode("div");
  const receiptListeners = new Set(), stateListeners = new Set(), undone = [];
  const state = { writable: true, undoEpoch: 7, undo: [{ label: "Same" }] };
  const edits = {
    state: () => state,
    subscribeReceipt(fn) { receiptListeners.add(fn); return () => receiptListeners.delete(fn); },
    subscribe(fn) { stateListeners.add(fn); return () => stateListeners.delete(fn); },
    undoAction(token) { undone.push(token); },
  };
  const mount = () => mountToast({ document, frame, edits, viewport: () => sizes[0], onResize() {} });
  const show = () => { for (const fn of receiptListeners) fn({ kind: "action", message: "Stashed row.", undoToken: 7 }); };
  const cleanup = mount();
  show();
  const old = frame.children[0];
  old.events.click({ target: old.querySelector("[data-cmt-toast-x]") });
  assert.equal(frame.children.length, 0);
  show();
  cleanup();
  assert.equal(frame.children.length, 0);
  assert.equal(receiptListeners.size, 0);
  assert.equal(stateListeners.size, 0);
  const cleanup2 = mount();
  show();
  old.events.click({ target: old.querySelector("[data-cmt-undo]") });
  assert.equal(frame.children.length, 1);
  assert.deepEqual(undone, []);
  const current = frame.children[0];
  current.events.click({ target: current.querySelector("[data-cmt-undo]") });
  assert.deepEqual(undone, [7]);
  assert.equal(frame.children.length, 0);
  cleanup2();
});
