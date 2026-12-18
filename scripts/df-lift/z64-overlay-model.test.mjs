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
import { mountToast, renderToast } from "../../packages/project-service-host/browser/next/z64-toast.js";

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

// The real mount runs against a connected tree, including focus transitions
// and focus loss on removal. A manual clock lets cancelled callbacks run too.
function mountedToast(t) {
  const document = {};
  function fire(node, name, props = {}) {
    const event = { target: node, prevented: false, stopped: false,
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...props };
    for (let target = node; target; target = target.parent) {
      target.events?.[name]?.(event);
      if (event.stopped || name.startsWith("pointer")) break;
    }
    return event;
  }
  const makeNode = tag => ({
    tag, attrs: {}, children: [], events: {},
    get isConnected() { return this === document.body || !!this.parent?.isConnected; },
    setAttribute(key, value) { this.attrs[key] = value; },
    append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } },
    contains(node) { return walk(this).includes(node); },
    remove() {
      if (this.contains(document.activeElement)) document.body.focus();
      if (this.parent) this.parent.children = this.parent.children.filter(n => n !== this);
      this.parent = null;
    },
    focus(options) {
      this.focusOptions = options;
      if (!this.isConnected || this.disabled || this.hidden || this === document.activeElement) return;
      const previous = document.activeElement;
      document.activeElement = this;
      if (previous) fire(previous, "focusout", { relatedTarget: this });
      fire(this, "focusin", { relatedTarget: previous });
    },
    addEventListener(name, fn) { this.events[name] = fn; },
    querySelector(selector) { return walk(this).find(n => Object.hasOwn(n.attrs ?? {}, selector.slice(1, -1))) ?? null; },
    closest(selector) { return Object.hasOwn(this.attrs, selector.slice(1, -1)) ? this : this.parent?.closest(selector) ?? null; },
  });
  document.body = makeNode("body");
  document.activeElement = document.body;
  document.createElementNS = (_, tag) => makeNode(tag);
  document.createTextNode = text => ({ text });
  document.querySelector = selector => document.body.querySelector(selector);
  const frame = makeNode("div"), prior = makeNode("button"), other = makeNode("button");
  const fallback = makeNode("button");
  fallback.setAttribute("data-vs-btn", "");
  document.body.append(frame, prior, other, fallback);
  const receiptListeners = new Set(), stateListeners = new Set(), undone = [];
  let state = { writable: true, undoEpoch: 7, undo: [{ label: "Same" }] }, resize, now = 0;
  const jobs = [];
  const clockOptions = { now: () => now, schedule(fn, delay) {
    jobs.push({ fn, delay, cancelled: false }); return jobs.length - 1;
  }, cancel(i) { jobs[i].cancelled = true; } };
  const edits = {
    state: () => state,
    subscribeReceipt(fn) { receiptListeners.add(fn); return () => receiptListeners.delete(fn); },
    subscribe(fn) { stateListeners.add(fn); return () => stateListeners.delete(fn); },
    undoAction(token) { undone.push(token); },
  };
  const mount = () => {
    const cleanup = mountToast({ document, frame, edits, viewport: () => sizes[0], onResize(fn) { resize = fn; } }, clockOptions);
    t.after(cleanup);
    return cleanup;
  };
  const show = (kind = "action") => {
    for (const fn of receiptListeners) fn({ kind, message: "Stashed row.", undoToken: 7 });
    return frame.children[0];
  };
  return { document, frame, prior, other, fallback, makeNode, fire, jobs, undone, mount, show,
    receiptListeners, stateListeners, resize: () => resize(), tick(ms) { now += ms; },
    update(next, notify = true) {
      state = { ...state, ...next };
      if (notify) for (const fn of stateListeners) fn(state);
    } };
}
const closeButton = root => root.querySelector("[data-cmt-toast-x]");
const undoButton = root => root.querySelector("[data-cmt-undo]");

test("mounted Escape and X restore the latest preceding control, without stealing outside focus", t => {
  const f = mountedToast(t);
  f.mount();
  f.prior.focus();
  let root = f.show();
  assert.equal(f.document.activeElement, f.prior, "show does not autofocus");
  f.other.focus();
  undoButton(root).focus();
  closeButton(root).focus();
  const event = f.fire(closeButton(root), "keydown", { key: "Escape" });
  assert.ok(event.prevented && event.stopped);
  assert.equal(f.frame.children.length, 0);
  assert.equal(f.document.activeElement, f.other, "Escape restores the latest outside control");
  assert.deepEqual(f.other.focusOptions, { preventScroll: true });
  root = f.show("ordinary");
  closeButton(root).focus();
  f.fire(closeButton(root), "click"); // native keyboard activation also dispatches click
  assert.equal(f.document.activeElement, f.other);
  assert.deepEqual(f.other.focusOptions, { preventScroll: true });
  assert.equal(f.frame.children.length, 0);
  root = f.show();
  f.prior.focus();
  f.fire(closeButton(root), "click");
  assert.equal(f.document.activeElement, f.prior, "outside focus is not stolen");
  root = f.show();
  closeButton(root).focus();
  f.other.focus();
  f.resize();
  assert.equal(f.document.activeElement, f.other);
  assert.equal(f.frame.children.length, 0);
  root = f.show();
  closeButton(root).focus();
  f.resize();
  assert.equal(f.document.activeElement, f.other, "resize restores focus only if toast owned it");
  assert.equal(f.frame.children.length, 0);
  f.show();
  f.show("ordinary");
  assert.equal(f.document.activeElement, f.other, "replacement does not steal outside focus");
});

test("mounted dismissal resolves a fresh fallback when prior focus is gone or unfocusable", t => {
  const f = mountedToast(t);
  f.mount();
  f.prior.focus();
  let root = f.show();
  closeButton(root).focus();
  f.prior.remove();
  f.fallback.remove();
  const fresh = f.makeNode("button");
  fresh.setAttribute("data-vs-btn", "");
  f.document.body.append(fresh);
  f.fire(closeButton(root), "keydown", { key: "Escape" });
  assert.equal(f.document.activeElement, fresh);
  assert.deepEqual(fresh.focusOptions, { preventScroll: true });
  f.other.focus();
  root = f.show();
  closeButton(root).focus();
  f.other.hidden = true;
  f.fire(closeButton(root), "click");
  assert.equal(f.document.activeElement, fresh, "failed focus attempt falls back");
  assert.deepEqual(f.other.focusOptions, { preventScroll: true });
  assert.deepEqual(fresh.focusOptions, { preventScroll: true });
});

test("mounted keyboard dismissal with no prior control resolves a live fallback", t => {
  const f = mountedToast(t);
  f.mount();
  assert.equal(f.document.activeElement, f.document.body);
  const root = f.show("ordinary");
  assert.equal(f.document.activeElement, f.document.body, "receipt does not autofocus");
  const close = closeButton(root);
  close.focus();
  assert.equal(f.document.activeElement, close);
  const event = f.fire(close, "keydown", { key: "Escape" });
  assert.ok(event.prevented && event.stopped);
  assert.equal(f.frame.children.length, 0);
  assert.equal(f.document.activeElement, f.fallback);
  assert.deepEqual(f.undone, []);
});

test("mounted pointer and focus events independently hold the active clock", t => {
  const f = mountedToast(t);
  f.mount();
  f.prior.focus();
  const root = f.show();
  assert.equal(f.jobs[0].delay, 6000);
  f.tick(2000);
  f.fire(root, "pointerenter");
  undoButton(root).focus();
  assert.ok(f.jobs[0].cancelled);
  f.jobs[0].fn();
  assert.equal(f.frame.children[0], root, "cancelled callback cannot expire held toast");
  f.fire(root, "pointerleave");
  closeButton(root).focus();
  assert.equal(f.jobs.length, 1, "pointer leave and internal focus movement retain focus hold");
  f.tick(7000);
  f.fire(root, "pointerenter");
  f.other.focus();
  assert.equal(f.jobs.length, 1, "focus leave retains pointer hold");
  f.fire(root, "pointerleave");
  assert.equal(f.jobs[1].delay, 4000);
  f.tick(4000);
  f.jobs[1].fn();
  assert.equal(f.frame.children.length, 0);
  assert.equal(f.document.activeElement, f.other);
  const refusal = f.show("refusal");
  closeButton(refusal).focus();
  f.fire(refusal, "pointerenter");
  f.other.focus();
  f.fire(refusal, "pointerleave");
  assert.equal(f.jobs.length, 2, "refusal never schedules expiry");
  assert.equal(f.frame.children[0], refusal);
  f.fire(closeButton(refusal), "click");
  assert.equal(f.frame.children.length, 0);
});

test("mounted stale nodes and callbacks cannot dismiss replacements or dispatch Undo", t => {
  const f = mountedToast(t);
  const cleanup = f.mount();
  const old = f.show();
  const replacement = f.show();
  f.jobs[0].fn();
  f.fire(undoButton(old), "click");
  f.fire(closeButton(old), "keydown", { key: "Escape" });
  f.fire(old, "pointerenter");
  assert.equal(f.frame.children[0], replacement);
  assert.deepEqual(f.undone, []);
  assert.equal(f.jobs[1].cancelled, false);
  cleanup();
  assert.equal(f.frame.children.length, 0);
  assert.equal(f.receiptListeners.size, 0);
  assert.equal(f.stateListeners.size, 0);
  const cleanup2 = f.mount();
  const current = f.show();
  f.jobs[1].fn();
  f.fire(undoButton(replacement), "click");
  assert.equal(f.frame.children[0], current);
  f.prior.focus();
  undoButton(current).focus();
  f.fire(undoButton(current), "click");
  assert.deepEqual(f.undone, [7]);
  assert.equal(f.frame.children.length, 0);
  assert.equal(f.document.activeElement, f.prior);
  assert.deepEqual(f.prior.focusOptions, { preventScroll: true });
  cleanup2();
});

test("mounted invalidated focused Undo moves to X and cannot invoke a stale token", t => {
  const f = mountedToast(t);
  f.mount();
  f.prior.focus();
  const root = f.show();
  const button = undoButton(root);
  button.focus();
  // Even before the subscriber redraws the button, the live state is authoritative.
  f.update({ undoEpoch: 8 }, false);
  f.fire(button, "click");
  assert.deepEqual(f.undone, []);
  assert.equal(f.frame.children[0], root);
  f.update({ undoEpoch: 8 });
  assert.equal(undoButton(root), null);
  assert.equal(f.document.activeElement, closeButton(root));
  assert.deepEqual(closeButton(root).focusOptions, { preventScroll: true });
  assert.equal(f.jobs.length, 1, "focus hold survives removal of Undo");
  // Isolate the detached-target guard even if the current token becomes valid again.
  f.update({ undoEpoch: 7 }, false);
  root.events.click({ target: button });
  assert.deepEqual(f.undone, []);
  assert.equal(f.frame.children[0], root);
  f.fire(closeButton(root), "keydown", { key: "Escape" });
  assert.equal(f.document.activeElement, f.prior);
  assert.equal(f.frame.children.length, 0);
  f.update({ undoEpoch: 7, writable: false });
  assert.equal(undoButton(f.show()), null);
});
