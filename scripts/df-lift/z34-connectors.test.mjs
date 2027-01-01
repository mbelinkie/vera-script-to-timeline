import { URL } from "node:url";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createNarrationRow, locateWord } from "../../packages/project-service-host/browser/next/narration-region.js";
import { mountAnnotations } from "../../packages/project-service-host/browser/next/z22-annotations.js";
import { cssZoom } from "../../packages/project-service-host/browser/next/css-zoom.js";
import {
  alignOffsets, connectorTargets, laneGeometry, mountConnectors, overlayCapLabel, pinInputs,
} from "../../packages/project-service-host/browser/next/z34-connectors.js";
import connectorRegion from "../../packages/project-service-host/browser/next/84-z34-connectors.region.js";
import { createViewPreferences } from "../../packages/project-service-host/browser/next/view-preferences.js";
import { connectorRow, savedConnectors } from "../../packages/project-service-host/browser/next/z34-connector-data.js";

// Minimal DOM for identity, placement, ownership and rollback. Real layout and
// paint are measured by the seeded Chromium check and the fidelity gate.
const zero = { left: 0, top: 0, width: 0, height: 0, bottom: 0 };
class Node {
  constructor(tag, text) {
    Object.assign(this, { tag, text, nodes: [], attrs: new Map(), style: {}, ownerDocument: dom, box: null });
    const key = name => "data-" + name.replace(/[A-Z]/gu, char => "-" + char.toLowerCase());
    this.dataset = new Proxy({}, {
      get: (_, name) => this.attrs.get(key(name)),
      set: (_, name, value) => { this.attrs.set(key(name), String(value)); return true; },
    });
  }
  get id() { return this.attrs.get("id") ?? ""; }
  set id(value) { this.attrs.set("id", value); }
  get children() { return this.nodes.filter(node => node.tag !== "#text"); }
  get childNodes() { return this.nodes; }
  get firstElementChild() { return this.children[0] ?? null; }
  get parentElement() { return this.parent ?? null; }
  get nextElementSibling() {
    const siblings = this.parent?.children ?? [];
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  get previousElementSibling() {
    const siblings = this.parent?.children ?? [];
    return siblings[siblings.indexOf(this) - 1] ?? null;
  }
  get attributes() { return [...this.attrs].map(([name, value]) => ({ name, value })); }
  get textContent() { return this.text ?? this.nodes.map(node => node.textContent).join(""); }
  set textContent(value) { this.text = value; }
  get offsetWidth() { return this.getBoundingClientRect().width; }
  getAttribute(name) { return this.attrs.has(name) ? this.attrs.get(name) : null; }
  hasAttribute(name) { return this.attrs.has(name); }
  setAttribute(name, value) { this.attrs.set(name, String(value)); }
  removeAttribute(name) { this.attrs.delete(name); }
  remove() {
    if (!this.parent) return;
    this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1);
    this.parent = undefined;
  }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.nodes.push(node); } }
  insertBefore(node, before) { before.before(node); }
  insert(node, offset) {
    const parent = this.parent;
    node.remove();
    parent.nodes.splice(parent.nodes.indexOf(this) + offset, 0, node);
    node.parent = parent;
  }
  before(node) { this.insert(node, 0); }
  after(node) { this.insert(node, 1); }
  querySelectorAll(selector) {
    const attrs = selector.split(", ").map(part => part.slice(1, -1));
    return this.children.flatMap(node => [
      ...(attrs.some(attr => node.attrs.has(attr)) ? [node] : []), ...node.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  getBoundingClientRect() {
    const box = this.box ?? zero;
    return { ...box, bottom: box.top + box.height, right: box.left + box.width };
  }
}
const dom = {
  createElement: tag => new Node(tag),
  createElementNS: (_, tag) => new Node(tag),
  createTextNode: text => new Node("#text", text),
};

const golden = () => JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")).document;
// "alpha beta gamma": a base clip from the row start (visual 1), an On Camera
// cutaway and its return, and a timed overlay clip from "beta" to "gamma" (2).
function fixture({ role = "editor", trailing = "" } = {}) {
  const saved = golden();
  const block = saved.activeDraft.blocks[0];
  block.text += trailing;
  saved.activeDraft.blocks = [block];
  const event = block.overlayEvents[0];
  delete event.timing.durationMs;
  const token = block.tokens.at(-1);
  event.timing.end = { kind: "audible_word_end", anchor: {
    ...event.timing.start.anchor, tokenId: token.id, quotedWord: token.value, affinity: "after",
  } };
  const root = new Node("div");
  root.id = "z20-script";
  const drawn = drawRow(saved, block, root, role);
  return { saved, block, root, ...drawn };
}
function drawRow(saved, block, root = new Node("div"), role = "editor") {
  const band = new Node("div");
  for (const [k, v] of Object.entries({ "data-z20-block": block.id, "data-rowband": block.id, "data-z20-row-kind": "narration" })) band.setAttribute(k, v);
  const left = new Node("div");
  left.setAttribute("data-z20-mount", "left");
  left.setAttribute("data-leftcell", block.id);
  const right = new Node("div");
  right.setAttribute("data-z20-mount", "right");
  right.setAttribute("data-rowid", block.id);
  right.box = { left: 300, top: 0, width: 200, height: 300 };
  const prose = createNarrationRow(dom, block, "1280x800");
  left.append(prose);
  band.append(left, right);
  root.append(band);
  const ranges = savedConnectors(saved).filter(range => range.rowId === block.id);
  const cards = ranges.map((range, i) => {
    const card = new Node("div");
    for (const [k, v] of Object.entries({ "data-slot": range.occurrenceId, "data-next-card-slot": range.occurrenceId,
      "data-next-card-owner": "z31", "data-next-card-start": String(range.start), "data-next-card-payload": range.payloadId })) card.setAttribute(k, v);
    card.box = { left: 350, top: 40 + i * 110, width: 140, height: 100 };
    right.append(card);
    return card;
  });
  const annotations = mountAnnotations(root, { head: { projectId: saved.projectId, revision: 1,
    document: { ...saved, activeDraft: { ...saved.activeDraft, blocks: [block] } } },
    commentView: null, headerContext: { role } }, "1280x800");
  for (const cap of root.querySelectorAll("[data-z22-cap]")) cap.box = { left: 20, top: 20, width: 22, height: 14 };
  return { band, left, right, prose, ranges, cards, annotations, text: prose.textContent };
}
const lanes = f => f.root.querySelectorAll("[data-z34-lane]");
const caps = f => f.root.querySelectorAll("[data-z34-cap]");
const zones = f => f.root.querySelectorAll("[data-z34-offset]");

test("r36's overlay caps sit inline at their saved words as inert marks, and the prose text is unchanged", () => {
  const f = fixture();
  const [primary, overlay] = f.ranges;
  assert.deepEqual([primary.kind, overlay.kind, overlay.ordinal], ["footage", "overlay", 2]);
  const mounted = mountConnectors(f.root, f.saved, "1280x800", "editor");
  const [open, close] = caps(f);
  assert.deepEqual([open.tag, close.tag], ["span", "span"]);
  assert.deepEqual([open.getAttribute("data-overlay-cap"), close.getAttribute("data-overlay-cap")], ["open", "close"]);
  assert.equal(open.getAttribute("id"), "cap-" + overlay.occurrenceId);
  assert.equal(close.getAttribute("id"), null);
  assert.deepEqual([open, close].map(cap => cap.getAttribute("aria-label")),
    ["“alpha beta gamma”, Graphic 2 starts on “beta”.", "“alpha beta gamma”, Graphic 2 ends on “gamma”."]);
  assert.deepEqual([open, close].map(cap => cap.firstElementChild.getAttribute("data-z34-glyph")), ["│2", "2│"]);
  assert.ok([open, close].every(cap => cap.getAttribute("aria-disabled") === null && cap.getAttribute("type") === null));
  assert.ok([open, close].every(cap => cap.getAttribute("data-df-lift").endsWith("-default")));
  // r36 order: ⟦n, │n, word … word, n│, n⟧.
  const words = f.prose.querySelectorAll("[data-w]");
  assert.equal(open.nextElementSibling, words[1]);
  assert.equal(close.parentElement, words[2].parentElement);
  assert.equal(close.nextElementSibling?.getAttribute("data-z22-cap") ?? null, "end");
  assert.equal(words[2].getAttribute("data-z22-tail"), "");
  assert.equal(words[2].getAttribute("data-z34-tail"), null);
  assert.equal(open.parentElement.getAttribute("data-z34-nowrap"), "");
  assert.equal(f.prose.textContent, f.text);
  mounted.resize("1024x768");
  assert.ok(caps(f).every(cap => cap.getAttribute("data-df-variant") === "1024x768"));
  mounted.dispose();
  mounted.dispose();
  assert.equal(caps(f).length, 0);
  assert.equal(f.root.querySelectorAll("[data-z34-nowrap]").length, 0);
  assert.equal(f.prose.textContent, f.text);
});

test("the close cap follows the last word's trailing space, or draws that space itself", () => {
  const spaced = fixture({ trailing: " " });
  spaced.annotations.dispose();
  const mounted = mountConnectors(spaced.root, spaced.saved, "1280x800", "viewer");
  const close = caps(spaced)[1];
  const word = spaced.prose.querySelectorAll("[data-w]").at(-1);
  assert.equal(word.nextElementSibling.textContent, " ");
  assert.equal(word.nextElementSibling.nextElementSibling, close);
  assert.equal(word.getAttribute("data-z34-tail"), null);
  assert.ok(caps(spaced).every(cap => cap.getAttribute("data-df-lift").endsWith("role-viewer")));
  mounted.dispose();
  const bare = fixture();
  bare.annotations.dispose();
  const again = mountConnectors(bare.root, bare.saved, "1280x800", "editor");
  const last = bare.prose.querySelectorAll("[data-w]").at(-1);
  assert.equal(last.getAttribute("data-z34-tail"), "");
  assert.equal(last.nextElementSibling, caps(bare)[1]);
  again.dispose();
  assert.equal(last.getAttribute("data-z34-tail"), null);
  assert.equal(bare.prose.textContent, bare.text);
});

test("each anchored card's slot gets r36's alignment offset above Z35's insertion gap; lanes bind saved ids", () => {
  const f = fixture();
  // Z35's 10 px insertion gap sits directly before the second card (it mounts later in the app).
  const gap = new Node("div");
  gap.setAttribute("data-z35-card-gap", f.ranges[1].occurrenceId);
  f.cards[1].before(gap);
  const mounted = mountConnectors(f.root, f.saved, "1280x800", "editor");
  assert.deepEqual(f.right.children.map(node => node.getAttribute("data-z34-offset") ?? node.getAttribute("data-z35-card-gap") ??
    node.getAttribute("data-slot")).slice(0, 5),
    [f.ranges[0].occurrenceId, f.ranges[0].occurrenceId, f.ranges[1].occurrenceId, f.ranges[1].occurrenceId, f.ranges[1].occurrenceId]);
  assert.equal(f.right.children[2].getAttribute("data-z34-offset"), f.ranges[1].occurrenceId);
  assert.equal(f.right.children[3], gap);
  assert.ok(zones(f).every(zone => /^\d+px$/u.test(zone.style.height)));
  assert.deepEqual(lanes(f).map(node => [node.getAttribute("data-z34-lane"), node.getAttribute("data-df-lift")]).sort(),
    [[f.ranges[0].occurrenceId, "z34-lane-footage"], [f.ranges[1].occurrenceId, "z34-lane-overlay"]].sort());
  const lane = lanes(f).find(node => node.getAttribute("data-z34-lane") === f.ranges[0].occurrenceId);
  assert.equal(lane.getAttribute("data-z34-start"), f.ranges[0].startTokenId);
  assert.equal(lane.children.length, 6);
  assert.equal(lane.getAttribute("aria-hidden"), "true");
  // A resize re-measures the live layout: a card that moves right gets a longer lane.
  const width = lane.style.width;
  f.cards[0].box.left += 20;
  mounted.resize("1024x768");
  const resized = lanes(f).find(node => node.getAttribute("data-z34-lane") === f.ranges[0].occurrenceId);
  assert.notEqual(resized.style.width, width);
  assert.equal(parseInt(resized.style.width, 10) - parseInt(width, 10), 20);
  assert.equal(resized.getAttribute("data-df-variant"), "1024x768");
  assert.equal(zones(f).length, 2);
  mounted.dispose();
  assert.deepEqual(f.right.children, [f.cards[0], gap, f.cards[1]]);
  assert.equal(f.prose.textContent, f.text);
});

test("missing, duplicate, foreign and compact targets cannot acquire a lane", () => {
  for (const corrupt of [
    f => f.cards[0].remove(),
    f => f.right.append(Object.assign(new Node("div"), { attrs: new Map([["data-next-card-slot", f.ranges[0].occurrenceId]]) })),
    f => f.cards[0].setAttribute("data-next-card-payload", "foreign"),
    f => f.cards[0].setAttribute("data-next-card-start", "2"),
    f => f.cards[0].setAttribute("data-next-card-owner", "z35"),
    f => f.annotations.dispose(),
    f => f.right.setAttribute("data-rowid", "foreign"),
    // A detached text node no longer belongs to the mounted token.
    f => { locateWord(f.prose, f.ranges[0].startTokenId).node.remove(); },
    f => { f.cards[0].remove(); f.left.append(f.cards[0]); },
  ]) {
    const f = fixture();
    corrupt(f);
    assert.ok(!(connectorTargets(f.root, f.ranges[0])?.card && connectorTargets(f.root, f.ranges[0])?.anchor));
    const mounted = mountConnectors(f.root, f.saved, "1280x800");
    assert.equal(lanes(f).filter(lane => lane.getAttribute("data-z34-lane") === f.ranges[0].occurrenceId).length, 0);
    mounted.dispose();
  }
});

test("settled lane refresh keeps the later-mounted add-visual zone last", () => {
  const f = fixture();
  const mounted = mountConnectors(f.root, f.saved, "1280x800");
  const zone = new Node("div");
  zone.setAttribute("data-addzone", f.block.id);
  f.right.append(zone);
  for (const viewport of ["1280x800", "1024x768", "1280x800"]) {
    mounted.resize(viewport);
    assert.equal(lanes(f).length, 2);
    assert.equal(f.right.children.at(-1), zone);
    assert.deepEqual(f.right.children.slice(-3, -1), lanes(f));
  }
  mounted.dispose();
  assert.deepEqual(f.right.children, [...f.cards, zone]);
});

test("a failed publication rolls back every owned node and mark", () => {
  const f = fixture();
  f.right.append = () => { throw Error("injected append failure"); };
  assert.throws(() => mountConnectors(f.root, f.saved, "1280x800"), /injected/);
  assert.equal(lanes(f).length + caps(f).length + zones(f).length, 0);
  assert.equal(f.root.querySelectorAll("[data-z34-nowrap], [data-z34-tail]").length, 0);
  assert.deepEqual(f.right.children, f.cards);
  assert.equal(f.prose.textContent, f.text);
  assert.throws(() => mountConnectors(new Node("div"), f.saved, "1280x800"), /Invalid/);
});

test("r36 alignPass: a card moves to 14px above its cap, 6px below the last, 18px more for a transition", () => {
  // Harbor Lights s01 (three stills) and s04 (a transition before the second), r36 at 1280×800.
  assert.deepEqual(alignOffsets([{ top: 35, height: 115.31, capTop: 23 },
    { top: 150.31, height: 115.31, capTop: 257.84 }, { top: 265.62, height: 115.31, capTop: 466.59 }]), [0, 94, 93]);
  assert.deepEqual(alignOffsets([{ top: 150.31, height: 115.31, capTop: 75.19 },
    { top: 265.62, height: 115.31, capTop: 257.84, transition: true }]), [0, 24]);
  // c3: the overlay card's cap is on the first line, so only the 6px floor moves it.
  assert.deepEqual(alignOffsets([{ top: 35, height: 115.31, capTop: 23 }, { top: 150.31, height: 115.31, capTop: 23 }]), [0, 6]);
  // Text small zooms the script; offsets stay in CSS pixels.
  assert.deepEqual(alignOffsets([{ top: 28, height: 92.25, capTop: 100 }], 0.8), [76]);
  assert.deepEqual(alignOffsets([]), []);
});

test("r36 pins: 3px below the cap and 14px below the slot, from the cell's border box", () => {
  const cell = { top: 1000, left: 700, height: 677.34 };
  assert.deepEqual(pinInputs({ capTop: 1466.59, slotTop: 1452.63, cardLeft: 750, cell }), { pinTop: 470, port: 470, edge: 50 });
  assert.deepEqual(pinInputs({ capTop: 1700, slotTop: 1700, cardLeft: 750, cell }), { pinTop: 659, port: 671, edge: 50 });
  assert.deepEqual(pinInputs({ capTop: 980, slotTop: 990, cardLeft: 740, cell: { ...cell, height: 200 }, scale: 0.8 }),
    { pinTop: 0, port: 2, edge: 50 });
});

test("labels and zoom follow r36", () => {
  assert.equal(overlayCapLabel("Rain gathers along the window", 2, "open", "Rain"),
    "“Rain gathers along the window”, Graphic 2 starts on “Rain”.");
  assert.equal(overlayCapLabel("Rain gathers along the window", 2, "close", "window."),
    "“Rain gathers along the window”, Graphic 2 ends on “window.”.");
  assert.equal(cssZoom({ currentCSSZoom: 0.8, offsetWidth: 363 }, { width: 290.25 }), 0.8);
  assert.equal(cssZoom({ offsetWidth: 363 }, { width: 362.81 }), 1);
  assert.equal(cssZoom({ offsetWidth: 363 }, { width: 290.25 }), 0.8);
});

test("a later top-level visual has r36's transition point; a primary graphic takes the graphic lane", () => {
  const saved = golden();
  const row = saved.activeDraft.blocks[0];
  const [base, cutaway] = row.primaryVisualSequence.slots;
  const second = { ...base, id: "00000000-0000-4000-8000-000000000101", relation: { kind: "sequential" },
    boundaryBefore: { kind: "spoken_word", anchor: { ...cutaway.boundaryBefore.anchor } },
    payload: { ...base.payload, payloadId: "00000000-0000-4000-8000-000000000201", pictureKind: "graphic" } };
  row.primaryVisualSequence.slots = [base, second];
  row.overlayEvents = [];
  const ranges = connectorRow(row);
  assert.deepEqual(ranges.map(range => [range.kind, range.lane, range.transition]),
    [["footage", "footage", false], ["primary", "overlay", true]]);
});

test("nearby pins rank by actual ordinal, nudge apart and derive track and drop from live inputs", () => {
  const [a, b] = laneGeometry([{ ordinal: 2, pinTop: 22, edge: 50, port: 130 },
    { ordinal: 1, pinTop: 25, edge: 50, port: 50 }], 200);
  assert.deepEqual([a.ordinal, b.ordinal], [1, 2]);
  assert.equal(b.top - a.top, 18);
  assert.equal(a.track - b.track, 8);
  assert.ok(b.elbow > a.elbow);
  // Harbor Lights c3, r36: the overlay's pin nudges 18px under the still's.
  const [still, graphic] = laneGeometry([{ ordinal: 1, pinTop: 26, edge: 50, port: 49 },
    { ordinal: 2, pinTop: 26, edge: 50, port: 170 }], 302);
  assert.deepEqual([still.track, still.elbow, still.dot, still.width], [41, 20, 44, 53]);
  assert.deepEqual([graphic.nudge, graphic.stem, graphic.stemHeight, graphic.track, graphic.elbow], [18, 18, 0, 33, 123]);
});

test("resize retains primary and overlay lanes when their own endpoint was edited", () => {
  for (const index of [0,1]) for (const edge of ["startTokenId","lastTokenId"]) {
    const f = fixture();
    const mounted = mountConnectors(f.root,f.saved,"1280x800","editor");
    const range = f.ranges[index];
    const ownedLanes = () => lanes(f).filter(lane => lane.getAttribute("data-z34-lane") === range.occurrenceId);
    assert.equal(ownedLanes().length,1);
    const {node,offset} = locateWord(f.prose,range[edge]);
    node.text = node.textContent.slice(0,offset+1) + "q" + node.textContent.slice(offset+1);
    const shown = f.prose.textContent;
    for (const size of ["1024x768","1280x800"]) {
      mounted.resize(size);
      assert.equal(ownedLanes().length,1,range.kind+" "+edge);
      assert.equal(ownedLanes()[0].getAttribute("data-z34-start"),range.startTokenId);
      assert.equal(ownedLanes()[0].getAttribute("data-z34-last"),range.lastTokenId);
      assert.equal(ownedLanes()[0].getAttribute("data-df-variant"),size);
      assert.equal(f.prose.textContent,shown);
      assert.equal(zones(f).length,2);
    }
    mounted.dispose();
    f.annotations.dispose();
    assert.equal(f.prose.textContent,shown);
  }
});

test("Researcher and unknown access select the read-only overlay caps", async () => {
  const { capTemplates } = await import("../../packages/project-service-host/browser/next/z34-connectors.js");
  for (const role of ["researcher", null, undefined, "unknown"]) {
    assert.deepEqual(capTemplates(role), capTemplates("viewer"));
  }
  assert.notDeepEqual(capTemplates("editor"), capTemplates("viewer"));
});

test("#1876 every row is measured before any row is written, so rows never restyle the script one by one", () => {
  const rows = Array.from({ length: 12 }, () => fixture());
  const root = rows[0].root, saved = rows[0].saved;
  const rename = (value, i) => JSON.parse(JSON.stringify(value).replaceAll(/[0-9a-f]{8}(-[0-9a-f]{4}-)/gu, String(i).padStart(8, "0") + "$1"));
  rows.slice(1).forEach((f, i) => {
    saved.activeDraft.blocks.push(rename(f.block, i + 1));
  });
  // One script of twelve rows, each drawn as the single-row fixture draws it.
  const script = rename(saved, 0);
  script.activeDraft.blocks = saved.activeDraft.blocks.map((block, i) => rename(block, i + 100));
  root.querySelectorAll("[data-z20-block]").forEach(node => node.remove());
  const cells = script.activeDraft.blocks.map(block => {
    const one = drawRow(script, block);
    root.append(one.band);
    return one;
  });
  let dirty = false, flushes = 0;
  const read = Node.prototype.getBoundingClientRect, insert = Node.prototype.insert, append = Node.prototype.append;
  Node.prototype.getBoundingClientRect = function () { if (dirty) flushes++; dirty = false; return read.call(this); };
  Node.prototype.insert = function (...args) { dirty = true; return insert.apply(this, args); };
  Node.prototype.append = function (...args) { dirty = true; return append.apply(this, args); };
  const create = dom.createElement;
  dom.createElement = tag => { const node = new Node(tag); node.style = new Proxy({}, { set(o, k, v) { dirty = true; o[k] = v; return true; } }); return node; };
  try {
    const mounted = mountConnectors(root, script, "1280x800", "editor");
    const allLanes = () => root.querySelectorAll("[data-z34-lane]");
    const allOffsets = () => root.querySelectorAll("[data-z34-offset]");
    const allCaps = () => root.querySelectorAll("[data-z34-cap]");
    const expected = cells.flatMap(cell => cell.ranges.map(range => [range.occurrenceId, range.rowId,
      range.startTokenId, range.lastTokenId, range.payloadId, String(range.start)]));
    const identity = node => ["lane", "row", "start", "last", "payload", "appearance"]
      .map(key => node.getAttribute("data-z34-" + key));
    const snapshot = () => ({
      lanes: allLanes().map(node => [identity(node), { ...node.style }, node.children.map(part => ({ ...part.style }))]),
      offsets: allOffsets().map(node => [node.getAttribute("data-z34-offset"), node.style.height]),
    });
    const capCount = allCaps().length;
    const check = size => {
      assert.equal(flushes, 2, "one layout for the cards, one after they move");
      assert.equal(allLanes().length, 24);
      assert.equal(new Set(allLanes().map(node => identity(node)[0])).size, 24);
      assert.deepEqual(allLanes().map(identity).sort(), expected.sort());
      assert.equal(allOffsets().length, 24);
      assert.equal(allCaps().length, capCount);
      assert.ok(allLanes().every(node => node.children.length === 6 && node.getAttribute("data-df-variant") === size));
    };
    try {
      check("1280x800");
      const original = snapshot();
      for (const size of ["1280x800", "1024x768", "1280x800"]) {
        flushes = 0;
        dirty = false;
        mounted.resize(size);
        check(size);
        // The fixed-box fake only compares like-for-like paint. The seeded
        // browser check owns real compact viewport geometry.
        if (size === "1280x800") assert.deepEqual(snapshot(), original);
      }
    } finally {
      mounted.dispose();
    }
    assert.equal(allLanes().length, 0);
    assert.equal(allOffsets().length, 0);
    assert.equal(allCaps().length, 0);
    assert.ok(cells.every(cell => cell.prose.textContent === cell.text && cell.cards.every(card => card.parentElement === cell.right)));
  } finally {
    Object.assign(Node.prototype, { getBoundingClientRect: read, insert, append });
    dom.createElement = create;
  }
});

test("transient cross-line cap movement reanchors existing row lanes and restores offsets without rebuilding", async () => {
  const { refreshConnectorRow } = await import("../../packages/project-service-host/browser/next/z34-connectors.js");
  const f = fixture();
  const second = JSON.parse(JSON.stringify(f.block).replaceAll(/[0-9a-f]{8}(-[0-9a-f]{4}-)/gu, "deadbeef$1"));
  f.saved.activeDraft.blocks.push(second);
  const other = drawRow(f.saved, second);
  f.root.append(other.band);
  const mounted = mountConnectors(f.root, f.saved, "1280x800", "editor");
  const cap = f.prose.querySelectorAll("[data-z22-cap]").find(node => node.getAttribute("data-z22-cap") === "start");
  const initial = lanes(f), offsets = zones(f);
  const lane = initial.find(node => node.getAttribute("data-z34-lane") === f.ranges[0].occurrenceId);
  const initialTop = lane.style.top, initialOffsets = offsets.map(node => node.style.height);
  // Model the actual flow contribution of existing alignment spacers in this fake DOM.
  for (const card of f.cards) {
    const natural = card.box.top;
    card.getBoundingClientRect = () => {
      const shift = f.right.children.slice(0, f.right.children.indexOf(card))
        .filter(node => node.hasAttribute("data-z34-offset")).reduce((sum, node) => sum + parseInt(node.style.height, 10), 0);
      return { ...card.box, top: natural + shift, bottom: natural + shift + card.box.height };
    };
  }
  const otherRect = other.right.getBoundingClientRect;
  other.right.getBoundingClientRect = () => { throw Error("unrelated row measured during drag"); };
  cap.box.top = 100;
  refreshConnectorRow(f.root, f.block.id);
  assert.equal(lane.style.top, "103px");
  assert.equal(offsets[0].style.height, "46px");
  assert.ok(lanes(f).every((node, i) => node === initial[i]));
  assert.ok(zones(f).every((node, i) => node === offsets[i]));
  cap.box.top = 20;
  refreshConnectorRow(f.root, f.block.id);
  assert.equal(lane.style.top, initialTop);
  assert.deepEqual(offsets.map(node => node.style.height), initialOffsets);
  other.right.getBoundingClientRect = otherRect;
  mounted.resize("1024x768");
  const resized = lanes(f).find(node => node.getAttribute("data-z34-lane") === f.ranges[0].occurrenceId);
  cap.box.top = 80;
  refreshConnectorRow(f.root, f.block.id);
  assert.equal(resized.style.top, "83px");
  mounted.dispose();
  refreshConnectorRow(f.root, f.block.id);
  assert.equal(lanes(f).length, 0);
});

test("Sorting inspection only annotates and connects its exact read-only row", () => {
  const f = fixture({ role: "viewer" });
  f.annotations.dispose();
  f.root.removeAttribute("id");
  f.root.setAttribute("data-z56-detail", f.block.id);
  // A second real narration row has no mounted prose in the inspection.
  const other = { ...structuredClone(f.block), id: "other-row", primaryVisualSequence: { slots: [] }, overlayEvents: [] };
  f.saved.activeDraft.blocks.push(other);
  const receipt = { head: { document: f.saved }, headerContext: { role: "viewer" } };
  const options = { inspectionRowId: f.block.id };
  assert.throws(() => mountAnnotations(f.root, receipt, "1280x800"), /saved prose mismatch/);
  assert.throws(() => mountAnnotations(f.root, { ...receipt, headerContext: { role: "editor" } }, "1280x800", options),
    /Invalid inspection annotation root/);
  assert.throws(() => mountAnnotations(f.root, receipt, "1280x800", { inspectionRowId: other.id }),
    /Invalid inspection annotation root/);
  // Independently corrupt each identity boundary while leaving the other correct.
  f.root.setAttribute("data-z56-detail", other.id);
  assert.throws(() => mountAnnotations(f.root, receipt, "1280x800", options), /Invalid inspection annotation root/);
  assert.throws(() => mountConnectors(f.root, f.saved, "1280x800", "viewer", options), /Invalid or populated/);
  f.root.setAttribute("data-z56-detail", f.block.id);
  f.root.firstElementChild.setAttribute("data-z20-block", other.id);
  assert.throws(() => mountAnnotations(f.root, receipt, "1280x800", options), /Invalid inspection annotation root/);
  assert.throws(() => mountConnectors(f.root, f.saved, "1280x800", "viewer", options), /Invalid or populated/);
  f.root.firstElementChild.setAttribute("data-z20-block", f.block.id);
  const annotations = mountAnnotations(f.root, receipt, "1280x800", options);
  for (const cap of f.root.querySelectorAll("[data-z22-cap]")) cap.box = { left: 20, top: 20, width: 22, height: 14 };
  assert.equal(f.prose.textContent, f.text);
  assert.throws(() => mountConnectors(f.root, f.saved, "1280x800", "editor", options), /Invalid or populated/);
  assert.throws(() => mountConnectors(f.root, f.saved, "1280x800", "viewer", { inspectionRowId: other.id }),
    /Invalid or populated/);
  const connectors = mountConnectors(f.root, f.saved, "1280x800", "viewer", options);
  assert.ok(lanes(f).length > 0);
  assert.ok(caps(f).every(cap => cap.getAttribute("data-df-lift").endsWith("-role-viewer")));
  connectors.dispose();
  annotations.dispose();
  assert.equal(lanes(f).length, 0);
  assert.equal(f.prose.textContent, f.text);
});

test("view size changes coalesce connector geometry refresh and disposal cancels it", async () => {
  const f = fixture(), preferences = createViewPreferences();
  const frames = new Map(), listeners = new Map(), slots = new Map(), cleanup = [];
  let serial = 0;
  const view = {
    requestAnimationFrame(fn) { frames.set(++serial, fn); return serial; },
    cancelAnimationFrame(id) { frames.delete(id); },
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name, fn) {
      assert.equal(listeners.get(name), fn);
      listeners.delete(name);
    },
  };
  const flush = () => {
    const pending = [...frames.values()];
    frames.clear();
    for (const fn of pending) fn();
  };
  connectorRegion.mount({
    document: { defaultView: view, fonts: { ready: Promise.resolve() } },
    savedProject: { head: { document: f.saved }, headerContext: { role: "editor" } },
    requireSlot: name => { assert.equal(name, "z20Root"); return f.root; },
    viewport: () => "1280x800",
    defer: fn => cleanup.push(fn),
    onResize() {},
    viewPreferences: preferences,
    slots,
  });
  await Promise.resolve();
  assert.equal(frames.size, 1);
  flush();
  // A card that grew without a redraw (#2461) asks for the same measurement.
  slots.get("measureConnectors")();
  assert.equal(frames.size, 1);
  flush();
  const lane = () => lanes(f).find(node => node.getAttribute("data-z34-lane") === f.ranges[0].occurrenceId);
  const initial = lane().style.top;
  assert.equal(f.root.hasAttribute("data-view-thumbnail-side"), false);
  f.right.box.width = 318;
  const cap = f.prose.querySelectorAll("[data-z22-cap]")[0];
  cap.box.top = 100;
  preferences.set("size", 80);
  preferences.set("size", 150);
  preferences.set("thumbs", 0);
  assert.equal(frames.size, 1);
  assert.equal(lane().style.top, initial);
  flush();
  assert.equal(lane().style.top, "103px");
  assert.equal(f.root.hasAttribute("data-view-thumbnail-side"), true);
  assert.equal(f.root.hasAttribute("data-view-thumbnail-side-cutaway"), true);
  preferences.set("size", 100);
  assert.equal(frames.size, 1);
  while (cleanup.length) cleanup.pop()();
  assert.equal(frames.size, 0);
  preferences.set("size", 125);
  assert.equal(frames.size, 0);
  assert.equal(lanes(f).length, 0);
  assert.equal(listeners.size, 0);
});
