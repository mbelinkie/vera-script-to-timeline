import assert from "node:assert/strict";
import { test } from "node:test";
import { footageOccurrences } from "../../packages/project-service-host/browser/next/z31-footage-model.js";
import { createFootageCard, footageTemplate, mountFootage } from "../../packages/project-service-host/browser/next/z31-footage.js";
import region from "../../packages/project-service-host/browser/next/81-z31-footage.region.js";

class Node {
  constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.ownerDocument = dom; }
  setAttribute(key, value) { this.attrs[key] = value; }
  getAttribute(key) { return this.attrs[key] ?? null; }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.children.push(node); } }
  remove() { if (this.parent) { this.parent.children.splice(this.parent.children.indexOf(this), 1); this.parent = undefined; } }
  querySelectorAll(selector) {
    return this.children.flatMap(child => [
      ...(selector.startsWith("[") ? child.hasAttribute(selector.slice(1,-1)) : child.tag === selector ? true : false) ? [child] : [],
      ...child.querySelectorAll(selector),
    ]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
  get textContent() { return this.text ?? this.children.map(c => c.textContent).join(""); }
}
const dom = { createElementNS: (_, tag) => new Node(tag),
  createTextNode: text => Object.assign(new Node("#text"), { text }) };
const p = id => ({ kind: "visual", pictureKind: "clip", payloadId: id, displayName: "<saved> & literal",
  source: { kind: "media_reference", mediaReferenceId: "m" }, audioPolicy: "mute",
  selectedSourceRange: { startFrame: 5, durationFrames: 9 } });
const rows = [
  { id: "a", type: "narration", text: "", tokens: [], primaryVisualSequence: { slots: [
    { kind: "content", id: "slot", boundaryBefore: { kind: "row_start" }, payload: p("p-a") }] } },
  { id: "b", type: "visual_only", payload: p("p-b"), visualOnlyTiming: { selectedSourceRange: { startFrame: 0, durationFrames: 5 } } },
];
function fixture() {
  const saved = { activeDraft: { blocks: structuredClone(rows) } };
  const root = Object.assign(new Node("div"), { id: "z20-script" });
  const mounts = rows.map(row => {
    const block = new Node("div", { "data-z20-block": row.id, "data-z20-kind": "row",
      "data-z20-row-kind": row.type, "data-rowband": row.id });
    const left = new Node("div", { "data-z20-mount": "left", "data-leftcell": row.id });
    const right = new Node("div", { "data-z20-mount": "right", "data-rowid": row.id });
    const strip = new Node("div", { "data-rowstrip": row.id });
    const sibling = new Node("div", { "data-sibling": row.id });
    right.append(strip, sibling); block.append(left, right);
    return { block, left, right, strip, sibling };
  });
  root.append(mounts[1].block, mounts[0].block);
  return { root, saved, mounts };
}

test("all six lifted templates bind real text and inert chrome at both sizes", () => {
  const cards = footageOccurrences(fixture().saved);
  for (const size of ["1280x800", "1024x768"]) {
    for (const role of ["producer", "viewer"]) {
      for (const card of [cards[0], cards[1], { ...cards[1], commentCount: 3 }]) {
        const node = createFootageCard(dom, card, size, role);
        assert.equal(node.getAttribute("data-df-lift"), footageTemplate(card, role).name);
        assert.equal(node.getAttribute("data-slot"), card.placementId);
        assert.equal(node.getAttribute("data-z31-media"), "unavailable");
        assert.equal(node.hasAttribute("aria-disabled"), false);
        assert.equal(node.hasAttribute("data-z31-unwired"), true);
        assert.match(node.textContent, /<saved> & literal/u);
        assert.match(node.textContent, /Selected range unavailable/u);
        assert.equal(node.querySelectorAll("button").length, Number(role !== "viewer") + Number(card.commentCount > 0));
        assert.ok(node.querySelectorAll("button").every(b => b.hasAttribute("data-z31-unwired") && !b.hasAttribute("aria-disabled") && b.getAttribute("type") === "button"));
        assert.equal(node.querySelector("[src]"), null);
        assert.equal(node.querySelector("[href]"), null);
      }
    }
  }
  assert.deepEqual(region.styleStates({ savedProject: { head: { document: fixture().saved }, headerContext: { role: "viewer" } } })
    .map(t => t.name), ["z31-footage-viewer-narrated", "z31-footage-viewer-wordless"]);
});

test("identity joins reversed rows; resize preserves roots and disposal preserves sibling nodes", () => {
  const { root, saved, mounts } = fixture();
  const mounted = mountFootage(root, saved, "1280x800", "producer");
  for (const [i, m] of mounts.entries()) {
    const card = m.right.children[2];
    assert.equal(card.getAttribute("data-z31-row"), rows[i].id);
    assert.deepEqual(m.left.children, []);
    assert.equal(m.right.children[0], m.strip);
    assert.equal(m.right.children[1], m.sibling);
    mounted.resize("1024x768");
    assert.equal(m.right.children[2], card);
    assert.equal(card.getAttribute("data-df-variant"), "1024x768");
  }
  assert.throws(() => mountFootage(root, saved, "1280x800"), /already populated/);
  mounted.dispose(); mounted.dispose();
  for (const m of mounts) assert.deepEqual(m.right.children, [m.strip, m.sibling]);
});

test("bad joins fail before publication and partial publication rolls back", () => {
  for (const corrupt of [
    f => f.mounts[1].block.remove(),
    f => f.mounts[1].block.setAttribute("data-z20-block", "a"),
    f => f.mounts[1].right.setAttribute("data-rowid", "a"),
    f => f.mounts[1].strip.setAttribute("data-rowstrip", "a"),
    f => f.mounts[1].left.setAttribute("data-z20-mount", "right"),
    f => f.mounts[1].right.append(new Node("div", { "data-rowstrip": "b" })),
    f => { f.mounts[1].right.append = () => { throw Error("append failed"); }; },
  ]) {
    const f = fixture(); corrupt(f);
    assert.throws(() => mountFootage(f.root, f.saved, "1280x800"), /identity|slot|strip|append failed/);
    assert.equal(f.root.querySelector("[data-z31-footage]"), null);
  }
  const f = fixture();
  f.saved.activeDraft.blocks = [];
  const empty = mountFootage(f.root, f.saved, "1280x800");
  empty.resize("1024x768"); empty.dispose();
  assert.equal(f.root.querySelector("[data-z31-footage]"), null);
});
