import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveUnattachedDrop } from "../../packages/project-service-host/browser/next/z53-card-drag-model.js";
import { mountCardDrag, crossedThreshold, insertionBefore } from "../../packages/project-service-host/browser/next/z53-card-drag.js";

const box = (left, top, width, height) => ({ left, top, width, height, right: left + width, bottom: top + height });
class Events {
  listeners = new Map();
  addEventListener(name, handler) { const list = this.listeners.get(name) ?? []; list.push(handler); this.listeners.set(name, list); }
  removeEventListener(name, handler) { this.listeners.set(name, (this.listeners.get(name) ?? []).filter(fn => fn !== handler)); }
  fire(name, options = {}) {
    const event = { button: 0, buttons: 1, pointerId: 1, isPrimary: true, clientX: 50, clientY: 50,
      preventDefault() { this.prevented = true; }, stopImmediatePropagation() { this.stopped = true; }, ...options };
    for (const handler of [...(this.listeners.get(name) ?? [])]) { handler(event); if (event.stopped) break; }
    return event;
  }
}
class Node extends Events {
  children = []; attrs = new Map(); style = {}; parent = null;
  constructor(tag = "div", attributes = {}, bounds = box(0, 0, 100, 100)) {
    super(); this.tag = tag; this.bounds = bounds;
    for (const [key, value] of Object.entries(attributes)) this.setAttribute(key, value);
  }
  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })); }
  get isConnected() { return Boolean(this.parent?.isConnected || this.tag === "body"); }
  getAttribute(k) { return this.attrs.get(k) ?? null; }
  hasAttribute(k) { return this.attrs.has(k); }
  setAttribute(k, v) { this.attrs.set(k, String(v)); }
  removeAttribute(k) { this.attrs.delete(k); }
  matches(selector) {
    return selector.split(",").some(part => {
      const tag = part.match(/^[a-z]+/u)?.[0];
      if (tag && tag !== this.tag) return false;
      if (part === "*") return true;
      if (part.startsWith("#")) return this.getAttribute("id") === part.slice(1);
      return [...part.matchAll(/\[([^=\]]+)(?:=([^\]]+))?\]/gu)].every(([, key, value]) =>
        this.hasAttribute(key) && (value === undefined || this.getAttribute(key) === value));
    });
  }
  closest(selector) { return this.matches(selector) ? this : this.parent?.closest(selector) ?? null; }
  contains(node) { return node === this || this.children.some(child => child.contains(node)); }
  querySelectorAll(selector) { return this.children.flatMap(child => [...(child.matches(selector) ? [child] : []), ...child.querySelectorAll(selector)]); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  append(node) { node.parent = this; this.children.push(node); }
  prepend(node) { node.parent = this; this.children.unshift(node); }
  remove() { if (this.parent) this.parent.children = this.parent.children.filter(node => node !== this); this.parent = null; }
  cloneNode(deep) {
    const copy = new Node(this.tag, Object.fromEntries(this.attrs), this.bounds);
    if (deep) for (const child of this.children) copy.append(child.cloneNode(true));
    return copy;
  }
  getBoundingClientRect() { return this.bounds; }
  setPointerCapture(id) { this.captured = id; }
  hasPointerCapture(id) { return this.captured === id; }
  releasePointerCapture() { this.captured = null; }
}
function fixture() {
  const document = new Events(), view = new Events(), body = new Node("body"), frame = new Node();
  view.setTimeout = () => 1; view.clearTimeout = () => {};
  Object.assign(document, { body, defaultView: view, createElement: tag => new Node(tag), getSelection: () => null,
    elementFromPoint: () => document.hit });
  frame.ownerDocument = document; body.append(frame);
  const root = new Node("div", { id: "z20-script" }); frame.append(root);
  const band = new Node("div", { "data-rowband": "row" }, box(0, 0, 200, 220));
  const right = new Node("div", { "data-rowid": "row" }, box(40, 0, 160, 220));
  root.append(band); band.append(right);
  const makeCard = (id, y) => new Node("div", { "data-next-card-slot": id, "data-next-card-payload": id,
    "data-next-card-owner": "z32" }, box(50, y, 140, 75));
  const first = makeCard("first", 20), last = makeCard("last", 110), control = new Node("button");
  right.append(first); right.append(last); last.append(control);
  const picture = id => ({ kind: "visual", pictureKind: "image", payloadId: id });
  const doc = { id: "document", projectId: "project", activeDraft: { blocks: [
    { id: "row", type: "visual_only", version: 1, payload: picture("first"), additionalVisuals: [{ payload: picture("last") }] },
  ] } };
  const intents = [], edits = { writable: true, drag(intent) { intents.push(intent); } };
  const mounted = mountCardDrag(frame, { head: { document: doc } }, edits);
  const start = (target = last) => document.fire("pointerdown", { target, clientX: 70, clientY: 135 });
  const move = (x = 70, y = 30) => { document.hit = first; return document.fire("pointermove", { target: last, clientX: x, clientY: y }); };
  const end = (x = 70, y = 30) => document.fire("pointerup", { target: last, clientX: x, clientY: y });
  const decorations = () => body.children.filter(node => node !== frame);
  return { document, view, mounted, first, last, control, edits, intents, start, move, end, decorations };
}
test("pointer threshold and midpoint use exact geometry", () => {
  assert.equal(crossedThreshold({ x: 1, y: 1 }, 4, 5), false);
  assert.equal(crossedThreshold({ x: 1, y: 1 }, 7, 1), true);
  const a = new Node("div", {}, box(0, 20, 40, 40));
  assert.equal(insertionBefore([a], 39), a);
  assert.equal(insertionBefore([a], 40), null);
});
test("drag feedback is transient and one valid release submits exact saved reorder", () => {
  const f = fixture();
  f.start(); f.move(71, 135);
  assert.equal(f.decorations().length, 0);
  f.move();
  assert.equal(f.decorations().length, 2);
  assert.equal(f.last.hasAttribute("data-z53-source"), true);
  assert.equal(f.decorations()[0].getAttribute("data-next-card-payload"), null);
  assert.equal(f.intents.length, 0);
  f.end(); f.end();
  assert.equal(f.intents.length, 1);
  assert.equal(f.intents[0].source.payloadId, "last");
  assert.equal(f.intents[0].beforePayloadId, "first");
  assert.equal(f.decorations().length, 0);
  assert.equal(f.last.hasAttribute("data-z53-source"), false);
  f.mounted.dispose();
  assert.equal(f.last.hasAttribute("data-z53-draggable"), false);
  assert.ok([...f.document.listeners.values()].every(list => list.length === 0));
});
test("Escape, pointercancel, blur, resize, scroll, outside and stale/removal never write", () => {
  const interruptions = [
    f => f.document.fire("keydown", { key: "Escape" }),
    f => f.document.fire("pointercancel"),
    f => f.view.fire("blur"),
    f => f.mounted.resize(),
    f => f.document.fire("scroll"),
    f => { f.document.hit = null; f.end(); },
    f => { f.edits.writable = false; f.end(); },
    f => { f.last.remove(); f.end(); },
  ];
  for (const interrupt of interruptions) {
    const f = fixture(); f.start(); f.move();
    interrupt(f); f.end();
    assert.equal(f.intents.length, 0, interrupt.toString());
    assert.equal(f.decorations().length, 0);
    assert.equal(f.last.hasAttribute("data-z53-source"), false);
    f.mounted.dispose();
  }
});
test("nested control, wrong pointer, and same-order release cannot submit", () => {
  const f = fixture(); f.start(f.control); f.move(); f.end();
  assert.equal(f.decorations().length, 0);
  f.start(); f.document.fire("pointermove", { pointerId: 2, clientX: 70, clientY: 30 });
  assert.equal(f.decorations().length, 0);
  f.move(70, 150); f.end(70, 150);
  assert.equal(f.intents.length, 0);
  f.mounted.dispose();
});

test("a drag straight after typing holds the redraw and drops against the writer's document", () => {
  const f = fixture();
  const queued = [];
  f.view.setTimeout = task => { queued.push(task); return 1; };
  const saved = { id: "document", projectId: "project", activeDraft: { blocks: [
    { id: "row", type: "visual_only", version: 2, payload: { kind: "visual", pictureKind: "image", payloadId: "first" },
      additionalVisuals: [{ payload: { kind: "visual", pictureKind: "image", payloadId: "last" } }] },
  ] } };
  let held = 0, released = 0;
  f.edits.holdBlurRefresh = () => { held++; return () => { released++; }; };
  f.edits.state = () => ({ document: saved });
  f.start(); f.move(); f.end();
  assert.equal(held, 1);
  assert.equal(f.intents[0].source.rowVersion ?? f.intents[0].target.rowVersion, 2);
  assert.equal(released, 0);
  queued.forEach(task => task());
  assert.equal(released, 1);
  f.mounted.dispose();
});

function libraryFixture(selection = null) {
  const document = new Events(), view = new Events(), body = new Node("body"), frame = new Node();
  view.setTimeout = () => 1; view.clearTimeout = () => {};
  Object.assign(document, { body, defaultView: view, createElement: tag => new Node(tag),
    getSelection: () => selection, elementFromPoint: () => document.hit });
  frame.ownerDocument = document; body.append(frame);
  const root = new Node("div", { id: "z20-script" }); frame.append(root);
  const band = new Node("div", { "data-rowband": "row" }, box(0, 0, 300, 160));
  const right = new Node("div", { "data-rowid": "row" }, box(160, 0, 140, 160));
  const prose = new Node("div", { "data-prose": "row" }, box(0, 20, 150, 40));
  const word = new Node("span", {}, box(20, 20, 40, 20));
  prose.textContent = "alpha";
  word.textContent = "alpha";
  root.append(band); band.append(prose); prose.append(word); band.append(right);
  const item = { projectId: "aaaaaaaa-bbbb-4ccc-8ddd-000000000001",
    clipId: "aaaaaaaa-bbbb-4ccc-8ddd-000000000002", clipVersion: 3 };
  const card = new Node("div", { "data-z41-card": item.clipId, "data-z41-project": item.projectId,
    "data-z41-version": item.clipVersion, "data-z53-library": "" }, box(400, 20, 140, 100));
  frame.append(card);
  const doc = { id: "document", projectId: "project", activeDraft: { blocks: [
    { id: "row", type: "narration", state: "active", version: 4, text: "alpha",
      tokens: [{ id: "token", startOffset: 0, endOffset: 5 }],
      primaryVisualSequence: { id: "sequence", version: 7, slots: [] } },
  ] } };
  const catalog = { status: "available", projectId: item.projectId, cards: [item] };
  const intents = [], edits = { writable: true, drag(intent) { intents.push(intent); } };
  const mounted = mountCardDrag(frame, { head: { document: doc }, libraryFootage: catalog }, edits);
  const start = () => document.fire("pointerdown", { target: card, clientX: 450, clientY: 60 });
  const move = (hit, x, y) => {
    document.hit = hit;
    document.fire("pointermove", { target: card, clientX: x, clientY: y });
  };
  const end = (x, y) => document.fire("pointerup", { target: card, clientX: x, clientY: y });
  return { doc, catalog, item, card, right, word, intents, mounted, start, move, end,
    decorations: () => body.children.filter(node => node !== frame) };
}

test("Library card dropped on narrated row body queues one exact unattached placement", () => {
  const f = libraryFixture();
  f.start(); f.move(f.right, 200, 60);
  assert.equal(f.intents.length, 0);
  assert.equal(f.decorations().filter(node => node.hasAttribute("data-z53-line")).length, 1);
  assert.equal(f.decorations().filter(node => node.hasAttribute("data-z53-words")).length, 0);
  f.end(200, 60); f.end(200, 60);
  assert.equal(f.intents.length, 1);
  const [intent] = f.intents;
  assert.deepEqual(intent, { kind: "library-unattached",
    source: { timelineProjectId: "project", documentId: "document", ...f.item },
    target: { projectId: "project", documentId: "document", rowId: "row", type: "narration",
      rowVersion: 4, sequenceId: "sequence", sequenceVersion: 7 }, beforePayloadId: null });
  assert.deepEqual(resolveUnattachedDrop(f.doc, intent.target), {
    kind: "unattached", rowId: "row", expectedRowVersion: 4, expectedSequenceVersion: 7 });
  assert.deepEqual(f.catalog.cards, [f.item]);
  assert.equal(f.decorations().length, 0);
  assert.equal(f.card.hasAttribute("data-z53-source"), false);
  f.mounted.dispose();
});

test("Library drop directly onto one word without a selection never guesses an attachment", () => {
  for (const selection of [null, { isCollapsed: true, rangeCount: 1 }]) {
    const f = libraryFixture(selection);
    f.start(); f.move(f.word, 40, 30);
    assert.equal(f.decorations().filter(node => node.hasAttribute("data-z53-ghost")).length, 1);
    assert.equal(f.decorations().filter(node => node.hasAttribute("data-z53-words") || node.hasAttribute("data-z53-line")).length, 0);
    f.end(40, 30);
    assert.deepEqual(f.intents, []);
    assert.equal(f.decorations().length, 0);
    assert.equal(f.card.hasAttribute("data-z53-source"), false);
    f.mounted.dispose();
  }
});
