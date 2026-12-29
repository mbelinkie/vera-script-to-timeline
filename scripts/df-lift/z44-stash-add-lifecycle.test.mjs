import assert from "node:assert/strict";
import { test } from "node:test";
import { mountStashAdd } from "../../packages/project-service-host/browser/next/z44-stash-add.js";
import { overlayOpen } from "../../packages/project-service-host/browser/next/z64-overlays.js";

// Minimal event/DOM seam: real controller, explicit pointerdown -> blur ->
// pointerup -> click order, and a replacement host on acknowledged redraw.
class Target {
  listeners = new Map();
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]); }
  removeEventListener(type, fn) { this.listeners.set(type, (this.listeners.get(type) ?? []).filter(item => item !== fn)); }
  emit(type, event) { for (const fn of this.listeners.get(type) ?? []) fn(event); }
}
class Element extends Target {
  constructor(tag, ownerDocument) { super(); this.tag = tag; this.ownerDocument = ownerDocument; this.children = []; this.attrs = {}; this.value = ""; }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  removeAttribute(name) { delete this.attrs[name]; }
  get attributes() { return Object.entries(this.attrs).map(([name, value]) => ({ name, value })); }
  get isConnected() { return this === this.ownerDocument.body || !!this.parentElement?.isConnected; }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parentElement = this; this.children.push(node); } }
  remove() { if (this.parentElement) { const siblings = this.parentElement.children; siblings.splice(siblings.indexOf(this), 1); this.parentElement = null; } }
  adjacent(node, offset) { node.remove(); const parent = this.parentElement; parent.children.splice(parent.children.indexOf(this) + offset, 0, node); node.parentElement = parent; }
  before(node) { this.adjacent(node, 0); }
  after(node) { this.adjacent(node, 1); }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  matches(selector) {
    return selector.split(",").some(part => {
      const value = part.trim(), attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/u.exec(value);
      return attr ? this.hasAttribute(attr[1]) && (attr[2] === undefined || this.getAttribute(attr[1]) === attr[2]) : this.tag === value;
    });
  }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) ?? null; }
  focus() {
    const doc = this.ownerDocument, prior = doc.activeElement;
    if (prior === this) return;
    doc.activeElement = this; prior?.emit("blur", { target: prior });
    this.emit("focus", { target: this }); doc.emit("focusin", { target: this });
  }
  select() {}
  click() {
    const path = [];
    for (let node = this; node; node = node.parentElement) path.push(node);
    for (const node of path) node.emit("click", { target: this });
  }
}
function fixture() {
  const document = new Target();
  document.createElement = tag => new Element(tag, document);
  document.body = document.createElement("body");
  document.activeElement = document.body;
  document.querySelector = selector => document.body.querySelector(selector);
  document.defaultView = { setTimeout, clearTimeout };
  let model = { id: "script", projectId: "project", schemaVersion: "script-document/v2",
    stashSections: [{ id: "later", title: "Later", rowIds: [] }] };
  let host, cleanup, holds = 0, refused = false;
  const retained = [];
  const edits = {
    writable: true, state: () => ({ document: model }), retain: text => retained.push(text), refuseAction() {},
    holdBlurRefresh() { holds++; return () => { holds--; }; },
    async stashCommand(resolve, _label, _focus, basis, _research, _after, beforeRedraw) {
      assert.equal(basis, model);
      const command = resolve(model);
      assert.equal(command.kind, "rename_stash_section");
      if (refused) return { ok: false };
      model = { ...model, stashSections: [{ ...model.stashSections[0], title: command.title }] };
      const focus = await beforeRedraw();
      cleanup(); host.remove(); document.activeElement = document.body;
      mount();
      document.querySelector(focus.selector)?.focus();
      return { ok: true };
    },
  };
  function mount() {
    host = document.createElement("main");
    const panel = document.createElement("aside"), tree = document.createElement("div"), heading = document.createElement("div");
    panel.setAttribute("data-cmt-stash", ""); tree.setAttribute("data-tree", "");
    const add = document.createElement("button"), menu = document.createElement("button");
    add.setAttribute("data-addsec", "1"); menu.setAttribute("data-secmorest", "later");
    heading.append(menu); tree.append(heading); panel.append(add, tree); host.append(panel); document.body.append(host);
    cleanup = mountStashAdd({ host, edits });
  }
  const find = selector => document.querySelector(selector);
  const settle = () => new Promise(resolve => setTimeout(resolve, 10));
  async function press(element) {
    document.emit("pointerdown", { target: element, pointerId: 1 });
    element.focus();
    document.emit("pointerup", { target: element, pointerId: 1 });
    element.click();
    await settle();
  }
  async function rename() {
    await press(find("[data-secmorest]"));
    find('[data-secact="rename"]').click();
    return find("[data-secren]");
  }
  mount();
  return { document, find, press, rename, settle, retained, title: () => model.stashSections[0].title,
    held: () => holds, refuse: () => { refused = true; }, dispose: () => cleanup() };
}

test("#2268 one click opens the next control after a no-op or remounting blur save", async () => {
  const f = fixture();
  try {
    assert.ok(await f.rename());
    await f.press(f.find("[data-addsec]"));
    assert.ok(f.find("[data-secnew]"));
    assert.equal(f.find("[data-secren]"), null);
    assert.equal(f.title(), "Later");
    f.find("[data-secnew]").emit("keydown", { key: "Escape", preventDefault() {}, stopPropagation() {} });
    const input = await f.rename();
    input.value = "Renamed";
    await f.press(f.find("[data-addsec]"));
    assert.equal(f.title(), "Renamed");
    assert.ok(f.find("[data-secnew]"));
    assert.equal(f.find("[data-secren]"), null);
  } finally { f.dispose(); }
  assert.equal(f.held(), 0);
  assert.deepEqual(f.retained, []);
});

test("#2268 refused blur releases the hidden heading, overlay and hold and retains typed text", async () => {
  const f = fixture();
  try {
    f.refuse();
    const input = await f.rename();
    input.value = "Keep these words";
    f.document.body.focus();
    await f.settle();
    assert.equal(f.find("[data-secren]"), null);
    assert.equal(f.find("[data-z44-section-naming]"), null);
    assert.equal(overlayOpen(f.document), false);
    assert.equal(f.held(), 0);
    assert.deepEqual(f.retained, ["Keep these words"]);
    assert.equal(f.title(), "Later");
    await f.press(f.find("[data-secmorest]"));
    assert.ok(f.find("[data-secmenust]"));
  } finally { f.dispose(); }
  assert.equal(f.held(), 0);
});
