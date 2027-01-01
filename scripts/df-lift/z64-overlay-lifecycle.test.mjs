import assert from "node:assert/strict";
import { test } from "node:test";
import { URLSearchParams } from "node:url";
import { claimOverlay, releaseOverlay, dismissOverlay } from "../../packages/project-service-host/browser/next/z64-overlays.js";
import { mountUndoMenu } from "../../packages/project-service-host/browser/next/z50-undo-menu.js";
import { createViewPreferences } from "../../packages/project-service-host/browser/next/view-preferences.js";
import { createViewSettings, viewValues } from "../../packages/project-service-host/browser/next/z64-view-settings.js";

function fixture() {
  const document = { listeners: new Map(), activeElement: null,
    addEventListener(name, fn, capture = false) {
      const key = name + (capture ? ":capture" : "");
      if (!this.listeners.has(key)) this.listeners.set(key, new Set());
      this.listeners.get(key).add(fn);
    },
    removeEventListener(name, fn, capture = false) {
      const key = name + (capture ? ":capture" : ""), listeners = this.listeners.get(key);
      listeners?.delete(fn);
      if (!listeners?.size) this.listeners.delete(key);
    },
    createTextNode: text => ({ textContent: text }),
    createElementNS(_, tag) { return this.createElement(tag); },
    createElement(tag) {
      const element = { ownerDocument: document, tag, attrs: {}, children: [], listeners: new Map(),
        setAttribute(key, value) { this.attrs[key] = value; if (key === "value") this.value = value; },
        getAttribute(key) { return this.attrs[key] ?? null; },
        hasAttribute(key) { return Object.hasOwn(this.attrs, key); },
        removeAttribute(key) { delete this.attrs[key]; },
        append(...children) { for (const child of children) { child.parentElement = this; this.children.push(child); } },
        remove() { const p = this.parentElement; if (p) p.children = p.children.filter(c => c !== this); this.parentElement = null; },
        contains(node) { return node === this || this.children.some(c => c.contains?.(node)); },
        querySelectorAll(selector) { return this.children.flatMap(c => {
          if (!c.tag) return [];
          const matches = selector.startsWith("[") ? c.hasAttribute(selector.slice(1, -1)) : c.tag === selector;
          return [...(matches ? [c] : []), ...c.querySelectorAll(selector)];
        }); },
        querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; },
        closest(selector) {
          const [ancestor, leaf] = selector.split(" ");
          if (leaf) return this.closest(leaf)?.parentElement?.closest(ancestor) ? this.closest(leaf) : null;
          return this.querySelectorSelf(selector) ? this : this.parentElement?.closest(selector);
        },
        querySelectorSelf(selector) { return selector.startsWith("[") && this.hasAttribute(selector.slice(1, -1)); },
        get lastElementChild() { return this.children.filter(c => c.tag).at(-1); },
        focus() { document.activeElement = this; },
        addEventListener(name, fn) { this.listeners.set(name, fn); },
        removeEventListener(name, fn) { if (this.listeners.get(name) === fn) this.listeners.delete(name); },
      };
      return element;
    },
  };
  function row() {
    const root = document.createElement("div"), wrap = document.createElement("div");
    const button = document.createElement("button"), report = document.createElement("button");
    button.setAttribute("data-vs-btn", "1"); button.setAttribute("aria-disabled", "true");
    button.append(document.createElement("span"));
    report.setAttribute("data-report", "1");
    wrap.append(button); root.append(wrap, report);
    return { root, wrap, button, report };
  }
  function fire(node, name, target, props = {}, capture = false) {
    const event = { target, ...props, prevented: false, stopped: false,
      get defaultPrevented() { return this.prevented; },
      preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; },
      stopImmediatePropagation() { this.stopped = this.immediate = true; } };
    if (node === document) {
      for (const listener of node.listeners.get(name + (capture ? ":capture" : "")) ?? []) {
        listener(event);
        if (event.immediate) break;
      }
    } else node.listeners.get(name)?.(event);
    return event;
  }
  return { document, row, fire };
}

test("overlay ownership is document-local, closes the prior owner without focus theft, and ignores stale releases", () => {
  const doc = {}, other = {}, calls = [];
  const a = restore => calls.push(["a", restore]), b = restore => calls.push(["b", restore]);
  claimOverlay(doc, a);
  claimOverlay(doc, a);
  claimOverlay(other, a);
  claimOverlay(doc, b);
  releaseOverlay(doc, a);
  dismissOverlay(doc);
  dismissOverlay(doc);
  dismissOverlay(other);
  assert.deepEqual(calls, [["a", false], ["b", false], ["a", false]]);
});

test("personal view opens from the real header trigger, updates native ranges, dismisses and restores focus", () => {
  const { document, row, fire } = fixture();
  const { wrap, button, root, report } = row();
  const preferences = createViewPreferences();
  const controller = createViewSettings({ document, params: new URLSearchParams(), preferences });
  controller.attach(wrap, "1280x800");
  assert.equal(button.getAttribute("aria-disabled"), null);
  assert.equal(button.getAttribute("aria-controls"), "r33-view");
  fire(wrap, "click", button);
  const panel = wrap.querySelector("[data-r33view-pop]");
  assert.equal(panel.getAttribute("role"), "dialog");
  assert.equal(panel.getAttribute("aria-modal"), null);
  assert.equal(button.getAttribute("aria-expanded"), "true");
  const size = panel.querySelector("[data-topaa]"), thumb = panel.querySelector("[data-topthumb]");
  assert.equal(document.activeElement, size);
  assert.deepEqual([size.value, thumb.value], ["100", "22"]);
  for (const input of [size, thumb]) {
    assert.equal(input.getAttribute("aria-disabled"), null);
    assert.equal(input.hasAttribute("disabled"), false);
    assert.equal(fire(wrap, "pointerdown", input).prevented, false);
    assert.equal(fire(wrap, "mousedown", input).prevented, false);
    assert.equal(fire(wrap, "keydown", input, { key: "ArrowRight" }).prevented, false);
    assert.equal(fire(wrap, "keydown", input, { key: "Tab" }).prevented, false);
  }
  assert.equal(size.getAttribute("step"), "5");
  assert.equal(thumb.getAttribute("step"), "1");
  size.value = "150";
  fire(wrap, "input", size);
  assert.equal(preferences.get().size, 150);
  assert.equal(size.getAttribute("aria-valuetext"), "150%");
  thumb.value = "0";
  fire(wrap, "change", thumb);
  assert.equal(preferences.get().thumbs, 0);
  assert.equal(thumb.getAttribute("aria-valuetext"), "off");
  assert.equal(panel.querySelectorAll("[data-z64-tip]").length, 0);
  assert.equal(panel.querySelectorAll("[data-df-node]").find(node => node.getAttribute("data-df-node") === "0.2.0.1.0").textContent, "off");
  assert.equal(document.activeElement, size, "input does not replace focused DOM");
  fire(wrap, "dblclick", size);
  assert.equal(size.value, "100");
  preferences.set("size", 125);
  assert.equal(size.value, "125");
  thumb.value = "101";
  fire(wrap, "input", thumb);
  assert.equal(thumb.value, "0", "invalid range value cannot corrupt preferences");
  const escape = fire(document, "keydown", thumb, { key: "Escape" }, true);
  assert.ok(escape.prevented && escape.stopped);
  assert.equal(document.activeElement, button);
  assert.equal(wrap.querySelector("[data-r33view-pop]"), null);
  fire(wrap, "click", button);
  fire(document, "pointerdown", report, {}, true);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  fire(wrap, "click", button);
  fire(root, "click", report);
  assert.equal(wrap.querySelector("[data-r33view-pop]"), null);
  fire(wrap, "click", button);
  const competing = () => {};
  claimOverlay(document, competing);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  releaseOverlay(document, competing);
  controller.dispose();
  assert.equal(document.listeners.size, 0);
  assert.equal(root.listeners.size, 0);
  assert.equal(wrap.listeners.size, 0);
});

test("View Escape at document capture closes after focus leaves the wrapper", () => {
  const { document, row, fire } = fixture();
  const { wrap, button, report } = row();
  const body = document.createElement("body");
  const controller = createViewSettings({ document, params: new URLSearchParams() });
  controller.attach(wrap, "1280x800");
  for (const target of [body, report]) {
    fire(wrap, "click", button);
    const tab = fire(document, "keydown", document.activeElement, { key: "Tab" }, true);
    assert.equal(tab.prevented || tab.stopped, false);
    target.focus(); // Plain text can leave focus on body; Tab can reach another control.
    assert.equal(wrap.contains(document.activeElement), false);
    assert.equal(button.getAttribute("aria-expanded"), "true");
    const escape = fire(document, "keydown", target, { key: "Escape" }, true);
    assert.equal(wrap.querySelector("[data-r33view-pop]"), null, "document Escape must close View");
    assert.ok(escape.prevented && escape.stopped);
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(document.activeElement, button);
    target.focus();
    const closed = fire(document, "keydown", target, { key: "Escape" }, true);
    assert.equal(closed.prevented || closed.stopped, false);
    assert.equal(document.activeElement, target);
  }
  controller.dispose();
  assert.equal(document.listeners.size, 0);
});

test("View Escape does not strand a focused independent overlay or double-handle a capture event", () => {
  const { document, row, fire } = fixture();
  const { root, wrap, button, report } = row();
  const controller = createViewSettings({ document, params: new URLSearchParams() });
  let competing = 0;
  const later = () => { competing++; report.focus(); };
  controller.attach(wrap, "1280x800");
  document.addEventListener("keydown", later, true);
  fire(wrap, "click", button);
  report.focus();
  fire(document, "keydown", report, { key: "Escape" }, true);
  assert.equal(competing, 0, "later capture cannot undo View focus restoration");
  assert.equal(document.activeElement, button);
  document.removeEventListener("keydown", later, true);
  for (const [kind, attr] of [["settings", "data-gear"], ["acct", "data-acct-btn"], ["toast", "data-cmt-toast"]]) {
    const owner = document.createElement("div"), target = document.createElement("button");
    if (kind === "toast") owner.setAttribute(attr, "1");
    else {
      owner.setAttribute("data-popwrap", kind);
      target.setAttribute(attr, "1");
      target.setAttribute("aria-expanded", "true");
    }
    owner.append(target); root.append(owner);
    fire(wrap, "click", button);
    target.focus();
    const escape = fire(document, "keydown", target, { key: "Escape" }, true);
    assert.equal(button.getAttribute("aria-expanded"), "false");
    assert.equal(escape.prevented || escape.stopped, false, kind + " retains its own Escape");
    assert.equal(document.activeElement, target);
  }
  controller.detach();
  const earlier = event => { event.preventDefault(); report.focus(); };
  document.addEventListener("keydown", earlier, true);
  controller.attach(wrap, "1280x800");
  fire(wrap, "click", button);
  fire(document, "keydown", report, { key: "Escape" }, true);
  assert.equal(button.getAttribute("aria-expanded"), "false");
  assert.equal(document.activeElement, report, "respect an earlier capture owner");
  document.removeEventListener("keydown", earlier, true);
  controller.dispose();
  assert.equal(document.listeners.size, 0);
});

test("view survives replacement with logical focus, no duplicate panel or listener, and yields to Report", () => {
  const { document, row, fire } = fixture();
  let reportOpen = false;
  const controller = createViewSettings({ document, params: new URLSearchParams("text=small&thumbs=0"), reportOpen: () => reportOpen });
  const first = row(), second = row();
  controller.attach(first.wrap, "1280x800");
  fire(first.wrap, "click", first.button);
  const firstThumb = first.wrap.querySelector("[data-topthumb]");
  firstThumb.value = "33";
  fire(first.wrap, "input", firstThumb);
  firstThumb.focus();
  controller.detach();
  assert.equal(first.wrap.querySelector("[data-r33view-pop]"), null);
  assert.equal(document.listeners.size, 0);
  const detached = fire(document, "keydown", second.report, { key: "Escape" }, true);
  assert.equal(detached.prevented || detached.stopped, false);
  controller.attach(second.wrap, "1024x768");
  assert.equal(second.wrap.querySelectorAll("[data-r33view-pop]").length, 1);
  assert.equal(document.activeElement, second.wrap.querySelector("[data-topthumb]"));
  assert.equal(document.activeElement.value, "33");
  assert.deepEqual(viewValues(new URLSearchParams("text=small&thumbs=0")), { size: "80", thumbs: "0" });
  assert.equal(document.listeners.get("keydown:capture").size, 1);
  second.report.focus();
  const escape = fire(document, "keydown", second.report, { key: "Escape" }, true);
  assert.ok(escape.prevented && escape.stopped);
  assert.equal(second.wrap.querySelector("[data-r33view-pop]"), null);
  assert.equal(document.activeElement, second.button);
  fire(second.wrap, "click", second.button);
  controller.detach();
  reportOpen = true;
  const third = row();
  controller.attach(third.wrap, "1024x768");
  assert.equal(third.wrap.querySelector("[data-r33view-pop]"), null);
  fire(third.wrap, "click", third.button);
  assert.equal(third.wrap.querySelector("[data-r33view-pop]"), null);
  controller.dispose();
  assert.equal(document.listeners.size, 0);
});

test("the real Undo owner and View owner replace each other without dispatching an action", () => {
  const { document, row, fire } = fixture();
  const { root, wrap, button } = row();
  const host = document.createElement("div"), caret = document.createElement("button");
  caret.setAttribute("data-undomenu", "1");
  host.append(caret); root.append(host);
  let labels = ["First", "Second"], calls = [];
  let holds = 0, releases = 0;
  const edits = { state: () => ({ undo: labels.map(label => ({ label })) }),
    holdBlurRefresh() {
      assert.equal(holds, 0, "opening Undo must not leak an earlier hold");
      holds++;
      return () => {
        assert.equal(holds, 1, "release the current Undo hold exactly once");
        holds--; releases++;
      };
    },
    undo: (...args) => calls.push(args) };
  const view = createViewSettings({ document, params: new URLSearchParams() });
  view.attach(wrap, "1280x800");
  const undo = mountUndoMenu(host, edits, { matches: false });
  undo.decorate();
  fire(wrap, "click", button);
  fire(host, "click", caret, { detail: 0 });
  assert.equal(wrap.querySelector("[data-r33view-pop]"), null);
  assert.equal(host.querySelectorAll("[data-undolist]").length, 1);
  assert.equal(document.activeElement, host.querySelector("[data-z50-steps]"));
  assert.equal(holds, 1);
  undo.decorate();
  assert.equal(document.activeElement, host.querySelector("[data-z50-steps]"));
  labels = ["First", "Second", "Third"];
  undo.decorate();
  assert.equal(host.querySelector("[data-undolist]"), null);
  assert.equal(document.activeElement, caret);
  assert.deepEqual([holds, releases], [0, 1]);
  fire(host, "click", caret, { detail: 0 });
  assert.equal(holds, 1);
  fire(wrap, "click", button);
  assert.equal(host.querySelector("[data-undolist]"), null);
  assert.equal(wrap.querySelectorAll("[data-r33view-pop]").length, 1);
  assert.deepEqual([holds, releases], [0, 2]);
  // When Undo takes ownership, the closed View capture must not swallow Escape.
  fire(host, "click", caret, { detail: 0 });
  const entry = host.querySelector("[data-z50-steps]");
  const capture = fire(document, "keydown", entry, { key: "Escape" }, true);
  assert.equal(capture.prevented || capture.stopped, false);
  const bubble = fire(document, "keydown", entry, { key: "Escape" });
  assert.ok(bubble.prevented && bubble.stopped);
  assert.equal(host.querySelector("[data-undolist]"), null);
  assert.equal(document.activeElement, caret);
  assert.deepEqual([holds, releases], [0, 3]);
  assert.deepEqual(calls, []);
  undo.stop();
  assert.deepEqual([holds, releases], [0, 3]);
  view.dispose();
  assert.equal(document.listeners.size, 0);
});

test("recording warning preference is a real checkbox and survives header remount with focus", () => {
  const { document, row, fire } = fixture();
  let enabled = true, subscriber;
  const recordingWarnings = { personal: true, get enabled() { return enabled; },
    set(value) { enabled = value; subscriber?.(); }, subscribe(fn) { subscriber = fn; return () => { subscriber = undefined; }; } };
  const first = row();
  const controller = createViewSettings({ document, params: new URLSearchParams(), recordingWarnings });
  controller.attach(first.wrap, "1280x800");
  fire(first.wrap, "click", first.button);
  const checkbox = first.wrap.querySelector("[data-recording-warnings]");
  assert.equal(checkbox.checked, true);
  assert.equal(checkbox.getAttribute("aria-disabled"), null);
  checkbox.checked = false;
  fire(first.wrap, "change", checkbox);
  assert.equal(enabled, false);
  checkbox.focus();
  controller.detach();
  const second = row();
  controller.attach(second.wrap, "1024x768");
  const next = second.wrap.querySelector("[data-recording-warnings]");
  assert.equal(next.checked, false);
  assert.equal(document.activeElement, next);
  recordingWarnings.set(true);
  assert.equal(next.checked, true);
  controller.dispose();
  assert.equal(subscriber, undefined);
});
