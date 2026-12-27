import assert from "node:assert/strict";
import { test } from "node:test";
import { mountNarration } from "../../packages/project-service-host/browser/next/narration-mounts.js";
import { narrationTemplate } from "../../packages/project-service-host/browser/next/narration-region.js";

class Node {
  constructor(tag, attrs = {}) { this.tag = tag; this.attrs = attrs; this.children = []; this.ownerDocument = dom; }
  setAttribute(name, value) { this.attrs[name] = value; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  removeAttribute(name) { delete this.attrs[name]; }
  append(...children) {
    for (const child of children) { child.remove(); child.parent = this; this.children.push(child); }
  }
  remove() {
    if (!this.parent) return;
    this.parent.children.splice(this.parent.children.indexOf(this), 1);
    this.parent = undefined;
  }
  querySelector(selector) {
    const attr = selector.slice(1, -1);
    for (const child of this.children) {
      if (child.hasAttribute(attr)) return child;
      const nested = child.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }
  get textContent() { return this.text ?? this.children.map(child => child.textContent).join(""); }
}
const dom = {
  createElementNS: (_, tag) => new Node(tag),
  createTextNode: text => Object.assign(new Node("#text"), { text }),
};
const savedRow = (id, type, text) => ({ id, type, text, tokens: [] });
function fixture() {
  const a = savedRow("a", "narration", "  One\n two  ");
  const b = savedRow("b", "direction", "[literal]");
  const note = savedRow("note", "note_draft", "No prose here");
  const saved = { activeDraft: { blocks: [a, note, b] } };
  const root = Object.assign(new Node("div"), { id: "z20-script" });
  function block(row) {
    const node = new Node("div", { "data-z20-block": row.id, "data-rowband": row.id,
      "data-z20-kind": "row", "data-z20-row-kind": row.type });
    const left = new Node("div", { "data-z20-mount": "left", "data-leftcell": row.id });
    const right = new Node("div", { "data-z20-mount": "right", "data-rowid": row.id });
    const strip = new Node("div", { "data-rowstrip": row.id });
    right.append(strip);
    node.append(left, right);
    return { node, left, right, strip };
  }
  const first = block(a), second = block(b), other = block(note);
  // Intentionally reverse DOM order to prove an identity join, not positional matching.
  root.append(second.node, other.node, first.node);
  return { saved, root, first, second, other };
}
const mount = ({ root, saved }) => mountNarration(root, saved, "1280x800", narrationTemplate(new URLSearchParams()));

test("saved prose joins matching left cells, leaves the right cells with only their strips, keeps identities on resize, and cleans only owned nodes", () => {
  const f = fixture();
  const mounted = mount(f);
  const prose = f.first.left.children[0], direction = f.second.left.children[0];
  assert.equal(prose.getAttribute("data-prose"), "a");
  assert.equal(prose.textContent, "  One\n two  ");
  assert.equal(direction.getAttribute("data-prose"), "b");
  assert.equal(direction.textContent, "[literal]");
  assert.deepEqual(f.other.left.children, []);
  assert.deepEqual(f.other.right.children, [f.other.strip]);
  assert.deepEqual(f.first.right.children, [f.first.strip]);
  assert.deepEqual(f.second.right.children, [f.second.strip]);
  mounted.resize("1024x768");
  assert.equal(f.first.left.children[0], prose);
  assert.equal(prose.getAttribute("data-df-variant"), "1024x768");
  mounted.resize("1280x800");
  assert.equal(direction.getAttribute("data-df-variant"), "1280x800");
  assert.throws(() => mount(f), /already populated/);
  const unrelated = new Node("div");
  f.first.left.append(unrelated);
  mounted.dispose();
  mounted.dispose();
  assert.deepEqual(f.first.left.children, [unrelated]);
  assert.deepEqual(f.second.left.children, []);
  assert.deepEqual(f.first.right.children, [f.first.strip]);
  assert.deepEqual(f.second.right.children, [f.second.strip]);
});

test("invalid or missing slot identities fail before any prose is attached", () => {
  for (const corrupt of [
    f => f.saved.activeDraft.blocks.push(f.saved.activeDraft.blocks[0]),
    f => f.second.node.remove(),
    f => f.second.node.setAttribute("data-z20-block", "a"),
    f => f.second.right.setAttribute("data-rowid", "a"),
    f => f.second.node.setAttribute("data-z20-row-kind", "visual_only"),
    f => f.second.strip.setAttribute("data-rowstrip", "a"),
    f => f.second.left.setAttribute("data-z20-mount", "right"),
    f => f.second.left.setAttribute("data-leftcell", "a"),
    f => f.second.right.setAttribute("data-z20-mount", "left"),
    f => f.other.node.setAttribute("data-z20-row-kind", "narration"),
  ]) {
    const f = fixture();
    corrupt(f);
    assert.throws(() => mount(f), /identity|slot|strip/);
    assert.equal(f.root.querySelector("[data-prose]"), null);
  }
});

test("failed publication rolls back previously appended prose; empty saved rows are valid", () => {
  const f = fixture();
  f.second.left.append = () => { throw Error("append failed"); };
  assert.throws(() => mount(f), /append failed/);
  assert.deepEqual(f.first.left.children, []);
  assert.deepEqual(f.second.left.children, []);
  assert.deepEqual(f.first.right.children, [f.first.strip]);
  assert.deepEqual(f.second.right.children, [f.second.strip]);
  const empty = Object.assign(new Node("div"), { id: "z20-script" });
  const mounted = mountNarration(empty, { activeDraft: { blocks: [] } }, "1280x800");
  mounted.resize("1024x768");
  mounted.dispose();
  assert.deepEqual(empty.children, []);
});

test("prose is labelled with the row's name from its saved words, as the row frame names it", () => {
  const f = fixture();
  mount(f);
  assert.equal(f.first.left.children[0].getAttribute("aria-label"), "Narration: One two");
  assert.equal(f.second.left.children[0].getAttribute("aria-label"), "Stage direction: New empty row");
  const viewer = fixture();
  mountNarration(viewer.root, viewer.saved, "1280x800", narrationTemplate(new URLSearchParams()), { viewer: true });
  assert.equal(viewer.first.left.children[0].getAttribute("aria-label"), null);
});

test("DF-50: a writable session's narration is r36's editable textbox; directions and the read-only path stay read-only", () => {
  const f = fixture();
  f.saved.activeDraft.blocks[0].state = "active";
  mountNarration(f.root, f.saved, "1280x800", narrationTemplate(new URLSearchParams()), { editable: true });
  const prose = f.first.left.children[0], direction = f.second.left.children[0];
  assert.equal(prose.getAttribute("contenteditable"), "true");
  assert.equal(prose.getAttribute("role"), "textbox");
  assert.equal(prose.getAttribute("aria-multiline"), "true");
  assert.equal(prose.getAttribute("aria-label"), "Narration, editable: One two");
  assert.equal(prose.hasAttribute("aria-readonly"), false);
  assert.equal(prose.getAttribute("data-vera-spelling"), "narration");
  assert.equal(prose.spellcheck, false);
  assert.equal(direction.hasAttribute("data-vera-spelling"), false);
  // Stage-direction rows are not typed into here yet (edit_narration_text is narration only).
  assert.equal(direction.hasAttribute("contenteditable"), false);
  assert.equal(direction.getAttribute("aria-readonly"), "true");
  const plain = fixture();
  mount(plain);
  assert.equal(plain.first.left.children[0].hasAttribute("contenteditable"), false);
  assert.equal(plain.first.left.children[0].getAttribute("aria-readonly"), "true");
  assert.equal(plain.first.left.children[0].hasAttribute("data-vera-spelling"), false);
  const viewer = fixture();
  mountNarration(viewer.root, viewer.saved, "1280x800", narrationTemplate(new URLSearchParams()), { viewer: true, editable: true });
  assert.equal(viewer.first.left.children[0].hasAttribute("contenteditable"), false);
  assert.equal(viewer.first.left.children[0].hasAttribute("data-vera-spelling"), false);
});

test("DF-50: only active ordinary narration is editable (edit_narration_text refuses the rest)", () => {
  for (const [change, label] of [
    [row => { row.state = "active"; row.plainDirection = true; }, /^Stage direction: ./u],
    [row => { row.state = "excluded"; }, /^Narration: ./u],
  ]) {
    const f = fixture();
    change(f.saved.activeDraft.blocks[0]);
    mountNarration(f.root, f.saved, "1280x800", narrationTemplate(new URLSearchParams()), { editable: true });
    const prose = f.first.left.children[0];
    assert.equal(prose.hasAttribute("contenteditable"), false);
    assert.equal(prose.hasAttribute("data-vera-spelling"), false);
    assert.equal(prose.getAttribute("aria-readonly"), "true");
    assert.match(prose.getAttribute("aria-label"), label);
  }
});
