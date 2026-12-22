import assert from "node:assert/strict";
import { test } from "node:test";
import { createReturn, mountZ35, z35Templates, z35StyleStates } from "../../packages/project-service-host/browser/next/z35-visual-chrome.js";
import { PRESENTER } from "../../packages/project-service-host/browser/next/z30-on-camera.js";
import { insertCard, cardOwner } from "../../packages/project-service-host/browser/next/z20-card-order.js";
import { cases, rowOf } from "./z35-test-fixtures.mjs";

class Node {
  constructor(tag, attrs = {}) {
    this.tag = tag;
    this.attrs = attrs;
    this.nodes = [];
    this.ownerDocument = dom;
    this.style = {};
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
const select = role => z35Templates({ headerContext: { role } });
const mount = (f, templates = select("editor")) => mountZ35(f.root, f.saved, "1280x800", templates);

test("joins saved right cells; preserves sibling order, owned gap, occurrence and resize identity", () => {
  const f = fixture("repeated");
  const before = JSON.stringify(f.saved);
  const sibling = new Node("div");
  const later = f.row.primaryVisualSequence.slots[3];
  insertCard(f.first.right, f.saved, cardOwner(later.payload), later.id, sibling);
  const mounted = mount(f);
  const [one, two] = f.root.querySelectorAll("[data-z35-return]");
  const add = f.first.right.querySelector("[data-z35-addzone]");
  const [gap] = f.first.right.querySelectorAll("[data-z35-card-gap]");
  assert.deepEqual(f.first.right.children, [f.first.strip, one, gap, sibling, two, add]);
  assert.equal(gap.getAttribute("data-z35-card-gap"), sibling.getAttribute("data-next-card-slot"));
  assert.equal(one.getAttribute("data-z35-row"), f.row.id);
  assert.equal(one.getAttribute("data-z35-start"), "2");
  assert.equal(two.getAttribute("data-z35-start"), "4");
  assert.notEqual(one.getAttribute("data-z35-return"), two.getAttribute("data-z35-return"));
  assert.equal(one.children[0].getAttribute("data-z35-gap"), one.getAttribute("data-z35-return"));
  assert.equal(one.querySelectorAll("button").length, 2);
  assert.equal(one.querySelectorAll("button")[1].getAttribute("aria-pressed"), "true");
  assert.equal(add.querySelector("button").getAttribute("data-addvisual"), f.row.id);
  assert.equal(f.empty.right.querySelector("button").getAttribute("data-addvisual"), "wordless");
  assert.equal(f.other.right.querySelector("button"), null);
  assert.deepEqual(f.first.left.children, []);
  // Not wired yet: every control keeps r36's semantics and is marked for the hover/focus note.
  for (const button of f.root.querySelectorAll("button")) {
    assert.equal(button.getAttribute("type"), "button");
    assert.equal(button.getAttribute("aria-disabled"), null);
    assert.equal(button.getAttribute("data-z35-unwired"), "");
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

test("OC return chip binds r36's labels, presenter picture and framing from saved data", () => {
  const f = fixture();
  const mounted = mount(f);
  const chip = f.root.querySelector("[data-z35-return]");
  const [rail, thumb, label, group] = chip.children[1].children;
  assert.equal(chip.getAttribute("aria-label"), null);
  assert.equal(rail.children.length, 0);
  assert.equal(label.textContent, "↩ OC resumes");
  assert.equal(thumb.getAttribute("role"), "img");
  assert.equal(thumb.getAttribute("aria-label"), "Configured presenter, Tight framing");
  assert.equal(thumb.style.backgroundImage, 'url("' + PRESENTER.tight + '")');
  assert.equal(group.getAttribute("role"), "group");
  assert.equal(group.getAttribute("aria-label"), "Camera framing for “alpha beta gamma” On Camera resumes" +
    " — picture only, the presenter recording and dialogue continue");
  const [wide, tight] = group.children;
  assert.deepEqual([wide.getAttribute("aria-label"), wide.textContent, wide.getAttribute("aria-pressed"),
    wide.getAttribute("tabindex")], ["Wide", "Wide", "false", "-1"]);
  assert.deepEqual([tight.getAttribute("aria-label"), tight.textContent, tight.getAttribute("aria-pressed"),
    tight.getAttribute("tabindex")], ["Tight", "✓ Tight", "true", "0"]);
  assert.equal(wide.getAttribute("data-frame"), f.row.id + ":" + chip.getAttribute("data-z35-slot") + ":returnFrame:wide");
  const button = f.first.right.querySelector("[data-z35-addzone]").querySelector("button");
  assert.equal(button.getAttribute("aria-label"), "Add a visual to “alpha beta gamma”. Opens the visual types, Footage first");
  assert.equal(button.getAttribute("aria-haspopup"), "menu");
  assert.equal(button.getAttribute("tabindex"), null);
  assert.equal(button.textContent, "+ Visual");
  mounted.dispose();
});

test("viewer and unknown roles get no editing chrome; only the real role chooses it", () => {
  for (const role of ["viewer", "researcher", null, undefined, "unknown"]) {
    const f = fixture();
    const mounted = mount(f, select(role));
    assert.equal(f.root.querySelectorAll("button").length, 0);
    assert.equal(f.root.querySelector("[data-z35-return]").getAttribute("data-df-lift"), "z35-return-viewer");
    const chip = f.root.querySelector("[data-z35-return]");
    assert.match(chip.textContent, /↩ OC resumesFraming:Tight/);
    assert.equal(chip.children[1].children[1].getAttribute("aria-label"), "Configured presenter, Tight framing");
    const zones = f.root.querySelectorAll("[data-z35-addzone]");
    assert.equal(zones.length, 2);
    assert.deepEqual(z35StyleStates(select(role)).map(template => template.name), ["z35-return-viewer", "z35-addzone-viewer"]);
    for (const viewport of ["1280x800", "1024x768"]) {
      mounted.resize(viewport);
      for (const [node, template] of [[chip, "z35-return-viewer"], ...zones.map(zone => [zone, "z35-addzone-viewer"])]) {
        assert.equal(node.getAttribute("data-df-lift"), template);
        assert.equal(node.getAttribute("data-df-variant"), viewport);
        for (const selector of ["button", "a", "input", "select", "textarea", "[tabindex]", "[contenteditable]", "[data-addvisual]", "[data-frame]"]) {
          assert.equal(node.querySelectorAll(selector).length, 0, role + ": " + selector);
          if (selector.startsWith("[")) assert.equal(node.hasAttribute(selector.slice(1, -1)), false);
        }
      }
      assert.equal(f.root.querySelector("[data-z35-return]"), chip);
      assert.deepEqual(f.root.querySelectorAll("[data-z35-addzone]"), zones);
    }
    mounted.dispose();
  }
  const f = fixture();
  const templates = select("producer");
  assert.deepEqual(z35StyleStates(templates).map(template => template.name), ["z35-return-default", "z35-addzone-default"]);
  const mounted = mount(f, templates);
  assert.equal(f.first.right.querySelector("[data-z35-addzone]").getAttribute("data-df-lift"), "z35-addzone-default");
  mounted.dispose();
  assert.equal(select("editor").add.name, "z35-addzone-default");
});

test("non-camera return has r36's type name, ordinal and theme; wide uses saved framing", () => {
  const visual = fixture("visual");
  const mounted = mount(visual);
  const chip = visual.root.querySelector("[data-z35-return]");
  assert.equal(chip.children[1].children[1].textContent, "↩ Footage 1 resumes");
  // r36 draws no picture without the parent's image, and no framing for a non-camera parent.
  assert.equal(chip.querySelector("[role]"), null);
  assert.equal(chip.children[1].children.length, 3);
  assert.equal(chip.querySelectorAll("button").length, 0);
  assert.equal(chip.children[1].style.borderColor, "#6b98b5");
  assert.equal(chip.children[1].style.background, "#eef7fc");
  mounted.dispose();
  const wide = fixture();
  wide.row.primaryVisualSequence.slots[0].payload.framing = "wide";
  const next = mount(wide);
  const returned = wide.root.querySelector("[data-z35-return]");
  assert.equal(returned.getAttribute("data-z35-framing"), "wide");
  const [w, t] = returned.querySelectorAll("button");
  assert.deepEqual([w.getAttribute("aria-pressed"), w.getAttribute("tabindex"), w.textContent], ["true", "0", "✓ Wide"]);
  assert.deepEqual([t.getAttribute("aria-pressed"), t.getAttribute("tabindex"), t.textContent], ["false", "-1", "Tight"]);
  assert.equal(returned.children[1].children[1].getAttribute("aria-label"), "Configured presenter, Wide framing");
  assert.equal(returned.children[1].children[1].style.backgroundImage, 'url("' + PRESENTER.wide + '")');
  next.dispose();
});

test("r36's return names and themes for every visual type", () => {
  const unresolved = { kind: "visual", pictureKind: "unresolved_visual" };
  const wanted = wantedPictureKind => ({ kind: "unresolved_visual", wantedPictureKind });
  const pin = { researchProjectId: "project", clipId: "clip" };
  const cases = [
    [{ kind: "visual", pictureKind: "clip" }, "↩ Footage 2 resumes", "#6b98b5", "#eef7fc"],
    [{ kind: "visual", pictureKind: "image" }, "↩ Still Image 2 resumes", "#4f9aa3", "#ebf7f8"],
    [{ kind: "visual", pictureKind: "capture" }, "↩ Web Capture 2 resumes", "#4f9aa3", "#ebf7f8"],
    [{ kind: "visual", pictureKind: "graphic" }, "↩ Graphic 2 resumes", "#9879ad", "#f7f0fa"],
    [{ kind: "visual", pictureKind: "intentional_placeholder" }, "↩ Placeholder 2 resumes", "#8b929e", "#f5f6f7"],
    [{ kind: "visual", pictureKind: "unresolved_visual" }, "↩ Need to Find 2 resumes", "#8b929e", "#f5f6f7"],
    [{ ...unresolved, researchClip: pin }, "↩ Footage 2 resumes", "#6b98b5", "#eef7fc"],
    [{ ...unresolved, researchClip: pin, source: wanted("image") }, "↩ Footage 2 resumes", "#6b98b5", "#eef7fc"],
    [{ ...unresolved, researchClip: { researchProjectId: "project" }, source: wanted("image") }, "↩ Still Image 2 resumes", "#4f9aa3", "#ebf7f8"],
    [{ ...unresolved, researchClip: { ...pin, clipId: "" } }, "↩ Need to Find 2 resumes", "#8b929e", "#f5f6f7"],
    [{ ...unresolved, researchClip: { clipId: "clip" } }, "↩ Need to Find 2 resumes", "#8b929e", "#f5f6f7"],
    [{ ...unresolved, researchClip: { ...pin, researchProjectId: 7 } }, "↩ Need to Find 2 resumes", "#8b929e", "#f5f6f7"],
    [{ ...unresolved, source: wanted("image") }, "↩ Still Image 2 resumes", "#4f9aa3", "#ebf7f8"],
    [{ ...unresolved, source: wanted("capture") }, "↩ Web Capture 2 resumes", "#4f9aa3", "#ebf7f8"],
    [{ ...unresolved, source: wanted("clip") }, "↩ Visual 2 resumes", "#c9ab68", "#fff8e7"],
    [{ ...unresolved, source: wanted("constructor") }, "↩ Visual 2 resumes", "#c9ab68", "#fff8e7"],
    [{ kind: "visual", pictureKind: "image", researchQuotePicture: {} }, "↩ Visual 2 resumes", "#c9ab68", "#fff8e7"],
    [{ kind: "visual", pictureKind: "constructor" }, "↩ Visual 2 resumes", "#c9ab68", "#fff8e7"],
    [{ kind: "undefined" }, "↩ Undefined 2 resumes", "#c9cdd3", "#f5f6f7"],
    [{ kind: "visual", pictureKind: "wall_of_text" }, "↩ Visual 2 resumes", "#c9ab68", "#fff8e7"],
  ];
  for (const [payload, text, border, wash] of cases) {
    const chip = createReturn(dom, "1280x800", { key: "k", rowId: "r", slotId: "s", start: 1, end: 2,
      kind: payload.kind === "undefined" ? "undefined" : "visual", framing: null, humanOrdinal: 2, payload },
    select("editor"), "row");
    assert.equal(chip.children[1].children[1].textContent, text);
    assert.deepEqual([chip.children[1].style.borderColor, chip.children[1].style.background], [border, wash]);
  }
  const unnumbered = createReturn(dom, "1280x800", { key: "k", rowId: "r", slotId: "s", start: 1, end: 2,
    kind: "visual", framing: null, humanOrdinal: null, payload: { kind: "visual", pictureKind: "clip" } }, select("editor"), "row");
  assert.equal(unnumbered.children[1].children[1].textContent, "↩ Footage  resumes");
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
