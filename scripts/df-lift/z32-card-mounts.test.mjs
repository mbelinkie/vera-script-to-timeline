import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { mountZ32Cards } from "../../packages/project-service-host/browser/next/z32-card-mounts.js";
import { createZ20Block } from "../../packages/project-service-host/browser/next/z20-row-frame.js";
import region from "../../packages/project-service-host/browser/next/72-z32-cards.region.js";
import { bracketEndpoints } from "../../packages/project-service-host/browser/next/z22-data.js";
import { z32Rows } from "../../packages/project-service-host/browser/next/z32-card-model.js";
import { z32Template } from "../../packages/project-service-host/browser/next/z32-card-renderer.js";

class Element {
  constructor(document, tag) { this.ownerDocument = document; this.tag = tag; this.localName = tag; this.attrs = {}; this.nodes = []; this.style = { setProperty() {} }; }
  get children() { return this.nodes.filter(n => n instanceof Element); }
  get nextElementSibling() {
    if (!this.parent) return null;
    const siblings = this.parent.children;
    return siblings[siblings.indexOf(this) + 1] ?? null;
  }
  setAttribute(key, value) { this.attrs[key] = value; }
  getAttribute(key) { return this.attrs[key] ?? null; }
  removeAttribute(key) { delete this.attrs[key]; }
  insertBefore(child, before) {
    child.parent = this;
    this.nodes.splice(before ? this.nodes.indexOf(before) : this.nodes.length, 0, child);
  }
  matches(selector) {
    const attr = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(selector);
    if (attr) return this.hasAttribute(attr[1]) && (attr[2] === undefined || this.getAttribute(attr[1]) === attr[2]);
    const cls = /^\.([\w-]+)(:hover)?$/.exec(selector);
    assert.ok(cls, selector);
    if (!(this.className ?? this.getAttribute("class") ?? "").split(/\s+/).includes(cls[1])) return false;
    if (!cls[2]) return true;
    for (let node = this.ownerDocument.hovered; node instanceof Element; node = node.parent) {
      if (node === this) return true;
    }
    return false;
  }
  closest(selector) {
    return this.matches(selector) ? this : this.parent instanceof Element ? this.parent.closest(selector) : null;
  }
  addEventListener() {}
  querySelectorAll(selector) {
    const tags = selector.split(", ");
    return this.children.flatMap(child => [...(tags.includes(child.tag) ? [child] : []), ...child.querySelectorAll(selector)]);
  }
  hasAttribute(key) { return Object.hasOwn(this.attrs, key); }
  append(...children) {
    for (const child of children) {
      child.parent = this;
      this.nodes.push(child);
    }
  }
  replaceWith(node) {
    node.parent = this.parent;
    this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1, node);
    this.parent = null;
  }
  remove() {
    if (this.parent) { this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1); this.parent = null; }
  }
  querySelector(selector) {
    for (const child of this.children) {
      if (child.matches(selector)) return child;
      const found = child.querySelector(selector);
      if (found) return found;
    }
    return null;
  }
}
const listeners = new Map();
const document = { baseURI: "http://localhost/next/",
  createElement: tag => new Element(document, tag),
  createElementNS: (_, tag) => new Element(document, tag), createTextNode: text => ({ text }),
  addEventListener: (type, listener) => listeners.set(type, [...(listeners.get(type) ?? []), listener]),
  removeEventListener: (type, listener) => listeners.set(type, (listeners.get(type) ?? []).filter(l => l !== listener)) };
const fire = (type, target) => {
  if (type === "pointerover") document.hovered = target;
  for (const listener of listeners.get(type) ?? []) listener({ type, target });
};
const still = payloadId => ({ kind: "visual", payloadId, pictureKind: "image",
  source: { kind: "media_reference", mediaReferenceId: "same-source" }, researchStill: { title: "Same still" } });
const visual = (payloadId, pictureKind, source) => ({ kind: "visual", payloadId, pictureKind, source });
const slot = (id, payload) => ({ kind: "content", id, payload });
function fixture() {
  const saved = { activeDraft: { blocks: [
    { type: "narration", id: "r1", primaryVisualSequence: { slots: [
      slot("s1", still("p1")), slot("oc", {kind:"on_camera"}), slot("s2", still("p2")),
      slot("capture", visual("p3", "capture", {kind:"capture_revision",captureId:"c",revisionId:"v"})),
      slot("placeholder", visual("p4", "intentional_placeholder", {kind:"intentional_placeholder",text:"literal"})),
      slot("need", visual("p5", "unresolved_visual", {kind:"unresolved_visual",description:"search"})),
      slot("undefined", {kind:"undefined",payloadId:"p6"}),
    ] }, unattachedVisuals:[{slotId:"waiting",payload:visual("p7","unresolved_visual",{kind:"unresolved_visual",wantedPictureKind:"image"})}] },
    { type: "visual_only", id: "r2", payload: still("p8") },
  ] } };
  const root = new Element(document, "div"); root.id = "z20-script";
  // Deliberately different DOM order: joins must use the row identity.
  for (const b of [...saved.activeDraft.blocks].reverse()) {
    root.append(createZ20Block(document, { id:b.id, type:b.type, kind:"row", label:b.id, sectionId:null }, "1280x800"));
  }
  const r1 = root.children[1], r2 = root.children[0];
  const sibling = new Element(document,"div"); sibling.setAttribute("data-sibling", "1");
  r1.children[1].append(sibling);
  return {root,saved,r1,r2,sibling};
}
const cards = right => right.children.filter(el => el.hasAttribute("data-z32-occurrence"));
test("mount joins exact saved rows, preserves siblings, all kinds, identity through resize and cleanup", () => {
  const {root,saved,r1,r2,sibling} = fixture();
  const before = JSON.stringify(saved);
  const mounted = mountZ32Cards(root,saved,"1280x800","producer");
  const right = r1.children[1], other = r2.children[1];
  assert.equal(right.children[1], sibling);
  assert.equal(right.children[0].getAttribute("data-rowstrip"), "r1");
  assert.deepEqual(cards(right).map(el=>el.getAttribute("data-z32-occurrence")), ["s1","s2","capture","placeholder","need","undefined","waiting"]);
  assert.deepEqual(cards(other).map(el=>el.getAttribute("data-z32-occurrence")), ["p8"]);
  assert.equal(cards(r1.children[0]).length,0);
  const all = [...cards(right),...cards(other)];
  assert.equal(new Set(all.map(el=>el.getAttribute("data-z32-payload"))).size, 8);
  assert.throws(()=>mountZ32Cards(root,saved,"1280x800","producer"), /already populated/);
  mounted.resize("1024x768");
  assert.deepEqual([...cards(right),...cards(other)],all);
  assert.ok(all.every(el=>el.getAttribute("data-df-variant")==="1024x768"));
  mounted.resize("1280x800");
  assert.ok(all.every(el=>el.getAttribute("data-df-variant")==="1280x800"));
  assert.throws(()=>mounted.resize("bad"), /Unsupported/);
  mounted.dispose(); mounted.dispose();
  assert.equal(right.children.length,2);
  assert.equal(right.children[1],sibling);
  assert.equal(other.children.length,1);
  assert.equal(JSON.stringify(saved),before);
});
test("preflight rejects missing/mismatched or duplicate joins before publishing any cards", () => {
  for (const mutate of [
    ({r1})=>r1.remove(),
    ({r1})=>r1.children[1].setAttribute("data-rowid","wrong"),
    ({r2})=>r2.children[0].setAttribute("data-leftcell","wrong"),
    ({r1})=>r1.children[1].children[0].setAttribute("data-rowstrip","wrong"),
    ({r2})=>r2.setAttribute("data-z20-block","r1"),
  ]) {
    const f=fixture(); mutate(f);
    assert.throws(()=>mountZ32Cards(f.root,f.saved,"1280x800","producer"), /Z32|Z20/);
    assert.equal(f.root.querySelector("[data-z32-occurrence]"),null);
  }
});
test("rollback removes owned mounts after publication error without disturbing siblings", () => {
  const f=fixture();
  f.r2.children[1].append=()=>{throw Error("append failed");};
  assert.throws(()=>mountZ32Cards(f.root,f.saved,"1280x800","producer"), /append failed/);
  assert.equal(f.root.querySelector("[data-z32-occurrence]"),null);
  assert.equal(f.r1.children[1].children[1],f.sibling);
});
test("responsive template trees and slots agree, family delta selected only by authorized role", () => {
  const {saved}=fixture();
  for (const role of ["producer","editor","viewer","researcher",null,"unknown"]) {
    const ctx={savedProject:{head:{document:saved},headerContext:{role}}};
    const templates=region.styleStates(ctx);
    assert.deepEqual(templates.map(t=>t.name), [["producer","editor"].includes(role)?"z32-still-default":"z32-still-viewer"]);
    for(const card of z32Rows(saved).flatMap(r=>r.cards)) {
      const t=z32Template(card,role);
      assert.deepEqual(t.variants["1280x800"].tree,t.variants["1024x768"].tree);
      assert.deepEqual(t.variants["1280x800"].slots,t.variants["1024x768"].slots);
    }
  }
});

test("Reselect range shows on exact word-anchored Still cards, never waiting or read-only", () => {
  const saved = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")).document;
  const row = saved.activeDraft.blocks[0], [parent, child] = row.primaryVisualSequence.slots;
  parent.payload.pictureKind = "image";
  child.payload = { ...parent.payload, payloadId: "00000000-0000-4000-8000-000000000099", pictureKind: "image" };
  saved.activeDraft.blocks = [row];
  const root = new Element(document, "div"); root.id = "z20-script";
  const band = createZ20Block(document, { id: row.id, type: "narration", kind: "row", label: row.text, sectionId: null }, "1280x800");
  root.append(band);
  const mounted = mountZ32Cards(root, saved, "1280x800", "producer");
  const [s1, s2] = cards(band.children[1]);
  const reselect = () => root.querySelectorAll("button").filter(b => b.hasAttribute("data-reselect"));
  assert.equal(reselect().length, 0);
  fire("pointerover", s1.children[0]);
  assert.equal(reselect().length, 1);
  const [button] = reselect();
  assert.equal(s1.children[1], button);
  assert.equal(button.getAttribute("data-reselect"), parent.id);
  assert.equal(button.getAttribute("aria-pressed"), "false");
  assert.equal(button.getAttribute("aria-label"), "Reselect the words this still image covers in “alpha beta gamma”");
  assert.equal(button.getAttribute("data-z32-unwired"), null);
  assert.equal(button.getAttribute("data-df-lift"), "z32-reselect");
  fire("pointerover", s1);
  assert.equal(reselect().length, 1);
  fire("focusin", s2);
  assert.deepEqual(reselect().map(b => b.getAttribute("data-reselect")), [child.id]);
  assert.equal(s1.children.length, 2);
  fire("pointerover", band.children[0]);
  assert.equal(reselect().length, 0);
  fire("focusin", s2);
  mounted.resize("1024x768");
  assert.equal(reselect()[0].getAttribute("data-df-variant"), "1024x768");
  mounted.dispose();
  assert.equal(reselect().length, 0);
  assert.ok([...listeners.values()].every(list => list.length === 0));
  for (const [role, writable] of [["viewer", true], ["editor", false]]) {
    const viewer = mountZ32Cards(root, saved, "1280x800", role, writable);
    fire("focusin", cards(band.children[1])[0]);
    assert.equal(reselect().length, 0);
    viewer.dispose();
  }
  const invalid = fixture();
  invalid.saved.activeDraft.blocks[0].text = "Unanchored narration";
  const inert = mountZ32Cards(invalid.root, invalid.saved, "1280x800", "producer");
  fire("focusin", cards(invalid.r1.children[1])[0]);
  assert.equal(invalid.root.querySelectorAll("button").filter(b => b.hasAttribute("data-reselect")).length, 0);
  inert.dispose();
});

test("Reselect does not shift a pressed Research still credit label, but normal card focus and hover still work", () => {
  const saved = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")).document;
  const row = saved.activeDraft.blocks[0], [parent, child] = row.primaryVisualSequence.slots;
  parent.payload = { ...parent.payload, pictureKind: "image", researchStill: { title: "Still", credit: "Synthetic credit" } };
  child.payload = { ...parent.payload, payloadId: "00000000-0000-4000-8000-000000000099" };
  saved.activeDraft.blocks = [row];
  const root = new Element(document, "div"); root.id = "z20-script";
  const band = createZ20Block(document, { id: row.id, type: "narration", kind: "row", label: row.text, sectionId: null }, "1280x800");
  root.append(band);
  const mounted = mountZ32Cards(root, saved, "1280x800", "producer", true, { writable: true });
  try {
    const [first, second] = cards(band.children[1]);
    const label = first.nextElementSibling;
    assert.ok(label?.matches(".z32-still-credit"));
    assert.equal(first.querySelector(".z32-still-credit"), null);
    const input = label.querySelector("[data-still-credit]");
    assert.ok(input);
    assert.equal(input.disabled, false);
    const shown = () => root.querySelectorAll("button").filter(b => b.hasAttribute("data-reselect"));
    fire("pointerover", band.children[0]);
    fire("pointerover", label);
    assert.equal(shown().length, 0, "entering the credit label must not insert a button");
    fire("focusin", first);
    assert.equal(shown().length, 0, "parent card focus while the label is hovered must not insert a button");
    fire("pointerover", input);
    fire("focusin", first);
    assert.equal(shown().length, 0, "hover on a label descendant also protects parent focus");
    fire("pointerover", band.children[0]);
    fire("focusin", first);
    assert.equal(shown()[0]?.getAttribute("data-reselect"), parent.id, "ordinary card focus still inserts the button");
    const [button] = shown();
    assert.ok(second.nextElementSibling?.matches(".z32-still-credit"));
    fire("pointerover", second.nextElementSibling);
    fire("focusin", second);
    assert.deepEqual(shown(), [button], "credit gesture must not move an existing button between cards");
    fire("pointerover", second.children[0]);
    assert.deepEqual(shown().map(b => b.getAttribute("data-reselect")), [child.id]);
  } finally {
    mounted.dispose();
    document.hovered = null;
  }
});

test("Reselect range never shows on Web Capture, placeholder, need-to-find, undefined, waiting, wordless or standalone cards", () => {
  const saved = JSON.parse(readFileSync(new URL("../../tests/data/authoring_v2/issue_173/compiler/root-child-overlay-return.input.golden.json", import.meta.url), "utf8")).document;
  const row = saved.activeDraft.blocks[0], [parent, child] = row.primaryVisualSequence.slots;
  // Saved ids are UUIDs; a row with any other id has no brackets and would refuse Reselect for the wrong reason.
  const id = n => "00000000-0000-4000-8000-0000000009" + n;
  parent.payload.pictureKind = "image";
  const wordless = JSON.parse(JSON.stringify(row));
  Object.assign(wordless, { id: id("01"), text: "", tokens: [] });
  wordless.primaryVisualSequence.slots = [{ ...parent, id: id("02"), payload: still(id("03")) }];
  row.unattachedVisuals = [{ slotId: id("04"), payload: still(id("05")) }];
  saved.activeDraft.blocks = [row, wordless, { type: "visual_only", id: id("06"), payload: still(id("07")) }];
  const mount = payload => {
    child.payload = payload;
    const root = new Element(document, "div"); root.id = "z20-script";
    for (const b of saved.activeDraft.blocks) {
      root.append(createZ20Block(document, { id: b.id, type: b.type, kind: "row", label: b.id, sectionId: null }, "1280x800"));
    }
    const mounted = mountZ32Cards(root, saved, "1280x800", "producer");
    const card = slotId => root.children.flatMap(band => cards(band.children[1])).find(el => el.getAttribute("data-z32-occurrence") === slotId);
    const shown = slotId => {
      assert.ok(card(slotId), slotId + " card is mounted");
      fire("pointerover", card(slotId));
      return root.querySelectorAll("button").filter(b => b.hasAttribute("data-reselect")).length;
    };
    return { mounted, shown };
  };
  // Control: the same words and slot do offer it when the card is a Still, so each refusal below is about the card.
  const control = mount(still(id("08")));
  assert.equal(control.shown(child.id), 1);
  for (const other of [id("04"), id("02"), id("07")]) {
    assert.equal(control.shown(parent.id), 1);
    assert.equal(control.shown(other), 0, other);
  }
  control.mounted.dispose();
  for (const payload of [
    visual(id("08"), "capture", { kind: "capture_revision", captureId: "c", revisionId: "v" }),
    visual(id("08"), "intentional_placeholder", { kind: "intentional_placeholder", text: "literal" }),
    visual(id("08"), "unresolved_visual", { kind: "unresolved_visual", description: "search" }),
    { kind: "undefined", payloadId: id("08") },
  ]) {
    const { mounted, shown } = mount(payload);
    assert.equal(shown(parent.id), 1);
    assert.ok(bracketEndpoints(row).some(b => b.slotId === child.id), "the refused card has its own words");
    assert.equal(shown(child.id), 0, payload.pictureKind ?? payload.kind);
    mounted.dispose();
  }
});
