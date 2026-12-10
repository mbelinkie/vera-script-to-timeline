import { URL } from "node:url";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { connectorTargets, laneGeometry, mountConnectors } from "../../packages/project-service-host/browser/next/z34-connectors.js";
import { savedConnectors } from "../../packages/project-service-host/browser/next/z34-connector-data.js";

class Node {
  constructor(tag, attrs = {}, box = { left: 0, top: 0, width: 20, height: 16 }) {
    Object.assign(this, { tag, attrs, box, style: {}, children: [], ownerDocument: dom, offsetHeight: box.height });
  }
  getAttribute(key) { return this.attrs[key] ?? null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  setAttribute(key, value) { this.attrs[key] = value; }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  insertBefore(node, before) { node.parent = this; this.children.splice(this.children.indexOf(before), 0, node); }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = null; } }
  querySelectorAll(selector) {
    const attrs = selector.split(", ").map(s => s.slice(1, -1));
    return this.children.flatMap(node => node instanceof Node
      ? [...(attrs.some(attr => node.hasAttribute(attr)) ? [node] : []), ...node.querySelectorAll(selector)] : []);
  }
  getBoundingClientRect() { return this.box; }
}
const dom = { createElementNS: (_, tag) => new Node(tag), createTextNode: text => ({ text }) };
function fixture() {
  const saved = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")).document;
  const block = saved.activeDraft.blocks[0];
  const event = block.overlayEvents[0];
  delete event.timing.durationMs;
  const token = block.tokens.at(-1);
  event.timing.end = { kind: "audible_word_end", anchor: {
    ...event.timing.start.anchor, tokenId: token.id, quotedWord: token.value, affinity: "after",
  } };
  const root = Object.assign(new Node("div"), { id: "z20-script" });
  const band = new Node("div", { "data-z20-block": block.id, "data-rowband": block.id, "data-z20-row-kind": "narration" });
  const left = new Node("div", { "data-z20-mount": "left", "data-leftcell": block.id }, { left: 0, top: 0, width: 300, height: 200 });
  const right = new Node("div", { "data-z20-mount": "right", "data-rowid": block.id }, { left: 300, top: 0, width: 200, height: 200 });
  const prose = new Node("p", { "data-prose": block.id });
  for (const [i, token] of block.tokens.entries()) prose.append(new Node("span", { "data-w": token.id }, { left: 20 + i * 30, top: 30 + 20 * i, width: 20, height: 16 }));
  left.append(prose);
  band.append(left, right);
  root.append(band);
  const ranges = savedConnectors(saved), range = ranges.find(r => r.kind === "footage");
  const card = new Node("div", { "data-slot": range.occurrenceId, "data-next-card-slot": range.occurrenceId,
    "data-next-card-owner": "z31", "data-next-card-start": String(range.start), "data-next-card-payload": range.payloadId }, { left: 370, top: 80, width: 100, height: 60 });
  right.append(card);
  return { saved, root, band, left, right, prose, ranges, range, card };
}
const lanes = f => f.root.querySelectorAll("[data-z34-lane]");
const caps = f => f.root.querySelectorAll("[data-z34-cap]");

test("actual lifted lane and caps bind saved ids, measure live geometry, resize and dispose without replacing siblings", () => {
  const f = fixture();
  const mounted = mountConnectors(f.root, f.saved, "1280x800", "viewer");
  assert.equal(lanes(f).length, 1);
  assert.equal(lanes(f)[0].getAttribute("data-z34-lane"), f.range.occurrenceId);
  assert.equal(lanes(f)[0].getAttribute("data-z34-start"), f.range.startTokenId);
  assert.equal(lanes(f)[0].getAttribute("data-z34-last"), f.range.lastTokenId);
  assert.equal(lanes(f)[0].children.length, 6);
  assert.equal(caps(f).length, 2);
  assert.ok(caps(f).every(cap => cap.getAttribute("data-df-lift").endsWith("role-viewer")));
  const width = lanes(f)[0].style.width;
  f.card.box.left += 20;
  mounted.resize("1024x768");
  assert.notEqual(lanes(f)[0].style.width, width);
  assert.equal(lanes(f)[0].getAttribute("data-df-variant"), "1024x768");
  assert.equal(f.right.children[0], f.card);
  assert.equal(f.left.children[0], f.prose);
  mounted.dispose();
  mounted.dispose();
  assert.deepEqual(f.right.children, [f.card]);
  assert.deepEqual(f.left.children, [f.prose]);
});

test("missing, duplicate, foreign and compact targets cannot acquire a lane", () => {
  for (const corrupt of [
    f => f.card.remove(),
    f => f.right.append(new Node("div", { "data-next-card-slot": f.range.occurrenceId })),
    f => f.card.setAttribute("data-next-card-payload", "foreign"),
    f => f.card.setAttribute("data-next-card-start", "2"),
    f => f.card.setAttribute("data-next-card-owner", "z35"),
    f => { f.card.remove(); f.left.append(f.card); },
    f => f.prose.append(new Node("span", { "data-w": f.range.startTokenId })),
    f => f.right.setAttribute("data-rowid", "foreign"),
  ]) {
    const f = fixture();
    corrupt(f);
    assert.ok(!connectorTargets(f.root, f.range)?.card);
    const mounted = mountConnectors(f.root, f.saved, "1280x800");
    assert.equal(lanes(f).length, 0);
    mounted.dispose();
  }
});

test("settled lane refresh preserves the later-mounted add-visual zone as last child", () => {
  const f = fixture();
  const mounted = mountConnectors(f.root, f.saved, "1280x800");
  const zone = new Node("div", { "data-addzone": f.band.getAttribute("data-z20-block") });
  f.right.append(zone);
  for (const viewport of ["1280x800", "1024x768", "1280x800"]) {
    mounted.resize(viewport);
    assert.equal(lanes(f).length, 1);
    assert.deepEqual(f.right.children, [f.card, lanes(f)[0], zone]);
  }
  mounted.dispose();
  assert.deepEqual(f.right.children, [f.card, zone]);
});

test("mount publication rolls back only owned nodes when a later append throws", () => {
  const f = fixture();
  f.right.append = () => { throw Error("injected append failure"); };
  assert.throws(() => mountConnectors(f.root, f.saved, "1280x800"), /injected/);
  assert.equal(lanes(f).length, 0);
  assert.equal(caps(f).length, 0);
  assert.deepEqual(f.right.children, [f.card]);
  assert.deepEqual(f.left.children, [f.prose]);
});

test("nearby pins rank by actual ordinal, nudge apart and derive track and drop from live inputs", () => {
  const [a, b] = laneGeometry([{ ordinal: 2, pinTop: 22, edge: 50, port: 130 },
    { ordinal: 1, pinTop: 25, edge: 50, port: 50 }], 200);
  assert.deepEqual([a.ordinal, b.ordinal], [1, 2]);
  assert.equal(b.top - a.top, 18);
  assert.equal(a.track - b.track, 8);
  assert.ok(b.elbow > a.elbow);
});
