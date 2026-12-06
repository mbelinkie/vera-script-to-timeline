import assert from "node:assert/strict";
import { test } from "node:test";
import { mountZ35, z35Templates, z35StyleStates } from "../../packages/project-service-host/browser/next/z35-visual-chrome.js";
import { cases, rowOf } from "./z35-test-fixtures.mjs";

class Node {
  constructor(tag, attrs = {}) {
    this.tag = tag;
    this.attrs = attrs;
    this.nodes = [];
    this.ownerDocument = dom;
  }
  get children() { return this.nodes.filter(node => node.tag !== "#text"); }
  get textContent() { return this.text ?? this.nodes.map(node => node.textContent).join(""); }
  setAttribute(name, value) { this.attrs[name] = value; }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  removeAttribute(name) { delete this.attrs[name]; }
  append(...nodes) { for (const node of nodes) this.insertBefore(node, null); }
  insertBefore(node, next) {
    node.remove();
    node.parent = this;
    this.nodes.splice(next ? this.nodes.indexOf(next) : this.nodes.length, 0, node);
  }
  remove() {
    if (this.parent) this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1);
    this.parent = undefined;
  }
  querySelectorAll(selector) {
    const match = node => selector.startsWith("[") ? node.hasAttribute(selector.slice(1, -1)) : node.tag === selector;
    return this.children.flatMap(child => [...(match(child) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] ?? null; }
}
const dom = {
  createElementNS: (_, tag) => new Node(tag),
  createTextNode: text => Object.assign(new Node("#text"), { text }),
};

function fixture(name = "tight") {
  const saved = cases()[name], row = rowOf(saved);
  const wordless = { type: "visual_only", id: "wordless" }, note = { type: "note_draft", id: "note" };
  saved.activeDraft.blocks.push(wordless, note);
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
  const first = block(row), empty = block(wordless), other = block(note);
  root.append(other.node, empty.node, first.node); // deliberately out of saved order
  return { root, saved, first, empty, other, row };
}
const select = (role, query = "") => z35Templates({ headerContext: { role } }, new URLSearchParams(query));
const mount = (f, templates = select("editor")) => mountZ35(f.root, f.saved, "1280x800", templates);

test("joins saved right cells; preserves sibling order, owned gap, occurrence and resize identity", () => {
  const f = fixture("repeated");
  const before = JSON.stringify(f.saved);
  const sibling = new Node("div", { "data-start-token-index": "3" });
  f.first.right.append(sibling);
  const mounted = mount(f);
  const [one, two] = f.root.querySelectorAll("[data-z35-return]");
  const add = f.first.right.querySelector("[data-z35-addzone]");
  assert.deepEqual(f.first.right.children, [f.first.strip, one, sibling, two, add]);
  assert.equal(one.getAttribute("data-z35-row"), f.row.id);
  assert.equal(one.getAttribute("data-z35-start"), "2");
  assert.equal(two.getAttribute("data-z35-start"), "4");
  assert.notEqual(one.getAttribute("data-z35-return"), two.getAttribute("data-z35-return"));
  assert.equal(one.children[0].getAttribute("data-z35-gap"), one.getAttribute("data-z35-return"));
  assert.equal(one.querySelectorAll("button").length, 2);
  assert.equal(one.querySelectorAll("button")[1].getAttribute("aria-pressed"), "true");
  assert.equal(one.children[1].children[1].getAttribute("role"), null);
  assert.equal(add.querySelector("button").getAttribute("data-addvisual"), f.row.id);
  assert.equal(f.empty.right.querySelector("button").getAttribute("data-addvisual"), "wordless");
  assert.equal(f.other.right.querySelector("button"), null);
  assert.deepEqual(f.first.left.children, []);
  for (const button of f.root.querySelectorAll("button")) {
    assert.equal(button.getAttribute("type"), "button");
    assert.equal(button.getAttribute("aria-disabled"), "true");
    assert.equal(button.getAttribute("tabindex"), "-1");
    assert.equal(button.getAttribute("aria-haspopup"), null);
  }
  mounted.resize("1024x768");
  assert.equal(one.getAttribute("data-df-variant"), "1024x768");
  assert.equal(add.getAttribute("data-df-variant"), "1024x768");
  assert.equal(f.first.right.children[1], one);
  assert.throws(() => mount(f), /already populated/);
  mounted.dispose();
  mounted.dispose();
  assert.deepEqual(f.first.right.children, [f.first.strip, sibling]);
  assert.deepEqual(f.empty.right.children, [f.empty.strip]);
  assert.equal(JSON.stringify(f.saved), before);
});

test("authoritative viewer and unknown roles cannot acquire editing chrome by query", () => {
  for (const [role, query] of [["viewer", "z35-state=add-visual"], [null, "z35-state=add-visual"], ["producer", "z35-state=viewer"]]) {
    const f = fixture();
    const mounted = mount(f, select(role, query));
    assert.equal(f.root.querySelectorAll("button").length, 0);
    assert.equal(f.root.querySelector("[data-z35-return]").getAttribute("data-df-lift"), "z35-return-viewer");
    assert.match(f.root.querySelector("[data-z35-return]").textContent, /Framing:Tight/);
    assert.equal(f.root.querySelectorAll("[data-z35-addzone]").length, 2);
    mounted.dispose();
  }
  const f = fixture();
  const templates = select("producer", "z35-state=add-visual&z35-row=" + f.row.id);
  assert.deepEqual(z35StyleStates(templates).map(template => template.name),
    ["z35-return-default", "z35-addzone-default", "z35-addzone-add-visual"]);
  const mounted = mount(f, templates);
  assert.equal(f.first.right.querySelector("[data-z35-addzone]").getAttribute("data-df-lift"), "z35-addzone-add-visual");
  assert.equal(f.empty.right.querySelector("[data-z35-addzone]").getAttribute("data-df-lift"), "z35-addzone-default");
  mounted.dispose();
  assert.equal(select("editor").add.name, "z35-addzone-default");
});

test("non-camera return has ordinal and no camera framing controls; wide uses saved framing", () => {
  const visual = fixture("visual");
  const mounted = mount(visual);
  const chip = visual.root.querySelector("[data-z35-return]");
  assert.match(chip.textContent, /FOOTAGE 1 RESUMES/);
  assert.equal(chip.querySelectorAll("button").length, 0);
  mounted.dispose();
  const wide = fixture();
  wide.row.primaryVisualSequence.slots[0].payload.framing = "wide";
  const next = mount(wide);
  const returned = wide.root.querySelector("[data-z35-return]");
  assert.equal(returned.getAttribute("data-z35-framing"), "wide");
  assert.equal(returned.querySelectorAll("button")[0].getAttribute("aria-pressed"), "true");
  assert.equal(returned.querySelectorAll("button")[1].getAttribute("aria-pressed"), "false");
  assert.match(returned.textContent, /✓ WIDE/);
  next.dispose();
});

test("invalid joins and foreign addzone collisions fail without partial publication", () => {
  for (const corrupt of [
    f => f.saved.activeDraft.blocks.push(f.row),
    f => f.empty.node.remove(),
    f => f.empty.node.setAttribute("data-z20-block", f.row.id),
    f => f.first.right.setAttribute("data-rowid", "foreign"),
    f => f.first.left.setAttribute("data-leftcell", "foreign"),
    f => f.empty.node.setAttribute("data-z20-row-kind", "narration"),
    f => f.empty.strip.setAttribute("data-rowstrip", "foreign"),
    f => f.first.right.append(new Node("div", { "data-addzone": "foreign" })),
  ]) {
    const f = fixture();
    corrupt(f);
    assert.throws(() => mount(f), /identity|slot|strip|collision/);
    assert.equal(f.root.querySelector("[data-z35-return]"), null);
    assert.equal(f.root.querySelector("[data-z35-addzone]"), null);
  }
});

test("failed publication rolls back earlier nodes; empty saved document is valid", () => {
  const f = fixture();
  f.empty.right.append = () => { throw Error("append failed"); };
  assert.throws(() => mount(f), /append failed/);
  assert.deepEqual(f.first.right.children, [f.first.strip]);
  const root = Object.assign(new Node("div"), { id: "z20-script" });
  const empty = mountZ35(root, { activeDraft: { blocks: [] } }, "1280x800", select("editor"));
  empty.resize("1024x768");
  empty.dispose();
  assert.deepEqual(root.children, []);
});
