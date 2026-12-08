import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile, readdir } from "node:fs/promises";
import * as populated from "../../packages/project-service-host/browser/next/z44-stash-populated.generated.js";
import * as empty from "../../packages/project-service-host/browser/next/z44-stash-empty.generated.js";
import { z44Elements, z44Part, z44Template, renderZ44Shell } from "../../packages/project-service-host/browser/next/z44-stash.js";
import region from "../../packages/project-service-host/browser/next/98-z44-stash.region.js";
import { orderedStyles } from "../../packages/project-service-host/browser/next/region-runtime.js";
import { assertSeedOwners } from "./seed-dispatch.mjs";

class Element {
  constructor(tag, text = "") { this.tag = tag; this.text = text; this.nodes = []; this.attrs = {}; }
  get textContent() { return this.text + this.nodes.map(child => child.textContent).join(""); }
  setAttribute(name, value) { this.attrs[name] = String(value); }
  getAttribute(name) { return this.attrs[name] ?? null; }
  hasAttribute(name) { return Object.hasOwn(this.attrs, name); }
  removeAttribute(name) { delete this.attrs[name]; }
  append(...nodes) { for (const node of nodes) { node.remove(); node.parent = this; this.nodes.push(node); } }
  remove() { if (this.parent) { this.parent.nodes.splice(this.parent.nodes.indexOf(this), 1); this.parent = undefined; } }
  querySelectorAll(selector) {
    const match = node => selector.startsWith("[") ? node.hasAttribute(selector.slice(1, -1)) : node.tag === selector;
    return this.nodes.flatMap(node => [...(match(node) ? [node] : []), ...node.querySelectorAll(selector)]);
  }
}
const dom = {
  createElementNS: (_, tag) => new Element(tag),
  createTextNode: text => new Element("#text", text),
};
const receipt = (rows = [], role = "producer") => ({
  headerContext: { role },
  head: { document: { schemaVersion: "script-document/v2", stash: rows.length ? [{ rows }] : [] } },
});
const rows = [{ id: "saved-first" }, { id: "saved-second" }];
const sizes = ["1280x800", "1024x768"];

test("both settled family variants expose full reusable control, tree, section and row parts", () => {
  for (const viewport of sizes) {
    for (const template of [populated, empty]) {
      assert.equal(template.family, "z44-stash");
      assert.equal(template.styleFiles.base, "z44-stash-base.generated.css");
      assert.equal(z44Part(template, viewport, "data-cmt-stash").path, "0");
      assert.ok(z44Part(template, viewport, "data-stashctl").path);
      assert.ok(z44Part(template, viewport, "data-tree").path);
      for (const marker of ["data-breakdown", "data-addnote", "data-addnotemenu", "data-addsec", "data-hidedone", "data-strel"]) {
        assert.ok(z44Part(template, viewport, marker));
      }
    }
    const tree = z44Part(populated, viewport, "data-tree");
    const nodes = z44Elements(tree);
    const withMarker = marker => nodes.filter(node => Object.hasOwn(node.attrs ?? {}, marker));
    assert.equal(withMarker("data-block").length, 3);
    assert.equal(withMarker("data-sitem").length, 7);
    assert.equal(withMarker("data-foot").length, 1);
    assert.equal(withMarker("data-clipopen").length, 2);
    assert.equal(withMarker("data-unavail").length, 1);
    assert.equal(z44Elements(z44Part(empty, viewport, "data-tree")).length, 1);
    assert.ok(z44Part(empty, viewport, "data-empty"));
  }
});

test("shell binds actual count or true empty state, not prototype data; controls are inert", () => {
  for (const viewport of sizes) {
    const saved = receipt(rows);
    const original = JSON.stringify(saved);
    assert.equal(z44Template(saved, "stash"), populated);
    const root = renderZ44Shell(dom, viewport, saved, populated);
    assert.equal(root.getAttribute("data-df-variant"), viewport);
    assert.equal(root.querySelectorAll("[data-breakdown]")[0].textContent, "2 items");
    assert.equal(root.querySelectorAll("[data-empty]").length, 0);
    assert.equal(root.querySelectorAll("[data-sitem]").length, 0, "phase one does not mount design sample items");
    assert.equal(root.querySelectorAll("[data-tree]")[0].getAttribute("role"), "tree");
    for (const button of root.querySelectorAll("button")) {
      assert.equal(button.getAttribute("type"), "button");
      assert.equal(button.getAttribute("aria-disabled"), "true");
      assert.equal(button.getAttribute("tabindex"), "-1");
      assert.equal(button.getAttribute("aria-haspopup"), null);
    }
    for (const input of root.querySelectorAll("input")) {
      assert.equal(input.getAttribute("disabled"), "");
      assert.equal(input.getAttribute("tabindex"), "-1");
    }
    const slider = root.querySelectorAll("[data-strel]")[0];
    assert.equal(slider.getAttribute("type"), "range");
    assert.equal(slider.value, "100");
    assert.equal(root.querySelectorAll("[data-hidedone]")[0].checked, false);
    assert.equal(JSON.stringify(saved), original);
    const genuineEmpty = receipt();
    assert.equal(z44Template(genuineEmpty, "stash"), empty);
    const emptyRoot = renderZ44Shell(dom, viewport, genuineEmpty, empty);
    assert.equal(emptyRoot.querySelectorAll("[data-breakdown]")[0].textContent, "Nothing in Stash");
    assert.match(emptyRoot.querySelectorAll("[data-empty]")[0].textContent, /^Stash is empty/);
  }
  assert.equal(z44Template(receipt(rows), "default"), null);
  assert.equal(z44Template(receipt(rows), "comments"), null);
  assert.equal(z44Template(receipt(rows, "viewer"), "stash"), null);
  assert.equal(z44Template(null, "stash"), null);
  assert.equal(z44Template(receipt([{ id: "duplicate" }, { id: "duplicate" }]), "stash"), null);
});

test("descriptor owns only its mounted root; resize follows sidePanel and cleanup preserves siblings", async () => {
  const first = new Element("aside");
  const sibling = new Element("div");
  first.append(sibling);
  let slot = first, viewport = sizes[0], resize, cleanup;
  const savedProject = receipt(rows);
  const ctx = { document: dom, savedProject, params: new URLSearchParams("z11-state=stash"),
    viewport: () => viewport, requireSlot(name) { assert.equal(name, "sidePanel"); return slot; },
    onResize(fn) { resize = fn; }, defer(fn) { cleanup = fn; } };
  assert.equal(region.styleOrder, 144);
  assert.deepEqual(orderedStyles([region]), ["z44-stash-base.generated.css"]);
  assert.deepEqual(region.styleStates(ctx), [populated]);
  region.mount(ctx);
  const oldRoot = first.nodes[1];
  assert.deepEqual(first.nodes, [sibling, oldRoot]);
  slot = new Element("aside");
  slot.append(...first.nodes.slice());
  viewport = sizes[1];
  resize();
  assert.equal(slot.nodes[0], sibling);
  assert.equal(slot.nodes.length, 2);
  assert.notEqual(slot.nodes[1], oldRoot);
  assert.equal(slot.nodes[1].getAttribute("data-df-variant"), viewport);
  cleanup();
  assert.deepEqual(slot.nodes, [sibling]);
  const pending = JSON.parse(await readFile(new URL("../../design/fidelity/regions/z44.json", import.meta.url), "utf8"));
  assert.equal(pending.schemaVersion, 1);
  assert.equal(pending.regions.length, 5);
  for (const item of pending.regions) {
    assert.equal(item.status, "pending");
    assert.match(item.id, /z44/);
    assert.deepEqual(item.viewports, sizes);
  }
  assertSeedOwners(await readdir(new URL(".", import.meta.url)), await readdir(new URL("../../packages/project-service-host/browser/next/", import.meta.url)));
});
