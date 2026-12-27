import assert from "node:assert/strict";
import { test } from "node:test";
import { createZ20Block } from "../../packages/project-service-host/browser/next/z20-row-frame.js";
import { savedCardSlots, insertCard, fullCardTarget } from "../../packages/project-service-host/browser/next/z20-card-order.js";
import { mountCamera } from "../../packages/project-service-host/browser/next/z30-on-camera.js";
import { mountFootage } from "../../packages/project-service-host/browser/next/z31-footage.js";
import { mountZ32Cards } from "../../packages/project-service-host/browser/next/z32-card-mounts.js";
import { mountGraphics } from "../../packages/project-service-host/browser/next/z33-graphics.js";
import { mountZ35, z35Templates } from "../../packages/project-service-host/browser/next/z35-visual-chrome.js";

class Element {
  constructor(tag) { this.tag = tag; this.attrs = {}; this.nodes = []; this.style = {}; this.ownerDocument = dom; }
  get children() { return this.nodes.filter(node => node instanceof Element); }
  setAttribute(key, value) { this.attrs[key] = String(value); }
  getAttribute(key) { return this.attrs[key] ?? null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  removeAttribute(key) { delete this.attrs[key]; }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  insertBefore(node, before) {
    if (node instanceof Element) { node.remove(); node.parent = this; }
    this.nodes.splice(before === null ? this.nodes.length : this.nodes.indexOf(before), 0, node);
  }
  remove() { if (this.parent) this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1); this.parent = null; }
  querySelectorAll(selector) {
    const match = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
    return this.children.flatMap(node => [
      ...(match ? node.hasAttribute(match[1]) && (match[2] === undefined || node.getAttribute(match[1]) === match[2])
        ? [node] : [] : node.tag === selector ? [node] : []),
      ...node.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}
const dom = { baseURI: "http://localhost/next/", createElementNS: (_, tag) => new Element(tag),
  createTextNode: text => ({ text }), addEventListener() {}, removeEventListener() {} };

function fixture() {
  const row = { type: "narration", state: "active", id: "row", text: "a b c d e f g h",
    tokens: [..."abcdefgh"].map((value, i) => ({ id: value, value, startOffset: 2 * i, endOffset: 2 * i + 1 })),
    primaryVisualSequence: { slots: [] }, overlayEvents: [] };
  const anchor = (i, affinity = "before") => ({ blockId: row.id, tokenId: row.tokens[i].id,
    quotedWord: row.tokens[i].value, affinity });
  const slot = (id, payload, i, relation) => ({ id, kind: "content", payload,
    relation, playoutPolicy: "match_structural_interval",
    boundaryBefore: i === 0 ? { kind: "row_start" } : { kind: "spoken_word", anchor: anchor(i) } });
  const visual = (id, pictureKind, source, extra = {}) => ({ kind: "visual", payloadId: id, pictureKind, source, ...extra });
  row.primaryVisualSequence.slots = [
    slot("camera", { kind: "on_camera", framing: "tight" }, 0, { kind: "base" }),
    slot("still", visual("still-p", "image", { kind: "media_reference", mediaReferenceId: "image" }), 1,
      { kind: "cutaway", parentSlotId: "camera" }),
    slot("footage", visual("clip-p", "clip", { kind: "media_reference", mediaReferenceId: "clip" },
      { selectedSourceRange: { startFrame: 0, durationFrames: 12 }, audioPolicy: "mute" }), 3,
      { kind: "cutaway", parentSlotId: "camera" }),
    { kind: "return", id: "return", parentSlotId: "camera", inpoint: anchor(5) },
    slot("unbound", visual("unbound-p", "unresolved_visual", { kind: "unresolved_visual", description: "Waiting" },
      { researchClip: { researchProjectId: "research", clipId: "clip", clipVersion: 1 } }), 6, { kind: "sequential" }),
  ];
  row.overlayEvents = [{ id: "graphic", payload: visual("graphic-p", "graphic",
    { kind: "graphic_revision", graphicId: "g", revisionId: "r" }), timing: { start: { kind: "word", anchor: anchor(2) } } }];
  const saved = { activeDraft: { blocks: [row] } };
  const root = Object.assign(new Element("div"), { id: "z20-script" });
  const band = createZ20Block(dom, { kind: "row", type: "narration", id: row.id, sectionId: null, label: "row" }, "1280x800");
  root.append(band);
  return { saved, row, root, right: band.children[1] };
}
const expected = [["camera", "z30"], ["still", "z32"], ["graphic", "z33"], ["footage", "z31"],
  ["return", "z35"], ["unbound", "z31"]];

test("actual region mounts share saved mixed-card order and one owner even when mounted backwards", () => {
  for (const sequence of [[0, 1, 2, 3, 4], [4, 3, 2, 1, 0], [3, 0, 4, 2, 1]]) {
    const { saved, row, root, right } = fixture();
    const before = JSON.stringify(saved);
    const viewport = "1280x800";
    assert.deepEqual(savedCardSlots(row, saved).map(s => [s.id, s.owner]), expected);
    const mount = [
      () => mountCamera(root, saved, viewport, false),
      () => mountFootage(root, saved, viewport, "producer"),
      () => mountZ32Cards(root, saved, viewport, "producer"),
      () => mountGraphics(root, saved, viewport),
      () => mountZ35(root, saved, viewport, z35Templates({ headerContext: { role: "producer" } })),
    ];
    const mounted = sequence.map(i => mount[i]());
    const cards = right.children.filter(node => node.hasAttribute("data-next-card-slot"));
    assert.deepEqual(cards.map(node => [node.getAttribute("data-next-card-slot"), node.getAttribute("data-next-card-owner")]), expected);
    assert.equal(new Set(cards.map(node => node.getAttribute("data-next-card-slot"))).size, cards.length);
    assert.equal(right.children[0].getAttribute("data-rowstrip"), row.id);
    assert.equal(right.children.at(-1).getAttribute("data-addzone"), row.id);
    assert.equal(cards.filter(node => node.getAttribute("data-slot") === "unbound").length, 1);
    assert.ok(cards.at(-1).hasAttribute("data-z31-footage"));
    assert.equal(cards.at(-1).getAttribute("data-z31-start-frame"), null);
    assert.equal(fullCardTarget(right, "footage", "clip-p", 3), cards[3]);
    assert.equal(fullCardTarget(right, "return", "clip-p", 5), null);
    assert.throws(() => insertCard(right, saved, "z32", "unbound", new Element("div")), /No saved card slot/);
    assert.throws(() => insertCard(right, saved, "z31", "unbound", new Element("div")), /Duplicate saved card slot/);
    for (const region of mounted) region.resize("1024x768");
    assert.deepEqual(right.children.filter(node => node.hasAttribute("data-next-card-slot")), cards);
    for (const region of mounted.reverse()) region.dispose();
    assert.equal(right.children.length, 1);
    assert.equal(JSON.stringify(saved), before);
  }
});
